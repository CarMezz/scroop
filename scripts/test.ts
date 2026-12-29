/* Run with: npm test  (tsx scripts/test.ts). Pure logic + Yjs Co-op protocol: no Electron, no Three. */
import * as Y from 'yjs';
import { win32 } from 'node:path';
import { checkScene, formatConnections, parseConnections } from '../src/shared/check';
import { parseFgd } from '../src/shared/fgdParser';
import { Env, findGames, makeCustomVmt, makeGameInfo, parseSteamAppId, resolveGameFolder } from '../src/shared/gamePaths';
import {
  clipWorldSolid,
  flipShape,
  makeDisplacement,
  rotateShape,
  sampleDisplacement,
  solidFor,
  solidToNormalizedPolys,
  worldSolidForBrush
} from '../src/shared/geometry';
import { archParts, hollowParts, rotateBox90, splitBox, stairsParts, subtractBox, toRange } from '../src/shared/ops';
import { parsePointfile } from '../src/shared/pointfile';
import { buildStarterScene, PREFABS, StarterMapKind } from '../src/shared/prefabs';
import { normalizeScene } from '../src/shared/scene';
import { Brush, Entity, SceneData, SHAPES, Shape, V3 } from '../src/shared/types';
import { exportVmf } from '../src/shared/vmfExporter';
import { importVmf } from '../src/shared/vmfImporter';
import { Collab, encodeFrame } from '../src/renderer/collab';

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
const brush = (id: string, pos: V3, size: V3, shape: Shape = 'box', extra: Partial<Brush> = {}): Brush => ({
  id,
  pos,
  size,
  material: 'DEV/DEV_MEASUREGENERIC01',
  shape,
  ...extra
});
const ent = (id: string, classname: string, pos: V3, extra: Partial<Entity> = {}): Entity => ({
  id,
  classname,
  pos,
  size: [16, 16, 16],
  props: {},
  outputs: '',
  ...extra
});

// ---------- 1. every shape (all 23 shapes!) exports a valid, correctly wound, correct-volume solid ----------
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
    if (shape.startsWith('wedge') || shape.startsWith('prism') || shape.startsWith('gable')) want = box / 2;
    else if (shape === 'pyramid') want = box / 3;
    else if (shape.startsWith('cone')) {
      const n = Number(shape.slice(4));
      want = ((n / 2) * (96 / 2) * (128 / 2) * Math.sin((2 * Math.PI) / n) * 64) / 3;
    } else if (shape.startsWith('cyl')) {
      const n = Number(shape.slice(3));
      want = (n / 2) * (96 / 2) * (128 / 2) * Math.sin((2 * Math.PI) / n) * 64;
    }
    ok(near(vol, want, want * 0.003), `${shape}: volume ${vol.toFixed(1)} ~ ${want.toFixed(1)}`);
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

// ---------- 3. coordinate conversion ----------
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

// ---------- 4. entities, grouped multi-solid brush entities, UV properties, connections ----------
console.log('entities & multi-solid brush grouping');
{
  const s = scene(
    [
      brush('w', [0, 0, 0], [64, 64, 64], 'box', { uvScale: 0.5, uvRot: 90, lightmap: 8 }),
      brush('t', [200, 0, 0], [64, 64, 64], 'box', { ent: { classname: 'trigger_once', props: { spawnflags: '1' }, outputs: 'OnTrigger,door1,Open,,0,-1\n// comment\nbad line' } }),
      brush('d1', [0, 0, 200], [32, 112, 8], 'box', { group: 'gdoor', ent: { classname: 'func_door', props: { targetname: 'door1' }, outputs: '' } }),
      brush('d2', [40, 0, 200], [32, 112, 8], 'box', { group: 'gdoor', ent: { classname: 'func_door', props: { targetname: 'door1' }, outputs: '' } })
    ],
    [ent('p', 'info_player_start', [0, 8, 0], { props: { angles: '0 90 0' } }), ent('l', 'light', [0, 100, 0], { props: { _light: '255 255 255 300' } })]
  );
  s.meta.title = 'Chapter 1: Awakening';
  const text = exportVmf(s, { grid: 16 });
  const root = parseVmf(text);
  const world = root.kids.find((k) => k.name === 'world')!;
  ok(world.kids.filter((k) => k.name === 'solid').length === 1, 'only plain brush is world geometry');
  ok(get(world, 'message') === 'Chapter 1: Awakening', 'worldspawn chapter title exported');
  const ents = root.kids.filter((k) => k.name === 'entity');
  ok(ents.length === 4, 'grouped 2-brush func_door merges into 1 entity -> 4 entities total');
  const doorEnt = ents.find((e) => get(e, 'classname') === 'func_door')!;
  ok(doorEnt.kids.filter((k) => k.name === 'solid').length === 2, 'grouped func_door contains 2 solids in 1 entity');
  const trig = ents.find((e) => get(e, 'classname') === 'trigger_once')!;
  ok(/TOOLS\/TOOLSTRIGGER/.test(JSON.stringify(trig)), 'trigger uses tools/toolstrigger');
  const conn = trig.kids.find((k) => k.name === 'connections')!;
  ok(conn && conn.kv.length === 1 && conn.kv[0][0] === 'OnTrigger' && conn.kv[0][1] === 'door1,Open,,0,-1', 'connections parsed');
  const ids = [...text.matchAll(/"id" "(\d+)"/g)].map((m) => m[1]);
  ok(new Set(ids).size === ids.length, 'all ids unique');
}

