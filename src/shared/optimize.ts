import { newell, solidFor } from './geometry';
import { boundsOf, fromRange, hollowParts, toRange } from './ops';
import {
  Brush,
  defOf,
  effectiveMaterial,
  Entity,
  NODRAW_MAT,
  NON_SEALING,
  SceneData,
  SKY_MAT,
  V3
} from './types';

interface BoxFaceSpec {
  fi: number;
  axis: 0 | 1 | 2;
  sign: -1 | 1;
  u: 0 | 1 | 2;
  v: 0 | 1 | 2;
}

const BOX_FACES: BoxFaceSpec[] = (() => {
  const s = solidFor('box');
  return s.faces.map((f, fi) => {
    const n = newell(s.verts, f);
    const ax: 0 | 1 | 2 = Math.abs(n[0]) > 0.5 ? 0 : Math.abs(n[1]) > 0.5 ? 1 : 2;
    const sign: -1 | 1 = n[ax] >= 0 ? 1 : -1;
    const u: 0 | 1 | 2 = ax === 0 ? 1 : 0;
    const v: 0 | 1 | 2 = ax === 2 ? 1 : 2;
    return { fi, axis: ax, sign, u, v };
  });
})();

const isAxisAlignedSealingBox = (b: Brush): boolean => {
  if (b.ent || b.disp || b.polys || b.shape !== 'box') return false;
  if (b.rot && b.rot.some((r) => Math.abs(r) > 1e-3)) return false;
  const mat = effectiveMaterial(b).toUpperCase();
  if (mat === SKY_MAT || NON_SEALING.has(mat)) return false;
  return true;
};

/** Checks whether rectangle [u0,u1]x[v0,v1] is fully covered by a list of rectangles. */
function rectCovered(u0: number, u1: number, v0: number, v1: number, covers: [number, number, number, number][], eps = 0.25): boolean {
  if (u1 - u0 <= eps || v1 - v0 <= eps) return true;
  for (const [c0, c1, d0, d1] of covers) {
    if (c0 <= u0 + eps && c1 >= u1 - eps && d0 <= v0 + eps && d1 >= v1 - eps) return true;
  }
  // Subdivide against the first overlapping cover rect to handle T-junctions & multiple neighbors.
  for (const [c0, c1, d0, d1] of covers) {
    const iu0 = Math.max(u0, c0);
    const iu1 = Math.min(u1, c1);
    const iv0 = Math.max(v0, d0);
    const iv1 = Math.min(v1, d1);
    if (iu1 - iu0 <= eps || iv1 - iv0 <= eps) continue;
    const pieces: [number, number, number, number][] = [
      [u0, iu0, v0, v1],
      [iu1, u1, v0, v1],
      [iu0, iu1, v0, iv0],
      [iu0, iu1, iv1, v1]
    ];
    return pieces.every(([pu0, pu1, pv0, pv1]) => rectCovered(pu0, pu1, pv0, pv1, covers, eps));
  }
  return false;
}

/**
 * Marks faces on axis-aligned sealing world boxes as `TOOLS/TOOLSNODRAW` whenever they are
 * 100% occluded by adjacent sealing world boxes (reduces lightmap & BSP face bloat!).
 * Never modifies skybox, glass, displacements, entities, or rotated/custom brushes.
 */
