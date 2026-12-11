/* Run with: npm test  (tsx scripts/test.ts). Pure logic only: no Electron, no Three. */
import { exportVmf } from '../src/shared/vmfExporter';
import { solidFor, rotateShape } from '../src/shared/geometry';
import { hollowParts, stairsParts, rotateBox90 } from '../src/shared/ops';
import { normalizeScene } from '../src/shared/scene';
import { checkScene } from '../src/shared/check';
import { parsePointfile } from '../src/shared/pointfile';
import { Brush, Entity, SceneData, SHAPES, Shape, V3 } from '../src/shared/types';

let failed = 0;
let passed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) passed++;
  else {
    failed++;
    console.error('  FAIL:', msg);
  }
}
const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol;

// ---------- minimal VMF (KeyValues) parser ----------
interface Node { name: string; kv: [string, string][]; kids: Node[] }
function parseVmf(text: string): Node {
  const tok = text.match(/"[^"]*"|\{|\}|[^\s{}"]+/g) ?? [];
  let i = 0;
  const block = (name: string): Node => {
    const n: Node = { name, kv: [], kids: [] };
    while (i < tok.length && tok[i] !== '}') {
      const t = tok[i++];
      if (tok[i] === '{') {
        i++;
        n.kids.push(block(t));
      } else n.kv.push([t.replace(/"/g, ''), tok[i++].replace(/"/g, '')]);
    }
    i++; // closing brace
    return n;
  };
  return block('root');
}
const get = (n: Node, k: string): string | undefined => n.kv.find(([a]) => a === k)?.[1];

type P = [number, number, number];
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: P, b: P): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P, b: P): P => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: P): number => Math.hypot(...a);

/** Validates a solid like vbsp would: planes (Valve winding) must bound a closed convex volume. Returns volume. */
function solidVolume(solid: Node): number {
  const planes: { n: P; d: number }[] = [];
  for (const side of solid.kids.filter((k) => k.name === 'side')) {
    const m = [...(get(side, 'plane') ?? '').matchAll(/\(([^)]+)\)/g)].map((x) => x[1].trim().split(/\s+/).map(Number) as P);
    if (m.length !== 3 || m.flat().some((v) => !Number.isFinite(v))) throw new Error('bad plane ' + get(side, 'plane'));
    const nn = cross(sub(m[0], m[1]), sub(m[2], m[1]));
    const l = len(nn);
    if (l < 1e-6) throw new Error('degenerate plane ' + get(side, 'plane'));
    const n: P = [nn[0] / l, nn[1] / l, nn[2] / l];
    planes.push({ n, d: dot(n, m[0]) });
  }
  const eps = 1e-3;
  const verts: P[] = [];
  for (let a = 0; a < planes.length; a++)
    for (let b = a + 1; b < planes.length; b++)
      for (let c = b + 1; c < planes.length; c++) {
        const [pa, pb, pc] = [planes[a], planes[b], planes[c]];
        const bc = cross(pb.n, pc.n);
        const det = dot(pa.n, bc);
        if (Math.abs(det) < 1e-9) continue;
        const ca = cross(pc.n, pa.n);
        const ab = cross(pa.n, pb.n);
        const x: P = [0, 1, 2].map((k) => (pa.d * bc[k] + pb.d * ca[k] + pc.d * ab[k]) / det) as P;
        if (planes.every((p) => dot(p.n, x) <= p.d + eps) && !verts.some((v) => len(sub(v, x)) < 1e-3)) verts.push(x);
      }
  if (verts.length < 4) throw new Error('solid is empty/unbounded (wrong winding?) verts=' + verts.length);
  const cen: P = [0, 1, 2].map((k) => verts.reduce((s, v) => s + v[k], 0) / verts.length) as P;
  let vol = 0;
  for (const p of planes) {
    const on = verts.filter((v) => Math.abs(dot(p.n, v) - p.d) < eps);
    if (on.length < 3) throw new Error('plane without a face');
    const fc: P = [0, 1, 2].map((k) => on.reduce((s, v) => s + v[k], 0) / on.length) as P;
    const ref = Math.abs(p.n[0]) < 0.9 ? ([1, 0, 0] as P) : ([0, 1, 0] as P);
    const u = cross(p.n, ref);
    const uu: P = [u[0] / len(u), u[1] / len(u), u[2] / len(u)];
    const vv = cross(p.n, uu);
    const sorted = on
      .map((v) => ({ v, a: Math.atan2(dot(sub(v, fc), vv), dot(sub(v, fc), uu)) }))
      .sort((a, b) => a.a - b.a)
      .map((o) => o.v);
    let area = 0;
    for (let i = 0; i < sorted.length; i++) area += len(cross(sub(sorted[i], fc), sub(sorted[(i + 1) % sorted.length], fc))) / 2;
    vol += (area * (p.d - dot(p.n, cen))) / 3;
  }
  return vol;
}