// ---------- 5. ops, CSG doorway subtract, split, archway, flipShape ----------
console.log('ops & CSG cutter');
{
  const parts = hollowParts([0, 128, 0], [512, 256, 512], 16)!;
  const vol = parts.reduce((s, p) => s + p.size[0] * p.size[1] * p.size[2], 0);
  ok(near(vol, 512 * 256 * 512 - 480 * 224 * 480, 1), 'hollow volume = outer - inner');
  ok(hollowParts([0, 128, 0], [512, 256, 512], 16, 'corridor_x')!.length === 4, 'corridor_x has 4 walls (open ends)');
  ok(hollowParts([0, 128, 0], [512, 256, 512], 16, 'open_top')!.length === 5, 'open_top courtyard has 5 slabs');

  // CSG doorway subtract: 512x256x16 wall cut by a 64x112x64 doorway at floor level
  const wall = { pos: [0, 128, 0] as V3, size: [512, 256, 16] as V3 };
  const doorCut = { pos: [0, 56, 0] as V3, size: [64, 112, 64] as V3 };
  const carved = subtractBox(wall, doorCut);
  ok(carved.length === 3, `doorway cut through wall yields 3 clean boxes (got ${carved.length})`);
  const carvedVol = carved.reduce((s, p) => s + p.size[0] * p.size[1] * p.size[2], 0);
  const expectedVol = 512 * 256 * 16 - 64 * 112 * 16;
  ok(carvedVol === expectedVol, 'CSG subtract conserves exact volume with zero micro-gaps');
  // Pairwise non-overlapping check
  let overlaps = false;
  for (let i = 0; i < carved.length; i++)
    for (let j = i + 1; j < carved.length; j++) {
      const a = toRange(carved[i]);
      const b = toRange(carved[j]);
      if ([0, 1, 2].every((k) => Math.min(a.hi[k], b.hi[k]) - Math.max(a.lo[k], b.lo[k]) > 0.01)) overlaps = true;
    }
  ok(!overlaps, 'CSG pieces have zero pairwise overlap');

  const sp = splitBox(wall, 0, 16)!;
  ok(sp.length === 2 && sp[0].size[0] + sp[1].size[0] === 512, 'splitBox splits cleanly in half');

  const arch = archParts([0, 96, 0], [256, 192, 32], 32, 32)!;
  ok(arch.length === 5 && arch.filter((p) => p.shape.startsWith('wedge_top')).length === 2, 'archParts creates pillars + lintel + 2 wedge_top haunches');

  const st = stairsParts([0, 32, 0], [128, 64, 64], 0, 16);
  ok(st.length === 4, 'stairs count');
  const r = rotateBox90([100, 5, 0], [64, 10, 32], [0, 0], 1);
  ok(r.pos[0] === 0 && r.pos[2] === -100 && r.size[0] === 32 && r.size[2] === 64, 'rotate 90 about pivot');
  ok(rotateShape('wedge3', 1) === 'wedge0' && rotateShape('wedge_top0', 1) === 'wedge_top1' && rotateShape('gable0', 1) === 'gable1', 'rotateShape across new shapes');
  ok(flipShape('wedge0', 0) === 'wedge2' && flipShape('wedge0', 1) === 'wedge_top0' && flipShape('prism0', 0) === 'prism1', 'flipShape exact reflection');
}

