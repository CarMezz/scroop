import { SHAPES, Shape, V3 } from './types';

/** Convex solid in unit space (Three, Y-up, centered at origin, extents -0.5..0.5). Faces are CCW seen from outside. */
export interface Solid {
  verts: V3[];
  faces: number[][];
}

const cache = new Map<Shape, Solid>();
const flipCache = new Map<string, Shape>();

function centroid(v: V3[]): V3 {
  const c: V3 = [0, 0, 0];
  for (const p of v) for (let i = 0; i < 3; i++) c[i] += p[i] / v.length;
  return c;
}

/** Newell normal of a polygon. */
function newell(verts: V3[], f: number[]): V3 {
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
function orient(verts: V3[], faces: number[][]): number[][] {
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

/** Inverted ceiling ramp: flat top at y = +0.5, vertical face on one side, sloped underside. */
function wedgeTop(dir: number): Solid {
  const base: V3[] = [
    [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5],
    [0.5, -0.5, -0.5], [0.5, -0.5, 0.5]
  ];
  const verts = base.map((v) => turn(v, dir));
  const faces = [[0, 1, 2, 3], [1, 4, 5, 2], [0, 3, 5, 4], [0, 1, 4], [3, 2, 5]];
  return { verts, faces: orient(verts, faces) };
}

/** Vertical right-triangle prism (45-degree corner wall in XZ). */
function prism(dir: number): Solid {
  const base: V3[] = [
    [0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [0.5, -0.5, 0.5],
    [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, 0.5]
  ];
  const verts = base.map((v) => turn(v, dir));
  const faces = [[0, 1, 2], [3, 4, 5], [0, 1, 4, 3], [0, 2, 5, 3], [1, 2, 5, 4]];
  return { verts, faces: orient(verts, faces) };
}

/** Symmetric pitched roof (gable0 = ridge along X, gable1 = ridge along Source Y / Three Z). */
function gable(dir: number): Solid {
  const base: V3[] = [
    [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5],
    [-0.5, 0.5, 0], [0.5, 0.5, 0]
  ];
  const verts = base.map((v) => turn(v, dir));
  const faces = [[0, 1, 2, 3], [0, 1, 5, 4], [3, 2, 5, 4], [0, 3, 4], [1, 2, 5]];
  return { verts, faces: orient(verts, faces) };
}

/** 4-sided pyramid with flat base at y = -0.5 and apex at (0, 0.5, 0). */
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
    if (reflected.every((rv) => cv.some(( u ) => Math.hypot(rv[0] - u[0], rv[1] - u[1], rv[2] - u[2]) < 1e-4))) {
      found = cand;
      break;
    }
  }
  flipCache.set(key, found);
  return found;
}