function allSolids(root: Node): { solid: Node; owner: string }[] {
  const out: { solid: Node; owner: string }[] = [];
  for (const top of root.kids) {
    if (top.name !== 'world' && top.name !== 'entity') continue;
    for (const k of top.kids) if (k.name === 'solid') out.push({ solid: k, owner: get(top, 'classname') ?? '?' });
  }
  return out;
}

const scene = (brushes: Brush[], entities: Entity[] = []): SceneData => ({ version: 2, meta: { skyname: 'sky_day01_01' }, brushes, entities });
const brush = (id: string, pos: V3, size: V3, shape: Shape = 'box', extra: Partial<Brush> = {}): Brush => ({ id, pos, size, material: 'DEV/DEV_MEASUREGENERIC01', shape, ...extra });
const ent = (id: string, classname: string, pos: V3, extra: Partial<Entity> = {}): Entity => ({ id, classname, pos, size: [16, 16, 16], props: {}, outputs: '', ...extra });

// ---------- 1. every shape exports a valid, correctly wound, correct-volume solid ----------
console.log('shapes -> valid VMF solids');
for (const shape of SHAPES) {
  const size: V3 = [96, 64, 128];
  const root = parseVmf(exportVmf(scene([brush('a', [10, 40, -30], size, shape)]), { grid: 16 }));
  const solids = allSolids(root);
  ok(solids.length === 1, `${shape}: one solid`);
  try {
    const vol = solidVolume(solids[0].solid);
    const box = 96 * 64 * 128;
    let want = box;
    if (shape.startsWith('wedge')) want = box / 2;
    if (shape.startsWith('cyl')) {
      const n = Number(shape.slice(3));
      want = (n / 2) * (96 / 2) * (128 / 2) * Math.sin((2 * Math.PI) / n) * 64;
    }
    ok(near(vol, want, want * 0.002), `${shape}: volume ${vol.toFixed(1)} ~ ${want.toFixed(1)}`);
    ok(solids[0].solid.kids.length === solidFor(shape).faces.length, `${shape}: face count`);
  } catch (e) {
    ok(false, `${shape}: ${(e as Error).message}`);
  }
}

// ---------- 2. odd / half-integer / degenerate inputs still produce valid solids ----------
console.log('awkward sizes');
for (const [pos, size] of [[[0.5, 7, -3.5], [15, 3, 9]], [[0, 0, 0], [1, 1, 1]], [[1000, -500, 77], [2048, 16, 16]]] as [V3, V3][]) {
  const root = parseVmf(exportVmf(scene([brush('a', pos, size)]), { grid: 1 }));
  try {
    const v = solidVolume(allSolids(root)[0].solid);
    ok(v > 0, `volume positive for ${size}`);
  } catch (e) {
    ok(false, `odd size ${size}: ${(e as Error).message}`);
  }
}

// ---------- 3. coordinate conversion: Three(x,y,z) -> Source(x,-z,y) with outward normals ----------
console.log('coordinates');
{
  const root = parseVmf(exportVmf(scene([brush('a', [100, 50, -200], [32, 64, 16])]), { grid: 16 }));
  const planes = allSolids(root)[0].solid.kids.map((s) => get(s, 'plane')!).join(' ');
  const nums = [...planes.matchAll(/-?\d+(\.\d+)?/g)].map((m) => Number(m[0]));
  const xs = nums.filter((_, i) => i % 3 === 0);
  const ys = nums.filter((_, i) => i % 3 === 1);
  const zs = nums.filter((_, i) => i % 3 === 2);
  ok(Math.min(...xs) === 84 && Math.max(...xs) === 116, 'x range');
  ok(Math.min(...ys) === 192 && Math.max(...ys) === 208, 'source y = -three z');
  ok(Math.min(...zs) === 18 && Math.max(...zs) === 82, 'source z = three y');
}