// ---------- 6. scene normalisation ----------
console.log('scene');
{
  const v1 = {
    version: 1,
    brushes: [
      { id: 'b1', pos: [0, 0, 0], size: [64, 64, 64], material: 'DEV/DEV_MEASUREGENERIC01', group: 'grp1', uvScale: 0.5, locked: true },
      { id: 'b1', pos: [1, 1, 1], size: [1, 1, 1], material: 'x' },
      { id: 'bad', pos: [NaN, 0, 0], size: [1, 1, 1] }
    ],
    entities: [
      { id: 'e1', classname: 'trigger_once', pos: [0, 0, 0], size: [32, 32, 32], props: { spawnflags: '1' } },
      { id: 'e2', classname: 'light', pos: [0, 100, 0], size: [16, 16, 16], props: { _light: '1 1 1 1' } }
    ],
    meta: { skyname: 'sky_day01_01', title: 'Test Chapter' }
  };
  const n = normalizeScene(v1);
  ok(n.version === 2 && n.brushes.length === 2, 'v1: dup/invalid brushes dropped, trigger migrated');
  ok(n.brushes[0].group === 'grp1' && n.brushes[0].uvScale === 0.5 && n.brushes[0].locked === true, 'extended brush metadata preserved');
  ok(n.meta.title === 'Test Chapter', 'chapter title normalized');
}

// ---------- 7. map check (leaks & broken I/O validation) ----------
console.log('checks & I/O validation');
{
  const m = 'DEV/DEV_MEASUREWALL01A';
  const room = (skip = -1): Brush[] =>
    ([
      [[0, -8, 0], [544, 16, 544]], [[0, 264, 0], [544, 16, 544]], [[0, 128, -264], [544, 256, 16]],
      [[0, 128, 264], [544, 256, 16]], [[-264, 128, 0], [16, 256, 512]], [[264, 128, 0], [16, 256, 512]]
    ] as [V3, V3][])
      .map(([p, s], i) => brush('r' + i, p, s, 'box', { material: m }))
      .filter((_, i) => i !== skip);
  const es = [ent('p', 'info_player_start', [0, 8, 0]), ent('l', 'light', [0, 192, 0])];
  ok(!checkScene(scene(room(), es)).some((i) => i.level === 'error'), 'sealed room: no errors');
  ok(checkScene(scene(room(3), es)).some((i) => i.level === 'error' && /Leak/.test(i.text)), 'missing wall -> leak');

  // Broken I/O check
  const brokenIoScene = scene(room(), [
    ...es,
    ent('rel', 'logic_relay', [0, 32, 0], { outputs: 'OnTrigger,nonexistent_door,Open,,0,-1' })
  ]);
  ok(checkScene(brokenIoScene).some((i) => /nonexistent_door/.test(i.text)), 'broken I/O targetname detected');

  const parsedIo = parseConnections('OnPressed,door1,Open,,0.5,1\n// comment');
  ok(parsedIo.rows.length === 1 && formatConnections(parsedIo.rows) === 'OnPressed,door1,Open,,0.5,1', 'parseConnections <-> formatConnections round trip');
}

// ---------- 8. All Starter Map Templates & All 12 Prefabs compile to leak-free valid VMF solids ----------
console.log('starter templates & prefabs');
{
  const starters: StarterMapKind[] = ['room', 'intro_level', 'outdoor', 'arena', 'horror_level', 'puzzle_level'];
  for (const kind of starters) {
    const sc = buildStarterScene(kind, 'Test Game');
    const issues = checkScene(sc);
    const errs = issues.filter((i) => i.level === 'error');
    const warns = issues.filter((i) => i.level === 'warn');
    ok(errs.length === 0, `starter "${kind}": 0 leak/map errors (got ${errs.map((e) => e.text).join('; ')})`);
    ok(warns.length === 0, `starter "${kind}": 0 warnings including valid I/O (got ${warns.map((w) => w.text).join('; ')})`);
    const root = parseVmf(exportVmf(sc, { grid: 16 }));
    const solids = allSolids(root);
    ok(solids.length === sc.brushes.length && solids.every((s) => solidVolume(s.solid) > 0), `starter "${kind}": all ${solids.length} solids valid for vbsp`);
  }

  for (const pf of PREFABS) {
    const built = pf.build();
    const sc = scene(built.brushes, built.entities);
    const root = parseVmf(exportVmf(sc, { grid: 16 }));
    const solids = allSolids(root);
    ok(solids.length === built.brushes.length && solids.every((s) => solidVolume(s.solid) > 0), `prefab "${pf.id}": valid VMF solids & I/O`);
  }
}

