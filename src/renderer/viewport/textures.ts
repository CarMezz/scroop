import * as THREE from 'three';
import type { ModelMeshData } from '../../shared/assettypes';
import { Brush, CLIP_MAT, LADDER_MAT, NODRAW_MAT, SKY_MAT, TRIGGER_MAT } from '../../shared/types';

export type TexStyle = 'grid' | 'brick' | 'metal' | 'wood' | 'stripe' | 'flat';

export const TEX: Record<string, [string, number, TexStyle?]> = {
  'DEV/DEV_MEASUREGENERIC01': ['#8c8c8c', 1, 'grid'],
  'DEV/DEV_MEASUREGENERIC01B': ['#4d7396', 1, 'grid'],
  'DEV/DEV_MEASUREWALL01A': ['#c0773a', 1, 'grid'],
  'DEV/DEV_MEASURECRATE01': ['#a67c46', 1, 'wood'],
  'DEV/GRAYGRID': ['#6a6a6a', 1, 'grid'],
  'DEV/REFLECTIVITY_10': ['#2a2a2a', 1, 'grid'],
  'DEV/REFLECTIVITY_30': ['#4a4a4a', 1, 'grid'],
  'DEV/REFLECTIVITY_50': ['#7a7a7a', 1, 'grid'],
  'DEV/REFLECTIVITY_70': ['#a8a8a8', 1, 'grid'],
  'DEV/REFLECTIVITY_90': ['#d4d4d4', 1, 'grid'],
  [NODRAW_MAT]: ['#2b2b2b', 0.62, 'stripe'],
  [CLIP_MAT]: ['#9b59b6', 0.42, 'stripe'],
  'TOOLS/TOOLSNPCCLIP': ['#7e3f98', 0.42, 'stripe'],
  'TOOLS/TOOLSCLIP': ['#b53471', 0.42, 'stripe'],
  'TOOLS/TOOLSINVISIBLE': ['#7f8c8d', 0.3, 'stripe'],
  'TOOLS/TOOLSSKIP': ['#2980b9', 0.28, 'stripe'],
  'TOOLS/TOOLSHINT': ['#27ae60', 0.35, 'stripe'],
  'TOOLS/TOOLSAREAPORTAL': ['#00cec9', 0.45, 'stripe'],
  'TOOLS/TOOLSBLACK': ['#0a0a0a', 1, 'flat'],
  [SKY_MAT]: ['#3fb6e8', 0.78, 'flat'],
  [TRIGGER_MAT]: ['#d8892b', 0.42, 'stripe'],
  [LADDER_MAT]: ['#bf9b6f', 0.45, 'stripe'],
  'CONCRETE/CONCRETEFLOOR001A': ['#767a7e', 1, 'grid'],
  'CONCRETE/CONCRETEWALL001A': ['#898d91', 1, 'flat'],
  'BRICK/BRICKWALL003A': ['#8f4739', 1, 'brick'],
  'METAL/METALFLOOR001A': ['#55606e', 1, 'metal'],
  'METAL/METALWALL001A': ['#627282', 1, 'metal'],
  'WOOD/WOODFLOOR001A': ['#8a5c36', 1, 'wood'],
  'PLASTER/PLASTERWALL001A': ['#c4bca8', 1, 'flat'],
  'TILE/TILEFLOOR001A': ['#9fb1bc', 1, 'grid'],
  'GLASS/GLASSWINDOW001A': ['#8be9fd', 0.38, 'flat'],
  'NATURE/DIRTFLOOR001A': ['#634b35', 1, 'flat'],
  'NATURE/GRASSFLOOR002A': ['#4b753c', 1, 'flat'],
  'LIGHTS/WHITE001': ['#fff5d6', 1, 'flat']
};

export function hasCustomUv(b: Brush): boolean {
  if (b.uvScale !== undefined && Math.abs(b.uvScale - 0.25) > 1e-4) return true;
  if (b.uvRot !== undefined && Math.abs(b.uvRot) > 1e-3) return true;
  if (b.uvShift && (Math.abs(b.uvShift[0]) > 1e-3 || Math.abs(b.uvShift[1]) > 1e-3)) return true;
  if (b.faceUvs && Object.keys(b.faceUvs).length > 0) return true;
  return false;
}

