import { Brush, Displacement, SHAPES, Shape, V3 } from './types';

/** Convex solid (Three Y-up space). Faces are CCW seen from outside. */
export interface Solid {
  verts: V3[];
  faces: number[][];
}

const cache = new Map<Shape, Solid>();
const flipCache = new Map<string, Shape>();

function centroid(v: V3[]): V3 {
  const c: V3 = [0, 0, 0];
  if (!v.length) return c;
  for (const p of v) for (let i = 0; i < 3; i++) c[i] += p[i] / v.length;
  return c;
}

/** Newell normal of a polygon. */
export function newell(verts: V3[], f: number[]): V3 {
  const n: V3 = [0, 0, 0];
  for (let i = 0; i < f.length; i++) {
    const a = verts[f[i]];
    const b = verts[f[(i + 1) % f.length]];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]);
    n[1] += (a[2] - b[2]) * (a[0] + b[0]);
    n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return n;
}

/** Flips every face that does not point away from the solid's interior. */
export function orient(verts: V3[], faces: number[][]): number[][] {
  const c = centroid(verts);
  return faces.map((f) => {
    const n = newell(verts, f);
    const fc = centroid(f.map((i) => verts[i]));
    const d = n[0] * (fc[0] - c[0]) + n[1] * (fc[1] - c[1]) + n[2] * (fc[2] - c[2]);
    return d < 0 ? [...f].reverse() : f;
  });
}

/** Quarter turn about the vertical axis: (x, z) -> (z, -x). */
const turn = (v: V3, steps: number): V3 => {
  let [x, y, z] = v;
  for (let i = ((steps % 4) + 4) % 4; i > 0; i--) [x, z] = [z, -x];
  return [x, y, z];
};

function box(): Solid {
  const verts: V3[] = [];
  for (const z of [-0.5, 0.5]) for (const [x, y] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) verts.push([x, y, z]);
  const faces = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [0, 3, 7, 4]];
  return { verts, faces: orient(verts, faces) };
}

function wedge(dir: number): Solid {
  const base: V3[] = [
    [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5],
    [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]
  ];
  const verts = base.map((v) => turn(v, dir));
  const faces = [[0, 1, 2, 3], [1, 4, 5, 2], [0, 3, 5, 4], [0, 1, 4], [3, 2, 5]];
  return { verts, faces: orient(verts, faces) };
}

function wedgeTop(dir: number): Solid {
  const base: V3[] = [
    [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5],
    [0.5, -0.5, -0.5], [0.5, -0.5, 0.5]
  ];
  const verts = base.map((v) => turn(v, dir));
  const faces = [[0, 1, 2, 3], [1, 4, 5, 2], [0, 3, 5, 4], [0, 1, 4], [3, 2, 5]];
  return { verts, faces: orient(verts, faces) };
}

function prism(dir: number): Solid {
  const base: V3[] = [
    [0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [0.5, -0.5, 0.5],
    [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, 0.5]
  ];
  const verts = base.map((v) => turn(v, dir));
  const faces = [[0, 1, 2], [3, 4, 5], [0, 1, 4, 3], [0, 2, 5, 3], [1, 2, 5, 4]];
  return { verts, faces: orient(verts, faces) };
}

function gable(dir: number): Solid {
  const base: V3[] = [
    [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5],
    [-0.5, 0.5, 0], [0.5, 0.5, 0]
  ];
  const verts = base.map((v) => turn(v, dir));
  const faces = [[0, 1, 2, 3], [0, 1, 5, 4], [3, 2, 5, 4], [0, 3, 4], [1, 2, 5]];
  return { verts, faces: orient(verts, faces) };
}

function pyramid(): Solid {
  const verts: V3[] = [
    [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5],
    [0, 0.5, 0]
  ];
  const faces = [[0, 1, 2, 3], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]];
  return { verts, faces: orient(verts, faces) };
}

function cone(n: number): Solid {
  const verts: V3[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    verts.push([Math.round(Math.cos(a) * 0.5 * 1e6) / 1e6, -0.5, Math.round(Math.sin(a) * 0.5 * 1e6) / 1e6]);
  }
  verts.push([0, 0.5, 0]);
  const faces: number[][] = [Array.from({ length: n }, (_, i) => i)];
  for (let i = 0; i < n; i++) faces.push([i, (i + 1) % n, n]);
  return { verts, faces: orient(verts, faces) };
}