// ---------- 4. entities, brush entities, connections ----------
console.log('entities');
{
  const s = scene(
    [
      brush('w', [0, 0, 0], [64, 64, 64]),
      brush('t', [200, 0, 0], [64, 64, 64], 'box', { ent: { classname: 'trigger_once', props: { spawnflags: '1' }, outputs: 'OnTrigger,door1,Open,,0,-1\n// comment\nbad line' } }),
      brush('d', [0, 0, 200], [64, 64, 64], 'cyl16', { ent: { classname: 'func_detail', props: {}, outputs: '' } })
    ],
    [ent('p', 'info_player_start', [0, 8, 0], { props: { angles: '0 90 0' } }), ent('l', 'light', [0, 100, 0], { props: { _light: '255 255 255 300' } })]
  );
  const text = exportVmf(s, { grid: 16 });
  const root = parseVmf(text);
  const world = root.kids.find((k) => k.name === 'world')!;
  ok(world.kids.filter((k) => k.name === 'solid').length === 1, 'only the plain brush is world geometry');
  const ents = root.kids.filter((k) => k.name === 'entity');
  ok(ents.length === 4, '4 entities');
  const trig = ents.find((e) => get(e, 'classname') === 'trigger_once')!;
  ok(/TOOLS\/TOOLSTRIGGER/.test(JSON.stringify(trig)), 'trigger uses tools/toolstrigger');
  const conn = trig.kids.find((k) => k.name === 'connections')!;
  ok(conn && conn.kv.length === 1 && conn.kv[0][0] === 'OnTrigger' && conn.kv[0][1] === 'door1,Open,,0,-1', 'connections parsed');
  const pl = ents.find((e) => get(e, 'classname') === 'info_player_start')!;
  ok(get(pl, 'origin') === '0 0 8' && get(pl, 'angles') === '0 90 0', 'player origin/angles');
  ok(ents.every((e) => e.kids.every((k) => k.name !== 'solid') || ['trigger_once', 'func_detail'].includes(get(e, 'classname')!)), 'solids only in brush entities');
  const ids = [...text.matchAll(/"id" "(\d+)"/g)].map((m) => m[1]);
  ok(new Set(ids).size === ids.length, 'all ids unique');
  ok(!/"[^"]*"[^"\n]*"[^"\n]*"[^"\n]*"[^"\n]*"/.test(exportVmf(scene([], [ent('x', 'light', [0, 0, 0], { props: { 'a"b': 'c"d\ne' } })]), { grid: 16 })), 'quotes escaped');
  ok(get(root.kids.find((k) => k.name === 'world')!, 'skyname') === 'sky_day01_01', 'skyname');
}

// ---------- 5. ops ----------
console.log('ops');
{
  const parts = hollowParts([0, 128, 0], [512, 256, 512], 16)!;
  const vol = parts.reduce((s, p) => s + p.size[0] * p.size[1] * p.size[2], 0);
  ok(near(vol, 512 * 256 * 512 - 480 * 224 * 480, 1), 'hollow volume = outer - inner');
  ok(hollowParts([0, 0, 0], [32, 32, 32], 16) === null, 'hollow too thin -> null');
  ok(hollowParts([0, 0, 0], [64, 64, 64], 0) === null, 'hollow thickness 0 -> null');
  const st = stairsParts([0, 32, 0], [128, 64, 64], 0, 16);
  ok(st.length === 4, 'stairs count');
  const tops = st.map((p) => p.pos[1] + p.size[1] / 2);
  ok(tops.every((t, i) => i === 0 || t > tops[i - 1]), 'stairs rise monotonically');
  ok(near(Math.max(...tops), 64, 0), 'top step reaches full height');
  const xs = st.map((p) => [p.pos[0] - p.size[0] / 2, p.pos[0] + p.size[0] / 2]).sort((a, b) => a[0] - b[0]);
  ok(xs.every((r, i) => i === 0 || r[0] === xs[i - 1][1]) && xs[0][0] === -64 && xs[xs.length - 1][1] === 64, 'steps tile the run with no gaps');
  const sd = stairsParts([0, 32, 0], [64, 64, 128], 3, 8);
  ok(sd.length === 8 && sd[0].pos[2] > sd[7].pos[2] && sd[7].pos[1] + sd[7].size[1] / 2 === 64, 'stairs rising toward -Z (first step at +Z)');
  const r = rotateBox90([100, 5, 0], [64, 10, 32], [0, 0], 1);
  ok(r.pos[0] === 0 && r.pos[2] === -100 && r.size[0] === 32 && r.size[2] === 64, 'rotate 90 about pivot');
  const back = rotateBox90(r.pos, r.size, [0, 0], 3);
  ok(back.pos[0] === 100 && back.pos[2] === 0 && back.size[0] === 64, 'rotate 3 more = identity');
  ok(rotateShape('wedge3', 1) === 'wedge0' && rotateShape('wedge0', -1) === 'wedge3' && rotateShape('box', 1) === 'box', 'rotateShape');
}

