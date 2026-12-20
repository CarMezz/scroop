import { newell, Solid } from './geometry';
import type { V3 } from './types';

export interface Plane {
  n: V3;
  d: number;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function norm(v: V3): V3 | null {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (l < 1e-6) return null;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** Computes outward unit plane normals and offsets for each face of a convex solid. */
export function convexPlanes(s: Solid): Plane[] {
  const out: Plane[] = [];
  for (const f of s.faces) {
    if (f.length < 3) continue;
    const n = norm(newell(s.verts, f));
    if (!n) continue;
    out.push({ n, d: dot(n, s.verts[f[0]]) });
  }
  return out;
}

function projectBox(lo: V3, hi: V3, axis: V3): [number, number] {
  const cx = (lo[0] + hi[0]) * 0.5;
  const cy = (lo[1] + hi[1]) * 0.5;
  const cz = (lo[2] + hi[2]) * 0.5;
  const ex = (hi[0] - lo[0]) * 0.5;
  const ey = (hi[1] - lo[1]) * 0.5;
  const ez = (hi[2] - lo[2]) * 0.5;
  const c = cx * axis[0] + cy * axis[1] + cz * axis[2];
  const r = ex * Math.abs(axis[0]) + ey * Math.abs(axis[1]) + ez * Math.abs(axis[2]);
  return [c - r, c + r];
}

function projectVerts(verts: V3[], axis: V3): [number, number] {
  let mn = Infinity;
  let mx = -Infinity;
  for (const v of verts) {
    const p = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
    if (p < mn) mn = p;
    if (p > mx) mx = p;
  }
  return [mn, mx];
}

function separated(lo: V3, hi: V3, verts: V3[], axis: V3, eps = 1e-4): boolean {
  const [a0, a1] = projectBox(lo, hi, axis);
  const [b0, b1] = projectVerts(verts, axis);
  return a1 <= b0 + eps || b1 <= a0 + eps;
}

/**
 * Exact 3D Separating Axis Theorem (SAT) overlap test between an axis-aligned box [lo, hi]
 * and an arbitrary convex solid in world space (rotated boxes, cylinders, prisms, clipped polys).
 */
export function aabbIntersectsConvex(lo: V3, hi: V3, s: Solid, eps = 1e-4): boolean {
  if (!s.verts.length || s.faces.length < 4) return false;

  // Quick AABB broad-phase rejection
  let slo0 = Infinity, slo1 = Infinity, slo2 = Infinity;
  let shi0 = -Infinity, shi1 = -Infinity, shi2 = -Infinity;
  for (const v of s.verts) {
    if (v[0] < slo0) slo0 = v[0];
    if (v[1] < slo1) slo1 = v[1];
    if (v[2] < slo2) slo2 = v[2];
    if (v[0] > shi0) shi0 = v[0];
    if (v[1] > shi1) shi1 = v[1];
    if (v[2] > shi2) shi2 = v[2];
  }
  if (hi[0] <= slo0 + eps || lo[0] >= shi0 - eps) return false;
  if (hi[1] <= slo1 + eps || lo[1] >= shi1 - eps) return false;
  if (hi[2] <= slo2 + eps || lo[2] >= shi2 - eps) return false;

  // Solid face normals
  const uniqueAxes: V3[] = [];
  const pushAxis = (raw: V3): void => {
    const n = norm(raw);
    if (!n) return;
    for (const u of uniqueAxes) {
      if (Math.abs(dot(u, n)) > 0.999) return;
    }
    uniqueAxes.push(n);
  };

  for (const f of s.faces) {
    if (f.length >= 3) pushAxis(newell(s.verts, f));
  }
  for (const ax of uniqueAxes) {
    if (separated(lo, hi, s.verts, ax, eps)) return false;
  }

  // Unique solid edges crossed with the 3 AABB world axes (exact SAT!)
  const boxAxes: V3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const edges: V3[] = [];
  const seenEdge = new Set<string>();
  for (const f of s.faces) {
    for (let i = 0; i < f.length; i++) {
      const ia = f[i];
      const ib = f[(i + 1) % f.length];
      const key = ia < ib ? `${ia}:${ib}` : `${ib}:${ia}`;
      if (seenEdge.has(key)) continue;
      seenEdge.add(key);
      const ed = norm(sub(s.verts[ib], s.verts[ia]));
      if (!ed) continue;
      if (edges.some((e) => Math.abs(dot(e, ed)) > 0.999)) continue;
      edges.push(ed);
    }
  }
  for (const ed of edges) {
    for (const ba of boxAxes) {
      const ax = norm(cross(ba, ed));
      if (ax && separated(lo, hi, s.verts, ax, eps)) return false;
    }
  }
  return true;
}

/**
 * Estimates the highest walkable surface Y of a convex solid under a player footprint [px±r, pz±r].
 * Used for smooth landing on wedges, gables, rotated slabs, and clipped brushes.
 */
export function convexSurfaceY(px: number, pz: number, r: number, s: Solid, fallbackY: number): number {
  const planes = convexPlanes(s);
  if (!planes.length) return fallbackY;

  const samplePts: [number, number][] = [
    [px, pz],
    [px - r, pz - r],
    [px + r, pz - r],
    [px - r, pz + r],
    [px + r, pz + r]
  ];
  let best = -Infinity;
  for (const [sx, sz] of samplePts) {
    // Intersect vertical line (x=sx, z=sz) with convex polyhedron half-spaces: n.x*sx + n.y*y + n.z*sz <= d
    let yLo = -Infinity;
    let yHi = Infinity;
    let ok = true;
    for (const p of planes) {
      const rhs = p.d - (p.n[0] * sx + p.n[2] * sz);
      if (Math.abs(p.n[1]) < 1e-5) {
        if (rhs < -0.05) {
          ok = false;
          break;
        }
      } else if (p.n[1] > 0) {
        yHi = Math.min(yHi, rhs / p.n[1]);
      } else {
        yLo = Math.max(yLo, rhs / p.n[1]);
      }
    }
    if (ok && yHi >= yLo - 0.05 && Number.isFinite(yHi) && yHi > best) best = yHi;
  }
  return best > -Infinity ? best : fallbackY;
}

/** Returns indices of vertices in `s` that coincide (within `eps`) with world point `target`. */
export function matchingVertexIndices(s: Solid, target: V3, eps = 0.05): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.verts.length; i++) {
    const v = s.verts[i];
    if (Math.hypot(v[0] - target[0], v[1] - target[1], v[2] - target[2]) <= eps) out.push(i);
  }
  return out;
}

/** Deduplicates solid vertices for rendering vertex handles in the editor. */
export function uniqueVertices(s: Solid, eps = 0.05): { pos: V3; indices: number[] }[] {
  const groups: { pos: V3; indices: number[] }[] = [];
  for (let i = 0; i < s.verts.length; i++) {
    const v = s.verts[i];
    const hit = groups.find((g) => Math.hypot(g.pos[0] - v[0], g.pos[1] - v[1], g.pos[2] - v[2]) <= eps);
    if (hit) hit.indices.push(i);
    else groups.push({ pos: [...v] as V3, indices: [i] });
  }
  return groups;
}
