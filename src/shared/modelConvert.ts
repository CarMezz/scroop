/**
 * Pure TypeScript 3D model conversion helpers for Source Engine StudioMDL:
 * - `.obj` parser (handles quads/n-gons, negative indices, missing normals/UVs)
 * - `.glb` (glTF 2.0 binary) parser (JSON + BIN chunks, embedded textures)
 * - Valve `.smd` reference & idle exporters
 * - `.qc` script generator for `studiomdl.exe`
 */

export interface ImportedTriangle {
  material: string;
  /** 3 vertices in Y-up space: [x,y,z, nx,ny,nz, u,v] */
  verts: [number[], number[], number[]];
}

export interface ImportedImage {
  name: string;
  mimeType: string;
  data: Uint8Array;
}

export interface ImportedMesh {
  triangles: ImportedTriangle[];
  materials: string[];
  images: ImportedImage[];
}

function calcFaceNormal(a: number[], b: number[], c: number[]): [number, number, number] {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

/** Parses Wavefront `.obj` text into triangulated mesh data. */
export function parseObjMesh(text: string): ImportedMesh {
  const pos: number[][] = [];
  const uv: number[][] = [];
  const norm: number[][] = [];
  const triangles: ImportedTriangle[] = [];
  const matSet = new Set<string>();
  let curMat = 'default';

  const resolve = (raw: string | undefined, len: number): number => {
    if (!raw) return -1;
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n === 0) return -1;
    return n > 0 ? n - 1 : len + n;
  };

  for (const rawLine of (text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const cmd = parts[0];
    if (cmd === 'v' && parts.length >= 4) {
      pos.push([Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0]);
    } else if (cmd === 'vt' && parts.length >= 3) {
      uv.push([Number(parts[1]) || 0, Number(parts[2]) || 0]);
    } else if (cmd === 'vn' && parts.length >= 4) {
      norm.push([Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0]);
    } else if (cmd === 'usemtl' && parts[1]) {
      curMat = parts.slice(1).join('_').replace(/[^\w.\-]/g, '_') || 'default';
      matSet.add(curMat);
    } else if (cmd === 'f' && parts.length >= 4) {
      matSet.add(curMat);
      const refs = parts.slice(1).map((tok) => {
        const [vi, ti, ni] = tok.split('/');
        return {
          p: pos[resolve(vi, pos.length)] ?? [0, 0, 0],
          t: uv[resolve(ti, uv.length)] ?? [0, 0],
          n: norm[resolve(ni, norm.length)] ?? null
        };
      });
      for (let i = 1; i + 1 < refs.length; i++) {
        const a = refs[0];
        const b = refs[i];
        const c = refs[i + 1];
        const fn = calcFaceNormal(a.p, b.p, c.p);
        const pack = (r: { p: number[]; t: number[]; n: number[] | null }): number[] => [
          r.p[0], r.p[1], r.p[2],
          ...(r.n ?? fn),
          r.t[0], r.t[1]
        ];
        triangles.push({ material: curMat, verts: [pack(a), pack(b), pack(c)] });
      }
    }
  }
  return { triangles, materials: [...matSet], images: [] };
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4';
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GltfJson {
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  materials?: { name?: string; pbrMetallicRoughness?: { baseColorTexture?: { index: number } } }[];
  textures?: { source?: number }[];
  images?: { name?: string; mimeType?: string; bufferView?: number }[];
  meshes?: { primitives: { attributes: Record<string, number>; indices?: number; material?: number }[] }[];
}

const tdUtf8 = new TextDecoder('utf-8');

function readAccessorElement(
  bin: Uint8Array,
  bvs: GltfBufferView[],
  acc: GltfAccessor,
  index: number
): number[] {
  const bv = bvs[acc.bufferView ?? -1];
  if (!bv) return [0, 0, 0, 0];
  const compCount = acc.type === 'SCALAR' ? 1 : acc.type === 'VEC2' ? 2 : acc.type === 'VEC3' ? 3 : 4;
  const compSize = acc.componentType === 5126 || acc.componentType === 5125 ? 4 : acc.componentType === 5123 || acc.componentType === 5122 ? 2 : 1;
  const stride = bv.byteStride && bv.byteStride > 0 ? bv.byteStride : compCount * compSize;
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0) + index * stride;
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out: number[] = [];
  for (let i = 0; i < compCount; i++) {
    const o = base + i * compSize;
    if (o + compSize > bin.length) {
      out.push(0);
      continue;
    }
    if (acc.componentType === 5126) out.push(dv.getFloat32(o, true));
    else if (acc.componentType === 5125) out.push(dv.getUint32(o, true));
    else if (acc.componentType === 5123) out.push(dv.getUint16(o, true));
    else if (acc.componentType === 5121) out.push(bin[o]);
    else if (acc.componentType === 5122) out.push(dv.getInt16(o, true));
    else out.push(dv.getInt8(o));
  }
  return out;
}

/** Parses a glTF 2.0 binary `.glb` file into triangulated mesh data + embedded images. */
export function parseGlbMesh(buf: Uint8Array): ImportedMesh {
  if (buf.length < 20) throw new Error('GLB buffer too small');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('Invalid GLB magic (expected glTF)');
  const version = dv.getUint32(4, true);
  if (version !== 2) throw new Error(`Unsupported glTF version ${version} (expected 2)`);

  let jsonText = '';
  let bin: Uint8Array = new Uint8Array(0);
  let p = 12;
  while (p + 8 <= buf.length) {
    const len = dv.getUint32(p, true);
    const type = dv.getUint32(p + 4, true);
    const chunk = buf.subarray(p + 8, Math.min(buf.length, p + 8 + len));
    if (type === 0x4e4f534a) jsonText = tdUtf8.decode(chunk).replace(/\0+$/g, '').trim();
    else if (type === 0x004e4942) bin = chunk.slice();
    p += 8 + len;
  }
  if (!jsonText) throw new Error('GLB missing JSON chunk');
  const gltf = JSON.parse(jsonText) as GltfJson;
  const accs = gltf.accessors ?? [];
  const bvs = gltf.bufferViews ?? [];

  const images: ImportedImage[] = [];
  for (const [idx, im] of (gltf.images ?? []).entries()) {
    if (im.bufferView === undefined) continue;
    const bv = bvs[im.bufferView];
    if (!bv) continue;
    const start = bv.byteOffset ?? 0;
    const end = Math.min(bin.length, start + bv.byteLength);
    images.push({
      name: (im.name || `tex_${idx}`).replace(/[^\w.\-]/g, '_'),
      mimeType: im.mimeType || 'image/png',
      data: bin.slice(start, end)
    });
  }

  const triangles: ImportedTriangle[] = [];
  const matSet = new Set<string>();
  for (const mesh of gltf.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const pAcc = accs[prim.attributes.POSITION ?? -1];
      if (!pAcc) continue;
      const nAcc = prim.attributes.NORMAL !== undefined ? accs[prim.attributes.NORMAL] : undefined;
      const tAcc = prim.attributes.TEXCOORD_0 !== undefined ? accs[prim.attributes.TEXCOORD_0] : undefined;
      const iAcc = prim.indices !== undefined ? accs[prim.indices] : undefined;
      const matName =
        (prim.material !== undefined ? gltf.materials?.[prim.material]?.name : undefined)?.replace(/[^\w.\-]/g, '_') || 'default';
      matSet.add(matName);

      const idxCount = iAcc ? iAcc.count : pAcc.count;
      const readVert = (vi: number): { p: number[]; n: number[] | null; uv: number[] } => ({
        p: readAccessorElement(bin, bvs, pAcc, vi),
        n: nAcc ? readAccessorElement(bin, bvs, nAcc, vi) : null,
        uv: tAcc ? readAccessorElement(bin, bvs, tAcc, vi) : [0, 0]
      });

      for (let i = 0; i + 2 < idxCount; i += 3) {
        const i0 = iAcc ? Math.round(readAccessorElement(bin, bvs, iAcc, i)[0]) : i;
        const i1 = iAcc ? Math.round(readAccessorElement(bin, bvs, iAcc, i + 1)[0]) : i + 1;
        const i2 = iAcc ? Math.round(readAccessorElement(bin, bvs, iAcc, i + 2)[0]) : i + 2;
        const a = readVert(i0);
        const b = readVert(i1);
        const c = readVert(i2);
        const fn = calcFaceNormal(a.p, b.p, c.p);
        const pack = (r: { p: number[]; n: number[] | null; uv: number[] }): number[] => [
          r.p[0], r.p[1], r.p[2],
          ...(r.n ?? fn),
          r.uv[0], 1 - r.uv[1] // glTF UV V=0 is top; flip to SMD V=0 bottom
        ];
        triangles.push({ material: matName, verts: [pack(a), pack(b), pack(c)] });
      }
    }
  }
  return { triangles, materials: [...matSet], images };
}