export function autoNodrawOccluded(scene: SceneData): { patches: { id: string; faceMats: Record<number, string> }[]; changedFaces: number } {
  const candidates = scene.brushes.filter(isAxisAlignedSealingBox);
  const ranges = candidates.map((b) => ({ b, r: toRange(b) }));
  const patches: { id: string; faceMats: Record<number, string> }[] = [];
  let changedFaces = 0;

  for (const cur of ranges) {
    let nextFaceMats: Record<number, string> | null = null;
    for (const fs of BOX_FACES) {
      const curMat = (cur.b.faceMats?.[fs.fi] ?? cur.b.material).toUpperCase();
      if (curMat === NODRAW_MAT || curMat === SKY_MAT || NON_SEALING.has(curMat)) continue;
      const planePos = fs.sign > 0 ? cur.r.hi[fs.axis] : cur.r.lo[fs.axis];
      const u0 = cur.r.lo[fs.u];
      const u1 = cur.r.hi[fs.u];
      const v0 = cur.r.lo[fs.v];
      const v1 = cur.r.hi[fs.v];

      const covers: [number, number, number, number][] = [];
      for (const other of ranges) {
        if (other.b.id === cur.b.id) continue;
        // Other box must either touch this plane from outside or span across it solidly.
        const oLo = other.r.lo[fs.axis];
        const oHi = other.r.hi[fs.axis];
        const touches = fs.sign > 0 ? oLo <= planePos + 0.25 && oHi >= planePos + 0.25 : oHi >= planePos - 0.25 && oLo <= planePos - 0.25;
        if (!touches) continue;
        const ou0 = other.r.lo[fs.u];
        const ou1 = other.r.hi[fs.u];
        const ov0 = other.r.lo[fs.v];
        const ov1 = other.r.hi[fs.v];
        if (ou1 <= u0 + 0.25 || ou0 >= u1 - 0.25 || ov1 <= v0 + 0.25 || ov0 >= v1 - 0.25) continue;
        covers.push([ou0, ou1, ov0, ov1]);
      }

      if (covers.length && rectCovered(u0, u1, v0, v1, covers)) {
        if (!nextFaceMats) nextFaceMats = { ...(cur.b.faceMats ?? {}) };
        nextFaceMats[fs.fi] = NODRAW_MAT;
        changedFaces++;
      }
    }
    if (nextFaceMats) patches.push({ id: cur.b.id, faceMats: nextFaceMats });
  }
  return { patches, changedFaces };
}

/**
 * Checks whether every `func_areaportal` brush sits between sealing world brushes
 * (opposite sides touched, otherwise VBSP fails with "areaportal doesn't touch two areas").
 */
export function checkAreaportalBrush(b: Brush, worldBrushes: Brush[]): string | null {
  const { lo, hi } = toRange(b);
  const touchesAxis = (ax: 0 | 1 | 2, side: 'lo' | 'hi'): boolean => {
    const plane = side === 'lo' ? lo[ax] : hi[ax];
    const u: 0 | 1 | 2 = ax === 0 ? 1 : 0;
    const v: 0 | 1 | 2 = ax === 2 ? 1 : 2;
    for (const w of worldBrushes) {
      if (w.id === b.id || !isAxisAlignedSealingBox(w)) continue;
      const wr = toRange(w);
      const hitPlane = side === 'lo' ? wr.hi[ax] >= plane - 2 && wr.lo[ax] <= plane + 2 : wr.lo[ax] <= plane + 2 && wr.hi[ax] >= plane - 2;
      if (!hitPlane) continue;
      if (wr.hi[u] > lo[u] + 2 && wr.lo[u] < hi[u] - 2 && wr.hi[v] > lo[v] + 2 && wr.lo[v] < hi[v] - 2) return true;
    }
    return false;
  };
  let touchedSides = 0;
  for (const ax of [0, 1, 2] as const) {
    if (touchesAxis(ax, 'lo')) touchedSides++;
    if (touchesAxis(ax, 'hi')) touchedSides++;
  }
  if (touchedSides < 4) {
    return `func_areaportal only touches sealing world brushes on ${touchedSides}/4 doorway sides (it must fully seal a portal between two areas).`;
  }
  return null;
}

/**
 * Generates an evenly spaced grid of ground `info_node` entities inside playable rooms
 * (over walkable world/detail floor slabs with >= 64u clear headroom and no nearby duplicate nodes).
 */
