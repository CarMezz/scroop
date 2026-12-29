import type { V3 } from './types';

export interface MdlMeshGroup {
  start: number;
  count: number;
  material: string;
}

export interface ParsedMdl {
  /** Three.js Y-up positions (3 floats per vertex). */
  positions: Float32Array;
  /** Three.js Y-up normals (3 floats per vertex). */
  normals: Float32Array;
  /** Texture coordinates (2 floats per vertex, V flipped for Three.js). */
  uvs: Float32Array;
  /** Draw groups split by Source material name (relative to materials/, lowercase, no extension). */
  groups: MdlMeshGroup[];
  materials: string[];
  /** Axis-aligned bounds in Three.js space. */
  min: V3;
  max: V3;
  triangles: number;
  skinCount?: number;
  bodyPartCount?: number;
}

function readCStr(buf: Uint8Array, offset: number, maxLen = 128): string {
  if (offset < 0 || offset >= buf.length) return '';
  const end = Math.min(buf.length, offset + maxLen);
  let out = '';
  for (let i = offset; i < end; i++) {
    const ch = buf[i];
    if (ch === 0) break;
    out += String.fromCharCode(ch);
  }
  return out;
}

interface VvdVerts {
  pos: Float32Array;
  norm: Float32Array;
  uv: Float32Array;
  count: number;
}

/** Parses Source Engine .vvd (IDSV v4) LOD 0 vertex data including fixup tables. */
function parseVvd(vvd: Uint8Array): VvdVerts | null {
  if (vvd.length < 64) return null;
  const dv = new DataView(vvd.buffer, vvd.byteOffset, vvd.byteLength);
  if (dv.getInt32(0, true) !== 0x56534449) return null; // 'IDSV'
  const numLODs = dv.getInt32(12, true);
  if (numLODs < 1) return null;
  const lod0Verts = dv.getInt32(16, true);
  if (lod0Verts <= 0 || lod0Verts > 500_000) return null;
  const numFixups = dv.getInt32(48, true);
  const fixupTableStart = dv.getInt32(52, true);
  const vertexDataStart = dv.getInt32(56, true);
  if (vertexDataStart < 0 || vertexDataStart >= vvd.length) return null;

  const pos = new Float32Array(lod0Verts * 3);
  const norm = new Float32Array(lod0Verts * 3);
  const uv = new Float32Array(lod0Verts * 2);

  const copyVert = (srcIdx: number, dstIdx: number): void => {
    const off = vertexDataStart + srcIdx * 48; // sizeof(mstudiovertex_t) = 48
    if (off + 48 > vvd.length || dstIdx >= lod0Verts) return;
    // mstudioboneweight_t is 16 bytes -> vecPosition @ +16, vecNormal @ +28, vecTexCoord @ +40
    const sx = dv.getFloat32(off + 16, true);
    const sy = dv.getFloat32(off + 20, true);
    const sz = dv.getFloat32(off + 24, true);
    const nx = dv.getFloat32(off + 28, true);
    const ny = dv.getFloat32(off + 32, true);
    const nz = dv.getFloat32(off + 36, true);
    const u = dv.getFloat32(off + 40, true);
    const v = dv.getFloat32(off + 44, true);
    // Source (sx, sy, sz) -> Three (sx, sz, -sy)
    pos[dstIdx * 3] = sx;
    pos[dstIdx * 3 + 1] = sz;
    pos[dstIdx * 3 + 2] = -sy;
    norm[dstIdx * 3] = nx;
    norm[dstIdx * 3 + 1] = nz;
    norm[dstIdx * 3 + 2] = -ny;
    uv[dstIdx * 2] = u;
    uv[dstIdx * 2 + 1] = 1 - v;
  };

  if (numFixups > 0 && fixupTableStart > 0 && fixupTableStart + numFixups * 12 <= vvd.length) {
    let cursor = 0;
    for (let i = 0; i < numFixups; i++) {
      const fOff = fixupTableStart + i * 12; // sizeof(vertexFileFixup_t) = 12
      const lod = dv.getInt32(fOff, true);
      const sourceVertexID = dv.getInt32(fOff + 4, true);
      const numVertexes = dv.getInt32(fOff + 8, true);
      if (lod < 0 || lod > 0) continue; // Only LOD 0 fixups
      if (sourceVertexID < 0 || numVertexes <= 0) continue;
      for (let k = 0; k < numVertexes && cursor < lod0Verts; k++) {
        copyVert(sourceVertexID + k, cursor++);
      }
    }
    if (cursor === 0) {
      // Fallback: some tools mark all LOD0 entries sequentially
      for (let i = 0; i < lod0Verts; i++) copyVert(i, i);
    }
  } else {
    for (let i = 0; i < lod0Verts; i++) copyVert(i, i);
  }

  return { pos, norm, uv, count: lod0Verts };
}