// ---------- 9. pointfile & game studio paths / bootable gameinfo / custom VMT ----------
console.log('game paths & Game Studio generators');
{
  const p = parsePointfile('0 0 8\r\n10.5 -3 8\n\ngarbage\n1 2\n');
  ok(p.length === 2 && p[1][0] === 10.5 && p[1][1] === -3, 'pointfile parsed');

  const mk = (files: string[]): Env => {
    const all = new Set<string>();
    for (const f of files) {
      let cur = f;
      for (;;) {
        all.add(cur.toLowerCase());
        const up = win32.dirname(cur);
        if (up === cur) break;
        cur = up;
      }
    }
    return {
      ext: '.exe',
      path: win32,
      fs: {
        exists: (x) => all.has(x.toLowerCase()),
        listDirs: (x) => {
          const pre = x.toLowerCase().replace(/\\+$/, '') + '\\';
          const out = new Set<string>();
          for (const item of all) if (item.startsWith(pre)) out.add(item.slice(pre.length).split('\\')[0]);
          return [...out].filter((n) => all.has(pre + n));
        }
      }
    };
  };
  const L = 'D:\\Steam';
  const sdk = L + '\\steamapps\\common\\Source SDK Base 2013 Singleplayer';
  const hl2 = L + '\\steamapps\\common\\Half-Life 2';
  const portal = L + '\\steamapps\\common\\Portal';
  const env = mk([
    sdk + '\\bin\\vbsp.exe', sdk + '\\hl2\\gameinfo.txt', sdk + '\\hl2.exe',
    hl2 + '\\bin\\vbsp.exe', hl2 + '\\hl2\\gameinfo.txt', hl2 + '\\episodic\\gameinfo.txt', hl2 + '\\hl2.exe',
    portal + '\\bin\\vbsp.exe', portal + '\\portal\\gameinfo.txt', portal + '\\hl2.exe',
    L + '\\steamapps\\sourcemods\\mygame\\gameinfo.txt'
  ]);
  const games = findGames([L], env);
  ok(games.length === 4 && games[0].label === 'Source SDK Base 2013 SP', 'finds SDK, HL2, Portal and sourcemod');
  const r = resolveGameFolder(hl2, env, games);
  ok(r.game?.gameDir === hl2 + '\\hl2' && r.game.binDir === hl2 + '\\bin', 'resolves Steam game root');

  // Legacy 2-arg makeGameInfo still works
  const legacy = makeGameInfo('"GameInfo"\n{\n\tgame\t"Half-Life 2"\n\ttitle\t"HL2"\n}\n', 'My "Cool" Game!');
  ok(/game\s+"My Cool Game"/.test(legacy), 'legacy makeGameInfo preserved');

  // New standalone bootable Game Studio makeGameInfo (fallback when base gameinfo is absent)
  const standalone = makeGameInfo('', 'Project Boreal', { author: 'Arctic Team', template: 'story', appId: 243730, baseGameFolder: 'hl2' });
  ok(
    /SteamAppId\s+243730/.test(standalone) &&
      /gamebin\s+\|gameinfo_path\|bin/.test(standalone) &&
      /gamebin\s+\|all_source_engine_paths\|hl2\/bin/.test(standalone) &&
      /hl2_pak\.vpk/.test(standalone),
    'standalone gameinfo mounts local mod bin, base gamebin, and base VPKs'
  );

  // Real HL2 20th-Anniversary / x64 gameinfo.txt adaptation (fixes "Engine Error: Could not load library")
  const realHl2Gi = `"GameInfo"
{
\tgame\t"HALF-LIFE 2"
\ttitle\t"HALF-LIFE'"
\ttype\tsingleplayer_only
\tFileSystem
\t{
\t\tSteamAppId\t\t\t\t220
\t\tSearchPaths
\t\t{
\t\t\tgame+mod\t\t\thl2/custom/*
\t\t\tgamelv\t\t\t\thl2/hl2_lv.vpk
\t\t\tgame+mod\t\t\tep2/ep2_pak.vpk
\t\t\tgame+mod\t\t\tepisodic/ep1_pak.vpk
\t\t\tgame+mod\t\t\thl2/hl2_pak.vpk
\t\t\tgame\t\t\t\t|all_source_engine_paths|hl2/hl2_textures.vpk
\t\t\tplatform\t\t\t|all_source_engine_paths|platform/platform_misc.vpk
\t\t\tmod+mod_write+default_write_path\t|gameinfo_path|.
\t\t\tgame+game_write\t\thl2
\t\t\tgamebin\t\t\t\tepisodic/bin
\t\t\tgame\t\t\t\t|all_source_engine_paths|episodic
\t\t\tgame\t\t\t\t|all_source_engine_paths|hl2
\t\t}
\t}
}\n`;
  ok(parseSteamAppId(realHl2Gi) === 220, 'parseSteamAppId reads donor SteamAppId 220');
  const adaptedGi = makeGameInfo(realHl2Gi, 'Sector Seven', { baseGameFolder: 'hl2' });
  ok(
    /SteamAppId\s+220/.test(adaptedGi) &&
      /gamebin\s+\|gameinfo_path\|bin/.test(adaptedGi) &&
      /ep2\/ep2_pak\.vpk/.test(adaptedGi) &&
      /episodic\/bin/.test(adaptedGi) &&
      /\|all_source_engine_paths\|hl2/.test(adaptedGi),
    'makeGameInfo adapts real HL2 20th-Anniversary gameinfo.txt preserving SteamAppId 220 & episodic mounts'
  );

  const vmtNeon = makeCustomVmt({ name: 'neon_blue', color: '#00aaff', pattern: 'neon', surfaceprop: 'glass' });
  const vmtBrick = makeCustomVmt({ name: 'red_brick', color: '#aa3322', pattern: 'brick', surfaceprop: 'brick' });
  ok(/UnlitGeneric/.test(vmtNeon) && /LightmappedGeneric/.test(vmtBrick) && /"\$surfaceprop" "brick"/.test(vmtBrick), 'custom VMT shaders generated');
}

