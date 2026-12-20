/**
 * VTF (Valve Texture Format) reader that produces a small RGBA preview.
 * Handles the usual world-texture formats; HDR / exotic formats return null.
 */
export interface Thumb {
  w: number;
  h: number;
  /** RGBA, w*h*4 bytes */
  data: Uint8Array;
}

export const VTF_FORMATS: Record<number, string> = {
  0: 'RGBA8888', 1: 'ABGR8888', 2: 'RGB888', 3: 'BGR888', 4: 'RGB565', 5: 'I8', 6: 'IA88', 8: 'A8',
  11: 'ARGB8888', 12: 'BGRA8888', 13: 'DXT1', 14: 'DXT3', 15: 'DXT5', 16: 'BGRX8888', 17: 'BGR565',
  18: 'BGRX5551', 19: 'BGRA4444', 20: 'DXT1_ONEBITALPHA', 21: 'BGRA5551'
};

/** Byte size of one image of the given format and dimensions, or 0 when the format is unsupported. */
export function imageSize(fmt: number, w: number, h: number): number {
  switch (fmt) {
    case 0: case 1: case 11: case 12: case 16: return w * h * 4;
    case 2: case 3: return w * h * 3;
    case 4: case 6: case 17: case 18: case 19: case 21: return w * h * 2;
    case 5: case 8: return w * h;
    case 13: case 20: return Math.max(1, (w + 3) >> 2) * Math.max(1, (h + 3) >> 2) * 8;
    case 14: case 15: return Math.max(1, (w + 3) >> 2) * Math.max(1, (h + 3) >> 2) * 16;
    default: return 0;
  }
}

const c565 = (v: number): [number, number, number] => [((v >> 11) & 31) * 255 / 31 | 0, ((v >> 5) & 63) * 255 / 63 | 0, (v & 31) * 255 / 31 | 0];

function dxtColors(b: Uint8Array, o: number, fourColor: boolean): number[][] {
  const c0 = b[o] | (b[o + 1] << 8);
  const c1 = b[o + 2] | (b[o + 3] << 8);
  const a = c565(c0);
  const z = c565(c1);
  const cols: number[][] = [[...a, 255], [...z, 255]];
  if (fourColor || c0 > c1) {
    cols.push([0, 1, 2].map((i) => ((2 * a[i] + z[i]) / 3) | 0).concat(255));
    cols.push([0, 1, 2].map((i) => ((a[i] + 2 * z[i]) / 3) | 0).concat(255));
  } else {
    cols.push([0, 1, 2].map((i) => ((a[i] + z[i]) / 2) | 0).concat(255));
    cols.push([0, 0, 0, 0]);
  }
  return cols;
}

function decodeDxt(src: Uint8Array, w: number, h: number, fmt: number): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  const bw = Math.max(1, (w + 3) >> 2);
  const bh = Math.max(1, (h + 3) >> 2);
  const stride = fmt === 13 || fmt === 20 ? 8 : 16;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const o = (by * bw + bx) * stride;
      const colorAt = stride === 8 ? o : o + 8;
      const cols = dxtColors(src, colorAt, stride === 16);
      const alphas: number[] = new Array(16).fill(255);
      if (fmt === 14) {
        for (let i = 0; i < 16; i++) {
          const byte = src[o + (i >> 1)];
          alphas[i] = (i & 1 ? byte >> 4 : byte & 15) * 17;
        }
      } else if (fmt === 15) {
        const a0 = src[o];
        const a1 = src[o + 1];
        const pal: number[] = [a0, a1];
        if (a0 > a1) for (let k = 1; k <= 6; k++) pal.push((((7 - k) * a0 + k * a1) / 7) | 0);
        else {
          for (let k = 1; k <= 4; k++) pal.push((((5 - k) * a0 + k * a1) / 5) | 0);
          pal.push(0, 255);
        }
        let bits = 0n;
        for (let k = 0; k < 6; k++) bits |= BigInt(src[o + 2 + k]) << BigInt(8 * k);
        for (let i = 0; i < 16; i++) alphas[i] = pal[Number((bits >> BigInt(3 * i)) & 7n)];
      }
      const idx = src[colorAt + 4] | (src[colorAt + 5] << 8) | (src[colorAt + 6] << 16) | (src[colorAt + 7] << 24);
      for (let py = 0; py < 4; py++) {
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          const y = by * 4 + py;
          if (x >= w || y >= h) continue;
          const k = py * 4 + px;
          const c = cols[(idx >>> (2 * k)) & 3];
          const d = (y * w + x) * 4;
          out[d] = c[0];
          out[d + 1] = c[1];
          out[d + 2] = c[2];
          out[d + 3] = fmt === 13 || fmt === 20 ? c[3] : alphas[k];
        }
      }
    }
  }
  return out;
}

