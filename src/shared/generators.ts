import { aabbIntersectsConvex, convexSurfaceY } from './collision';
import { dispSide, makeDisplacement, rotateEulerYXZ, sampleDisplacement, solidToNormalizedPolys, worldSolidForBrush } from './geometry';
import { fromRange, hollowParts, toRange } from './ops';
import { Brush, defOf, Entity, fromSource, SceneData, V3 } from './types';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let genSeq = 0;
const gid = (p: string): string => `${p}${Date.now().toString(36)}${(++genSeq).toString(36)}`;

/**
 * Generates a multi-segment curved semicircular archway as convex polygon brushes.
 */
export function curvedArchParts(
  pos: V3,
  size: V3,
  segments = 6,
  thickness = 24,
  axis: 'x' | 'z' = 'x'
): Brush[] {
  const segs = Math.max(3, Math.min(24, Math.round(segments)));
  const span = axis === 'x' ? size[0] : size[2];
  const depth = axis === 'x' ? size[2] : size[0];
  const outerR = Math.max(thickness + 8, span / 2);
  const innerR = Math.max(8, outerR - Math.max(4, thickness));
  const baseY = pos[1] - size[1] / 2;
  const maxRise = Math.max(16, size[1]);
  const riseScale = Math.min(1.5, maxRise / outerR);
  const brushes: Brush[] = [];
  const grp = gid('carch');

  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI;
    const a1 = ((i + 1) / segs) * Math.PI;
    const ring = (r: number, a: number, yScale: number, d: number): V3 => {
      const horiz = -Math.cos(a) * r;
      const vert = baseY + Math.sin(a) * r * yScale;
      return axis === 'x' ? [pos[0] + horiz, vert, pos[2] + d] : [pos[0] + d, vert, pos[2] + horiz];
    };
    const hd = depth / 2;
    const verts: V3[] = [
      ring(outerR, a0, riseScale, -hd),
      ring(outerR, a1, riseScale, -hd),
      ring(innerR, a1, riseScale, -hd),
      ring(innerR, a0, riseScale, -hd),
      ring(outerR, a0, riseScale, hd),
      ring(outerR, a1, riseScale, hd),
      ring(innerR, a1, riseScale, hd),
      ring(innerR, a0, riseScale, hd)
    ];
    const faces = [
      [0, 1, 2, 3],
      [7, 6, 5, 4],
      [0, 4, 5, 1],
      [3, 2, 6, 7],
      [0, 3, 7, 4],
      [1, 5, 6, 2]
    ];
    const norm = solidToNormalizedPolys({ verts, faces });
    if (!norm) continue;
    brushes.push({
      id: gid('ca'),
      pos: norm.pos,
      size: norm.size,
      material: 'BRICK/BRICKWALL003A',
      shape: 'box',
      polys: norm.polys,
      group: grp,
      ent: { classname: 'func_detail', props: {}, outputs: '' }
    });
  }
  return brushes;
}

/**
 * Generates a spiral staircase out of convex wedge-step brushes.
 */
export function spiralStairsParts(
  center: V3,
  outerRadius: number,
  innerRadius: number,
  height: number,
  steps = 16,
  turns = 1,
  clockwise = true
): Brush[] {
  const n = Math.max(4, Math.min(64, Math.round(steps)));
  const rOut = Math.max(24, outerRadius);
  const rIn = Math.max(4, Math.min(rOut - 12, innerRadius));
  const stepH = Math.max(4, height / n);
  const dAng = ((turns * Math.PI * 2) / n) * (clockwise ? -1 : 1);
  const grp = gid('spiral');
  const brushes: Brush[] = [];

  for (let i = 0; i < n; i++) {
    const a0 = i * dAng;
    const a1 = (i + 1) * dAng * 1.02 - i * dAng * 0.02 + 0;
    const angA = a0;
    const angB = a0 + dAng * 1.04;
    const y0 = center[1] + i * stepH;
    const y1 = y0 + stepH;
    const pt = (r: number, a: number, y: number): V3 => [
      center[0] + Math.cos(a) * r,
      y,
      center[2] + Math.sin(a) * r
    ];
    const verts: V3[] = [
      pt(rIn, angA, y0), pt(rOut, angA, y0), pt(rOut, angB, y0), pt(rIn, angB, y0),
      pt(rIn, angA, y1), pt(rOut, angA, y1), pt(rOut, angB, y1), pt(rIn, angB, y1)
    ];
    void a1;
    const faces = [
      [0, 1, 2, 3],
      [7, 6, 5, 4],
      [0, 4, 5, 1],
      [1, 5, 6, 2],
      [2, 6, 7, 3],
      [3, 7, 4, 0]
    ];
    const norm = solidToNormalizedPolys({ verts, faces });
    if (!norm) continue;
    brushes.push({
      id: gid('sp'),
      pos: norm.pos,
      size: norm.size,
      material: 'CONCRETE/CONCRETEFLOOR001A',
      shape: 'box',
      polys: norm.polys,
      group: grp,
      ent: { classname: 'func_detail', props: {}, outputs: '' }
    });
  }
  return brushes;
}