function cylinder(n: number): Solid {
  const verts: V3[] = [];
  for (const y of [-0.5, 0.5])
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      verts.push([Math.round(Math.cos(a) * 0.5 * 1e6) / 1e6, y, Math.round(Math.sin(a) * 0.5 * 1e6) / 1e6]);
    }
  const faces: number[][] = [Array.from({ length: n }, (_, i) => i), Array.from({ length: n }, (_, i) => n + i)];
  for (let i = 0; i < n; i++) faces.push([i, (i + 1) % n, n + ((i + 1) % n), n + i]);
  return { verts, faces: orient(verts, faces) };
}

export function solidFor(shape: Shape): Solid {
  let s = cache.get(shape);
  if (s) return s;
  if (shape === 'box') s = box();
  else if (shape.startsWith('wedge_top')) s = wedgeTop(Number(shape.slice(9)));
  else if (shape.startsWith('wedge')) s = wedge(Number(shape.slice(5)));
  else if (shape.startsWith('prism')) s = prism(Number(shape.slice(5)));
  else if (shape.startsWith('gable')) s = gable(Number(shape.slice(5)));
  else if (shape === 'pyramid') s = pyramid();
  else if (shape.startsWith('cone')) s = cone(Number(shape.slice(4)));
  else s = cylinder(Number(shape.slice(3)));
  cache.set(shape, s);
  return s;
}

/** Builds a unit-space Solid from either custom convex `polys` or a standard `shape`. */
export function solidForBrush(b: Pick<Brush, 'shape' | 'polys'>): Solid {
  if (!b.polys || b.polys.length < 4) return solidFor(b.shape);
  const verts: V3[] = [];
  const faces: number[][] = [];
  const findOrAdd = (p: V3): number => {
    for (let i = 0; i < verts.length; i++) {
      if (Math.hypot(verts[i][0] - p[0], verts[i][1] - p[1], verts[i][2] - p[2]) < 1e-4) return i;
    }
    verts.push([p[0], p[1], p[2]]);
    return verts.length - 1;
  };
  for (const poly of b.polys) {
    const idx: number[] = [];
    for (const p of poly) {
      const vi = findOrAdd(p);
      if (!idx.includes(vi)) idx.push(vi);
    }
    if (idx.length >= 3) faces.push(idx);
  }
  if (verts.length < 4 || faces.length < 4) return solidFor(b.shape);
  return { verts, faces: orient(verts, faces) };
}

/** Applies Three.js 'YXZ' Euler rotation (in degrees) to a vector. Pure proper rotation (det = +1). */
export function rotateEulerYXZ(v: V3, deg: V3): V3 {
  const rx = (deg[0] * Math.PI) / 180;
  const ry = (deg[1] * Math.PI) / 180;
  const rz = (deg[2] * Math.PI) / 180;
  // Intrinsic YXZ == extrinsic Z -> X -> Y: first Z, then X, then Y
  let [x, y, z] = v;
  if (rz) {
    const c = Math.cos(rz);
    const s = Math.sin(rz);
    [x, y] = [x * c - y * s, x * s + y * c];
  }
  if (rx) {
    const c = Math.cos(rx);
    const s = Math.sin(rx);
    [y, z] = [y * c - z * s, y * s + z * c];
  }
  if (ry) {
    const c = Math.cos(ry);
    const s = Math.sin(ry);
    [x, z] = [x * c + z * s, -x * s + z * c];
  }
  return [x, y, z];
}

/** Computes exact Three-space world vertices and outward-oriented faces of any brush (including `rot` and `polys`). */
export function worldSolidForBrush(b: Pick<Brush, 'pos' | 'size' | 'shape' | 'rot' | 'polys'>): Solid {
  const unit = solidForBrush(b);
  const hasRot = !!b.rot && (Math.abs(b.rot[0]) > 1e-4 || Math.abs(b.rot[1]) > 1e-4 || Math.abs(b.rot[2]) > 1e-4);
  const verts: V3[] = unit.verts.map(([ux, uy, uz]) => {
    let p: V3 = [ux * b.size[0], uy * b.size[1], uz * b.size[2]];
    if (hasRot && b.rot) p = rotateEulerYXZ(p, b.rot);
    return [p[0] + b.pos[0], p[1] + b.pos[1], p[2] + b.pos[2]];
  });
  return { verts, faces: unit.faces };
}

