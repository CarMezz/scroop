import { dispSide, solidFor, worldSolidForBrush } from './geometry';
import {
  Brush,
  DEFAULT_SKY,
  defOf,
  Displacement,
  effectiveMaterial,
  Entity,
  NODRAW_MAT,
  SceneData,
  SKY_MAT,
  toSource,
  V3
} from './types';

const esc = (s: string): string => s.replace(/["\r\n]/g, '');
const num = (n: number): string => String(Math.round(n * 1000) / 1000);

class Writer {
  private lines: string[] = [];
  private depth = 0;
  private counter = 1;

  nextId(): number {
    return this.counter++;
  }
  open(name: string): void {
    const t = '\t'.repeat(this.depth);
    this.lines.push(`${t}${name}`, `${t}{`);
    this.depth++;
  }
  close(): void {
    this.depth--;
    this.lines.push(`${'\t'.repeat(this.depth)}}`);
  }
  kv(k: string, v: string | number): void {
    this.lines.push(`${'\t'.repeat(this.depth)}"${esc(k)}" "${esc(String(v))}"`);
  }
  toString(): string {
    return this.lines.join('\n') + '\n';
  }
}

function span(a: number, b: number): [number, number] {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  return hi > lo ? [lo, hi] : [lo, lo + 1];
}

/** Three Y-up center/size -> Source Z-up AABB (sx = tx, sy = -tz, sz = ty). */
export function bounds(pos: V3, size: V3): number[] {
  const [x0, x1] = span(Math.round(pos[0] - size[0] / 2), Math.round(pos[0] + size[0] / 2));
  const [y0, y1] = span(Math.round(-(pos[2] + size[2] / 2)), Math.round(-(pos[2] - size[2] / 2)));
  const [z0, z1] = span(Math.round(pos[1] - size[1] / 2), Math.round(pos[1] + size[1] / 2));
  return [x0, x1, y0, y1, z0, z1];
}

type P = [number, number, number];
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: P, b: P): P => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function num3(v: number): number {
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
}

/** Writes a Valve Source `dispinfo` terrain block (supports power 2/3/4 and 3D sculptural offsets). */
function writeDispInfo(w: Writer, disp: Displacement, startPos: P): void {
  const n = dispSide(disp.power);
  w.open('dispinfo');
  w.kv('power', disp.power);
  w.kv('startposition', `[${num(startPos[0])} ${num(startPos[1])} ${num(startPos[2])}]`);
  w.kv('flags', 0);
  w.kv('elevation', 0);
  w.kv('subdiv', 0);

  w.open('normals');
  for (let r = 0; r < n; r++) {
    const row: string[] = [];
    for (let c = 0; c < n; c++) {
      const h = disp.heights[r * n + c] ?? 0;
      row.push(h < 0 ? '0 0 -1' : '0 0 1');
    }
    w.kv(`row${r}`, row.join(' '));
  }
  w.close();

  w.open('distances');
  for (let r = 0; r < n; r++) {
    const row: string[] = [];
    for (let c = 0; c < n; c++) {
      const h = disp.heights[r * n + c] ?? 0;
      row.push(String(Math.round(Math.abs(h) * 100) / 100));
    }
    w.kv(`row${r}`, row.join(' '));
  }
  w.close();

  w.open('offsets');
  for (let r = 0; r < n; r++) {
    const row: string[] = [];
    for (let c = 0; c < n; c++) {
      const o = disp.offsets?.[r * n + c];
      // Three (x,y,z) -> Source (x, -z, y)
      row.push(o ? `${num(o[0])} ${num(-o[2])} ${num(o[1])}` : '0 0 0');
    }
    w.kv(`row${r}`, row.join(' '));
  }
  w.close();

  w.open('offset_normals');
  for (let r = 0; r < n; r++) w.kv(`row${r}`, Array(n).fill('0 0 1').join(' '));
  w.close();

  w.open('alphas');
  for (let r = 0; r < n; r++) {
    const row: string[] = [];
    for (let c = 0; c < n; c++) {
      const a = disp.alphas ? Math.max(0, Math.min(255, Math.round(disp.alphas[r * n + c] ?? 0))) : 0;
      row.push(String(a));
    }
    w.kv(`row${r}`, row.join(' '));
  }
  w.close();

  const quads = n - 1;
  w.open('triangle_tags');
  for (let r = 0; r < quads; r++) w.kv(`row${r}`, Array(quads * 2).fill('9').join(' '));
  w.close();

  w.open('allowed_verts');
  w.kv('10', Array(10).fill('-1').join(' '));
  w.close();

  w.close();
}

/** Writes one convex solid. Supports standard primitives, 3D rotation, custom clipped polys, per-face materials/UVs/lightmaps, visgroup editor tag, and displacements. */
function solid(w: Writer, b: Brush, defaultMaterial: string, visgroupId?: number): void {
  const hasRot = !!b.rot && b.rot.some((x) => Math.abs(x) > 1e-4);
  const hasPolys = !!b.polys && b.polys.length >= 4;

  let v: P[];
  let faces: number[][];
  let x0 = 0;
  let y0 = 0;
  let z1 = 0;

  if (!hasRot && !hasPolys) {
    const [bx0, bx1, by0, by1, bz0, bz1] = bounds(b.pos, b.size);
    x0 = bx0;
    y0 = by0;
    z1 = bz1;
    const geo = solidFor(b.shape);
    faces = geo.faces;
    v = geo.verts.map(([ux, uy, uz]) => [
      Math.round((bx0 + (ux + 0.5) * (bx1 - bx0)) * 1000) / 1000,
      Math.round((by0 + (-uz + 0.5) * (by1 - by0)) * 1000) / 1000,
      Math.round((bz0 + (uy + 0.5) * (bz1 - bz0)) * 1000) / 1000
    ]);
  } else {
    const ws = worldSolidForBrush(b);
    faces = ws.faces;
    // Three world (tx, ty, tz) -> Source (tx, -tz, ty) (det = +1 proper rotation!)
    v = ws.verts.map(([tx, ty, tz]) => [
      Math.round(tx * 1000) / 1000,
      Math.round(-tz * 1000) / 1000,
      Math.round(ty * 1000) / 1000
    ]);
    x0 = Math.min(...v.map((p) => p[0]));
    y0 = Math.min(...v.map((p) => p[1]));
    z1 = Math.max(...v.map((p) => p[2]));
  }

  const baseSc = b.uvScale && b.uvScale > 0 ? b.uvScale : 0.25;
  const baseShiftU = b.uvShift?.[0] ?? 0;
  const baseShiftV = b.uvShift?.[1] ?? 0;
  const baseRotDeg = b.uvRot ? ((b.uvRot % 360) + 360) % 360 : 0;
  const baseLm = b.lightmap && b.lightmap >= 2 ? Math.round(b.lightmap) : 16;
  const hasDisp = !!b.disp && b.shape === 'box' && !hasPolys && !b.ent;
  const targetDispFace = b.disp?.faceIdx;
  let wroteDisp = false;

  w.open('solid');
  w.kv('id', w.nextId());
  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi];
    const n = f.length;
    const [a, m, c] = [0, Math.floor(n / 3), Math.floor((2 * n) / 3)].map((i) => v[f[i]]);
    const cw: [P, P, P] = [c, m, a];
    const nrm = cross(sub(cw[0], cw[1]), sub(cw[2], cw[1]));
    const nl = Math.hypot(...nrm) || 1;
    const ax = Math.abs(nrm[0]);
    const ay = Math.abs(nrm[1]);
    const az = Math.abs(nrm[2]);

    const fuv = b.faceUvs?.[fi];
    const scVal = fuv?.scale && fuv.scale > 0 ? fuv.scale : baseSc;
    const sc = num(scVal);
    const shiftU = num(fuv?.shift ? fuv.shift[0] : baseShiftU);
    const shiftV = num(fuv?.shift ? fuv.shift[1] : baseShiftV);
    const rotDeg = fuv?.rot !== undefined ? ((fuv.rot % 360) + 360) % 360 : baseRotDeg;
    const lm = String(fuv?.lightmap && fuv.lightmap >= 2 ? Math.round(fuv.lightmap) : baseLm);
    const rad = (rotDeg * Math.PI) / 180;
    const cs = Math.cos(rad);
    const sn = Math.sin(rad);

    let bu: P = [1, 0, 0];
    let bv: P = [0, -1, 0];
    if (fuv?.align === 'face' && n >= 2) {
      const edge = sub(v[f[1]], v[f[0]]);
      const el = Math.hypot(...edge);
      if (el > 1e-4) {
        const un: P = [nrm[0] / nl, nrm[1] / nl, nrm[2] / nl];
        bu = [edge[0] / el, edge[1] / el, edge[2] / el];
        const bvRaw = cross(un, bu);
        const bvl = Math.hypot(...bvRaw) || 1;
        bv = [bvRaw[0] / bvl, bvRaw[1] / bvl, bvRaw[2] / bvl];
      }
    } else if (ax >= ay && ax >= az) {
      bu = [0, 1, 0];
      bv = [0, 0, -1];
    } else if (ay > az) {
      bu = [1, 0, 0];
      bv = [0, 0, -1];
    }
    const ru: P = rotDeg ? [num3(bu[0] * cs - bv[0] * sn), num3(bu[1] * cs - bv[1] * sn), num3(bu[2] * cs - bv[2] * sn)] : [num3(bu[0]), num3(bu[1]), num3(bu[2])];
    const rv: P = rotDeg ? [num3(bu[0] * sn + bv[0] * cs), num3(bu[1] * sn + bv[1] * cs), num3(bu[2] * sn + bv[2] * cs)] : [num3(bv[0]), num3(bv[1]), num3(bv[2])];
    const u = `[${ru[0]} ${ru[1]} ${ru[2]} ${shiftU}] ${sc}`;
    const vv = `[${rv[0]} ${rv[1]} ${rv[2]} ${shiftV}] ${sc}`;

    const isDispFace =
      hasDisp &&
      !wroteDisp &&
      (targetDispFace !== undefined ? fi === targetDispFace : nrm[2] / nl > 0.85);
    const faceMat = b.faceMats?.[fi] ?? (hasDisp && !isDispFace ? NODRAW_MAT : defaultMaterial);

    w.open('side');
    w.kv('id', w.nextId());
    w.kv('plane', cw.map((p) => `(${num(p[0])} ${num(p[1])} ${num(p[2])})`).join(' '));
    w.kv('material', faceMat);
    w.kv('uaxis', u);
    w.kv('vaxis', vv);
    w.kv('rotation', String(num3(rotDeg)));
    w.kv('lightmapscale', lm);
    w.kv('smoothing_groups', '0');
    if (isDispFace && b.disp) {
      wroteDisp = true;
      const startPt: P = targetDispFace !== undefined ? v[f[0]] : [x0, y0, z1];
      writeDispInfo(w, b.disp, startPt);
    }
    w.close();
  }
  if (visgroupId !== undefined) {
    w.open('editor');
    w.kv('color', '0 220 220');
    w.kv('visgroupid', visgroupId);
    w.kv('visgroupshown', 1);
    w.kv('visgroupautoshown', 1);
    w.close();
  }
  w.close();
}