/** Creates an oriented cylindrical pipe brush between two Source-space points. */
export function pipeBrushBetween(
  aSource: V3,
  bSource: V3,
  radius = 16,
  sides = 8,
  material = 'METAL/METALWALL001A'
): Brush | null {
  const a = fromSource(aSource);
  const b = fromSource(bSource);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 2) return null;
  const r = Math.max(2, radius);
  const n = Math.max(6, Math.min(24, Math.round(sides)));

  // Orthonormal basis with axis = normalized (b - a)
  const axis: V3 = [dx / len, dy / len, dz / len];
  const ref: V3 = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const cross = (u: V3, v: V3): V3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const normV = (u: V3): V3 => {
    const l = Math.hypot(u[0], u[1], u[2]) || 1;
    return [u[0] / l, u[1] / l, u[2] / l];
  };
  const u = normV(cross(axis, ref));
  const v = normV(cross(axis, u));

  const verts: V3[] = [];
  for (const end of [a, b]) {
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2;
      const cs = Math.cos(ang) * r;
      const sn = Math.sin(ang) * r;
      verts.push([end[0] + u[0] * cs + v[0] * sn, end[1] + u[1] * cs + v[1] * sn, end[2] + u[2] * cs + v[2] * sn]);
    }
  }
  const faces: number[][] = [
    Array.from({ length: n }, (_, i) => i),
    Array.from({ length: n }, (_, i) => n + i)
  ];
  for (let i = 0; i < n; i++) faces.push([i, (i + 1) % n, n + ((i + 1) % n), n + i]);
  const norm = solidToNormalizedPolys({ verts, faces });
  if (!norm) return null;
  return {
    id: gid('pip'),
    pos: norm.pos,
    size: norm.size,
    material,
    shape: 'box',
    polys: norm.polys,
    ent: { classname: 'func_detail', props: {}, outputs: '' }
  };
}

/** Duplicates a selection of brushes & entities in a radial / helical array around `center` (Three Y-up). */
export function radialArray(
  brushes: Brush[],
  entities: Entity[],
  center: V3,
  count: number,
  totalAngleDeg = 360,
  stepY = 0
): { brushes: Brush[]; entities: Entity[] } {
  const n = Math.max(2, Math.min(64, Math.round(count)));
  const outB: Brush[] = [];
  const outE: Entity[] = [];
  const isFullCircle = Math.abs(Math.abs(totalAngleDeg) - 360) < 0.01;
  const stepDeg = isFullCircle ? totalAngleDeg / n : totalAngleDeg / Math.max(1, n - 1);

  for (let k = 1; k < n; k++) {
    const deg = k * stepDeg;
    const dy = k * stepY;
    for (const b of brushes) {
      const rel: V3 = [b.pos[0] - center[0], b.pos[1] - center[1], b.pos[2] - center[2]];
      const rp = rotateEulerYXZ(rel, [0, deg, 0]);
      const baseRot: V3 = b.rot ? [b.rot[0], b.rot[1] + deg, b.rot[2]] : [0, deg, 0];
      outB.push({
        ...b,
        id: gid('rb'),
        pos: [Math.round((center[0] + rp[0]) * 100) / 100, Math.round((center[1] + rp[1] + dy) * 100) / 100, Math.round((center[2] + rp[2]) * 100) / 100],
        rot: baseRot,
        ...(b.faceMats ? { faceMats: { ...b.faceMats } } : {}),
        ...(b.ent ? { ent: { classname: b.ent.classname, props: { ...b.ent.props }, outputs: b.ent.outputs } } : {})
      });
    }
    for (const e of entities) {
      const rel: V3 = [e.pos[0] - center[0], e.pos[1] - center[1], e.pos[2] - center[2]];
      const rp = rotateEulerYXZ(rel, [0, deg, 0]);
      const props = { ...e.props };
      if (props.angles) {
        const ang = props.angles.split(/\s+/).map(Number);
        if (ang.length === 3 && ang.every(Number.isFinite)) {
          props.angles = `${ang[0]} ${Math.round(((ang[1] + deg) % 360 + 360) % 360)} ${ang[2]}`;
        }
      }
      outE.push({
        ...e,
        id: gid('re'),
        pos: [Math.round((center[0] + rp[0]) * 100) / 100, Math.round((center[1] + rp[1] + dy) * 100) / 100, Math.round((center[2] + rp[2]) * 100) / 100],
        props
      });
    }
  }
  return { brushes: outB, entities: outE };
}