interface MdlMeta {
  materials: string[];
  skinRefCount: number;
  skinFamilyCount: number;
  skinFamilies: number[][];
  bodyPartBases: number[];
  bodyParts: { models: { vertexOffset: number; meshMaterials: number[] }[] }[];
}

/** Extracts material paths, skin families, and per-bodypart/model mesh metadata from .mdl (IDST v44-49). */
function parseMdlMeta(mdl: Uint8Array): MdlMeta | null {
  if (mdl.length < 300) return null;
  const dv = new DataView(mdl.buffer, mdl.byteOffset, mdl.byteLength);
  if (readCStr(mdl, 0, 4) !== 'IDST') return null;

  // Offsets from studiohdr_t (Source 2004/2007/2013 v44-49):
  // texture_count @ 204, texture_offset @ 208
  // texturedir_count @ 212, texturedir_offset @ 216
  // skinref_count @ 220, skinfamily_count @ 224, skinref_offset @ 228
  // (also support alternative v48/49 offsets 268/272/276 when 220/224 are zero)
  // bodypart_count @ 232, bodypart_offset @ 236
  const texCount = dv.getInt32(204, true);
  const texOff = dv.getInt32(208, true);
  const dirCount = dv.getInt32(212, true);
  const dirOff = dv.getInt32(216, true);
  let skinRefCount = dv.getInt32(220, true);
  let skinFamilyCount = dv.getInt32(224, true);
  let skinRefOffset = dv.getInt32(228, true);
  const bpCount = dv.getInt32(232, true);
  const bpOff = dv.getInt32(236, true);

  if (
    (skinRefCount <= 0 || skinFamilyCount <= 0 || skinRefOffset <= 0 || skinRefOffset + skinRefCount * skinFamilyCount * 2 > mdl.length) &&
    mdl.length >= 280
  ) {
    const aRef = dv.getInt32(268, true);
    const aFam = dv.getInt32(272, true);
    const aOff = dv.getInt32(276, true);
    if (aRef > 0 && aRef < 512 && aFam > 0 && aFam < 64 && aOff > 0 && aOff + aRef * aFam * 2 <= mdl.length) {
      skinRefCount = aRef;
      skinFamilyCount = aFam;
      skinRefOffset = aOff;
    }
  }

  const skinFamilies: number[][] = [];
  if (
    skinRefCount > 0 &&
    skinRefCount < 512 &&
    skinFamilyCount > 0 &&
    skinFamilyCount < 64 &&
    skinRefOffset > 0 &&
    skinRefOffset + skinRefCount * skinFamilyCount * 2 <= mdl.length
  ) {
    for (let sf = 0; sf < skinFamilyCount; sf++) {
      const fam: number[] = [];
      for (let sr = 0; sr < skinRefCount; sr++) {
        fam.push(dv.getInt16(skinRefOffset + (sf * skinRefCount + sr) * 2, true));
      }
      skinFamilies.push(fam);
    }
  }

  const texDirs: string[] = [];
  if (dirCount > 0 && dirCount < 256 && dirOff > 0 && dirOff + dirCount * 4 <= mdl.length) {
    for (let i = 0; i < dirCount; i++) {
      const strOff = dv.getInt32(dirOff + i * 4, true);
      const d = readCStr(mdl, strOff).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
      if (d) texDirs.push(d);
    }
  }
  const primaryDir = texDirs[0] ?? '';

  const materials: string[] = [];
  if (texCount > 0 && texCount < 512 && texOff > 0 && texOff + texCount * 64 <= mdl.length) {
    for (let i = 0; i < texCount; i++) {
      const base = texOff + i * 64; // sizeof(mstudiotexture_t) = 64
      const nameOff = dv.getInt32(base, true);
      const name = readCStr(mdl, base + nameOff).replace(/\\/g, '/').replace(/\.vmt$/i, '').replace(/^\/+/, '').toLowerCase();
      if (!name) {
        materials.push('');
        continue;
      }
      materials.push(name.includes('/') || !primaryDir ? name : `${primaryDir}/${name}`);
    }
  }

  const bodyParts: MdlMeta['bodyParts'] = [];
  const bodyPartBases: number[] = [];
  if (bpCount > 0 && bpCount < 256 && bpOff > 0 && bpOff + bpCount * 16 <= mdl.length) {
    for (let bi = 0; bi < bpCount; bi++) {
      const bBase = bpOff + bi * 16; // sizeof(mstudiobodyparts_t) = 16
      const numModels = dv.getInt32(bBase + 4, true);
      const bpBaseVal = dv.getInt32(bBase + 8, true);
      const modelOff = dv.getInt32(bBase + 12, true);
      bodyPartBases.push(bpBaseVal > 0 ? bpBaseVal : 1);
      const models: { vertexOffset: number; meshMaterials: number[] }[] = [];
      if (numModels > 0 && numModels < 256 && modelOff > 0) {
        for (let mi = 0; mi < numModels; mi++) {
          const mBase = bBase + modelOff + mi * 148; // sizeof(mstudiomodel_t) = 148
          if (mBase + 148 > mdl.length) break;
          const numMeshes = dv.getInt32(mBase + 72, true);
          const meshOff = dv.getInt32(mBase + 76, true);
          const meshMaterials: number[] = [];
          let modelVertOff = 0;
          if (numMeshes > 0 && numMeshes < 256 && meshOff > 0) {
            for (let ksi = 0; ksi < numMeshes; ksi++) {
              const kBase = mBase + meshOff + ksi * 116; // sizeof(mstudiomesh_t) = 116
              if (kBase + 24 > mdl.length) break;
              const matIdx = dv.getInt32(kBase, true);
              const vOff = dv.getInt32(kBase + 16, true);
              if (ksi === 0) modelVertOff = vOff;
              meshMaterials.push(matIdx);
            }
          }
          models.push({ vertexOffset: modelVertOff, meshMaterials });
        }
      }
      bodyParts.push({ models });
    }
  }
  return {
    materials,
    skinRefCount: skinFamilies.length ? skinRefCount : 0,
    skinFamilyCount: skinFamilies.length || 1,
    skinFamilies,
    bodyPartBases,
    bodyParts
  };
}