/** Converts an arbitrary convex world-space Solid into normalized `pos`, `size`, and unit `[-0.5..0.5]^3` `polys`. */
export function solidToNormalizedPolys(world: Solid): { pos: V3; size: V3; polys: V3[][] } | null {
  if (world.verts.length < 4 || world.faces.length < 4) return null;
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const v of world.verts) {
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], v[i]);
      hi[i] = Math.max(hi[i], v[i]);
    }
  }
  if (hi[0] - lo[0] < 0.5 || hi[1] - lo[1] < 0.5 || hi[2] - lo[2] < 0.5) return null;
  const pos: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const size: V3 = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const oriented = orient(world.verts, world.faces);
  const norm = (v: V3): V3 => [
    Math.round(((v[0] - pos[0]) / size[0]) * 1e6) / 1e6,
    Math.round(((v[1] - pos[1]) / size[1]) * 1e6) / 1e6,
    Math.round(((v[2] - pos[2]) / size[2]) * 1e6) / 1e6
  ];
  const polys: V3[][] = oriented.map((f) => f.map((idx) => norm(world.verts[idx])));
  return { pos, size, polys };
}

/**
 * Exact 3D Convex Half-Space Clipper (Hammer Clipping Tool `X`):
 * Clips a convex `world` Solid against `dot(planeNormal, p) <= planeDist`.
 * Returns the closed, outward-oriented clipped Solid (with cap face), or `null` if empty/degenerate.
 */