function connections(w: Writer, outputs: string): void {
  const rows: [string, string][] = [];
  for (const raw of outputs.split(/\r?\n/)) {
    const line = raw.trim();
    const i = line.indexOf(',');
    if (!line || line.startsWith('//') || i <= 0) continue;
    rows.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
  }
  if (!rows.length) return;
  w.open('connections');
  for (const [k, val] of rows) w.kv(k, val);
  w.close();
}

function props(w: Writer, p: Record<string, string>): void {
  for (const [k, val] of Object.entries(p)) {
    if (k === 'id' || k === 'classname' || k === 'origin' || !k) continue;
    w.kv(k, val);
  }
}

export function exportVmf(scene: SceneData, opts: { grid: number; sealCordon?: boolean }): string {
  const w = new Writer();
  const cord = scene.meta?.cordon;
  const activeCordon = cord?.active ? cord : null;

  const inCordon = (pos: V3, size: V3): boolean => {
    if (!activeCordon || !opts.sealCordon) return true;
    for (let i = 0; i < 3; i++) {
      if (pos[i] + size[i] / 2 < activeCordon.lo[i] || pos[i] - size[i] / 2 > activeCordon.hi[i]) return false;
    }
    return true;
  };

  w.open('versioninfo');
  w.kv('editorversion', 400);
  w.kv('editorbuild', 8000);
  w.kv('mapversion', 1);
  w.kv('formatversion', 100);
  w.kv('prefab', 0);
  w.close();

  // Collect unique user visgroups / layers
  const visMap = new Map<string, number>();
  let nextVisId = 1;
  const regVis = (layer: string | undefined): number | undefined => {
    if (!layer) return undefined;
    let id = visMap.get(layer);
    if (id === undefined) {
      id = nextVisId++;
      visMap.set(layer, id);
    }
    return id;
  };
  for (const b of scene.brushes) regVis(b.layer);
  for (const e of scene.entities) regVis(e.layer);

  w.open('visgroups');
  for (const [name, vid] of visMap) {
    w.open('visgroup');
    w.kv('name', name);
    w.kv('visgroupid', vid);
    w.kv('color', '200 166 84');
    w.close();
  }
  w.close();

  w.open('viewsettings');
  w.kv('bSnapToGrid', 1);
  w.kv('bShowGrid', 1);
  w.kv('bShowLogicalGrid', 0);
  w.kv('nGridSpacing', opts.grid);
  w.kv('bShow3DGrid', 0);
  w.close();

  w.open('world');
  w.kv('id', w.nextId());
  w.kv('mapversion', 1);
  w.kv('classname', 'worldspawn');
  w.kv('skyname', scene.meta?.skyname || DEFAULT_SKY);
  if (scene.meta?.title) w.kv('message', scene.meta.title);
  w.kv('maxpropscreenwidth', -1);
  w.kv('detailvbsp', 'detail.vbsp');
  w.kv('detailmaterial', 'detail/detailsprites');
  for (const b of scene.brushes) {
    if (!b.ent && inCordon(b.pos, b.size)) solid(w, b, effectiveMaterial(b), regVis(b.layer));
  }
  // When compiling with Cordon active, seal the cordon perimeter automatically just like Hammer!
  if (activeCordon && opts.sealCordon) {
    const [lx, ly, lz] = activeCordon.lo;
    const [hx, hy, hz] = activeCordon.hi;
    const t = 32;
    const cx = (lx + hx) / 2;
    const cy = (ly + hy) / 2;
    const cz = (lz + hz) / 2;
    const sx = Math.max(64, hx - lx);
    const sy = Math.max(64, hy - ly);
    const sz = Math.max(64, hz - lz);
    const walls: [V3, V3][] = [
      [[cx, ly - t / 2, cz], [sx + 2 * t, t, sz + 2 * t]],
      [[cx, hy + t / 2, cz], [sx + 2 * t, t, sz + 2 * t]],
      [[lx - t / 2, cy, cz], [t, sy, sz + 2 * t]],
      [[hx + t / 2, cy, cz], [t, sy, sz + 2 * t]],
      [[cx, cy, lz - t / 2], [sx, sy, t]],
      [[cx, cy, hz + t / 2], [sx, sy, t]]
    ];
    for (const [pos, size] of walls) {
      solid(w, { id: 'cord', pos, size, material: SKY_MAT, shape: 'box' }, SKY_MAT);
    }
  }
  w.close();

  const exportedGroups = new Set<string>();
  const groupedBrushes = new Map<string, Brush[]>();
  for (const b of scene.brushes) {
    if (!b.ent || !b.group || !inCordon(b.pos, b.size)) continue;
    const key = `${b.group}::${b.ent.classname}`;
    const arr = groupedBrushes.get(key) ?? [];
    arr.push(b);
    groupedBrushes.set(key, arr);
  }

  for (const b of scene.brushes) {
    if (!b.ent || !inCordon(b.pos, b.size)) continue;
    if (b.group) {
      const key = `${b.group}::${b.ent.classname}`;
      if (exportedGroups.has(key)) continue;
      exportedGroups.add(key);
      const members = groupedBrushes.get(key) ?? [b];
      w.open('entity');
      w.kv('id', w.nextId());
      w.kv('classname', b.ent.classname);
      props(w, b.ent.props);
      connections(w, b.ent.outputs);
      for (const mb of members) solid(w, mb, effectiveMaterial(mb), regVis(mb.layer));
      const bVid = regVis(b.layer);
      if (bVid !== undefined) {
        w.open('editor');
        w.kv('visgroupid', bVid);
        w.kv('visgroupshown', 1);
        w.kv('visgroupautoshown', 1);
        w.close();
      }
      w.close();
      continue;
    }
    w.open('entity');
    w.kv('id', w.nextId());
    w.kv('classname', b.ent.classname);
    props(w, b.ent.props);
    connections(w, b.ent.outputs);
    solid(w, b, effectiveMaterial(b), regVis(b.layer));
    const bVid = regVis(b.layer);
    if (bVid !== undefined) {
      w.open('editor');
      w.kv('visgroupid', bVid);
      w.kv('visgroupshown', 1);
      w.kv('visgroupautoshown', 1);
      w.close();
    }
    w.close();
  }

  for (const e of scene.entities as Entity[]) {
    if (!inCordon(e.pos, e.size)) continue;
    const def = defOf(e.classname);
    w.open('entity');
    w.kv('id', w.nextId());
    w.kv('classname', e.classname);
    props(w, e.props);
    if (def.arrow && !('angles' in e.props)) w.kv('angles', '0 0 0');
    w.kv('origin', toSource(e.pos).join(' '));
    connections(w, e.outputs);
    const eVid = regVis(e.layer);
    if (eVid !== undefined) {
      w.open('editor');
      w.kv('visgroupid', eVid);
      w.kv('visgroupshown', 1);
      w.kv('visgroupautoshown', 1);
      w.close();
    }
    w.close();
  }

  w.open('cameras');
  w.kv('activecamera', -1);
  w.close();

  w.open('cordon');
  if (cord) {
    const a = toSource(cord.lo);
    const b = toSource(cord.hi);
    const mins = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])];
    const maxs = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
    w.kv('mins', `(${mins.join(' ')})`);
    w.kv('maxs', `(${maxs.join(' ')})`);
    w.kv('active', cord.active ? 1 : 0);
  } else {
    w.kv('mins', '(-1024 -1024 -1024)');
    w.kv('maxs', '(1024 1024 1024)');
    w.kv('active', 0);
  }
  w.close();

  return w.toString();
}
