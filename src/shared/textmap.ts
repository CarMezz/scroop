/**
 * Text map format ("SrcText"): a tiny line-based way to describe geometry and entities.
 *
 * - Coordinates are Source units, Z up, boxes are given as two opposite corners (like Hammer's bounding boxes).
 * - One command per line, `#` starts a comment.
 * - Everything is converted to the editor's Three model (Y-up, centre + size) in this file only.
 *
 * The same format is what Ctrl+V accepts besides the editor's own clipboard JSON.
 * Commands:
 *   brush  x1 y1 z1 x2 y2 z2 [MATERIAL] [shape=cyl12] [group=g1]
 *   room   x1 y1 z1 x2 y2 z2 [thick=16] [mode=...] [hole=side:off:w:h[:sill]] [MATERIAL]
 *   wall   x1 y1 z1 x2 y2 z2 hole=off:w:h[:sill] ... [MATERIAL]
 *   stairs x1 y1 z1 x2 y2 z2 dir=+x step=8 [clip=1] [MATERIAL]
 *   ramp   x1 y1 z1 x2 y2 z2 dir=+x [MATERIAL]
 *   ent    classname x y z [key=value ...]
 *   bent   classname x1 y1 z1 x2 y2 z2 [group=g1] [key=value ...] [MATERIAL]
 *   out    Output,target,Input,param,delay,refires      (attaches to the previous ent/bent)
 *   prefab id x y z
 */
import { parseConnections } from './check';
import { appendRow, formatRow } from './logicgraph';
import { boundsOf, HollowMode, Part, stairsParts, stairsRampShape } from './ops';
import { PREFABS } from './prefabs';
import { normalizeScene } from './scene';
import {
  Brush,
  CLIP_MAT,
  defOf,
  ENTITY_DEFS,
  Entity,
  fromSource,
  isShape,
  MATERIALS,
  SceneData,
  Shape,
  swapYZ,
  TRIGGER_MAT,
  V3
} from './types';

export interface TextMapResult {
  brushes: Brush[];
  entities: Entity[];
  warnings: string[];
  errors: string[];
}

const COMMANDS = ['brush', 'box', 'room', 'wall', 'stairs', 'ramp', 'ent', 'entity', 'bent', 'brushent', 'prefab'];
const LIMIT = 16384;

// ------------------------------------------------------------------ text helpers

/** Pulls code out of ``` fences when the model wrapped its answer; otherwise returns the text as is. */
export function stripFences(text: string): string {
  const blocks: string[] = [];
  const re = /```[^\n`]*\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) blocks.push(m[1]);
  return blocks.length ? blocks.join('\n') : text;
}

export function looksLikeTextMap(text: string): boolean {
  const body = stripFences(text);
  return body.split(/\r?\n/).some((l) => {
    const t = l.trim();
    const w = t.split(/\s+/)[0]?.toLowerCase();
    return !!w && COMMANDS.includes(w) && /\s/.test(t);
  });
}