const f4 = (n: number): string => (Number.isFinite(n) ? n : 0).toFixed(4);

/** Exports an `ImportedMesh` to Valve StudioMDL `.smd` reference format (Source Z-up). */
export function generateSmdReference(mesh: ImportedMesh, scale = 32, swapYZ = true): string {
  const lines = [
    'version 1',
    'nodes',
    '0 "root" -1',
    'end',
    'skeleton',
    'time 0',
    '0 0.0000 0.0000 0.0000 0.0000 0.0000 0.0000',
    'end',
    'triangles'
  ];
  for (const tri of mesh.triangles) {
    lines.push(tri.material.replace(/\s+/g, '_') || 'default');
    for (const v of tri.verts) {
      const [x, y, z] = swapYZ ? [v[0] * scale, -v[2] * scale, v[1] * scale] : [v[0] * scale, v[1] * scale, v[2] * scale];
      const [nx, ny, nz] = swapYZ ? [v[3], -v[5], v[4]] : [v[3], v[4], v[5]];
      lines.push(`0 ${f4(x)} ${f4(y)} ${f4(z)} ${f4(nx)} ${f4(ny)} ${f4(nz)} ${f4(v[6])} ${f4(v[7])}`);
    }
  }
  lines.push('end', '');
  return lines.join('\n');
}