function decodeRaw(src: Uint8Array, w: number, h: number, fmt: number): Uint8Array | null {
  const out = new Uint8Array(w * h * 4);
  const px = w * h;
  for (let i = 0; i < px; i++) {
    const d = i * 4;
    let r = 0, g = 0, b = 0, a = 255;
    switch (fmt) {
      case 0: [r, g, b, a] = [src[i * 4], src[i * 4 + 1], src[i * 4 + 2], src[i * 4 + 3]]; break;
      case 1: [a, b, g, r] = [src[i * 4], src[i * 4 + 1], src[i * 4 + 2], src[i * 4 + 3]]; break;
      case 2: [r, g, b] = [src[i * 3], src[i * 3 + 1], src[i * 3 + 2]]; break;
      case 3: [b, g, r] = [src[i * 3], src[i * 3 + 1], src[i * 3 + 2]]; break;
      case 4: { [r, g, b] = c565(src[i * 2] | (src[i * 2 + 1] << 8)); break; }
      case 17: { [r, g, b] = c565(src[i * 2] | (src[i * 2 + 1] << 8)); [r, b] = [b, r]; break; }
      case 5: r = g = b = src[i]; break;
      case 6: r = g = b = src[i * 2]; a = src[i * 2 + 1]; break;
      case 8: r = g = b = 255; a = src[i]; break;
      case 11: [a, r, g, b] = [src[i * 4], src[i * 4 + 1], src[i * 4 + 2], src[i * 4 + 3]]; break;
      case 12: [b, g, r, a] = [src[i * 4], src[i * 4 + 1], src[i * 4 + 2], src[i * 4 + 3]]; break;
      case 16: [b, g, r] = [src[i * 4], src[i * 4 + 1], src[i * 4 + 2]]; break;
      case 18: { const v = src[i * 2] | (src[i * 2 + 1] << 8); b = (v & 31) * 255 / 31 | 0; g = ((v >> 5) & 31) * 255 / 31 | 0; r = ((v >> 10) & 31) * 255 / 31 | 0; break; }
      case 21: { const v = src[i * 2] | (src[i * 2 + 1] << 8); b = (v & 31) * 255 / 31 | 0; g = ((v >> 5) & 31) * 255 / 31 | 0; r = ((v >> 10) & 31) * 255 / 31 | 0; a = v & 0x8000 ? 255 : 0; break; }
      case 19: { const v = src[i * 2] | (src[i * 2 + 1] << 8); b = (v & 15) * 17; g = ((v >> 4) & 15) * 17; r = ((v >> 8) & 15) * 17; a = ((v >> 12) & 15) * 17; break; }
      default: return null;
    }
    out[d] = r;
    out[d + 1] = g;
    out[d + 2] = b;
    out[d + 3] = a;
  }
  return out;
}

export interface VtfHeader {
  version: [number, number];
  width: number;
  height: number;
  flags: number;
  frames: number;
  format: number;
  mips: number;
  headerSize: number;
}

export function readVtfHeader(buf: Uint8Array): VtfHeader | null {
  if (buf.length < 64 || buf[0] !== 0x56 || buf[1] !== 0x54 || buf[2] !== 0x46 || buf[3] !== 0) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return {
    version: [dv.getUint32(4, true), dv.getUint32(8, true)],
    headerSize: dv.getUint32(12, true),
    width: dv.getUint16(16, true),
    height: dv.getUint16(18, true),
    flags: dv.getUint32(20, true),
    frames: Math.max(1, dv.getUint16(24, true)),
    format: dv.getInt32(52, true),
    mips: Math.max(1, buf[56])
  };
}

