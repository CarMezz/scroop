import type { Shape, V3 } from './types';

/** Geometry helpers in Three space (Y-up). Sizes are full extents, positions are centers. */
export interface Part {
  pos: V3;
  size: V3;
}

export interface ShapedPart extends Part {
  shape: Shape;
  material?: string;
}

export const fromRange = (lo: V3, hi: V3): Part => ({
  pos: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2],
  size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]
});

export const toRange = (p: Part): { lo: V3; hi: V3 } => ({
  lo: [p.pos[0] - p.size[0] / 2, p.pos[1] - p.size[1] / 2, p.pos[2] - p.size[2] / 2],
  hi: [p.pos[0] + p.size[0] / 2, p.pos[1] + p.size[1] / 2, p.pos[2] + p.size[2] / 2]
});

export const snapTo = (v: number, g: number): number => Math.round(v / g) * g;

export type HollowMode = 'closed' | 'open_top' | 'corridor_x' | 'corridor_z';

/**
 * Splits a box into walls of thickness t without overlap:
 * - 'closed': floor + ceiling + 4 walls (6 brushes)
 * - 'open_top': floor + 4 walls (5 brushes — courtyard / pit)
 * - 'corridor_x': floor + ceiling + 2 walls along X (4 brushes — open hallway ends at -X/+X)
 * - 'corridor_z': floor + ceiling + 2 walls along Z (4 brushes — open hallway ends at -Z/+Z)
 */
