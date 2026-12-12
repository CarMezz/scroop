import { solidFor } from './geometry';
import { cleanProps } from './scene';
import { Brush, BrushEnt, DEFAULT_SKY, Entity, MATERIALS, SceneData, SceneMeta, SHAPES, Shape, V3 } from './types';

interface Node {
  name: string;
  kv: [string, string][];
  kids: Node[];
}

const unq = (t: string): string => (t.startsWith('"') ? t.slice(1, -1) : t);

/** Minimal Valve KeyValues parser (enough for .vmf). Tolerates truncated files. */
export function parseKv(text: string): Node {
  const tok = text.match(/"[^"]*"|\{|\}|[^\s{}"]+/g) ?? [];
  let i = 0;
  const block = (name: string): Node => {
    const n: Node = { name, kv: [], kids: [] };
    while (i < tok.length && tok[i] !== '}') {
      const t = tok[i++];
      if (tok[i] === '{') {
        i++;
        n.kids.push(block(unq(t).toLowerCase()));
      } else if (i < tok.length && tok[i] !== '}' && tok[i] !== '{') n.kv.push([unq(t), unq(tok[i++])]);
    }
    i++;
    return n;
  };
  const root = block('root');
  while (i < tok.length) {
    const more = block('root');
    root.kv.push(...more.kv);
    root.kids.push(...more.kids);
  }
  return root;
}

const get = (n: Node, k: string): string | undefined => n.kv.find(([a]) => a.toLowerCase() === k)?.[1];

type P = [number, number, number];
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: P, b: P): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P, b: P): P => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Corners of a convex brush from its Valve-wound plane triples (normal = (p0-p1) x (p2-p1), outward). */
function solidVertices(solid: Node): P[] | null {
  const planes: { n: P; d: number }[] = [];
  for (const side of solid.kids.filter((k) => k.name === 'side')) {
    const m = [...(get(side, 'plane') ?? '').matchAll(/\(([^)]+)\)/g)].map((x) => x[1].trim().split(/\s+/).map(Number) as P);
    if (m.length !== 3 || m.flat().some((v) => !Number.isFinite(v))) continue;
    const nn = cross(sub(m[0], m[1]), sub(m[2], m[1]));
    const l = Math.hypot(...nn);
    if (l < 1e-9) continue;
    const n: P = [nn[0] / l, nn[1] / l, nn[2] / l];
    planes.push({ n, d: dot(n, m[0]) });
  }
  if (planes.length < 4 || planes.length > 80) return null;
  const eps = 0.02;
  const verts: P[] = [];
  for (let a = 0; a < planes.length; a++)
    for (let b = a + 1; b < planes.length; b++) {
      const bc0 = planes[b];
      for (let c = b + 1; c < planes.length; c++) {
        const pa = planes[a];
        const pc = planes[c];
        const bc = cross(bc0.n, pc.n);
        const det = dot(pa.n, bc);
        if (Math.abs(det) < 1e-9) continue;
        const ca = cross(pc.n, pa.n);
        const ab = cross(pa.n, bc0.n);
        const x: P = [0, 1, 2].map((k) => (pa.d * bc[k] + bc0.d * ca[k] + pc.d * ab[k]) / det) as P;
        if (planes.every((p) => dot(p.n, x) <= p.d + eps) && !verts.some((v) => Math.hypot(...sub(v, x)) < 0.05)) verts.push(x);
      }
    }
  return verts.length >= 4 ? verts : null;
}

const snap = (v: number): number => {
  const r = Math.round(v);
  return Math.abs(v - r) < 0.01 ? r : Math.round(v * 1000) / 1000;
};

/** Vertices of one of our shapes fitted into a Source-space AABB (same mapping the exporter uses). */
function template(shape: Shape, lo: P, hi: P): P[] {
  return solidFor(shape).verts.map(([ux, uy, uz]) => [
    lo[0] + (ux + 0.5) * (hi[0] - lo[0]),
    lo[1] + (-uz + 0.5) * (hi[1] - lo[1]),
    lo[2] + (uy + 0.5) * (hi[2] - lo[2])
  ]);
}