export function generateInfoNodes(scene: SceneData, spacing = 256): Entity[] {
  const step = Math.max(96, Math.min(1024, Math.round(spacing)));
  const solidBrushes = scene.brushes.filter((b) => {
    if (b.ent && b.ent.classname !== 'func_detail' && b.ent.classname !== 'func_wall') return false;
    const m = effectiveMaterial(b).toUpperCase();
    return !NON_SEALING.has(m) && m !== SKY_MAT;
  });

  const existing: V3[] = scene.entities.filter((e) => e.classname === 'info_node').map((e) => e.pos);
  const made: Entity[] = [];
  const nearExisting = (p: V3): boolean => {
    const minDist = step * 0.65;
    const minSq = minDist * minDist;
    for (const q of existing) {
      if (Math.abs(q[1] - p[1]) < 48 && (q[0] - p[0]) ** 2 + (q[2] - p[2]) ** 2 < minSq) return true;
    }
    return false;
  };
  const blocked = (px: number, py: number, pz: number, h: number): boolean => {
    const r = 14;
    for (const b of solidBrushes) {
      const { lo, hi } = toRange(b);
      if (px + r <= lo[0] || px - r >= hi[0] || pz + r <= lo[2] || pz - r >= hi[2]) continue;
      if (py + h <= lo[1] || py >= hi[1]) continue;
      return true;
    }
    return false;
  };
  // Require a ceiling/skybox somewhere above so we don't drop nodes on the outer roof of a sealed box!
  const hasCeilingAbove = (px: number, py: number, pz: number): boolean => {
    for (const b of scene.brushes) {
      if (b.ent && b.ent.classname !== 'func_detail') continue;
      const { lo, hi } = toRange(b);
      if (px > lo[0] && px < hi[0] && pz > lo[2] && pz < hi[2] && lo[1] >= py + 64) return true;
    }
    return false;
  };

  let seq = 0;
  for (const b of solidBrushes) {
    if (b.shape !== 'box' || b.polys || (b.rot && b.rot.some((r) => Math.abs(r) > 1))) continue;
    const { lo, hi } = toRange(b);
    const sx = hi[0] - lo[0];
    const sz = hi[2] - lo[2];
    if (sx < 64 || sz < 64) continue;
    const nx = Math.max(1, Math.floor((sx - 64) / step) + 1);
    const nz = Math.max(1, Math.floor((sz - 64) / step) + 1);
    for (let ix = 0; ix < nx; ix++) {
      for (let iz = 0; iz < nz; iz++) {
        const px = nx === 1 ? (lo[0] + hi[0]) / 2 : lo[0] + 48 + (ix * (sx - 96)) / Math.max(1, nx - 1);
        const pz = nz === 1 ? (lo[2] + hi[2]) / 2 : lo[2] + 48 + (iz * (sz - 96)) / Math.max(1, nz - 1);
        const py = hi[1] + 8;
        if (!hasCeilingAbove(px, py, pz)) continue;
        if (blocked(px, py, pz, 64)) continue;
        const pos: V3 = [Math.round(px), Math.round(py), Math.round(pz)];
        if (nearExisting(pos)) continue;
        existing.push(pos);
        made.push({
          id: `nav${Date.now().toString(36)}${(++seq).toString(36)}`,
          classname: 'info_node',
          pos,
          size: [16, 16, 16],
          props: { ...defOf('info_node').props },
          outputs: ''
        });
      }
    }
  }
  return made;
}