export function hollowParts(pos: V3, size: V3, t: number, mode: HollowMode = 'closed'): Part[] | null {
  t = Math.round(t);
  if (!(t >= 1) || size.some((s) => s <= 2 * t)) return null;
  const lo = pos.map((p, i) => p - size[i] / 2) as V3;
  const hi = pos.map((p, i) => p + size[i] / 2) as V3;

  if (mode === 'corridor_x') {
    return [
      fromRange([lo[0], lo[1], lo[2]], [hi[0], lo[1] + t, hi[2]]),
      fromRange([lo[0], hi[1] - t, lo[2]], [hi[0], hi[1], hi[2]]),
      fromRange([lo[0], lo[1] + t, lo[2]], [hi[0], hi[1] - t, lo[2] + t]),
      fromRange([lo[0], lo[1] + t, hi[2] - t], [hi[0], hi[1] - t, hi[2]])
    ];
  }
  if (mode === 'corridor_z') {
    return [
      fromRange([lo[0], lo[1], lo[2]], [hi[0], lo[1] + t, hi[2]]),
      fromRange([lo[0], hi[1] - t, lo[2]], [hi[0], hi[1], hi[2]]),
      fromRange([lo[0], lo[1] + t, lo[2]], [lo[0] + t, hi[1] - t, hi[2]]),
      fromRange([hi[0] - t, lo[1] + t, lo[2]], [hi[0], hi[1] - t, hi[2]])
    ];
  }
  const topY = mode === 'open_top' ? hi[1] : hi[1] - t;
  const out: Part[] = [fromRange([lo[0], lo[1], lo[2]], [hi[0], lo[1] + t, hi[2]])];
  if (mode === 'closed') out.push(fromRange([lo[0], hi[1] - t, lo[2]], [hi[0], hi[1], hi[2]]));
  out.push(
    fromRange([lo[0], lo[1] + t, lo[2]], [lo[0] + t, topY, hi[2]]),
    fromRange([hi[0] - t, lo[1] + t, lo[2]], [hi[0], topY, hi[2]]),
    fromRange([lo[0] + t, lo[1] + t, lo[2]], [hi[0] - t, topY, lo[2] + t]),
    fromRange([lo[0] + t, lo[1] + t, hi[2] - t], [hi[0] - t, topY, hi[2]])
  );
  return out;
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

/** Wedge shape matching a Three-space stairs direction (0=+X, 1=+Z, 2=-X, 3=-Z) for smooth playerclip ramps. */
export function stairsRampShape(threeDir: number): Shape {
  // wedge0 rises +X, wedge1 rises -Z (Source +Y), wedge2 rises -X, wedge3 rises +Z (Source -Y)
  if (threeDir === 0) return 'wedge0';
  if (threeDir === 3) return 'wedge1';
  if (threeDir === 2) return 'wedge2';
  return 'wedge3';
}

/**
 * Safe axis-aligned CSG box subtraction: carves `cutter` out of `target`, returning 0..6
 * exact, non-overlapping axis-aligned boxes with zero micro-brush artifacts!
 */
export function subtractBox(target: Part, cutter: Part): Part[] {
  const { lo: tLo, hi: tHi } = toRange(target);
  const { lo: cLo, hi: cHi } = toRange(cutter);
  const iLo: V3 = [Math.max(tLo[0], cLo[0]), Math.max(tLo[1], cLo[1]), Math.max(tLo[2], cLo[2])];
  const iHi: V3 = [Math.min(tHi[0], cHi[0]), Math.min(tHi[1], cHi[1]), Math.min(tHi[2], cHi[2])];
  if (iHi[0] - iLo[0] < 0.5 || iHi[1] - iLo[1] < 0.5 || iHi[2] - iLo[2] < 0.5) return [target];

  const out: Part[] = [];
  const push = (a: V3, b: V3): void => {
    if (b[0] - a[0] >= 1 && b[1] - a[1] >= 1 && b[2] - a[2] >= 1) out.push(fromRange(a, b));
  };
  // Left & Right slabs along X
  push([tLo[0], tLo[1], tLo[2]], [iLo[0], tHi[1], tHi[2]]);
  push([iHi[0], tLo[1], tLo[2]], [tHi[0], tHi[1], tHi[2]]);
  // Bottom & Top slabs along Y (clamped to X overlap)
  push([iLo[0], tLo[1], tLo[2]], [iHi[0], iLo[1], tHi[2]]);
  push([iLo[0], iHi[1], tLo[2]], [iHi[0], tHi[1], tHi[2]]);
  // Front & Back slabs along Z (clamped to XY overlap)
  push([iLo[0], iLo[1], tLo[2]], [iHi[0], iHi[1], iLo[2]]);
  push([iLo[0], iLo[1], iHi[2]], [iHi[0], iHi[1], tHi[2]]);
  return out;
}

/** Splits a box in two equal (grid-snapped) halves along a Three-space axis (0=X, 1=Y, 2=Z). */
export function splitBox(part: Part, axis: 0 | 1 | 2, grid = 1): [Part, Part] | null {
  const { lo, hi } = toRange(part);
  const span = hi[axis] - lo[axis];
  if (span < 2) return null;
  let mid = snapTo((lo[axis] + hi[axis]) / 2, Math.max(1, grid));
  if (mid <= lo[axis] || mid >= hi[axis]) mid = Math.round((lo[axis] + hi[axis]) / 2);
  if (mid <= lo[axis] || mid >= hi[axis]) return null;
  const hi1: V3 = [...hi];
  hi1[axis] = mid;
  const lo2: V3 = [...lo];
  lo2[axis] = mid;
  return [fromRange(lo, hi1), fromRange(lo2, hi)];
}

/**
 * Converts a wall box into an archway (2 pillars + top lintel + 2 angled `wedge_top` haunches).
 * Automatically picks the wider horizontal axis (X or Z) as the arch span.
 */
export function archParts(pos: V3, size: V3, pillarW = 32, bevel = 32): ShapedPart[] | null {
  const spanAxis: 0 | 2 = size[0] >= size[2] ? 0 : 2;
  const span = size[spanAxis];
  const height = size[1];
  const pw = Math.max(8, Math.min(Math.floor(span / 4), Math.round(pillarW)));
  const lintelH = Math.max(8, Math.min(Math.floor(height / 4), pw));
  const openW = span - 2 * pw;
  const openH = height - lintelH;
  if (openW < 16 || openH < 32) return null;
  const bv = Math.min(Math.floor(openW / 2), Math.floor(openH / 2), Math.max(8, Math.round(bevel)));

  const { lo, hi } = toRange({ pos, size });
  const boxAt = (s0: number, s1: number, y0: number, y1: number, shape: Shape = 'box'): ShapedPart => {
    const a: V3 = [...lo];
    const b: V3 = [...hi];
    a[spanAxis] = lo[spanAxis] + s0;
    b[spanAxis] = lo[spanAxis] + s1;
    a[1] = lo[1] + y0;
    b[1] = lo[1] + y1;
    return { ...fromRange(a, b), shape };
  };

  // wedge_top0 has vertical wall at +X; wedge_top2 at -X.
  // wedge_top1 has vertical wall at -Z; wedge_top3 at +Z.
  const leftHaunch: Shape = spanAxis === 0 ? 'wedge_top2' : 'wedge_top1';
  const rightHaunch: Shape = spanAxis === 0 ? 'wedge_top0' : 'wedge_top3';

  const parts: ShapedPart[] = [
    boxAt(0, pw, 0, openH),
    boxAt(span - pw, span, 0, openH),
    boxAt(0, span, openH, height)
  ];
  if (bv >= 8) {
    parts.push(
      boxAt(pw, pw + bv, openH - bv, openH, leftHaunch),
      boxAt(span - pw - bv, span - pw, openH - bv, openH, rightHaunch)
    );
  }
  return parts;
}

/** Snaps a part's min/max corners onto `grid` while preserving minimum size `grid` (or 1). */
export function snapPartToGrid(part: Part, grid: number): Part {
  const g = Math.max(1, grid);
  const { lo, hi } = toRange(part);
  const nLo = lo.map((v) => snapTo(v, g)) as V3;
  const nHi = hi.map((v, i) => Math.max(nLo[i] + g, snapTo(v, g))) as V3;
  return fromRange(nLo, nHi);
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

/** Keys on point entities that store absolute Source-space world positions (e.g. func_useableladder). */
export const SOURCE_POINT_KEYS = ['point0', 'point1'] as const;

export function parseSourceVec(str: string | undefined): V3 | null {
  if (!str) return null;
  const p = str.trim().split(/\s+/).map(Number);
  if (p.length !== 3 || p.some((n) => !Number.isFinite(n))) return null;
  return [p[0], p[1], p[2]];
}

export function formatSourceVec(v: V3): string {
  const f = (n: number): number => {
    const r = Math.round(n * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
  };
  return `${f(v[0])} ${f(v[1])} ${f(v[2])}`;
}

/** Transforms any Source-space endpoint properties (point0, point1) using a Three-space (Y-up) callback. */
export function transformEntPoints(props: Record<string, string>, fn: (threePos: V3) => V3): Record<string, string> {
  let out: Record<string, string> | null = null;
  for (const k of SOURCE_POINT_KEYS) {
    const sv = parseSourceVec(props[k]);
    if (!sv) continue;
    const tp = fn([sv[0], sv[2], -sv[1]]);
    const ns: V3 = [tp[0], -tp[2], tp[1]];
    if (!out) out = { ...props };
    out[k] = formatSourceVec(ns);
  }
  return out ?? props;
}

/** Translates any Source-space endpoint properties (point0, point1) by a Three-space (Y-up) delta. */
export function shiftEntPoints(props: Record<string, string>, dx: number, dy: number, dz: number): Record<string, string> {
  if (dx === 0 && dy === 0 && dz === 0) return props;
  return transformEntPoints(props, (p) => [p[0] + dx, p[1] + dy, p[2] + dz]);
}