/** Decodes a preview of at most `maxDim` pixels on the long side. Returns null for unsupported data. */
export function decodeVtf(buf: Uint8Array, maxDim = 128): Thumb | null {
  const hd = readVtfHeader(buf);
  if (!hd || !hd.width || !hd.height) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (imageSize(hd.format, 4, 4) === 0) return null;
  const lowFmt = dv.getInt32(57, true);
  const lowW = buf[61];
  const lowH = buf[62];
  const lowSize = lowFmt >= 0 && lowW && lowH ? imageSize(lowFmt, lowW, lowH) : 0;
  const faces = hd.flags & 0x4000 ? 6 : 1;
  const depth = hd.version[1] >= 2 ? Math.max(1, dv.getUint16(63, true)) : 1;
  const dim = (m: number): [number, number] => [Math.max(1, hd.width >> m), Math.max(1, hd.height >> m)];
  const block = (m: number): number => imageSize(hd.format, ...dim(m)) * hd.frames * faces * depth;

  // smallest mip that is still at least maxDim, else the full-size image
  let pick = 0;
  for (let m = hd.mips - 1; m >= 0; m--) {
    const [w, h] = dim(m);
    if (Math.max(w, h) >= maxDim) {
      pick = m;
      break;
    }
  }
  let offset = hd.headerSize + lowSize;
  for (let m = hd.mips - 1; m > pick; m--) offset += block(m);
  const [w, h] = dim(pick);
  const need = imageSize(hd.format, w, h);
  if (offset + need > buf.length) return null;
  const src = buf.subarray(offset, offset + need);
  const rgba = hd.format === 13 || hd.format === 14 || hd.format === 15 || hd.format === 20 ? decodeDxt(src, w, h, hd.format) : decodeRaw(src, w, h, hd.format);
  if (!rgba) return null;
  if (Math.max(w, h) <= maxDim) return { w, h, data: rgba };
  const k = maxDim / Math.max(w, h);
  const tw = Math.max(1, Math.round(w * k));
  const th = Math.max(1, Math.round(h * k));
  const out = new Uint8Array(tw * th * 4);
  for (let y = 0; y < th; y++) {
    const sy = Math.min(h - 1, Math.floor(y / k));
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(w - 1, Math.floor(x / k));
      const s = (sy * w + sx) * 4;
      const d = (y * tw + x) * 4;
      out[d] = rgba[s];
      out[d + 1] = rgba[s + 1];
      out[d + 2] = rgba[s + 2];
      out[d + 3] = rgba[s + 3];
    }
  }
  return { w: tw, h: th, data: out };
}

const pow2Ceil = (n: number): number => {
  let p = 1;
  while (p < n && p < 2048) p <<= 1;
  return p;
};

/** Resamples an RGBA buffer bilinearly/nearest to [tw, th]. */
function resampleRgba(src: Uint8Array, w: number, h: number, tw: number, th: number): Uint8Array {
  if (w === tw && h === th) return src;
  const out = new Uint8Array(tw * th * 4);
  for (let y = 0; y < th; y++) {
    const sy = Math.min(h - 1, Math.floor((y * h) / th));
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(w - 1, Math.floor((x * w) / tw));
      const si = (sy * w + sx) * 4;
      const di = (y * tw + x) * 4;
      out[di] = src[si];
      out[di + 1] = src[si + 1];
      out[di + 2] = src[si + 2];
      out[di + 3] = src[si + 3];
    }
  }
  return out;
}

/**
 * Encodes an RGBA8888 image as a valid uncompressed VTF v7.2 file (great for UI chapter thumbnails).
 * Automatically resizes to power-of-two dimensions required by older Source Engine builds.
 */
export function encodeVtfRgba(w: number, h: number, rgba: Uint8Array, clamp = true): Uint8Array {
  const tw = pow2Ceil(Math.max(4, Math.min(1024, Math.round(w))));
  const th = pow2Ceil(Math.max(4, Math.min(1024, Math.round(h))));
  const pixels = resampleRgba(rgba, w, h, tw, th);
  const headerSize = 80;
  const out = new Uint8Array(headerSize + pixels.length);
  const dv = new DataView(out.buffer);
  out[0] = 0x56; // V
  out[1] = 0x54; // T
  out[2] = 0x46; // F
  out[3] = 0x00;
  dv.setUint32(4, 7, true); // version major
  dv.setUint32(8, 2, true); // version minor
  dv.setUint32(12, headerSize, true);
  dv.setUint16(16, tw, true);
  dv.setUint16(18, th, true);
  // CLAMP_S (0x04) | CLAMP_T (0x08) | NOMIP (0x100) | NOLOD (0x200) | EIGHTBITALPHA (0x2000)
  const flags = (clamp ? 0x0c : 0) | 0x100 | 0x200 | 0x2000;
  dv.setUint32(20, flags, true);
  dv.setUint16(24, 1, true); // frames
  dv.setUint16(26, 0, true); // firstFrame
  dv.setFloat32(32, 0.5, true); // reflectivity RGB
  dv.setFloat32(36, 0.5, true);
  dv.setFloat32(40, 0.5, true);
  dv.setFloat32(48, 1.0, true); // bumpmapScale
  dv.setInt32(52, 0, true); // IMAGE_FORMAT_RGBA8888
  out[56] = 1; // mipmapCount
  dv.setInt32(57, -1, true); // lowResImageFormat (none)
  out[61] = 0; // lowResWidth
  out[62] = 0; // lowResHeight
  dv.setUint16(63, 1, true); // depth
  out.set(pixels, headerSize);
  return out;
}
