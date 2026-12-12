import { solidFor } from './geometry';
import { Brush, DEFAULT_SKY, defOf, effectiveMaterial, Entity, SceneData, toSource, V3 } from './types';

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

/** Writes one convex solid. Plane points are clockwise seen from outside, as Hammer does. */
function solid(w: Writer, b: Pick<Brush, 'pos' | 'size' | 'shape' | 'uvScale' | 'uvRot' | 'lightmap'>, material: string): void {
  const [x0, x1, y0, y1, z0, z1] = bounds(b.pos, b.size);
  const geo = solidFor(b.shape);
  // unit Three -> unit Source is (x, -z, y): a pure rotation, so face winding is preserved.
  const v: P[] = geo.verts.map(([ux, uy, uz]) => [
    Math.round((x0 + (ux + 0.5) * (x1 - x0)) * 1000) / 1000,
    Math.round((y0 + (-uz + 0.5) * (y1 - y0)) * 1000) / 1000,
    Math.round((z0 + (uy + 0.5) * (z1 - z0)) * 1000) / 1000
  ]);

  const sc = b.uvScale && b.uvScale > 0 ? num(b.uvScale) : '0.25';
  const rotDeg = b.uvRot ? ((b.uvRot % 360) + 360) % 360 : 0;
  const rad = (rotDeg * Math.PI) / 180;
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  const lm = b.lightmap && b.lightmap >= 2 ? String(Math.round(b.lightmap)) : '16';

  w.open('solid');
  w.kv('id', w.nextId());
  for (const f of geo.faces) {
    const n = f.length;
    const [a, m, c] = [0, Math.floor(n / 3), Math.floor((2 * n) / 3)].map((i) => v[f[i]]);
    const cw: [P, P, P] = [c, m, a];
    // Valve normal = (p0 - p1) x (p2 - p1); pick world-aligned texture axes from it.
    const nrm = cross(sub(cw[0], cw[1]), sub(cw[2], cw[1]));
    const ax = Math.abs(nrm[0]);
    const ay = Math.abs(nrm[1]);
    const az = Math.abs(nrm[2]);
    let bu: P = [1, 0, 0];
    let bv: P = [0, -1, 0];
    if (ax >= ay && ax >= az) {
      bu = [0, 1, 0];
      bv = [0, 0, -1];
    } else if (ay > az) {
      bu = [1, 0, 0];
      bv = [0, 0, -1];
    }
    const ru: P = rotDeg ? [num3(bu[0] * cs - bv[0] * sn), num3(bu[1] * cs - bv[1] * sn), num3(bu[2] * cs - bv[2] * sn)] : bu;
    const rv: P = rotDeg ? [num3(bu[0] * sn + bv[0] * cs), num3(bu[1] * sn + bv[1] * cs), num3(bu[2] * sn + bv[2] * cs)] : bv;
    const u = `[${ru[0]} ${ru[1]} ${ru[2]} 0] ${sc}`;
    const vv = `[${rv[0]} ${rv[1]} ${rv[2]} 0] ${sc}`;
    w.open('side');
    w.kv('id', w.nextId());
    w.kv('plane', cw.map((p) => `(${num(p[0])} ${num(p[1])} ${num(p[2])})`).join(' '));
    w.kv('material', material);
    w.kv('uaxis', u);
    w.kv('vaxis', vv);
    w.kv('rotation', String(num3(rotDeg)));
    w.kv('lightmapscale', lm);
    w.kv('smoothing_groups', '0');
    w.close();
  }
  w.close();
}

function num3(v: number): number {
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
}

/** `Output,target,Input,param,delay,refires` per line -> VMF connections block. */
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

export function exportVmf(scene: SceneData, opts: { grid: number }): string {
  const w = new Writer();

  w.open('versioninfo');
  w.kv('editorversion', 400);
  w.kv('editorbuild', 8000);
  w.kv('mapversion', 1);
  w.kv('formatversion', 100);
  w.kv('prefab', 0);
  w.close();

  w.open('visgroups');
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
  for (const b of scene.brushes) if (!b.ent) solid(w, b, effectiveMaterial(b));
  w.close();

  // Merge grouped brush entities sharing `group` + `ent.classname` into ONE multi-solid VMF entity!
  const exportedGroups = new Set<string>();
  const groupedBrushes = new Map<string, Brush[]>();
  for (const b of scene.brushes) {
    if (!b.ent || !b.group) continue;
    const key = `${b.group}::${b.ent.classname}`;
    const arr = groupedBrushes.get(key) ?? [];
    arr.push(b);
    groupedBrushes.set(key, arr);
  }

  for (const b of scene.brushes) {
    if (!b.ent) continue;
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
      for (const mb of members) solid(w, mb, effectiveMaterial(mb));
      w.close();
      continue;
    }
    w.open('entity');
    w.kv('id', w.nextId());
    w.kv('classname', b.ent.classname);
    props(w, b.ent.props);
    connections(w, b.ent.outputs);
    solid(w, b, effectiveMaterial(b));
    w.close();
  }

  for (const e of scene.entities as Entity[]) {
    const def = defOf(e.classname);
    w.open('entity');
    w.kv('id', w.nextId());
    w.kv('classname', e.classname);
    props(w, e.props);
    if (def.arrow && !('angles' in e.props)) w.kv('angles', '0 0 0');
    w.kv('origin', toSource(e.pos).join(' '));
    connections(w, e.outputs);
    w.close();
  }

  w.open('cameras');
  w.kv('activecamera', -1);
  w.close();

  w.open('cordon');
  w.kv('mins', '(-1024 -1024 -1024)');
  w.kv('maxs', '(1024 1024 1024)');
  w.kv('active', 0);
  w.close();

  return w.toString();
}