/**
 * Parses a Source Engine model triplet (.mdl + .vvd + .dx90.vtx) into Three.js Y-up
 * non-indexed triangle buffers with per-material draw groups, supporting `skin` & `body`.
 * Returns null if headers are unsupported or corrupt.
 */
export function parseSourceModel(
  mdl: Uint8Array,
  vvd: Uint8Array,
  vtx: Uint8Array,
  opts?: { skin?: number; body?: number }
): ParsedMdl | null {
  const meta = parseMdlMeta(mdl);
  const verts = parseVvd(vvd);
  if (!meta || !verts || vtx.length < 36) return null;
  const skinIdx = opts?.skin && opts.skin > 0 && opts.skin < meta.skinFamilyCount ? Math.floor(opts.skin) : 0;
  const bodyVal = opts?.body && opts.body > 0 ? Math.floor(opts.body) : 0;

  const dv = new DataView(vtx.buffer, vtx.byteOffset, vtx.byteLength);
  const version = dv.getInt32(0, true);
  if (version !== 7) return null;
  const numBodyParts = dv.getInt32(28, true);
  const bodyPartOffset = dv.getInt32(32, true);
  if (numBodyParts <= 0 || numBodyParts > 256 || bodyPartOffset < 0 || bodyPartOffset >= vtx.length) return null;

  const posOut: number[] = [];
  const normOut: number[] = [];
  const uvOut: number[] = [];
  const groups: MdlMeshGroup[] = [];
  const matSet = new Set<string>();
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  let cursor = 0;

  // Read per-mesh vertexoffsets from MDL directly so multi-mesh models index accurately
  const mdlDv = new DataView(mdl.buffer, mdl.byteOffset, mdl.byteLength);
  const bpOff = mdlDv.getInt32(236, true);

  for (let bi = 0; bi < numBodyParts; bi++) {
    const vtxBpBase = bodyPartOffset + bi * 8; // BodyPartHeader_t = 8B
    if (vtxBpBase + 8 > vtx.length) break;
    const vtxNumModels = dv.getInt32(vtxBpBase, true);
    const vtxModelOff = dv.getInt32(vtxBpBase + 4, true);
    if (vtxNumModels <= 0 || vtxNumModels > 256) continue;

    // Select submodel using bodygroup bitfield (`body / base % numModels`)
    const bpBase = meta.bodyPartBases[bi] ?? 1;
    const mi = Math.floor(bodyVal / Math.max(1, bpBase)) % vtxNumModels;
    const vtxMBase = vtxBpBase + vtxModelOff + mi * 8; // ModelHeader_t = 8B
    if (vtxMBase + 8 > vtx.length) continue;
    const numLODs = dv.getInt32(vtxMBase, true);
    const lodOff = dv.getInt32(vtxMBase + 4, true);
    if (numLODs <= 0) continue;

    const vtxLodBase = vtxMBase + lodOff; // ModelLODHeader_t = 12B (LOD 0)
    if (vtxLodBase + 12 > vtx.length) continue;
    const numMeshes = dv.getInt32(vtxLodBase, true);
    const meshOff = dv.getInt32(vtxLodBase + 4, true);

    const mdlBpBase = bpOff + bi * 16;
    const mdlModelBase = mdlBpBase + 16 <= mdl.length ? mdlBpBase + mdlDv.getInt32(mdlBpBase + 12, true) + mi * 148 : -1;
    const mdlMeshOff = mdlModelBase >= 0 && mdlModelBase + 80 <= mdl.length ? mdlDv.getInt32(mdlModelBase + 76, true) : -1;

    for (let ksi = 0; ksi < numMeshes; ksi++) {
      const vtxMeshBase = vtxLodBase + meshOff + ksi * 9; // MeshHeader_t (packed!) = 9B
      if (vtxMeshBase + 9 > vtx.length) break;
      const numStripGroups = dv.getInt32(vtxMeshBase, true);
      const sgOff = dv.getInt32(vtxMeshBase + 4, true);

      let matName = '';
      let meshVertOffset = 0;
      if (mdlModelBase >= 0 && mdlMeshOff > 0) {
        const kBase = mdlModelBase + mdlMeshOff + ksi * 116;
        if (kBase + 20 <= mdl.length) {
          const rawMatIdx = mdlDv.getInt32(kBase, true);
          meshVertOffset = mdlDv.getInt32(kBase + 16, true);
          const fam = meta.skinFamilies[skinIdx];
          const matIdx = fam && rawMatIdx >= 0 && rawMatIdx < fam.length ? fam[rawMatIdx] : rawMatIdx;
          matName = meta.materials[matIdx] ?? meta.materials[rawMatIdx] ?? '';
        }
      }
      if (matName) matSet.add(matName);

      const groupStart = cursor;
      for (let si = 0; si < numStripGroups; si++) {
        const sgBase = vtxMeshBase + sgOff + si * 25; // StripGroupHeader_t (packed!) = 25B
        if (sgBase + 25 > vtx.length) break;
        const numVerts = dv.getInt32(sgBase, true);
        const vertOff = dv.getInt32(sgBase + 4, true);
        const numIndices = dv.getInt32(sgBase + 8, true);
        const idxOff = dv.getInt32(sgBase + 12, true);
        const numStrips = dv.getInt32(sgBase + 16, true);
        const stripOff = dv.getInt32(sgBase + 20, true);
        if (numVerts <= 0 || numIndices <= 0 || numStrips <= 0) continue;

        const pushTriVert = (sgIndexPos: number): void => {
          const iPtr = sgBase + idxOff + sgIndexPos * 2;
          if (iPtr + 2 > vtx.length) return;
          const sgVertIdx = dv.getUint16(iPtr, true);
          if (sgVertIdx >= numVerts) return;
          const vPtr = sgBase + vertOff + sgVertIdx * 9; // Vertex_t (packed!) = 9B
          if (vPtr + 6 > vtx.length) return;
          const origMeshVertID = dv.getUint16(vPtr + 4, true);
          const vIdx = meshVertOffset + origMeshVertID;
          if (vIdx < 0 || vIdx >= verts.count) return;
          const px = verts.pos[vIdx * 3];
          const py = verts.pos[vIdx * 3 + 1];
          const pz = verts.pos[vIdx * 3 + 2];
          posOut.push(px, py, pz);
          normOut.push(verts.norm[vIdx * 3], verts.norm[vIdx * 3 + 1], verts.norm[vIdx * 3 + 2]);
          uvOut.push(verts.uv[vIdx * 2], verts.uv[vIdx * 2 + 1]);
          if (px < min[0]) min[0] = px;
          if (py < min[1]) min[1] = py;
          if (pz < min[2]) min[2] = pz;
          if (px > max[0]) max[0] = px;
          if (py > max[1]) max[1] = py;
          if (pz > max[2]) max[2] = pz;
          cursor++;
        };

        for (let sti = 0; sti < numStrips; sti++) {
          const stBase = sgBase + stripOff + sti * 27; // StripHeader_t (packed!) = 27B
          if (stBase + 27 > vtx.length) break;
          const stNumIndices = dv.getInt32(stBase, true);
          const stIdxOff = dv.getInt32(stBase + 4, true);
          const flags = vtx[stBase + 16];
          const isTriList = (flags & 0x01) !== 0;
          const isTriStrip = (flags & 0x02) !== 0;
          if (stNumIndices < 3 || stIdxOff < 0) continue;

          if (isTriList || !isTriStrip) {
            for (let k = 0; k + 2 < stNumIndices; k += 3) {
              // Reverse winding (Source CW -> Three.js CCW outward)
              pushTriVert(stIdxOff + k);
              pushTriVert(stIdxOff + k + 2);
              pushTriVert(stIdxOff + k + 1);
            }
          } else {
            for (let k = 0; k + 2 < stNumIndices; k++) {
              if ((k & 1) === 0) {
                pushTriVert(stIdxOff + k);
                pushTriVert(stIdxOff + k + 2);
                pushTriVert(stIdxOff + k + 1);
              } else {
                pushTriVert(stIdxOff + k);
                pushTriVert(stIdxOff + k + 1);
                pushTriVert(stIdxOff + k + 2);
              }
            }
          }
        }
      }

      if (cursor > groupStart) {
        groups.push({ start: groupStart, count: cursor - groupStart, material: matName });
      }
    }
  }

  if (cursor < 3 || !Number.isFinite(min[0])) return null;
  return {
    positions: new Float32Array(posOut),
    normals: new Float32Array(normOut),
    uvs: new Float32Array(uvOut),
    groups,
    materials: [...matSet],
    min,
    max,
    triangles: Math.floor(cursor / 3),
    skinCount: meta.skinFamilyCount,
    bodyPartCount: meta.bodyParts.length
  };
}