const near = (a: P, b: P, tol: number): boolean => Math.hypot(...sub(a, b)) <= tol;

/** Recognises all convex editor shapes. Anything else comes back with shape = null (approximated by its bounding box). */
function classify(verts: P[]): { lo: P; hi: P; shape: Shape | null } | null {
  const lo: P = [Infinity, Infinity, Infinity];
  const hi: P = [-Infinity, -Infinity, -Infinity];
  for (const v of verts)
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], v[i]);
      hi[i] = Math.max(hi[i], v[i]);
    }
  for (let i = 0; i < 3; i++) {
    lo[i] = snap(lo[i]);
    hi[i] = snap(hi[i]);
    if (hi[i] - lo[i] < 0.5) return null;
  }
  const tol = Math.max(0.05, 0.003 * Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
  for (const shape of SHAPES) {
    const t = template(shape, lo, hi);
    if (t.length === verts.length && t.every((tv) => verts.some((v) => near(v, tv, tol)))) return { lo, hi, shape };
  }
  return { lo, hi, shape: null };
}

export interface ImportResult {
  scene: SceneData;
  notes: string[];
  /** Brushes that were approximated by their bounding box; worth a look. */
  flagged: string[];
}

const SKIP_PROPS = new Set(['id', 'classname', 'origin', 'hammerid']);

function readSideInfo(solid: Node): { material: string; uvScale?: number; uvRot?: number; lightmap?: number } {
  const side = solid.kids.find((k) => k.name === 'side');
  const m = (side ? get(side, 'material') : '')?.trim() ?? '';
  let material: string = MATERIALS[0];
  if (m) {
    const up = m.toUpperCase();
    material = (MATERIALS as readonly string[]).includes(up) ? up : m;
  }
  let uvScale: number | undefined;
  let uvRot: number | undefined;
  let lightmap: number | undefined;
  if (side) {
    const uax = get(side, 'uaxis') ?? '';
    const sm = uax.match(/\]\s*([0-9.]+)/);
    if (sm) {
      const sv = Number(sm[1]);
      if (Number.isFinite(sv) && sv > 0 && Math.abs(sv - 0.25) > 1e-4) uvScale = sv;
    }
    const rot = Number(get(side, 'rotation') ?? '0');
    if (Number.isFinite(rot) && Math.abs(rot) > 1e-4) uvRot = ((rot % 360) + 360) % 360;
    const lm = Number(get(side, 'lightmapscale') ?? '16');
    if (Number.isFinite(lm) && lm >= 2 && lm !== 16) lightmap = Math.round(lm);
  }
  return { material, uvScale, uvRot, lightmap };
}