/** Collects all unique material, model, sound, decal/overlay, and skybox paths referenced by a scene (for bspzip packing). */
export function collectSceneAssetRefs(scene: SceneData): { materials: string[]; models: string[]; sounds: string[]; skyname?: string } {
  const materials = new Set<string>();
  const models = new Set<string>();
  const sounds = new Set<string>();
  const addMat = (m: string | undefined): void => {
    if (!m) return;
    const norm = m.trim().replace(/\\/g, '/').replace(/\.vmt$/i, '').replace(/^materials\//i, '').toLowerCase();
    if (norm && !norm.startsWith('tools/')) materials.add(norm);
  };
  for (const b of scene.brushes) {
    addMat(effectiveMaterial(b));
    if (b.faceMats) for (const fm of Object.values(b.faceMats)) addMat(fm);
  }
  for (const e of scene.entities) {
    const mdl = e.props.model?.trim();
    if (mdl && /\.mdl$/i.test(mdl)) models.add(mdl.replace(/\\/g, '/').toLowerCase());
    if (e.classname === 'ambient_generic') {
      const snd = e.props.message?.trim();
      if (snd && /\.(wav|mp3|ogg)$/i.test(snd)) sounds.add(snd.replace(/\\/g, '/').replace(/^sound\//i, '').toLowerCase());
    } else if (e.classname === 'infodecal') {
      addMat(e.props.texture);
    } else if (e.classname === 'info_overlay') {
      addMat(e.props.material);
    }
  }
  const skyname = scene.meta?.skyname?.trim().toLowerCase();
  return { materials: [...materials], models: [...models], sounds: [...sounds], ...(skyname ? { skyname } : {}) };
}

/**
 * Generates a sealed miniature 3D Skybox shell (1/16th scale) well away from the main map
 * with a `sky_camera` right at its center, plus distant terrain rings.
 */
export function build3DSkyboxShell(scene: SceneData, scale = 16): { brushes: Brush[]; entities: Entity[] } {
  const bb = boundsOf(scene.brushes);
  const cx = bb ? Math.round((bb.hi[0] + 2048) / 64) * 64 : 2048;
  const cz = bb ? Math.round((bb.lo[2] + bb.hi[2]) / 128) * 64 : 0;
  const cy = 0;
  const shellSize: V3 = [1024, 512, 1024];
  const shellParts = hollowParts([cx, cy + 128, cz], shellSize, 16, 'closed') ?? [];
  const uid = (p: string, i: number): string => `${p}${Date.now().toString(36)}${i.toString(36)}`;
  const brushes: Brush[] = shellParts.map((p, i) => ({
    id: uid('sky', i),
    pos: p.pos,
    size: p.size,
    material: i === 0 ? 'NATURE/GRASSFLOOR002A' : SKY_MAT,
    shape: 'box'
  }));
  // Subtle distant ridge ring so the horizon has silhouette depth
  const ring = fromRange([cx - 496, cy - 112, cz - 496], [cx + 496, cy - 64, cz - 320]);
  brushes.push({ id: uid('skyh', 1), pos: ring.pos, size: ring.size, material: 'NATURE/DIRTFLOOR001A', shape: 'wedge3' });
  const entities: Entity[] = [
    {
      id: uid('skycam', 0),
      classname: 'sky_camera',
      pos: [cx, cy, cz],
      size: [16, 16, 16],
      props: { ...defOf('sky_camera').props, scale: String(Math.max(1, Math.round(scale))) },
      outputs: ''
    }
  ];
  return { brushes, entities };
}

/** Computes pairwise links between neighboring `info_node` entities (matching HL2's ~512u hull link distance). */
export function computeInfoNodeLinks(scene: SceneData, maxDist = 512, maxDeltaY = 96): [V3, V3][] {
  const nodes = scene.entities.filter((e) => e.classname === 'info_node');
  const maxSq = maxDist * maxDist;
  const links: [V3, V3][] = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i].pos;
      const b = nodes[j].pos;
      if (Math.abs(a[1] - b[1]) > maxDeltaY) continue;
      const d2 = (a[0] - b[0]) ** 2 + (a[2] - b[2]) ** 2;
      if (d2 > 1 && d2 <= maxSq) links.push([a, b]);
    }
  }
  return links;
}

/**
 * Creates a clean Hint/Skip visibility optimization brush (1 face TOOLSHINT, 5 faces TOOLSSKIP),
 * aligned along the specified axis plane at `pos`.
 */
export function makeHintSkipBrush(pos: V3, size: V3, hintFaceIdx = 0): Brush {
  const faceMats: Record<number, string> = {};
  for (let i = 0; i < 6; i++) {
    faceMats[i] = i === hintFaceIdx ? 'TOOLS/TOOLSHINT' : 'TOOLS/TOOLSSKIP';
  }
  return {
    id: `hnt${Date.now().toString(36)}`,
    pos,
    size,
    material: 'TOOLS/TOOLSSKIP',
    shape: 'box',
    faceMats
  };
}