// ---------- 10. VMF import (all 23 shapes round-trip + multi-solid entity grouping!) ----------
console.log('vmf import & round-trip');
{
  const src = scene(
    [
      ...SHAPES.map((sh, i) => brush('s' + i, [i * 128, 32, -300], [64, 48, 80], sh)),
      brush('uvb', [0, 32, 200], [64, 64, 64], 'box', { material: 'DEV/GRAYGRID', uvScale: 0.5, lightmap: 8 }),
      brush('d1', [0, 32, 400], [32, 96, 8], 'box', { group: 'gd', ent: { classname: 'func_door', props: { targetname: 'd_main' }, outputs: 'OnOpen,rel1,Trigger,,0,-1' } }),
      brush('d2', [40, 32, 400], [32, 96, 8], 'box', { group: 'gd', ent: { classname: 'func_door', props: { targetname: 'd_main' }, outputs: 'OnOpen,rel1,Trigger,,0,-1' } })
    ],
    [ent('p', 'info_player_start', [64, 8, -128], { props: { angles: '0 90 0' } }), ent('l', 'light', [0, 100, 0], { props: { _light: '255 255 255 300' } })]
  );
  src.meta.skyname = 'sky_day02_05';
  src.meta.title = 'Roundtrip Level';

  const vmfText = exportVmf(src, { grid: 16 });
  const back = importVmf(vmfText);
  ok(back.scene.brushes.length === src.brushes.length && back.scene.entities.length === 2, 'round trip: exact counts across all 23 shapes');
  ok(back.flagged.length === 0, 'round trip: 0 brushes approximated across all 23 shapes');
  ok(back.scene.meta.skyname === 'sky_day02_05' && back.scene.meta.title === 'Roundtrip Level', 'round trip: skyname + chapter title');
  const uvb = back.scene.brushes.find((b) => b.material === 'DEV/GRAYGRID')!;
  ok(uvb?.uvScale === 0.5 && uvb?.lightmap === 8, 'round trip: UV scale & lightmap scale preserved');
  const doors = back.scene.brushes.filter((b) => b.ent?.classname === 'func_door');
  ok(doors.length === 2 && !!doors[0].group && doors[0].group === doors[1].group, 'round trip: multi-solid func_door stays grouped');
  // Re-exporting the imported multi-solid door still produces 1 func_door entity in VMF!
  const reExport = parseVmf(exportVmf(back.scene, { grid: 16 }));
  ok(reExport.kids.filter((k) => k.name === 'entity' && get(k, 'classname') === 'func_door').length === 1, 're-export keeps multi-solid entity unified');

  // Hammer-style freeform rotated brush is still safely approximated and flagged
  type P3 = [number, number, number];
  const solidText = (faces: P3[][], mat: string): string => {
    const all = faces.flat();
    const c = [0, 1, 2].map((k) => all.reduce((s, v) => s + v[k], 0) / all.length) as P3;
    let t = '\tsolid\n\t{\n\t\t"id" "1"\n';
    for (const f of faces) {
      let [a, b, d] = [f[0], f[1], f[2]];
      const n = cross(sub(b, a), sub(d, a));
      const fc = [0, 1, 2].map((k) => f.reduce((s, v) => s + v[k], 0) / f.length) as P3;
      if (dot(n, sub(fc, c)) < 0) [b, d] = [d, b];
      t += `\t\tside\n\t\t{\n\t\t\t"id" "2"\n\t\t\t"plane" "(${d.join(' ')}) (${b.join(' ')}) (${a.join(' ')})"\n\t\t\t"material" "${mat}"\n\t\t}\n`;
    }
    return t + '\t}\n';
  };
  const pyramid = solidText(
    [[[0, 0, 0], [0, 64, 0], [64, 64, 0], [64, 0, 0]], [[0, 0, 0], [64, 0, 0], [32, 32, 64]], [[64, 0, 0], [64, 64, 0], [32, 32, 64]], [[64, 64, 0], [0, 64, 0], [32, 32, 64]], [[0, 64, 0], [0, 0, 0], [32, 32, 64]]],
    'brick/brickwall001'
  );
  const rot = ([x, y, z]: P3): P3 => [Math.round((x - y * 0.5) * 1000) / 1000, Math.round((y + x * 0.5) * 1000) / 1000, z];
  const rotated = solidText(
    [
      [[0, 0, 0], [0, 45, 0], [45, 45, 0], [45, 0, 0]],
      [[0, 0, 40], [45, 0, 40], [45, 45, 40], [0, 45, 40]],
      [[0, 0, 0], [45, 0, 0], [45, 0, 40], [0, 0, 40]],
      [[0, 45, 0], [0, 45, 40], [45, 45, 40], [45, 45, 0]],
      [[0, 0, 0], [0, 0, 40], [0, 45, 40], [0, 45, 0]],
      [[45, 0, 0], [45, 45, 0], [45, 45, 40], [45, 0, 40]]
    ].map((f) => f.map((p) => rot(p as P3))),
    'dev/dev_measuregeneric01'
  );
  const hammerVmf = `versioninfo\n{\n}\nworld\n{\n\t"id" "1"\n\t"classname" "worldspawn"\n${pyramid}${rotated}}\n`;
  const hr = importVmf(hammerVmf);
  ok(hr.scene.brushes[0].shape === 'pyramid', 'hammer pyramid imported natively as exact pyramid shape!');
  ok(
    hr.flagged.length === 0 && hr.scene.brushes[1].polys?.length === 6,
    'hammer arbitrary rotated convex brush imported losslessly as exact 6-face polyhedron (0 approximation)'
  );
  const reHammerRoot = parseVmf(exportVmf(hr.scene, { grid: 16 }));
  const reRotVol = solidVolume(allSolids(reHammerRoot)[1].solid);
  ok(near(reRotVol, 45 * 45 * 40 * 1.25, 1), `lossless rotated Hammer brush re-exports exact volume (${reRotVol.toFixed(1)} ~ 101250)`);
}

