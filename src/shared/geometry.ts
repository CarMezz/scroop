import type { Shape, V3 } from './types';

/** Convex solid in unit space (Three, Y-up, centered at origin, extents -0.5..0.5). Faces are CCW seen from outside. */
export interface Solid {
  verts: V3[];
  faces: number[][];
}

const cache = new Map<Shape, Solid>();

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
  else if (shape.startsWith('wedge')) s = wedge(Number(shape.slice(5)));
  else s = cylinder(Number(shape.slice(3)));
  cache.set(shape, s);
  return s;
}

/** Rotates the shape's orientation by quarter turns about the vertical axis. */
export function rotateShape(shape: Shape, steps: number): Shape {
  if (!shape.startsWith('wedge')) return shape;
  const d = (((Number(shape.slice(5)) + steps) % 4) + 4) % 4;
  return `wedge${d}` as Shape;
}