/** Minimal 1-frame idle animation `.smd` required by `studiomdl.exe`. */
export function generateSmdIdle(): string {
  return [
    'version 1',
    'nodes',
    '0 "root" -1',
    'end',
    'skeleton',
    'time 0',
    '0 0.0000 0.0000 0.0000 0.0000 0.0000 0.0000',
    'end',
    ''
  ].join('\n');
}

export interface QcOptions {
  modelName: string;
  smdRef: string;
  smdPhys?: string;
  cdMaterials: string;
  surfaceProp?: string;
  staticProp?: boolean;
  mass?: number;
}

/** Emits a valid Valve StudioMDL `.qc` script ready for `studiomdl.exe`. */
export function generateQcFile(opts: QcOptions): string {
  const mdl = opts.modelName.replace(/\\/g, '/').replace(/^models\//i, '').replace(/\.mdl$/i, '');
  const mats = opts.cdMaterials.replace(/\\/g, '/').replace(/^materials\//i, '').replace(/\/+$/, '') + '/';
  const lines = [
    `$modelname "${mdl}.mdl"`,
    `$body "studio" "${opts.smdRef}"`,
    `$cdmaterials "${mats}"`,
    `$surfaceprop "${(opts.surfaceProp || 'default').replace(/[^\w]/g, '')}"`
  ];
  if (opts.staticProp) lines.push('$staticprop');
  lines.push(`$sequence "idle" "${opts.smdRef}" loop fps 15`);
  if (opts.smdPhys) {
    lines.push(
      `$collisionmodel "${opts.smdPhys}"`,
      '{',
      `\t$mass ${Math.max(1, Math.round(opts.mass ?? 25))}`,
      '\t$concave',
      '}'
    );
  }
  lines.push('');
  return lines.join('\n');
}