function tokenize(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (const ch of line) {
    if (ch === '"') {
      q = !q;
      cur += ch;
    } else if (!q && /\s/.test(ch)) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

const unq = (s: string): string => s.replace(/^"|"$/g, '');

interface Args {
  bare: string[];
  kv: Record<string, string[]>;
}

function splitArgs(tokens: string[]): Args {
  const bare: string[] = [];
  const kv: Record<string, string[]> = {};
  for (const t of tokens) {
    const eq = t.indexOf('=');
    if (eq > 0 && /^[\w$.\-]+$/.test(t.slice(0, eq))) {
      const k = t.slice(0, eq);
      (kv[k] ??= []).push(unq(t.slice(eq + 1)));
    } else bare.push(unq(t));
  }
  return { bare, kv };
}

const num = (s: string | undefined): number => (s === undefined || s.trim() === '' ? NaN : Number(s));
const fmt = (n: number): string => String(Math.round(n * 100) / 100);
const upMat = (m: string): string => m.trim().replace(/\\/g, '/').replace(/\.vmt$/i, '').replace(/^materials\//i, '').toUpperCase();

/** Source min/max corners → Three centre+size. Returns null when flat or non-finite. */
function boxFromCorners(n: number[]): Part | null {
  if (n.length < 6 || n.slice(0, 6).some((v) => !Number.isFinite(v))) return null;
  const lo = [Math.min(n[0], n[3]), Math.min(n[1], n[4]), Math.min(n[2], n[5])];
  const hi = [Math.max(n[0], n[3]), Math.max(n[1], n[4]), Math.max(n[2], n[5])];
  const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  if (size.some((s) => s <= 0)) return null;
  const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  return { pos: fromSource(c), size: swapYZ(size as V3) };
}

function dirIndex(s: string | undefined): number {
  const d = (s ?? '+x').toLowerCase().replace(/\s/g, '');
  if (d === '+x' || d === 'x' || d === 'east') return 0;
  if (d === '+y' || d === 'y' || d === 'north') return 1;
  if (d === '-x' || d === 'west') return 2;
  if (d === '-y' || d === 'south') return 3;
  return -1;
}

// ------------------------------------------------------------------ rooms and walls (Source space)

interface RoomHole {
  side: 'n' | 's' | 'e' | 'w';
  offset: number;
  width: number;
  height: number;
  sill: number;
}

function sideOf(s: string | undefined): RoomHole['side'] | null {
  const d = (s ?? '').toLowerCase();
  if (d === 'n' || d === '+y' || d === 'north') return 'n';
  if (d === 's' || d === '-y' || d === 'south') return 's';
  if (d === 'e' || d === '+x' || d === 'east') return 'e';
  if (d === 'w' || d === '-x' || d === 'west') return 'w';
  return null;
}

/** Wall slab with rectangular holes, as Source-space boxes [x1,y1,z1,x2,y2,z2]. holes: [offset,width,height,sill]. */
function wallBoxes(n: number[], holes: number[][], warnings: string[], where: string): number[][] {
  const lo = [Math.min(n[0], n[3]), Math.min(n[1], n[4]), Math.min(n[2], n[5])];
  const hi = [Math.max(n[0], n[3]), Math.max(n[1], n[4]), Math.max(n[2], n[5])];
  const alongX = hi[0] - lo[0] >= hi[1] - lo[1];
  const a0 = alongX ? lo[0] : lo[1];
  const a1 = alongX ? hi[0] : hi[1];
  const zs0 = lo[2];
  const zs1 = hi[2];
  const make = (u0: number, u1: number, z0: number, z1: number): number[] | null => {
    if (u1 - u0 <= 0 || z1 - z0 <= 0) return null;
    return alongX ? [u0, lo[1], z0, u1, hi[1], z1] : [lo[0], u0, z0, hi[0], u1, z1];
  };
  const out: number[][] = [];
  const push = (b: number[] | null): void => void (b && out.push(b));
  const sorted = [...holes].sort((x, y) => x[0] - y[0]);
  let cur = a0;
  for (const h of sorted) {
    const u0 = a0 + h[0];
    const u1 = u0 + h[1];
    const sill = h[3] ?? 0;
    const top = zs0 + sill + h[2];
    if (u0 < cur) {
      warnings.push(`${where}: overlapping holes, one was skipped`);
      continue;
    }
    if (u1 > a1 || top > zs1) warnings.push(`${where}: a hole sticks out of the wall`);
    push(make(cur, Math.min(u0, a1), zs0, zs1));
    push(make(u0, Math.min(u1, a1), Math.min(top, zs1), zs1));
    if (sill > 0) push(make(u0, Math.min(u1, a1), zs0, Math.min(zs0 + sill, zs1)));
    cur = Math.min(u1, a1);
  }
  push(make(cur, a1, zs0, zs1));
  return out;
}

/** Hollow room in Source space with optional holes in the four walls. Null when too small. */
function roomBoxes(n: number[], t: number, mode: HollowMode, holes: RoomHole[], warnings: string[], where: string): number[][] | null {
  const lo = [Math.min(n[0], n[3]), Math.min(n[1], n[4]), Math.min(n[2], n[5])];
  const hi = [Math.max(n[0], n[3]), Math.max(n[1], n[4]), Math.max(n[2], n[5])];
  t = Math.round(t);
  if (!(t >= 1) || hi.some((h, i) => h - lo[i] <= 2 * t)) return null;
  const out: number[][] = [];
  const zTop = mode === 'open_top' ? hi[2] : hi[2] - t;
  const z0 = lo[2] + t;
  out.push([lo[0], lo[1], lo[2], hi[0], hi[1], z0]);
  if (mode !== 'open_top') out.push([lo[0], lo[1], hi[2] - t, hi[0], hi[1], hi[2]]);
  const openX = mode === 'corridor_x';
  const openY = mode === 'corridor_z';
  const walls: { side: RoomHole['side']; box: number[] }[] = [];
  if (!openX) {
    walls.push({ side: 'w', box: [lo[0], lo[1], z0, lo[0] + t, hi[1], zTop] });
    walls.push({ side: 'e', box: [hi[0] - t, lo[1], z0, hi[0], hi[1], zTop] });
  }
  if (!openY) {
    const x0 = openX ? lo[0] : lo[0] + t;
    const x1 = openX ? hi[0] : hi[0] - t;
    walls.push({ side: 's', box: [x0, lo[1], z0, x1, lo[1] + t, zTop] });
    walls.push({ side: 'n', box: [x0, hi[1] - t, z0, x1, hi[1], zTop] });
  }
  for (const w of walls) {
    const mine = holes.filter((h) => h.side === w.side);
    if (!mine.length) {
      out.push(w.box);
      continue;
    }
    const alongX = w.side === 'n' || w.side === 's';
    const shift = (alongX ? w.box[0] : w.box[1]) - (alongX ? lo[0] : lo[1]);
    out.push(...wallBoxes(w.box, mine.map((h) => [h.offset - shift, h.width, h.height, h.sill]), warnings, where));
  }
  for (const h of holes) if (!walls.some((w) => w.side === h.side)) warnings.push(`${where}: hole on side "${h.side}" ignored (that side is open in this room mode)`);
  return out;
}

// ------------------------------------------------------------------ parser

function entProps(classname: string, brush: boolean, kv: Record<string, string[]>): Record<string, string> {
  const props: Record<string, string> = { ...defOf(classname, brush).props };
  for (const [k0, v] of Object.entries(kv)) {
    const k = k0.toLowerCase();
    if (['mat', 'material', 'tex', 'group', 'shape'].includes(k)) continue;
    props[k === 'name' ? 'targetname' : k0] = v[v.length - 1];
  }
  return props;
}

export function parseTextMap(raw: string): TextMapResult {
  const text = stripFences(raw);
  const warnings: string[] = [];
  const errors: string[] = [];
  const brushes: Brush[] = [];
  const entities: Entity[] = [];
  let seq = 0;
  const nid = (p: string): string => `${p}${++seq}`;
  let last: { kind: 'ent'; ent: Entity } | { kind: 'bent'; brushes: Brush[] } | null = null;
  const groupDefs = new Map<string, Brush[]>();
  let count = 0;

  const attachOut = (rowText: string, where: string): void => {
    if (!last) return void warnings.push(`${where}: connection has no entity above it, skipped`);
    const parsed = parseConnections(rowText);
    if (!parsed.rows.length) return void warnings.push(`${where}: malformed connection "${rowText.trim()}" (need Output,target,Input,param,delay,refires)`);
    const row = parsed.rows[0];
    if (last.kind === 'ent') last.ent.outputs = appendRow(last.ent.outputs, row);
    else for (const b of last.brushes) b.ent!.outputs = appendRow(b.ent!.outputs, row);
  };

  text.split(/\r?\n/).forEach((rawLine, li) => {
    const where = `line ${li + 1}`;
    const line = rawLine.replace(/^\s*[-*]\s+/, '').trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) return;
    const toks = tokenize(line);
    const cmd = toks[0].toLowerCase();
    const rest = toks.slice(1);

    if (/^on\w+,/i.test(line) && last) return void attachOut(line, where);
    if (cmd === 'out' || cmd === 'output' || cmd === 'io') return void attachOut(line.replace(/^\S+\s*/, ''), where);

    if (!COMMANDS.includes(cmd)) {
      warnings.push(`${where}: unknown command "${toks[0]}" skipped`);
      return;
    }
    if (++count > 5000) {
      if (count === 5001) errors.push(`${where}: more than 5000 commands, the rest was ignored`);
      return;
    }
    const a = splitArgs(rest);
    const kv1 = (k: string): string | undefined => a.kv[k]?.[0];
    const numeric: number[] = [];
    const words: string[] = [];
    for (const b of a.bare) {
      if (numeric.length < 6 && /^[-+]?(\d+\.?\d*|\.\d+)$/.test(b)) numeric.push(Number(b));
      else words.push(b);
    }
    const matWord = words.find((w) => /^[\w./\\-]+$/.test(w) && /[a-z_]/i.test(w));
    const material = upMat(kv1('mat') ?? kv1('material') ?? kv1('tex') ?? matWord ?? '');
    const defMat = MATERIALS[0];
    const checkRange = (n: number[]): void => {
      if (n.some((v) => Math.abs(v) > LIMIT)) warnings.push(`${where}: coordinate beyond ±${LIMIT} (Source map limit)`);
    };

    if (cmd === 'brush' || cmd === 'box') {
      const p = boxFromCorners(numeric);
      if (!p) return void errors.push(`${where}: "${cmd}" needs 6 numbers x1 y1 z1 x2 y2 z2 with non-zero size`);
      checkRange(numeric);
      const sh = kv1('shape');
      let shape: Shape = 'box';
      if (sh) {
        if (isShape(sh)) shape = sh;
        else warnings.push(`${where}: unknown shape "${sh}", using box`);
      }
      const group = kv1('group');
      brushes.push({ id: nid('b'), pos: p.pos, size: p.size, material: material || defMat, shape, ...(group ? { group: `g:${group}` } : {}) });
      last = null;
      return;
    }

    if (cmd === 'room') {
      if (!boxFromCorners(numeric)) return void errors.push(`${where}: "room" needs 6 numbers x1 y1 z1 x2 y2 z2`);
      checkRange(numeric);
      const t = num(kv1('thick') ?? kv1('thickness') ?? '16');
      let mode = (kv1('mode') ?? 'closed').toLowerCase();
      if (mode === 'corridor_y') mode = 'corridor_z';
      if (!['closed', 'open_top', 'corridor_x', 'corridor_z'].includes(mode)) {
        warnings.push(`${where}: unknown room mode "${mode}", using closed`);
        mode = 'closed';
      }
      const holes: RoomHole[] = [];
      for (const h of a.kv.hole ?? []) {
        const parts = h.split(':');
        const side = sideOf(parts[0]);
        const nums = parts.slice(1).map(Number);
        if (!side || nums.length < 3 || nums.slice(0, 3).some((v) => !Number.isFinite(v) || v < 0)) {
          errors.push(`${where}: room hole must be side:offset:width:height[:sill] with side n|s|e|w (got "${h}")`);
          continue;
        }
        holes.push({ side, offset: nums[0], width: nums[1], height: nums[2], sill: Number.isFinite(nums[3]) ? nums[3] : 0 });
      }
      const boxes = roomBoxes(numeric, Number.isFinite(t) ? t : 16, mode as HollowMode, holes, warnings, where);
      if (!boxes) return void errors.push(`${where}: room is too small for wall thickness ${kv1('thick') ?? 16}`);
      for (const bx of boxes) {
        const pt = boxFromCorners(bx);
        if (pt) brushes.push({ id: nid('b'), pos: pt.pos, size: pt.size, material: material || defMat, shape: 'box' });
      }
      last = null;
      return;
    }

    if (cmd === 'wall') {
      if (!boxFromCorners(numeric)) return void errors.push(`${where}: "wall" needs 6 numbers x1 y1 z1 x2 y2 z2`);
      checkRange(numeric);
      const holes = (a.kv.hole ?? []).map((h) => h.split(':').map(Number));
      if (!holes.length || holes.some((h) => h.length < 3 || h.slice(0, 3).some((v) => !Number.isFinite(v) || v < 0))) {
        return void errors.push(`${where}: "wall" needs hole=offset:width:height[:sill] (all numbers)`);
      }
      for (const bx of wallBoxes(numeric, holes, warnings, where)) {
        const pt = boxFromCorners(bx);
        if (pt) brushes.push({ id: nid('b'), pos: pt.pos, size: pt.size, material: material || defMat, shape: 'box' });
      }
      last = null;
      return;
    }

    if (cmd === 'stairs') {
      const p = boxFromCorners(numeric);
      if (!p) return void errors.push(`${where}: "stairs" needs 6 numbers x1 y1 z1 x2 y2 z2`);
      checkRange(numeric);
      const d = dirIndex(kv1('dir'));
      if (d < 0) return void errors.push(`${where}: stairs dir must be +x, +y, -x or -y`);
      const three = d === 1 ? 3 : d === 3 ? 1 : d;
      const step = Math.max(1, num(kv1('step') ?? '8') || 8);
      const grp = `g:stairs${++seq}`;
      for (const s of stairsParts(p.pos, p.size, three, step)) {
        brushes.push({ id: nid('b'), pos: s.pos, size: s.size, material: material || defMat, shape: 'box', group: grp });
      }
      if (kv1('clip') === '1' || kv1('clip') === 'true') {
        brushes.push({ id: nid('b'), pos: p.pos, size: p.size, material: CLIP_MAT, shape: stairsRampShape(three), group: grp });
      }
      last = null;
      return;
    }

    if (cmd === 'ramp') {
      const p = boxFromCorners(numeric);
      if (!p) return void errors.push(`${where}: "ramp" needs 6 numbers x1 y1 z1 x2 y2 z2`);
      checkRange(numeric);
      const d = dirIndex(kv1('dir'));
      if (d < 0) return void errors.push(`${where}: ramp dir must be +x, +y, -x or -y (the high side)`);
      brushes.push({ id: nid('b'), pos: p.pos, size: p.size, material: material || defMat, shape: (['wedge0', 'wedge1', 'wedge2', 'wedge3'] as const)[d] });
      last = null;
      return;
    }

    if (cmd === 'ent' || cmd === 'entity') {
      const classname = words[0] ?? '';
      if (!classname) return void errors.push(`${where}: "ent" needs a classname`);
      const c = numeric.slice(0, 3);
      if (c.length < 3) return void errors.push(`${where}: "ent ${classname}" needs x y z`);
      checkRange(c);
      if (!ENTITY_DEFS[classname]) warnings.push(`${where}: "${classname}" is not a built-in class (fine if your .fgd has it)`);
      else if (ENTITY_DEFS[classname].brush) warnings.push(`${where}: "${classname}" is a brush entity; use "bent" with a box`);
      const e: Entity = { id: nid('e'), classname, pos: fromSource(c as V3), size: [16, 16, 16], props: entProps(classname, false, a.kv), outputs: '' };
      entities.push(e);
      last = { kind: 'ent', ent: e };
      return;
    }

    if (cmd === 'bent' || cmd === 'brushent') {
      const classname = words[0] ?? '';
      if (!classname) return void errors.push(`${where}: "bent" needs a classname`);
      const p = boxFromCorners(numeric);
      if (!p) return void errors.push(`${where}: "bent ${classname}" needs 6 numbers x1 y1 z1 x2 y2 z2`);
      checkRange(numeric);
      if (ENTITY_DEFS[classname] && !ENTITY_DEFS[classname].brush) warnings.push(`${where}: "${classname}" is a point entity; use "ent"`);
      const group = kv1('group');
      const gkey = group ? `g:${group}` : undefined;
      const mat = kv1('mat') ?? kv1('material') ?? kv1('tex') ?? words[1];
      const b: Brush = {
        id: nid('b'),
        pos: p.pos,
        size: p.size,
        material: classname.startsWith('trigger_') ? TRIGGER_MAT : mat ? upMat(mat) : defMat,
        shape: 'box',
        ent: { classname, props: entProps(classname, true, a.kv), outputs: '' },
        ...(gkey ? { group: gkey } : {})
      };
      brushes.push(b);
      if (gkey) {
        const first = groupDefs.get(gkey);
        if (first) {
          // later members of a group share the first member's keyvalues
          b.ent = { classname: first[0].ent!.classname, props: first[0].ent!.props, outputs: first[0].ent!.outputs };
          first.push(b);
        } else groupDefs.set(gkey, [b]);
        last = { kind: 'bent', brushes: groupDefs.get(gkey)! };
      } else last = { kind: 'bent', brushes: [b] };
      return;
    }

    if (cmd === 'prefab') {
      const id = words[0] ?? '';
      const def = PREFABS.find((p) => p.id === id);
      if (!def) return void errors.push(`${where}: unknown prefab "${id}" (available: ${PREFABS.map((p) => p.id).join(', ')})`);
      const c = numeric.slice(0, 3);
      while (c.length < 3) c.push(0);
      const built = def.build();
      const bb = boundsOf([...built.brushes, ...built.entities]);
      const target = fromSource(c as V3);
      const dx = bb ? target[0] - (bb.lo[0] + bb.hi[0]) / 2 : 0;
      const dz = bb ? target[2] - (bb.lo[2] + bb.hi[2]) / 2 : 0;
      const dy = bb ? target[1] - bb.lo[1] : 0;
      const gmap = new Map<string, string>();
      const mg = (g?: string): string | undefined => {
        if (!g) return undefined;
        let n = gmap.get(g);
        if (!n) gmap.set(g, (n = `g:p${++seq}`));
        return n;
      };
      for (const b of built.brushes) {
        const g = mg(b.group);
        brushes.push({ ...b, id: nid('b'), pos: [b.pos[0] + dx, b.pos[1] + dy, b.pos[2] + dz], ...(g ? { group: g } : {}) });
      }
      for (const e of built.entities) entities.push({ ...e, id: nid('e'), pos: [e.pos[0] + dx, e.pos[1] + dy, e.pos[2] + dz] });
      last = null;
    }
  });

  let scene: SceneData;
  try {
    scene = normalizeScene({ brushes, entities });
  } catch (err) {
    errors.push(String((err as Error).message ?? err));
    return { brushes: [], entities: [], warnings, errors };
  }
  if (scene.brushes.length < brushes.length) warnings.push(`${brushes.length - scene.brushes.length} brush(es) were dropped as invalid`);
  return { brushes: scene.brushes, entities: scene.entities, warnings, errors };
}

// ------------------------------------------------------------------ serializer

const q = (v: string): string => (/[\s"=]/.test(v) || v === '' ? `"${v.replace(/"/g, "'")}"` : v);

/** Editor selection → text map format (the inverse of parseTextMap). */
export function serializeTextMap(brushes: Brush[], entities: Entity[]): string {
  const out: string[] = ['# SrcText export (Source units, Z up, min/max corners)'];
  const groups = new Map<string, string>();
  const gname = (g?: string): string | undefined => {
    if (!g) return undefined;
    let n = groups.get(g);
    if (!n) groups.set(g, (n = `g${groups.size + 1}`));
    return n;
  };
  let skipped = 0;
  const emitOuts = (text: string): void => {
    for (const r of parseConnections(text).rows) out.push(`out ${formatRow(r)}`);
  };
  const doneGroupEnt = new Set<string>();
  const kvText = (props: Record<string, string>): string =>
    Object.entries(props)
      .filter(([, v]) => v !== '')
      .map(([k, v]) => `${k}=${q(v)}`)
      .join(' ');
  for (const b of brushes) {
    if (b.polys || b.disp || (b.rot && b.rot.some((v) => Math.abs(v) > 1e-4))) {
      skipped++;
      continue;
    }
    const c: V3 = [b.pos[0], -b.pos[2], b.pos[1]];
    const s: V3 = [b.size[0], b.size[2], b.size[1]];
    const nums = [c[0] - s[0] / 2, c[1] - s[1] / 2, c[2] - s[2] / 2, c[0] + s[0] / 2, c[1] + s[1] / 2, c[2] + s[2] / 2].map(fmt).join(' ');
    const g = gname(b.group);
    if (b.ent) {
      const props = kvText(b.ent.props);
      out.push(`bent ${b.ent.classname} ${nums}${g ? ` group=${g}` : ''}${props ? ` ${props}` : ''}`);
      const key = `${g ?? b.id}|${b.ent.classname}`;
      if (!doneGroupEnt.has(key)) {
        doneGroupEnt.add(key);
        emitOuts(b.ent.outputs);
      }
    } else {
      out.push(`brush ${nums} ${b.material}${b.shape !== 'box' ? ` shape=${b.shape}` : ''}${g ? ` group=${g}` : ''}`);
    }
  }
  for (const e of entities) {
    const p = [e.pos[0], -e.pos[2], e.pos[1]].map(fmt).join(' ');
    const props = kvText(e.props);
    out.push(`ent ${e.classname} ${p}${props ? ` ${props}` : ''}`);
    emitOuts(e.outputs);
  }
  if (skipped) out.push(`# ${skipped} clipped / rotated / terrain brush(es) cannot be written as SrcText and were left out`);
  return out.join('\n');
}