/**
 * Generates a strip of displacement brushes along a piecewise polyline/spline with
 * painted edge blend alphas (0 at center road, 255 at outer shoulders).
 */
export function splineRoadDisplacements(
  points: V3[],
  width = 256,
  power: 2 | 3 | 4 = 2,
  material = 'NATURE/DIRTFLOOR001A'
): Brush[] {
  if (points.length < 2) return [];
  const n = dispSide(power);
  const out: Brush[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    const mid: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 8, (a[2] + b[2]) / 2];
    const len = Math.max(32, Math.hypot(b[0] - a[0], b[2] - a[2]));
    const yaw = (Math.atan2(-(b[2] - a[2]), b[0] - a[0]) * 180) / Math.PI;
    const heights = new Array<number>(n * n).fill(0);
    const alphas = new Array<number>(n * n).fill(0);
    for (let r = 0; r < n; r++) {
      const v = r / (n - 1);
      const edge = Math.abs(v - 0.5) * 2; // 0 center, 1 edge
      const alphaVal = Math.round(Math.max(0, Math.min(255, Math.pow(edge, 1.5) * 255)));
      const crown = Math.round((1 - edge * edge) * 6 * 10) / 10;
      for (let c = 0; c < n; c++) {
        heights[r * n + c] = crown;
        alphas[r * n + c] = alphaVal;
      }
    }
    out.push({
      id: gid('road'),
      pos: mid,
      size: [Math.round(len), 16, Math.round(Math.max(64, width))],
      material,
      shape: 'box',
      ...(Math.abs(yaw) > 0.5 ? { rot: [0, Math.round(yaw * 100) / 100, 0] } : {}),
      disp: { power, heights, alphas }
    });
  }
  return out;
}

/**
 * Converts a grayscale heightmap (`w*h` bytes, 0..255) into a seamlessly stitched
 * `tilesX × tilesZ` displacement brush grid spanning `[boundsMin, boundsMax]` (Three Y-up).
 */
