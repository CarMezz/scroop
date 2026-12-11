import type { V3 } from './types';

/** Geometry helpers in Three space (Y-up). Sizes are full extents, positions are centers. */
export interface Part {
  pos: V3;
  size: V3;
}

const fromRange = (lo: V3, hi: V3): Part => ({
  pos: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2],
  size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]
});

export const snapTo = (v: number, g: number): number => Math.round(v / g) * g;

/** Splits a box into six walls of thickness t (floor, ceiling, 4 walls) without overlap. */
export function hollowParts(pos: V3, size: V3, t: number): Part[] | null {
  t = Math.round(t);
  if (!(t >= 1) || size.some((s) => s <= 2 * t)) return null;
  const lo = pos.map((p, i) => p - size[i] / 2) as V3;
  const hi = pos.map((p, i) => p + size[i] / 2) as V3;
  return [
    fromRange([lo[0], lo[1], lo[2]], [hi[0], lo[1] + t, hi[2]]),
    fromRange([lo[0], hi[1] - t, lo[2]], [hi[0], hi[1], hi[2]]),
    fromRange([lo[0], lo[1] + t, lo[2]], [lo[0] + t, hi[1] - t, hi[2]]),
    fromRange([hi[0] - t, lo[1] + t, lo[2]], [hi[0], hi[1] - t, hi[2]]),
    fromRange([lo[0] + t, lo[1] + t, lo[2]], [hi[0] - t, hi[1] - t, lo[2] + t]),
    fromRange([lo[0] + t, lo[1] + t, hi[2] - t], [hi[0] - t, hi[1] - t, hi[2]])
  ];
}

/** Staircase filling the box. dir: 0 = rises toward +X, 1 = +Z, 2 = -X, 3 = -Z (Three space). */
export function stairsParts(pos: V3, size: V3, dir: number, stepH: number): Part[] {
  const axis = dir % 2 === 0 ? 0 : 2;
  const sign = dir === 0 || dir === 1 ? 1 : -1;
  const lo = pos.map((p, i) => p - size[i] / 2) as V3;
  const hi = pos.map((p, i) => p + size[i] / 2) as V3;
  const run = size[axis];
  const n = Math.max(2, Math.min(128, Math.round(size[1] / Math.max(1, stepH)), Math.floor(run)));
  const parts: Part[] = [];
  for (let i = 0; i < n; i++) {
    const r0 = Math.round((i * run) / n);
    const r1 = Math.round(((i + 1) * run) / n);
    if (r1 <= r0) continue;
    const a: V3 = [...lo];
    const b: V3 = [...hi];
    if (sign > 0) {
      a[axis] = lo[axis] + r0;
      b[axis] = lo[axis] + r1;
    } else {
      a[axis] = hi[axis] - r1;
      b[axis] = hi[axis] - r0;
    }
    b[1] = lo[1] + Math.max(1, Math.round(((i + 1) * size[1]) / n));
    parts.push(fromRange(a, b));
  }
  return parts;
}

/** Quarter turns about a vertical axis through pivot [x, z]: (dx, dz) -> (dz, -dx). */
export function rotateBox90(pos: V3, size: V3, pivot: [number, number], steps: number): Part {
  let dx = pos[0] - pivot[0];
  let dz = pos[2] - pivot[1];
  let sx = size[0];
  let sz = size[2];
  for (let i = ((steps % 4) + 4) % 4; i > 0; i--) {
    [dx, dz] = [dz, -dx];
    [sx, sz] = [sz, sx];
  }
  return { pos: [pivot[0] + dx, pos[1], pivot[1] + dz], size: [sx, size[1], sz] };
}

export function boundsOf(items: Part[]): { lo: V3; hi: V3 } | null {
  if (!items.length) return null;
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const it of items)
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], it.pos[i] - it.size[i] / 2);
      hi[i] = Math.max(hi[i], it.pos[i] + it.size[i] / 2);
    }
  return { lo, hi };
}
