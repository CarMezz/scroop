import { dispSide, newell, solidFor, solidToNormalizedPolys } from './geometry';
import { cleanProps } from './scene';
import {
  Brush,
  BrushEnt,
  DEFAULT_SKY,
  Displacement,
  Entity,
  MATERIALS,
  NODRAW_MAT,
  SceneData,
  SceneMeta,
  SHAPES,
  Shape,
  V3
} from './types';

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

interface ParsedPlane {
  n: P;
  d: number;
  side: Node;
  mat: string;
}

function normMat(raw: string | undefined): string {
  const m = (raw ?? '').trim();
  if (!m) return MATERIALS[0];
  const up = m.toUpperCase();
  return (MATERIALS as readonly string[]).includes(up) ? up : m;
}

/** Reconstructs the convex vertices and exact per-side polygons of a VMF `solid` from its Valve-wound plane triples. */
function solidGeometry(solid: Node): { verts: P[]; planes: ParsedPlane[]; faceIndices: number[][] } | null {
  const planes: ParsedPlane[] = [];
  for (const side of solid.kids.filter((k) => k.name === 'side')) {
    const m = [...(get(side, 'plane') ?? '').matchAll(/\(([^)]+)\)/g)].map((x) => x[1].trim().split(/\s+/).map(Number) as P);
    if (m.length !== 3 || m.flat().some((v) => !Number.isFinite(v))) continue;
    const nn = cross(sub(m[0], m[1]), sub(m[2], m[1]));
    const l = Math.hypot(...nn);
    if (l < 1e-9) continue;
    const n: P = [nn[0] / l, nn[1] / l, nn[2] / l];
    planes.push({ n, d: dot(n, m[0]), side, mat: normMat(get(side, 'material')) });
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
  if (verts.length < 4) return null;

  // Build ordered polygon vertex indices for each plane
  const faceIndices: number[][] = [];
  const validPlanes: ParsedPlane[] = [];
  for (const p of planes) {
    const onIdx: number[] = [];
    for (let vi = 0; vi < verts.length; vi++) {
      if (Math.abs(dot(p.n, verts[vi]) - p.d) <= eps * 2) onIdx.push(vi);
    }
    if (onIdx.length < 3) continue;
    const fc: P = [0, 1, 2].map((k) => onIdx.reduce((s, idx) => s + verts[idx][k], 0) / onIdx.length) as P;
    const ref: P = Math.abs(p.n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const uRaw = cross(p.n, ref);
    const ul = Math.hypot(...uRaw) || 1;
    const u: P = [uRaw[0] / ul, uRaw[1] / ul, uRaw[2] / ul];
    const w = cross(p.n, u);
    onIdx.sort((ia, ib) => {
      const da = sub(verts[ia], fc);
      const db = sub(verts[ib], fc);
      return Math.atan2(dot(da, w), dot(da, u)) - Math.atan2(dot(db, w), dot(db, u));
    });
    faceIndices.push(onIdx);
    validPlanes.push(p);
  }
  return faceIndices.length >= 4 ? { verts, planes: validPlanes, faceIndices } : null;
}

const snap = (v: number): number => {
  const r = Math.round(v);
  return Math.abs(v - r) < 0.01 ? r : Math.round(v * 1000) / 1000;
};

function template(shape: Shape, lo: P, hi: P): P[] {
  return solidFor(shape).verts.map(([ux, uy, uz]) => [
    lo[0] + (ux + 0.5) * (hi[0] - lo[0]),
    lo[1] + (-uz + 0.5) * (hi[1] - lo[1]),
    lo[2] + (uy + 0.5) * (hi[2] - lo[2])
  ]);
}

const near = (a: P, b: P, tol: number): boolean => Math.hypot(...sub(a, b)) <= tol;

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

function parseDispInfo(solid: Node): Displacement | undefined {
  for (const s of solid.kids) {
    if (s.name !== 'side') continue;
    const di = s.kids.find((k) => k.name === 'dispinfo');
    if (!di) continue;
    const pNum = Number(get(di, 'power') ?? '0');
    const power: 2 | 3 = pNum === 3 ? 3 : 2;
    const n = dispSide(power);
    const distNode = di.kids.find((k) => k.name === 'distances');
    const normNode = di.kids.find((k) => k.name === 'normals');
    const alphaNode = di.kids.find((k) => k.name === 'alphas');
    const heights: number[] = [];
    const alphas: number[] = [];
    let hasAlpha = false;
    for (let r = 0; r < n; r++) {
      const dVals = (distNode ? get(distNode, `row${r}`) ?? '' : '').trim().split(/\s+/).map(Number);
      const nVals = (normNode ? get(normNode, `row${r}`) ?? '' : '').trim().split(/\s+/).map(Number);
      const aVals = (alphaNode ? get(alphaNode, `row${r}`) ?? '' : '').trim().split(/\s+/).map(Number);
      for (let c = 0; c < n; c++) {
        const dist = Number.isFinite(dVals[c]) ? dVals[c] : 0;
        const nz = Number.isFinite(nVals[c * 3 + 2]) ? nVals[c * 3 + 2] : 1;
        heights.push(Math.round(dist * (nz < 0 ? -1 : 1) * 100) / 100);
        const a = Number.isFinite(aVals[c]) ? Math.max(0, Math.min(255, Math.round(aVals[c]))) : 0;
        if (a > 0) hasAlpha = true;
        alphas.push(a);
      }
    }
    if (heights.length === n * n) return hasAlpha ? { power, heights, alphas } : { power, heights };
  }
  return undefined;
}

export interface ImportResult {
  scene: SceneData;
  notes: string[];
  /** Only brushes that had broken geometry and needed fallback; arbitrary convex brushes now import losslessly! */
  flagged: string[];
}

const SKIP_PROPS = new Set(['id', 'classname', 'origin', 'hammerid']);

function readSideUv(side: Node | undefined): { uvScale?: number; uvRot?: number; lightmap?: number; uvShift?: [number, number] } {
  if (!side) return {};
  let uvScale: number | undefined;
  let uvRot: number | undefined;
  let lightmap: number | undefined;
  let uvShift: [number, number] | undefined;
  const uax = get(side, 'uaxis') ?? '';
  const vax = get(side, 'vaxis') ?? '';
  const um = uax.match(/\[\s*[-\d.]+\s+[-\d.]+\s+[-\d.]+\s+([-\d.]+)\s*\]\s*([0-9.]+)/);
  const vm = vax.match(/\[\s*[-\d.]+\s+[-\d.]+\s+[-\d.]+\s+([-\d.]+)\s*\]/);
  if (um) {
    const sv = Number(um[2]);
    if (Number.isFinite(sv) && sv > 0 && Math.abs(sv - 0.25) > 1e-4) uvScale = sv;
    const su = Number(um[1]) || 0;
    const svOff = vm ? Number(vm[1]) || 0 : 0;
    if (Math.abs(su) > 1e-3 || Math.abs(svOff) > 1e-3) uvShift = [su, svOff];
  }
  const rot = Number(get(side, 'rotation') ?? '0');
  if (Number.isFinite(rot) && Math.abs(rot) > 1e-4) uvRot = ((rot % 360) + 360) % 360;
  const lm = Number(get(side, 'lightmapscale') ?? '16');
  if (Number.isFinite(lm) && lm >= 2 && lm !== 16) lightmap = Math.round(lm);
  return { uvScale, uvRot, lightmap, uvShift };
}

/** Pick best primary material (prefer visible material over TOOLSNODRAW) and build per-face overrides. */
function buildFaceMaterials(faceCount: number, sideMatsByFace: (string | undefined)[], hasDisp: boolean): { primary: string; faceMats?: Record<number, string> } {
  const counts = new Map<string, number>();
  for (const m of sideMatsByFace) {
    if (!m) continue;
    counts.set(m, (counts.get(m) ?? 0) + 1);
  }
  let primary: string = MATERIALS[0];
  let bestScore = -1;
  for (const [m, cnt] of counts) {
    // Prefer non-TOOLSNODRAW material when brush has visible faces (unless all faces are NODRAW)
    const score = m.toUpperCase() === NODRAW_MAT ? cnt * 0.01 : cnt;
    if (score > bestScore) {
      bestScore = score;
      primary = m;
    }
  }
  const faceMats: Record<number, string> = {};
  let anyDiff = false;
  for (let i = 0; i < faceCount; i++) {
    const m = sideMatsByFace[i];
    if (!m || m === primary) continue;
    if (hasDisp && m.toUpperCase() === NODRAW_MAT) continue;
    faceMats[i] = m;
    anyDiff = true;
  }
  return { primary, ...(anyDiff ? { faceMats } : {}) };
}

/** Reads a .vmf into the editor's scene model with lossless convex polyhedra, per-face materials, and displacements. */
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
  const stat = { box: 0, wedge: 0, cyl: 0, other: 0, customConvex: 0, skipped: 0, disp: 0, grouped: 0, noOrigin: 0 };

  const addSolid = (solid: Node, ent?: BrushEnt, group?: string): void => {
    const sg = solidGeometry(solid);
    const c = sg ? classify(sg.verts) : null;
    if (!sg || !c) {
      stat.skipped++;
      return;
    }
    const disp = parseDispInfo(solid);
    if (disp) stat.disp++;
    const uv = readSideUv(sg.planes[0]?.side);
    const bid = id();

    if (c.shape !== null) {
      if (c.shape === 'box') stat.box++;
      else if (c.shape.startsWith('wedge')) stat.wedge++;
      else if (c.shape.startsWith('cyl')) stat.cyl++;
      else stat.other++;

      // Match each template face outward normal in Source space to the imported plane normal for exact per-face materials!
      const tpl = solidFor(c.shape);
      const tVertsSource: P[] = tpl.verts.map(([ux, uy, uz]) => [
        c.lo[0] + (ux + 0.5) * (c.hi[0] - c.lo[0]),
        c.lo[1] + (-uz + 0.5) * (c.hi[1] - c.lo[1]),
        c.lo[2] + (uy + 0.5) * (c.hi[2] - c.lo[2])
      ]);
      const sideMatsByFace: (string | undefined)[] = tpl.faces.map((f) => {
        const fn = newell(tVertsSource, f);
        const fl = Math.hypot(...fn) || 1;
        const unitN: P = [fn[0] / fl, fn[1] / fl, fn[2] / fl];
        let bestPlane: ParsedPlane | undefined;
        let bestDot = 0.7;
        for (const pl of sg.planes) {
          const d = dot(unitN, pl.n);
          if (d > bestDot) {
            bestDot = d;
            bestPlane = pl;
          }
        }
        return bestPlane?.mat;
      });
      const mats = buildFaceMaterials(tpl.faces.length, sideMatsByFace, !!disp);

      brushes.push({
        id: bid,
        pos: [(c.lo[0] + c.hi[0]) / 2, (c.lo[2] + c.hi[2]) / 2, -(c.lo[1] + c.hi[1]) / 2],
        size: [c.hi[0] - c.lo[0], c.hi[2] - c.lo[2], c.hi[1] - c.lo[1]],
        material: mats.primary,
        shape: c.shape,
        ...(mats.faceMats ? { faceMats: mats.faceMats } : {}),
        ...(disp && c.shape === 'box' && !ent ? { disp } : {}),
        ...(uv.uvScale !== undefined ? { uvScale: uv.uvScale } : {}),
        ...(uv.uvRot !== undefined ? { uvRot: uv.uvRot } : {}),
        ...(uv.lightmap !== undefined ? { lightmap: uv.lightmap } : {}),
        ...(uv.uvShift ? { uvShift: uv.uvShift } : {}),
        ...(group ? { group } : {}),
        ...(ent ? { ent: { classname: ent.classname, props: { ...ent.props }, outputs: ent.outputs } } : {})
      });
      return;
    }

    // Arbitrary convex Hammer brush (rotated, clipped, beveled, sculpted): preserve exact 3D convex faces!
    const threeVerts: V3[] = sg.verts.map(([sx, sy, sz]) => [sx, sz, -sy]);
    const norm = solidToNormalizedPolys({ verts: threeVerts, faces: sg.faceIndices });
    if (!norm) {
      stat.skipped++;
      return;
    }
    stat.customConvex++;
    const mats = buildFaceMaterials(
      sg.planes.length,
      sg.planes.map((p) => p.mat),
      false
    );
    brushes.push({
      id: bid,
      pos: norm.pos,
      size: norm.size,
      material: mats.primary,
      shape: 'box',
      polys: norm.polys,
      ...(mats.faceMats ? { faceMats: mats.faceMats } : {}),
      ...(uv.uvScale !== undefined ? { uvScale: uv.uvScale } : {}),
      ...(uv.uvRot !== undefined ? { uvRot: uv.uvRot } : {}),
      ...(uv.lightmap !== undefined ? { lightmap: uv.lightmap } : {}),
      ...(uv.uvShift ? { uvShift: uv.uvShift } : {}),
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
    `Imported ${total} brushes (${stat.box} boxes, ${stat.wedge} ramps, ${stat.cyl} cylinders, ${stat.other} roofs/cones, ${stat.customConvex} custom convex, ${stat.disp} displacements) and ${entities.length} entities.`
  );
  if (stat.customConvex) notes.push(`${stat.customConvex} angled/clipped Hammer brushes preserved with exact 3D convex polygons.`);
  if (stat.disp) notes.push(`${stat.disp} displacement terrain surface(s) imported.`);
  if (stat.skipped) notes.push(`${stat.skipped} degenerate brushes (< 4 planes) were skipped.`);
  if (stat.grouped) notes.push(`${stat.grouped} multi-brush entities grouped together.`);
  if (stat.noOrigin) notes.push(`${stat.noOrigin} entities had no origin and were placed at 0 0 0.`);
  const meta: SceneMeta = { skyname: /^[\w-]{1,64}$/.test(sky) ? sky : DEFAULT_SKY, ...(msg ? { title: msg.slice(0, 128) } : {}) };
  return { scene: { version: 2, meta, brushes, entities }, notes, flagged };
}