// ---------- 10b. v0.4.0 Hammer Parity: 3D Rotate, Clipping Plane, Per-Face Mats, Displacements, Cordon & FGD ----------
console.log('3D rotation, plane clipping, displacements, faceMats, cordon & FGD parser');
{
  // 1) Arbitrary 3D rotated brush exports exact volume VMF solid
  const rotBrush = brush('rb', [40, 80, -20], [96, 64, 128], 'box', { rot: [22.5, 37, -15] });
  const rotRoot = parseVmf(exportVmf(scene([rotBrush]), { grid: 16 }));
  const rotVol = solidVolume(allSolids(rotRoot)[0].solid);
  ok(near(rotVol, 96 * 64 * 128, 2), `3D rotated brush preserves exact volume (${rotVol.toFixed(1)} ~ ${96 * 64 * 128})`);

  // 2) Hammer Clipping Tool (`clipWorldSolid`): diagonal plane slices 64^3 cube into 2 valid convex solids summing to 64^3
  const cube = brush('cb', [0, 32, 0], [64, 64, 64]);
  const ws = worldSolidForBrush(cube);
  const nrm: V3 = [1, 0.5, 0.25];
  const dist = 32 * 0.5 + 4; // cuts off-center through the cube
  const halfA = clipWorldSolid(ws, nrm, dist)!;
  const halfB = clipWorldSolid(ws, [-nrm[0], -nrm[1], -nrm[2]], -dist)!;
  ok(!!halfA && !!halfB, 'clipWorldSolid slices cube into two non-empty convex halves');
  const normA = solidToNormalizedPolys(halfA)!;
  const normB = solidToNormalizedPolys(halfB)!;
  const clippedRoot = parseVmf(
    exportVmf(
      scene([
        brush('ca', normA.pos, normA.size, 'box', { polys: normA.polys }),
        brush('cb2', normB.pos, normB.size, 'box', { polys: normB.polys })
      ]),
      { grid: 1 }
    )
  );
  const clippedSolids = allSolids(clippedRoot);
  const volSum = solidVolume(clippedSolids[0].solid) + solidVolume(clippedSolids[1].solid);
  ok(near(volSum, 64 * 64 * 64, 2), `clipped halves are valid vbsp solids summing to 64^3 (${volSum.toFixed(1)})`);

  // 3) Per-face materials, UV shift, and Source dispinfo terrain round-trip
  const disp = makeDisplacement(3, 'hills', 40);
  ok(disp.heights.length === 81 && sampleDisplacement(disp, 0.5, 0.5) > 10, 'power-3 displacement generates 9x9=81 heights & samples');
  const terrainBrush = brush('ter', [0, -16, 0], [256, 32, 256], 'box', {
    material: 'NATURE/GRASSFLOOR002A',
    disp,
    uvShift: [24, -12]
  });
  const paintedBox = brush('pbox', [300, 32, 0], [64, 64, 64], 'box', {
    material: 'TOOLS/TOOLSNODRAW',
    faceMats: { 0: 'TOOLS/TOOLSNODRAW', 1: 'BRICK/BRICKWALL003A', 2: 'TOOLS/TOOLSNODRAW', 3: 'WOOD/WOODFLOOR001A', 4: 'TOOLS/TOOLSNODRAW', 5: 'TOOLS/TOOLSNODRAW' }
  });
  const advVmf = exportVmf(scene([terrainBrush, paintedBox]), { grid: 16 });
  ok(/dispinfo/.test(advVmf) && /"power" "3"/.test(advVmf), 'dispinfo power 3 block written to VMF');
  const advBack = importVmf(advVmf);
  const terBack = advBack.scene.brushes[0];
  const pboxBack = advBack.scene.brushes[1];
  ok(terBack.disp?.power === 3 && terBack.disp.heights.length === 81, 'dispinfo terrain round-trips through importVmf');
  ok(
    near(terBack.disp!.heights[40], disp.heights[40], 0.2),
    `dispinfo center height preserved (${terBack.disp!.heights[40]} ~ ${disp.heights[40]})`
  );
  ok(terBack.uvShift?.[0] === 24 && terBack.uvShift?.[1] === -12, 'UV shift [24, -12] round-trips');
  // The most common visible material becomes the brush's primary `material`; the others stay in `faceMats`.
  const pboxMats = new Set([pboxBack.material, ...Object.values(pboxBack.faceMats ?? {})]);
  ok(
    pboxMats.has('BRICK/BRICKWALL003A') && pboxMats.has('WOOD/WOODFLOOR001A') && pboxMats.has('TOOLS/TOOLSNODRAW'),
    'per-face materials round-trip through VMF'
  );

  // 4) Cordon compile sealing
  const cordSc = scene([
    brush('inside', [0, 32, 0], [64, 64, 64]),
    brush('outside', [2000, 32, 0], [64, 64, 64])
  ]);
  cordSc.meta.cordon = { lo: [-256, -64, -256], hi: [256, 256, 256], active: true };
  const cordRoot = parseVmf(exportVmf(cordSc, { grid: 16, sealCordon: true }));
  const cordSolids = allSolids(cordRoot);
  ok(cordSolids.length === 1 + 6, 'sealCordon excludes outside brush and adds 6 sealing skybox walls');

  // 5) Valve .FGD parser with @BaseClass inheritance, flags, studio model, inputs/outputs
  const fgdSample = `
    // Valve FGD test
    @BaseClass = Targetname [
      targetname(target_source) : "Name"
      input Kill(void) : "Removes entity"
    ]
    @PointClass base(Targetname) studio("models/combine_turret/floor_turret.mdl") = npc_custom_sentry : "Custom mod sentry" [
      ammo(integer) : "Ammo" : 150
      spawnflags(flags) = [
        32 : "Autostart" : 1
        64 : "Start Inactive" : 0
      ]
      input Toggle(void) : "Toggle sentry"
      output OnEmpty(void) : "Fired when out of ammo"
    ]
    @SolidClass base(Targetname) = func_forcefield : "Energy barrier" [
      team(integer) : "Team" : 2
      input Disable(void) : "Turn off"
    ]
  `;
  const fgdDefs = parseFgd(fgdSample);
  ok(
    Boolean(
      fgdDefs.npc_custom_sentry &&
        !fgdDefs.npc_custom_sentry.brush &&
        fgdDefs.npc_custom_sentry.props.ammo === '150' &&
        fgdDefs.npc_custom_sentry.props.model === 'models/combine_turret/floor_turret.mdl' &&
        fgdDefs.npc_custom_sentry.inputs?.includes('Kill') &&
        fgdDefs.npc_custom_sentry.outputs?.includes('OnEmpty') &&
        fgdDefs.npc_custom_sentry.flags?.length === 2
    ),
    'parseFgd resolves @BaseClass inheritance, studio() model, keyvalues, flags, inputs & outputs'
  );
  ok(!!fgdDefs.func_forcefield && fgdDefs.func_forcefield.brush === true, 'parseFgd parses @SolidClass brush entity');
}