export function clipWorldSolid(world: Solid, planeNormal: V3, planeDist: number): Solid | null {
  const nl = Math.hypot(...planeNormal);
  if (nl < 1e-9) return null;
  const n: V3 = [planeNormal[0] / nl, planeNormal[1] / nl, planeNormal[2] / nl];
  const d = planeDist / nl;
  const eps = 1e-3;

  const newVerts: V3[] = [];
  const addVert = (p: V3): number => {
    for (let i = 0; i < newVerts.length; i++) {
      if (Math.hypot(newVerts[i][0] - p[0], newVerts[i][1] - p[1], newVerts[i][2] - p[2]) < 1e-2) return i;
    }
    newVerts.push([Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000, Math.round(p[2] * 1000) / 1000]);
    return newVerts.length - 1;
  };

  const newFaces: number[][] = [];
  const capSet = new Set<number>();

  for (const f of world.faces) {
    const poly = f.map((idx) => world.verts[idx]);
    const out: number[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const da = a[0] * n[0] + a[1] * n[1] + a[2] * n[2] - d;
      const db = b[0] * n[0] + b[1] * n[1] + b[2] * n[2] - d;
      const aIn = da <= eps;
      const bIn = db <= eps;

      if (aIn) {
        const ai = addVert(a);
        if (out[out.length - 1] !== ai) out.push(ai);
        if (Math.abs(da) <= eps * 2) capSet.add(ai);
      }
      if ((da < -eps && db > eps) || (da > eps && db < -eps)) {
        const t = da / (da - db);
        const hit: V3 = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
        const hi = addVert(hit);
        if (out[out.length - 1] !== hi) out.push(hi);
        capSet.add(hi);
      }
    }
    if (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
    const dedup = out.filter((v, idx) => out.indexOf(v) === idx);
    if (dedup.length >= 3) newFaces.push(dedup);
  }

  // Also catch any newly added vertices lying right on the plane
  for (let i = 0; i < newVerts.length; i++) {
    const v = newVerts[i];
    if (Math.abs(v[0] * n[0] + v[1] * n[1] + v[2] * n[2] - d) <= eps * 3) capSet.add(i);
  }

  if (capSet.size >= 3) {
    const capIdx = [...capSet];
    const cc = centroid(capIdx.map((i) => newVerts[i]));
    const ref: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const uRaw: V3 = [n[1] * ref[2] - n[2] * ref[1], n[2] * ref[0] - n[0] * ref[2], n[0] * ref[1] - n[1] * ref[0]];
    const ul = Math.hypot(...uRaw);
    const u: V3 = [uRaw[0] / ul, uRaw[1] / ul, uRaw[2] / ul];
    const w: V3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    capIdx.sort((ia, ib) => {
      const pa = newVerts[ia];
      const pb = newVerts[ib];
      const aa = Math.atan2(
        (pa[0] - cc[0]) * w[0] + (pa[1] - cc[1]) * w[1] + (pa[2] - cc[2]) * w[2],
        (pa[0] - cc[0]) * u[0] + (pa[1] - cc[1]) * u[1] + (pa[2] - cc[2]) * u[2]
      );
      const ab = Math.atan2(
        (pb[0] - cc[0]) * w[0] + (pb[1] - cc[1]) * w[1] + (pb[2] - cc[2]) * w[2],
        (pb[0] - cc[0]) * u[0] + (pb[1] - cc[1]) * u[1] + (pb[2] - cc[2]) * u[2]
      );
      return aa - ab;
    });
    // Avoid adding duplicate cap face if one already coincides with all cap vertices
    const dup = newFaces.some((f) => f.length === capIdx.length && capIdx.every((ci) => f.includes(ci)));
    if (!dup) newFaces.push(capIdx);
  }

  if (newVerts.length < 4 || newFaces.length < 4) return null;
  return { verts: newVerts, faces: orient(newVerts, newFaces) };
}

/** Rotates the shape's orientation by quarter turns about the vertical axis. */
export function rotateShape(shape: Shape, steps: number): Shape {
  if (shape.startsWith('wedge_top')) {
    const d = (((Number(shape.slice(9)) + steps) % 4) + 4) % 4;
    return `wedge_top${d}` as Shape;
  }
  if (shape.startsWith('wedge')) {
    const d = (((Number(shape.slice(5)) + steps) % 4) + 4) % 4;
    return `wedge${d}` as Shape;
  }
  if (shape.startsWith('prism')) {
    const d = (((Number(shape.slice(5)) + steps) % 4) + 4) % 4;
    return `prism${d}` as Shape;
  }
  if (shape.startsWith('gable')) {
    const d = (((Number(shape.slice(5)) + steps) % 2) + 2) % 2;
    return `gable${d}` as Shape;
  }
  return shape;
}

/** Mirrors a shape across a Three-space axis (0 = X, 1 = Y vertical, 2 = Z) by exact vertex matching. */
export function flipShape(shape: Shape, axis: 0 | 1 | 2): Shape {
  const key = `${shape}:${axis}`;
  const hit = flipCache.get(key);
  if (hit) return hit;
  const reflected = solidFor(shape).verts.map((v) => {
    const copy: V3 = [v[0], v[1], v[2]];
    copy[axis] = -copy[axis];
    return copy;
  });
  let found: Shape = shape;
  for (const cand of SHAPES) {
    const cv = solidFor(cand).verts;
    if (cv.length !== reflected.length) continue;
    if (reflected.every((rv) => cv.some((u) => Math.hypot(rv[0] - u[0], rv[1] - u[1], rv[2] - u[2]) < 1e-4))) {
      found = cand;
      break;
    }
  }
  flipCache.set(key, found);
  return found;
}

// ---------- Source Engine Displacement Helpers ----------

export const dispSide = (power: 2 | 3 | 4): number => (1 << power) + 1;

export type DispPreset = 'flat' | 'hills' | 'crater' | 'ridge';

export function makeDisplacement(power: 2 | 3 | 4, preset: DispPreset = 'flat', amp = 48): Displacement {
  const n = dispSide(power);
  const heights: number[] = [];
  for (let row = 0; row < n; row++) {
    const v = row / (n - 1); // 0..1
    for (let col = 0; col < n; col++) {
      const u = col / (n - 1); // 0..1
      let h = 0;
      if (preset === 'hills') {
        h = amp * (0.55 * Math.sin(u * Math.PI) * Math.sin(v * Math.PI) + 0.35 * Math.sin(u * Math.PI * 2.2) * Math.cos(v * Math.PI * 1.8));
      } else if (preset === 'crater') {
        const d = Math.hypot(u - 0.5, v - 0.5) * 2; // 0 at center, ~1.4 at corner
        h = d < 0.65 ? -amp * (1 - (d / 0.65) ** 2) : d < 0.95 ? amp * 0.28 * Math.sin(((d - 0.65) / 0.3) * Math.PI) : 0;
      } else if (preset === 'ridge') {
        const distCenter = Math.abs(u - 0.5) * 2;
        h = amp * Math.max(0, 1 - distCenter * 1.35) * (0.75 + 0.25 * Math.sin(v * Math.PI));
      }
      heights.push(Math.round(h * 10) / 10);
    }
  }
  return { power, heights };
}

/** Bilinearly samples displacement height at normalized coordinates u, v in [0, 1]. */
export function sampleDisplacement(disp: Displacement, u01: number, v01: number): number {
  const n = dispSide(disp.power);
  const u = Math.max(0, Math.min(1, u01)) * (n - 1);
  const v = Math.max(0, Math.min(1, v01)) * (n - 1);
  const c0 = Math.min(n - 2, Math.floor(u));
  const r0 = Math.min(n - 2, Math.floor(v));
  const fu = u - c0;
  const fv = v - r0;
  const h00 = disp.heights[r0 * n + c0] ?? 0;
  const h10 = disp.heights[r0 * n + c0 + 1] ?? 0;
  const h01 = disp.heights[(r0 + 1) * n + c0] ?? 0;
  const h11 = disp.heights[(r0 + 1) * n + c0 + 1] ?? 0;
  return (1 - fv) * ((1 - fu) * h00 + fu * h10) + fv * ((1 - fu) * h01 + fu * h11);
}

/** Bilinearly samples displacement blend alpha (0..255) at normalized coordinates u, v in [0, 1]. */
export function sampleDispAlpha(disp: Displacement, u01: number, v01: number): number {
  if (!disp.alphas) return 0;
  const n = dispSide(disp.power);
  const u = Math.max(0, Math.min(1, u01)) * (n - 1);
  const v = Math.max(0, Math.min(1, v01)) * (n - 1);
  const c0 = Math.min(n - 2, Math.floor(u));
  const r0 = Math.min(n - 2, Math.floor(v));
  const fu = u - c0;
  const fv = v - r0;
  const a00 = disp.alphas[r0 * n + c0] ?? 0;
  const a10 = disp.alphas[r0 * n + c0 + 1] ?? 0;
  const a01 = disp.alphas[(r0 + 1) * n + c0] ?? 0;
  const a11 = disp.alphas[(r0 + 1) * n + c0 + 1] ?? 0;
  return (1 - fv) * ((1 - fu) * a00 + fu * a10) + fv * ((1 - fu) * a01 + fu * a11);
}

/** Bilinearly samples optional 3D sculptural displacement offset at normalized coordinates u, v in [0, 1]. */
export function sampleDispOffset(disp: Displacement, u01: number, v01: number): V3 {
  if (!disp.offsets) return [0, 0, 0];
  const n = dispSide(disp.power);
  const u = Math.max(0, Math.min(1, u01)) * (n - 1);
  const v = Math.max(0, Math.min(1, v01)) * (n - 1);
  const c0 = Math.min(n - 2, Math.floor(u));
  const r0 = Math.min(n - 2, Math.floor(v));
  const fu = u - c0;
  const fv = v - r0;
  const o00 = disp.offsets[r0 * n + c0] ?? [0, 0, 0];
  const o10 = disp.offsets[r0 * n + c0 + 1] ?? [0, 0, 0];
  const o01 = disp.offsets[(r0 + 1) * n + c0] ?? [0, 0, 0];
  const o11 = disp.offsets[(r0 + 1) * n + c0 + 1] ?? [0, 0, 0];
  const interp = (i: 0 | 1 | 2): number =>
    (1 - fv) * ((1 - fu) * o00[i] + fu * o10[i]) + fv * ((1 - fu) * o01[i] + fu * o11[i]);
  return [interp(0), interp(1), interp(2)];
}

/** Upgrades a displacement from power 2 -> 3 or 3 -> 4 via smooth bilinear resampling. */
export function subdivideDisplacement(disp: Displacement): Displacement {
  if (disp.power >= 4) return disp;
  const nextPower = (disp.power + 1) as 3 | 4;
  const n = dispSide(nextPower);
  const heights: number[] = [];
  const alphas: number[] = [];
  const offsets: V3[] = [];
  for (let r = 0; r < n; r++) {
    const v = r / (n - 1);
    for (let c = 0; c < n; c++) {
      const u = c / (n - 1);
      heights.push(Math.round(sampleDisplacement(disp, u, v) * 100) / 100);
      if (disp.alphas) alphas.push(Math.round(sampleDispAlpha(disp, u, v)));
      if (disp.offsets) {
        const o = sampleDispOffset(disp, u, v);
        offsets.push([Math.round(o[0] * 100) / 100, Math.round(o[1] * 100) / 100, Math.round(o[2] * 100) / 100]);
      }
    }
  }
  return {
    power: nextPower,
    heights,
    ...(disp.alphas ? { alphas } : {}),
    ...(disp.faceIdx !== undefined ? { faceIdx: disp.faceIdx } : {}),
    ...(disp.offsets ? { offsets } : {})
  };
}