// ---------- 6. scene normalisation ----------
console.log('scene');
{
  const v1 = {
    version: 1,
    brushes: [{ id: 'b1', pos: [0, 0, 0], size: [64, 64, 64], material: 'DEV/DEV_MEASUREGENERIC01' }, { id: 'b1', pos: [1, 1, 1], size: [1, 1, 1], material: 'x' }, { id: 'bad', pos: [NaN, 0, 0], size: [1, 1, 1] }],
    entities: [
      { id: 'e1', classname: 'trigger_once', pos: [0, 0, 0], size: [32, 32, 32], props: { spawnflags: '1' } },
      { id: 'e2', classname: 'light', pos: [0, 100, 0], size: [16, 16, 16], props: { _light: '1 1 1 1' } },
      { id: 'e3', pos: [0, 0, 0] }
    ]
  };
  const n = normalizeScene(v1);
  ok(n.version === 2 && n.brushes.length === 2, 'v1: dup/invalid brushes dropped, trigger migrated');
  ok(n.brushes[0].shape === 'box' && n.brushes[1].ent?.classname === 'trigger_once', 'v1: shape default + trigger -> brush entity');
  ok(n.entities.length === 1 && n.entities[0].classname === 'light', 'v1: point entity kept');
  ok(n.meta.skyname === 'sky_day01_01', 'default sky');
  let threw = false;
  try { normalizeScene({ nope: 1 }); } catch { threw = true; }
  ok(threw, 'garbage rejected');
  ok(normalizeScene({ ...v1, meta: { skyname: 'a"b' } }).meta.skyname === 'sky_day01_01', 'bad skyname rejected');
}

// ---------- 7. map check (leaks) ----------
console.log('checks');
{
  const m = 'DEV/DEV_MEASUREWALL01A';
  const room = (skip = -1): Brush[] =>
    ([
      [[0, -8, 0], [544, 16, 544]], [[0, 264, 0], [544, 16, 544]], [[0, 128, -264], [544, 256, 16]],
      [[0, 128, 264], [544, 256, 16]], [[-264, 128, 0], [16, 256, 512]], [[264, 128, 0], [16, 256, 512]]
    ] as [V3, V3][]).map(([p, s], i) => brush('r' + i, p, s, 'box', { material: m })).filter((_, i) => i !== skip);
  const es = [ent('p', 'info_player_start', [0, 8, 0]), ent('l', 'light', [0, 192, 0])];
  const sealed = checkScene(scene(room(), es));
  ok(!sealed.some((i) => i.level === 'error'), 'sealed room: no errors');
  const holey = checkScene(scene(room(3), es));
  ok(holey.some((i) => i.level === 'error' && /Leak/.test(i.text)), 'missing wall -> leak');
  const detailRoom = room().map((b, i) => (i === 2 ? { ...b, ent: { classname: 'func_detail', props: {}, outputs: '' } } : b));
  ok(checkScene(scene(detailRoom, es)).some((i) => /Leak/.test(i.text)), 'func_detail wall does not seal');
  const clipRoom = room().map((b, i) => (i === 2 ? { ...b, material: 'TOOLS/TOOLSPLAYERCLIP' } : b));
  ok(checkScene(scene(clipRoom, es)).some((i) => /Leak/.test(i.text)), 'playerclip wall does not seal');
  const buried = checkScene(scene(room(), [...es, ent('b', 'light', [0, 128, -264])]));
  ok(buried.some((i) => /inside solid/.test(i.text)), 'entity inside wall');
  const far = checkScene(scene(room(), [...es, ent('f', 'light', [5000, 0, 0])]));
  ok(far.some((i) => /outside the map/.test(i.text)), 'entity far outside');
  const none = checkScene(scene([], []));
  ok(none.some((i) => /no brushes/.test(i.text)), 'empty map flagged');
  const dup = checkScene(scene([brush('a', [0, 0, 0], [64, 64, 64]), brush('b', [0, 0, 0], [64, 64, 64])], es));
  ok(dup.some((i) => /identical/.test(i.text)), 'duplicate brushes flagged');
  const noSpawn = checkScene(scene(room(), [ent('l', 'light', [0, 192, 0])]));
  ok(noSpawn.some((i) => /spawn/.test(i.text)), 'no spawn flagged');
}

// ---------- 8. pointfile ----------
console.log('pointfile');
{
  const p = parsePointfile('0 0 8\r\n10.5 -3 8\n\ngarbage\n1 2\n');
  ok(p.length === 2 && p[1][0] === 10.5 && p[1][1] === -3, 'pointfile parsed');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