// ---------- 11. CO-OP RECONNECT REGRESSION TEST (Map must NEVER be deleted on reconnect!) ----------
console.log('co-op reconnect safety (no map wipe!)');
{
  // Simulate authoritative Server Y.Doc + Host Y.Doc + Guest Collab connecting, editing, disconnecting, and reconnecting 3 times!
  const serverDoc = new Y.Doc();
  const hostBrushes = serverDoc.getMap<Brush>('brushes');
  for (let i = 0; i < 6; i++) {
    hostBrushes.set('room_' + i, brush('room_' + i, [i * 64, 0, 0], [64, 64, 64]));
  }

  // Guest starts with local starter brushes on its initial doc
  let guestDoc = new Y.Doc();
  guestDoc.getMap<Brush>('brushes').set('local_starter', brush('local_starter', [0, 0, 0], [64, 64, 64]));

  const guestCollab = new Collab(guestDoc, () => ({ pos: [0, 0, 0], yaw: 0, pitch: 0, sel: null }));
  const outboundToServer: Uint8Array[] = [];
  // Intercept any outbound packets guestCollab would send to server
  (guestCollab as unknown as { send: (type: number, payload: Uint8Array) => void }).send = (type, payload) => {
    if (type === 0) {
      outboundToServer.push(payload);
      Y.applyUpdate(serverDoc, payload);
    }
  };
  guestCollab.onPrepareFreshDoc = () => {
    guestDoc = new Y.Doc();
    return guestDoc;
  };

  // 1st Join: server admits guest and sends Frame 5 welcome snapshot
  (guestCollab as unknown as { synced: boolean; connected: boolean }).synced = false;
  (guestCollab as unknown as { synced: boolean; connected: boolean }).connected = true;
  guestCollab.recv(encodeFrame(5, Y.encodeStateAsUpdate(serverDoc)));
  ok(serverDoc.getMap('brushes').size === 6, '1st join: server kept all 6 room brushes');
  ok(guestDoc.getMap('brushes').size === 6 && !guestDoc.getMap('brushes').has('local_starter'), '1st join: guest synced exact 6 host brushes');

  // Guest builds a new brush while connected -> propagates to server!
  guestDoc.transact(() => {
    guestDoc.getMap<Brush>('brushes').set('guest_wall', brush('guest_wall', [128, 64, 0], [64, 64, 64]));
  });
  ok(serverDoc.getMap('brushes').size === 7, 'guest edit propagated to server (7 brushes)');

  // Now simulate 3 disconnect + reconnect cycles (with server adding more brushes while guest is offline!)
  for (let cycle = 1; cycle <= 3; cycle++) {
    serverDoc.getMap<Brush>('brushes').set(`while_away_${cycle}`, brush(`while_away_${cycle}`, [0, cycle * 64, 0], [32, 32, 32]));
    const expectedCount = 7 + cycle;

    // Guest reconnects (synced = false until server welcome frame arrives)
    (guestCollab as unknown as { synced: boolean; connected: boolean }).synced = false;
    (guestCollab as unknown as { synced: boolean; connected: boolean }).connected = true;
    const beforePackets = outboundToServer.length;
    guestCollab.recv(encodeFrame(5, Y.encodeStateAsUpdate(serverDoc)));

    ok(outboundToServer.length === beforePackets, `reconnect #${cycle}: zero delete/tombstone packets sent to server during sync`);
    ok(serverDoc.getMap('brushes').size === expectedCount, `reconnect #${cycle}: server map intact (${expectedCount} brushes, 0 lost!)`);
    ok(guestDoc.getMap('brushes').size === expectedCount, `reconnect #${cycle}: guest has all ${expectedCount} brushes`);
  }

  // Co-op Protocol v3 frames (Playtest event, Asset data, Role update)
  let gotPt = false;
  let gotAsset = false;
  let gotRole = '';
  guestCollab.onPlaytestEvent = (ev) => { gotPt = ev.kind === 'door' && ev.targetId === 'd1'; };
  guestCollab.onAssetData = (rel, data) => { gotAsset = rel === 'materials/srcoop/t.vmt' && data.length === 2; };
  guestCollab.onRoleChange = (role) => { gotRole = role; };
  guestCollab.recv(encodeFrame(6, new TextEncoder().encode(JSON.stringify({ from: 'other', name: 'Bob', color: 'hsl(120, 60%, 50%)', kind: 'door', targetId: 'd1' }))));
  guestCollab.recv(encodeFrame(7, new TextEncoder().encode(JSON.stringify({ op: 'data', rel: 'materials/srcoop/t.vmt', b64: Buffer.from('ok').toString('base64') }))));
  guestCollab.recv(encodeFrame(8, new TextEncoder().encode(JSON.stringify({ kind: 'role', role: 'spectator' }))));
  ok(gotPt && gotAsset && gotRole === 'spectator' && guestCollab.role === 'spectator', 'Co-op v3 handles Playtest event, Asset chunk, and Role frames');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
