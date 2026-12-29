import { fromSource, V3 } from './types';

export interface PrtData {
  format: string;
  numClusters: number;
  numPortals: number;
  /** Portal polygons converted to Three.js Y-up space. */
  portals: V3[][];
}

export interface BspPakEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
}

export interface BspInfo {
  version: number;
  mapRevision: number;
  planes: number;
  faces: number;
  models: number;
  brushes: number;
  brushSides: number;
  leafs: number;
  entitiesBytes: number;
  pakBytes: number;
  pakFiles: BspPakEntry[];
  fileBytes: number;
}

/**
 * Parses a Source Engine visleaf portal file (`.prt`: `PRT1`, `PRT1-AM`, or `PRT2`).
 * Coordinates are converted from Source Z-up to Three.js Y-up.
 */
export function parsePrtFile(text: string): PrtData {
  const lines = (text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('//'));
  if (lines.length < 3) return { format: '', numClusters: 0, numPortals: 0, portals: [] };

  const format = lines[0];
  let idx = 1;
  const numClusters = parseInt(lines[idx++], 10) || 0;
  const numPortals = parseInt(lines[idx++], 10) || 0;
  if (/^PRT2$/i.test(format) && idx < lines.length) {
    // PRT2 has an extra numSolidFaces / cluster leaf mapping line before portals
    idx++;
  }

  const portals: V3[][] = [];
  for (; idx < lines.length && portals.length < 20000; idx++) {
    const line = lines[idx];
    const pts: V3[] = [];
    const re = /\(\s*([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const sx = Number(m[1]);
      const sy = Number(m[2]);
      const sz = Number(m[3]);
      if (Number.isFinite(sx) && Number.isFinite(sy) && Number.isFinite(sz)) {
        pts.push(fromSource([sx, sy, sz]));
      }
    }
    if (pts.length >= 3) portals.push(pts);
  }
  return { format, numClusters, numPortals, portals };
}

const LUMP_ENTITIES = 0;
const LUMP_PLANES = 1;
const LUMP_FACES = 7;
const LUMP_LEAFS = 10;
const LUMP_MODELS = 14;
const LUMP_BRUSHES = 18;
const LUMP_BRUSHSIDES = 19;
const LUMP_PAKFILE = 40;
const HEADER_LUMPS = 64;
const HEADER_SIZE = 8 + HEADER_LUMPS * 16 + 4; // 1036 bytes

const tdUtf8 = new TextDecoder('utf-8', { fatal: false });
const teUtf8 = new TextEncoder();

interface LumpEntry {
  fileofs: number;
  filelen: number;
  version: number;
  fourCC: number;
}

function readLumps(buf: Uint8Array): LumpEntry[] | null {
  if (buf.length < HEADER_SIZE) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf[0] !== 0x56 || buf[1] !== 0x42 || buf[2] !== 0x53 || buf[3] !== 0x50) return null; // 'VBSP'
  const lumps: LumpEntry[] = [];
  for (let i = 0; i < HEADER_LUMPS; i++) {
    const o = 8 + i * 16;
    lumps.push({
      fileofs: dv.getInt32(o, true),
      filelen: dv.getInt32(o + 4, true),
      version: dv.getInt32(o + 8, true),
      fourCC: dv.getInt32(o + 12, true)
    });
  }
  return lumps;
}

/** Parses central directory records from an embedded ZIP (BSP Lump 40 pakfile). */
function parseZipDirectory(pak: Uint8Array): BspPakEntry[] {
  if (pak.length < 22) return [];
  const dv = new DataView(pak.buffer, pak.byteOffset, pak.byteLength);
  // Scan backwards for End of Central Directory signature 0x06054b50
  const minPos = Math.max(0, pak.length - 65557);
  let eocd = -1;
  for (let i = pak.length - 22; i >= minPos; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const entryCount = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (cdOffset >= pak.length) return [];

  const entries: BspPakEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < entryCount && p + 46 <= pak.length; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const compressedSize = dv.getUint32(p + 20, true);
    const uncompressedSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    if (p + 46 + nameLen > pak.length) break;
    const name = tdUtf8.decode(pak.subarray(p + 46, p + 46 + nameLen));
    entries.push({ name, compressedSize, uncompressedSize });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * Inspects a compiled Source Engine `.bsp` (`VBSP` v19-21) header, lump counts,
 * and embedded ZIP pakfile (Lump 40).
 */
export function inspectBsp(buf: Uint8Array): BspInfo | null {
  const lumps = readLumps(buf);
  if (!lumps) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = dv.getInt32(4, true);
  const mapRevision = dv.getInt32(8 + HEADER_LUMPS * 16, true);

  const pak = lumps[LUMP_PAKFILE];
  let pakFiles: BspPakEntry[] = [];
  if (pak.fileofs > 0 && pak.filelen > 0 && pak.fileofs + pak.filelen <= buf.length) {
    pakFiles = parseZipDirectory(buf.subarray(pak.fileofs, pak.fileofs + pak.filelen));
  }

  return {
    version,
    mapRevision,
    planes: Math.floor(lumps[LUMP_PLANES].filelen / 20),
    faces: Math.floor(lumps[LUMP_FACES].filelen / 56),
    models: Math.floor(lumps[LUMP_MODELS].filelen / 48),
    brushes: Math.floor(lumps[LUMP_BRUSHES].filelen / 12),
    brushSides: Math.floor(lumps[LUMP_BRUSHSIDES].filelen / 8),
    leafs: Math.floor(lumps[LUMP_LEAFS].filelen / (version >= 20 ? 32 : 56)),
    entitiesBytes: lumps[LUMP_ENTITIES].filelen,
    pakBytes: pak.filelen,
    pakFiles,
    fileBytes: buf.length
  };
}

/** Extracts the UTF-8 entity lump text (Lump 0) from a Source `.bsp`. */
export function readBspEntities(buf: Uint8Array): string | null {
  const lumps = readLumps(buf);
  if (!lumps) return null;
  const ent = lumps[LUMP_ENTITIES];
  if (ent.fileofs < 0 || ent.filelen <= 0 || ent.fileofs + ent.filelen > buf.length) return null;
  const raw = buf.subarray(ent.fileofs, ent.fileofs + ent.filelen);
  let end = raw.length;
  while (end > 0 && raw[end - 1] === 0) end--;
  return tdUtf8.decode(raw.subarray(0, end));
}

const align4 = (n: number): number => (n + 3) & ~3;

/**
 * Replaces the entity lump (Lump 0) in a Source `.bsp` cleanly (EntSpy-style),
 * rebuilding the 4-byte-aligned lump layout while preserving every other lump bit-for-bit.
 */
export function patchBspEntities(buf: Uint8Array, newEntText: string): Uint8Array {
  const lumps = readLumps(buf);
  if (!lumps) throw new Error('Invalid VBSP file');

  const entBytesRaw = teUtf8.encode(newEntText.endsWith('\0') ? newEntText : `${newEntText}\0`);
  const order = lumps
    .map((l, idx) => ({ idx, ...l }))
    .filter((l) => l.filelen > 0 && l.fileofs >= HEADER_SIZE && l.fileofs + l.filelen <= buf.length)
    .sort((a, b) => a.fileofs - b.fileofs);

  const hasLump0 = order.some((o) => o.idx === LUMP_ENTITIES);
  if (!hasLump0) {
    order.unshift({ idx: LUMP_ENTITIES, ...lumps[LUMP_ENTITIES], fileofs: HEADER_SIZE, filelen: 0 });
  }

  let total = HEADER_SIZE;
  const layout: { idx: number; newOfs: number; newLen: number; data: Uint8Array }[] = [];
  for (const item of order) {
    const data =
      item.idx === LUMP_ENTITIES
        ? entBytesRaw
        : buf.subarray(item.fileofs, item.fileofs + item.filelen);
    const padded = align4(data.length);
    layout.push({ idx: item.idx, newOfs: total, newLen: data.length, data });
    total += padded;
  }

  const out = new Uint8Array(total);
  // Copy header (magic, version, mapRevision, lump versions/fourCCs)
  out.set(buf.subarray(0, HEADER_SIZE), 0);
  const dv = new DataView(out.buffer);
  for (const item of layout) {
    out.set(item.data, item.newOfs);
    const o = 8 + item.idx * 16;
    dv.setInt32(o, item.newOfs, true);
    dv.setInt32(o + 4, item.newLen, true);
  }
  return out;
}