/** Reads a .vmf into the editor's scene model. Never throws on odd content: problems are reported in `notes`. */
export function importVmf(text: string): ImportResult {
  const root = parseKv(text);
  const world = root.kids.find((k) => k.name === 'world');
  const entNodes = root.kids.filter((k) => k.name === 'entity');
  if (!world && !entNodes.length) throw new Error('not a .vmf map');

  let n = 0;
  let g = 0;
  const id = (): string => `v${(++n).toString(36)}`;
  const gid = (): string => `vg${(++g).toString(36)}`;
  const brushes: Brush[] = [];
  const entities: Entity[] = [];
  const flagged: string[] = [];
  const notes: string[] = [];
  const stat = { box: 0, wedge: 0, cyl: 0, other: 0, approx: 0, skipped: 0, disp: 0, grouped: 0, noOrigin: 0 };

  const addSolid = (solid: Node, ent?: BrushEnt, group?: string): void => {
    if (solid.kids.some((s) => s.name === 'side' && s.kids.some((k) => k.name === 'dispinfo'))) stat.disp++;
    const verts = solidVertices(solid);
    const c = verts ? classify(verts) : null;
    if (!c) {
      stat.skipped++;
      return;
    }
    const bid = id();
    if (c.shape === null) {
      stat.approx++;
      flagged.push(bid);
    } else if (c.shape === 'box') stat.box++;
    else if (c.shape.startsWith('wedge')) stat.wedge++;
    else if (c.shape.startsWith('cyl')) stat.cyl++;
    else stat.other++;
    const info = readSideInfo(solid);
    brushes.push({
      id: bid,
      pos: [(c.lo[0] + c.hi[0]) / 2, (c.lo[2] + c.hi[2]) / 2, -(c.lo[1] + c.hi[1]) / 2],
      size: [c.hi[0] - c.lo[0], c.hi[2] - c.lo[2], c.hi[1] - c.lo[1]],
      material: info.material,
      shape: c.shape ?? 'box',
      ...(info.uvScale !== undefined ? { uvScale: info.uvScale } : {}),
      ...(info.uvRot !== undefined ? { uvRot: info.uvRot } : {}),
      ...(info.lightmap !== undefined ? { lightmap: info.lightmap } : {}),
      ...(group ? { group } : {}),
      ...(ent ? { ent: { classname: ent.classname, props: { ...ent.props }, outputs: ent.outputs } } : {})
    });
  };

  for (const s of world?.kids.filter((k) => k.name === 'solid') ?? []) addSolid(s);

  for (const e of entNodes) {
    const classname = (get(e, 'classname') ?? '').trim();
    if (!classname) continue;
    const raw: Record<string, string> = {};
    for (const [k, v] of e.kv) if (!SKIP_PROPS.has(k.toLowerCase())) raw[k] = v;
    const conn = e.kids.find((k) => k.name === 'connections');
    const outputs = conn ? conn.kv.map(([k, v]) => `${k},${v.replace(/\x1b/g, ',')}`).join('\n') : '';
    const solids = e.kids.filter((k) => k.name === 'solid');
    if (solids.length) {
      let group: string | undefined;
      if (solids.length > 1) {
        stat.grouped++;
        group = gid();
      }
      for (const s of solids) addSolid(s, { classname, props: cleanProps(raw), outputs }, group);
      continue;
    }
    const o = (get(e, 'origin') ?? '').trim().split(/\s+/).map(Number);
    if (o.length !== 3 || o.some((v) => !Number.isFinite(v))) {
      stat.noOrigin++;
      o.splice(0, o.length, 0, 0, 0);
    }
    entities.push({ id: id(), classname, pos: [o[0], o[2], -o[1]] as V3, size: [16, 16, 16], props: cleanProps(raw), outputs });
  }

  const sky = (world ? get(world, 'skyname') : '') ?? '';
  const msg = (world ? get(world, 'message') : '')?.trim() ?? '';
  const total = brushes.length;
  notes.push(
    `Imported ${total} brushes (${stat.box} boxes, ${stat.wedge} ramps, ${stat.cyl} cylinders, ${stat.other} roofs/corners/cones, ${stat.approx} approximated) and ${entities.length} entities.`
  );
  if (stat.approx)
    notes.push(
      `${stat.approx} brushes have custom shapes this editor cannot represent (rotated or free-sculpted brushes). They were approximated by their bounding box and are selected for review.`
    );
  if (stat.disp) notes.push(`${stat.disp} brushes carry displacements; the terrain shape is lost (the brush itself is kept).`);
  if (stat.skipped) notes.push(`${stat.skipped} broken or empty brushes were skipped.`);
  if (stat.grouped) notes.push(`${stat.grouped} multi-brush entities were grouped so they stay bound together on export.`);
  if (stat.noOrigin) notes.push(`${stat.noOrigin} entities had no origin and were placed at 0 0 0.`);
  notes.push('Materials are kept as they are; unknown ones are shown with a placeholder colour.');
  const meta: SceneMeta = { skyname: /^[\w-]{1,64}$/.test(sky) ? sky : DEFAULT_SKY, ...(msg ? { title: msg.slice(0, 128) } : {}) };
  return { scene: { version: 2, meta, brushes, entities }, notes, flagged };
}