/** Computes Source-aligned world or face-aligned UV coordinates matching vmfExporter.ts (per-face scale, shift, rotation, align). */
export function computeBrushFaceUv(
  threeVert: [number, number, number],
  threeNormal: [number, number, number],
  b: Pick<Brush, 'uvScale' | 'uvShift' | 'uvRot' | 'faceUvs'>,
  faceIdx?: number,
  faceEdgeDir?: [number, number, number]
): [number, number] {
  // Convert Three (tx, ty, tz) -> Source (tx, -tz, ty)
  const sx = threeVert[0];
  const sy = -threeVert[2];
  const sz = threeVert[1];
  const nx = threeNormal[0];
  const ny = -threeNormal[2];
  const nz = threeNormal[1];
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  const fuv = faceIdx !== undefined ? b.faceUvs?.[faceIdx] : undefined;

  let bu: [number, number, number] = [1, 0, 0];
  let bv: [number, number, number] = [0, -1, 0];
  if (fuv?.align === 'face' && faceEdgeDir) {
    const ex = faceEdgeDir[0];
    const ey = -faceEdgeDir[2];
    const ez = faceEdgeDir[1];
    const el = Math.hypot(ex, ey, ez);
    const nl = Math.hypot(nx, ny, nz) || 1;
    if (el > 1e-4) {
      bu = [ex / el, ey / el, ez / el];
      const unx = nx / nl;
      const uny = ny / nl;
      const unz = nz / nl;
      const bx = uny * bu[2] - unz * bu[1];
      const by = unz * bu[0] - unx * bu[2];
      const bz = unx * bu[1] - uny * bu[0];
      const bl = Math.hypot(bx, by, bz) || 1;
      bv = [bx / bl, by / bl, bz / bl];
    }
  } else if (ax >= ay && ax >= az) {
    bu = [0, 1, 0];
    bv = [0, 0, -1];
  } else if (ay > az) {
    bu = [1, 0, 0];
    bv = [0, 0, -1];
  }

  const sc = fuv?.scale && fuv.scale > 0 ? fuv.scale : b.uvScale && b.uvScale > 0 ? b.uvScale : 0.25;
  const shiftU = fuv?.shift ? fuv.shift[0] : (b.uvShift?.[0] ?? 0);
  const shiftV = fuv?.shift ? fuv.shift[1] : (b.uvShift?.[1] ?? 0);
  const rotDeg = fuv?.rot !== undefined ? fuv.rot : (b.uvRot ?? 0);
  const rad = (rotDeg * Math.PI) / 180;
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  const ru: [number, number, number] = [bu[0] * cs - bv[0] * sn, bu[1] * cs - bv[1] * sn, bu[2] * cs - bv[2] * sn];
  const rv: [number, number, number] = [bu[0] * sn + bv[0] * cs, bu[1] * sn + bv[1] * cs, bu[2] * sn + bv[2] * cs];

  // Standard 512px Source texture * 0.25 scale = 128 world units per tile
  const tile = Math.max(4, 512 * sc);
  const u = (sx * ru[0] + sy * ru[1] + sz * ru[2]) / tile + shiftU / 512;
  const v = -((sx * rv[0] + sy * rv[1] + sz * rv[2]) / tile + shiftV / 512);
  return [u, v];
}

/** Builds a Three.js Group mesh from a parsed Source Engine ModelMeshData triplet. */
export function buildThreeModelGroup(
  data: ModelMeshData,
  getTex?: (matPath: string) => THREE.Texture | null
): { group: THREE.Group; dispose: () => void } {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(data.positions), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(data.normals), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(data.uvs), 2));
  const mats: THREE.MeshLambertMaterial[] = [];
  if (data.groups.length) {
    data.groups.forEach((g, idx) => {
      geo.addGroup(g.start, g.count, idx);
      const tex = g.material && getTex ? getTex(g.material) : null;
      mats.push(
        new THREE.MeshLambertMaterial({
          color: tex ? 0xffffff : 0x99b3cc,
          ...(tex ? { map: tex } : {})
        })
      );
    });
  } else {
    mats.push(new THREE.MeshLambertMaterial({ color: 0x99b3cc }));
  }
  const mesh = new THREE.Mesh(geo, mats.length === 1 ? mats[0] : mats);
  const group = new THREE.Group();
  group.add(mesh);
  return {
    group,
    dispose: () => {
      geo.dispose();
      for (const m of mats) m.dispose();
    }
  };
}