export function heightmapToDisplacements(
  w: number,
  h: number,
  gray: Uint8Array,
  boundsMin: V3,
  boundsMax: V3,
  tilesX = 2,
  tilesZ = 2,
  power: 2 | 3 | 4 = 2,
  material = 'NATURE/GRASSFLOOR002A'
): Brush[] {
  const tx = Math.max(1, Math.min(8, Math.round(tilesX)));
  const tz = Math.max(1, Math.min(8, Math.round(tilesZ)));
  const n = dispSide(power);
  const totalX = Math.max(64, boundsMax[0] - boundsMin[0]);
  const totalY = Math.max(16, boundsMax[1] - boundsMin[1]);
  const totalZ = Math.max(64, boundsMax[2] - boundsMin[2]);
  const tileW = totalX / tx;
  const tileD = totalZ / tz;
  const slabH = 16;

  const sampleGray = (u01: number, v01: number): number => {
    if (w < 1 || h < 1 || gray.length < w * h) return 0;
    const x = Math.max(0, Math.min(1, u01)) * (w - 1);
    const y = Math.max(0, Math.min(1, v01)) * (h - 1);
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(w - 1, x0 + 1);
    const y1 = Math.min(h - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    const g00 = gray[y0 * w + x0] / 255;
    const g10 = gray[y0 * w + x1] / 255;
    const g01 = gray[y1 * w + x0] / 255;
    const g11 = gray[y1 * w + x1] / 255;
    return (1 - fy) * ((1 - fx) * g00 + fx * g10) + fy * ((1 - fx) * g01 + fx * g11);
  };

  const out: Brush[] = [];
  for (let iz = 0; iz < tz; iz++) {
    for (let ix = 0; ix < tx; ix++) {
      const loX = boundsMin[0] + ix * tileW;
      const hiX = loX + tileW;
      const loZ = boundsMin[2] + iz * tileD;
      const hiZ = loZ + tileD;
      const heights: number[] = [];
      for (let row = 0; row < n; row++) {
        const vLocal = row / (n - 1);
        const vGlobal = (iz + vLocal) / tz;
        for (let col = 0; col < n; col++) {
          const uLocal = col / (n - 1);
          const uGlobal = (ix + uLocal) / tx;
          heights.push(Math.round(sampleGray(uGlobal, vGlobal) * totalY * 10) / 10);
        }
      }
      out.push({
        id: gid('hm'),
        pos: [(loX + hiX) / 2, boundsMin[1] - slabH / 2, (loZ + hiZ) / 2],
        size: [Math.round(tileW), slabH, Math.round(tileD)],
        material,
        shape: 'box',
        disp: { power, heights }
      });
    }
  }
  return out;
}

/**
 * Drops a point entity/prop vertically downward onto the nearest supporting brush surface
 * (including ramps, rotated solids, and displacement terrain).
 */
export function dropPointToSurface(
  pos: V3,
  halfHeight: number,
  scene: SceneData,
  ignoreIds?: Set<string>
): V3 {
  const startY = pos[1] - halfHeight;
  let bestTop = -Infinity;
  for (const b of scene.brushes) {
    if (ignoreIds?.has(b.id)) continue;
    if (b.ent && (b.ent.classname.startsWith('trigger_') || b.ent.classname === 'func_areaportal')) continue;
    const { lo, hi } = toRange(b);
    if (pos[0] < lo[0] - 0.5 || pos[0] > hi[0] + 0.5 || pos[2] < lo[2] - 0.5 || pos[2] > hi[2] + 0.5) continue;

    let surfY = hi[1];
    if (b.disp && b.shape === 'box') {
      const u = (pos[0] - lo[0]) / Math.max(1, hi[0] - lo[0]);
      const v = (pos[2] - lo[2]) / Math.max(1, hi[2] - lo[2]);
      surfY = hi[1] + sampleDisplacement(b.disp, u, v);
    } else if (b.shape !== 'box' || b.polys || (b.rot && b.rot.some((x) => Math.abs(x) > 1e-3))) {
      const solid = worldSolidForBrush(b);
      surfY = convexSurfaceY(pos[0], pos[2], 2, solid, hi[1]);
    }
    if (surfY <= startY + 24 && surfY > bestTop) {
      bestTop = surfY;
    }
  }
  if (!Number.isFinite(bestTop)) return pos;
  return [pos[0], Math.round((bestTop + halfHeight) * 100) / 100, pos[2]];
}

/** Scatters non-overlapping prop entities across target brushes (respects displacements & slopes). */
export function scatterPropsOnBrushes(
  targets: Brush[],
  model: string,
  count: number,
  minDist = 48,
  seed = 1,
  alignNormal = false,
  classname: 'prop_static' | 'prop_physics' = 'prop_static'
): Entity[] {
  if (!targets.length || count <= 0) return [];
  const rng = mulberry32(seed);
  const placed: Entity[] = [];
  const minD2 = Math.max(4, minDist) ** 2;
  const maxAttempts = Math.min(2000, count * 20);
  const cleanModel = model.trim() || 'models/props_c17/oildrum001.mdl';

  for (let attempt = 0; attempt < maxAttempts && placed.length < count; attempt++) {
    const b = targets[Math.floor(rng() * targets.length)];
    const { lo, hi } = toRange(b);
    const pad = Math.min(16, (hi[0] - lo[0]) * 0.1, (hi[2] - lo[2]) * 0.1);
    const px = lo[0] + pad + rng() * Math.max(1, hi[0] - lo[0] - 2 * pad);
    const pz = lo[2] + pad + rng() * Math.max(1, hi[2] - lo[2] - 2 * pad);
    let py = hi[1] + 2;
    let pitch = 0;
    let roll = 0;
    if (b.disp && b.shape === 'box') {
      const u = (px - lo[0]) / Math.max(1, hi[0] - lo[0]);
      const v = (pz - lo[2]) / Math.max(1, hi[2] - lo[2]);
      py = hi[1] + sampleDisplacement(b.disp, u, v) + 2;
      if (alignNormal) {
        const hx = sampleDisplacement(b.disp, Math.min(1, u + 0.04), v) - sampleDisplacement(b.disp, Math.max(0, u - 0.04), v);
        const hz = sampleDisplacement(b.disp, u, Math.min(1, v + 0.04)) - sampleDisplacement(b.disp, u, Math.max(0, v - 0.04));
        pitch = Math.round((Math.atan2(hx, (hi[0] - lo[0]) * 0.08) * 180) / Math.PI);
        roll = Math.round((Math.atan2(hz, (hi[2] - lo[2]) * 0.08) * 180) / Math.PI);
      }
    }
    if (placed.some((e) => (e.pos[0] - px) ** 2 + (e.pos[2] - pz) ** 2 < minD2)) continue;
    const yaw = Math.round(rng() * 360);
    placed.push({
      id: gid('sc'),
      classname,
      pos: [Math.round(px), Math.round(py), Math.round(pz)],
      size: [16, 16, 16],
      props: {
        ...defOf(classname).props,
        model: cleanModel,
        angles: `${pitch} ${yaw} ${roll}`
      },
      outputs: ''
    });
  }
  return placed;
}

/**
 * Deterministic procedural sealed level generator (zero AI, seed-based).
 * Produces connected rooms with matching doorways, func_door + buttons, lighting,
 * props, player spawn, and AI info_node entities — guaranteed sealed from the void!
 */
export function generateProceduralMap(
  kind: 'bunker' | 'facility' | 'catacombs' | 'courtyard',
  seed = 42,
  roomCount = 4
): SceneData {
  const rng = mulberry32(seed);
  const count = Math.max(2, Math.min(10, Math.round(roomCount)));
  const brushes: Brush[] = [];
  const entities: Entity[] = [];
  const t = 16;
  const doorW = 64;
  const doorH = 112;

  const palette =
    kind === 'facility'
      ? { floor: 'TILE/TILEFLOOR001A', wall: 'CONCRETE/CONCRETEWALL001A', ceil: 'METAL/METALFLOOR001A', warm: '170 215 255 240', sky: 'sky_day01_04', title: 'Research Facility' }
      : kind === 'catacombs'
        ? { floor: 'NATURE/DIRTFLOOR001A', wall: 'BRICK/BRICKWALL003A', ceil: 'CONCRETE/CONCRETEWALL001A', warm: '255 155 85 180', sky: 'sky_black_nofog', title: 'Old Catacombs' }
        : kind === 'courtyard'
          ? { floor: 'NATURE/GRASSFLOOR002A', wall: 'BRICK/BRICKWALL003A', ceil: 'TOOLS/TOOLSSKYBOX', warm: '255 240 200 260', sky: 'sky_day01_01', title: 'Courtyard Sector' }
          : { floor: 'CONCRETE/CONCRETEFLOOR001A', wall: 'CONCRETE/CONCRETEWALL001A', ceil: 'METAL/METALWALL001A', warm: '255 190 120 220', sky: 'sky_day02_05', title: 'Subterranean Bunker' };

  const roomW = 320;
  const roomH = kind === 'courtyard' ? 288 : 192;
  const addRoom = (cx: number, cz: number, d: number, openNorth: boolean, openSouth: boolean, isCourtyard: boolean): void => {
    const loX = cx - roomW / 2;
    const hiX = cx + roomW / 2;
    const loZ = cz - d / 2;
    const hiZ = cz + d / 2;
    const loY = -t;
    const hiY = roomH;

    // Floor & ceiling
    const fl = fromRange([loX, loY, loZ], [hiX, 0, hiZ]);
    brushes.push({ id: gid('fl'), pos: fl.pos, size: fl.size, material: palette.floor, shape: 'box' });
    const cl = fromRange([loX, hiY - t, loZ], [hiX, hiY, hiZ]);
    brushes.push({ id: gid('cl'), pos: cl.pos, size: cl.size, material: isCourtyard ? 'TOOLS/TOOLSSKYBOX' : palette.ceil, shape: 'box' });

    // West & East solid walls
    const ww = fromRange([loX, 0, loZ], [loX + t, hiY - t, hiZ]);
    brushes.push({ id: gid('ww'), pos: ww.pos, size: ww.size, material: palette.wall, shape: 'box' });
    const ew = fromRange([hiX - t, 0, loZ], [hiX, hiY - t, hiZ]);
    brushes.push({ id: gid('ew'), pos: ew.pos, size: ew.size, material: palette.wall, shape: 'box' });

    // South (-Z) & North (+Z) walls with optional centered doorway
    const makeZWall = (z0: number, z1: number, hasDoor: boolean): void => {
      if (!hasDoor) {
        const w = fromRange([loX + t, 0, z0], [hiX - t, hiY - t, z1]);
        brushes.push({ id: gid('zw'), pos: w.pos, size: w.size, material: palette.wall, shape: 'box' });
        return;
      }
      const left = fromRange([loX + t, 0, z0], [cx - doorW / 2, hiY - t, z1]);
      const right = fromRange([cx + doorW / 2, 0, z0], [hiX - t, hiY - t, z1]);
      const lintel = fromRange([cx - doorW / 2, doorH, z0], [cx + doorW / 2, hiY - t, z1]);
      for (const p of [left, right, lintel]) {
        brushes.push({ id: gid('dw'), pos: p.pos, size: p.size, material: palette.wall, shape: 'box' });
      }
    };
    makeZWall(loZ, loZ + t, openSouth);
    makeZWall(hiZ - t, hiZ, openNorth);
  };

  let curZ = 0;
  for (let i = 0; i < count; i++) {
    const depth = 256 + Math.round(rng() * 2) * 64;
    const cz = curZ + depth / 2;
    const hasSouth = i > 0;
    const hasNorth = i < count - 1;
    const isSky = kind === 'courtyard' && i > 0 && i < count - 1;
    addRoom(0, cz, depth, hasNorth, hasSouth, isSky);

    // Light + info_node
    const useAlt = i % 2 === 1;
    entities.push({
      id: gid('lt'),
      classname: isSky ? 'light_environment' : 'light',
      pos: [0, isSky ? roomH - 48 : roomH - 36, cz],
      size: [16, 16, 16],
      props: isSky
        ? { ...defOf('light_environment').props, _light: palette.warm, pitch: '-50' }
        : { ...defOf('light').props, _light: useAlt ? '130 190 255 210' : palette.warm },
      outputs: ''
    });
    entities.push({
      id: gid('nd'),
      classname: 'info_node',
      pos: [0, 8, cz],
      size: [16, 16, 16],
      props: {},
      outputs: ''
    });

    if (i === 0) {
      entities.push({
        id: gid('sp'),
        classname: 'info_player_start',
        pos: [0, 16, cz - depth / 4],
        size: [16, 16, 16],
        props: { angles: '0 270 0' },
        outputs: ''
      });
    } else if (i === count - 1) {
      entities.push({
        id: gid('wp'),
        classname: 'weapon_smg1',
        pos: [0, 16, cz],
        size: [16, 16, 16],
        props: {},
        outputs: ''
      });
    } else {
      const propModels = [
        'models/props_c17/oildrum001.mdl',
        'models/props_junk/wood_crate001a.mdl',
        'models/props_c17/concrete_barrier001a.mdl'
      ];
      entities.push({
        id: gid('pr'),
        classname: 'prop_static',
        pos: [rng() > 0.5 ? -96 : 96, 16, cz],
        size: [16, 16, 16],
        props: { model: propModels[Math.floor(rng() * propModels.length)], angles: `0 ${Math.round(rng() * 360)} 0`, solid: '6' },
        outputs: ''
      });
    }

    // Add interactive door + button between rooms
    if (hasNorth) {
      const doorName = `proc_door_${i}`;
      const doorZ = curZ + depth;
      const dPart = fromRange([-doorW / 2, 0, doorZ - 4], [doorW / 2, doorH, doorZ + 4]);
      brushes.push({
        id: gid('dr'),
        pos: dPart.pos,
        size: dPart.size,
        material: 'METAL/METALWALL001A',
        shape: 'box',
        ent: { classname: 'func_door', props: { targetname: doorName, movedir: '-90 0 0', speed: '130', wait: '-1', spawnflags: '0' }, outputs: '' }
      });
      const bPart = fromRange([-doorW / 2 - 28, 40, doorZ - t - 8], [-doorW / 2 - 8, 68, doorZ - t]);
      brushes.push({
        id: gid('bt'),
        pos: bPart.pos,
        size: bPart.size,
        material: 'LIGHTS/WHITE001',
        shape: 'box',
        ent: { classname: 'func_button', props: { spawnflags: '1025', speed: '40', wait: '2' }, outputs: `OnPressed,${doorName},Open,,0,-1` }
      });
    }
    curZ += depth;
  }

  // Fallback helper reference so import stays used
  void hollowParts;
  void aabbIntersectsConvex;
  void makeDisplacement;
  return {
    version: 2,
    meta: { skyname: palette.sky, title: `${palette.title} #${seed}` },
    brushes,
    entities
  };
}
