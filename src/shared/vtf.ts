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

/** Smooth bilinear RGBA resampling. */
export function resampleRgbaBilinear(src: Uint8Array, w: number, h: number, tw: number, th: number): Uint8Array {
  if (w === tw && h === th) return src.slice();
  const out = new Uint8Array(tw * th * 4);
  for (let y = 0; y < th; y++) {
    const gy = (y / Math.max(1, th - 1)) * Math.max(0, h - 1);
    const y0 = Math.floor(gy);
    const y1 = Math.min(h - 1, y0 + 1);
    const fy = gy - y0;
    for (let x = 0; x < tw; x++) {
      const gx = (x / Math.max(1, tw - 1)) * Math.max(0, w - 1);
      const x0 = Math.floor(gx);
      const x1 = Math.min(w - 1, x0 + 1);
      const fx = gx - x0;
      const di = (y * tw + x) * 4;
      for (let c = 0; c < 4; c++) {
        const p00 = src[(y0 * w + x0) * 4 + c];
        const p10 = src[(y0 * w + x1) * 4 + c];
        const p01 = src[(y1 * w + x0) * 4 + c];
        const p11 = src[(y1 * w + x1) * 4 + c];
        out[di + c] = Math.round((1 - fy) * ((1 - fx) * p00 + fx * p10) + fy * ((1 - fx) * p01 + fx * p11));
      }
    }
  }
  return out;
}

/** Generates a Sobel tangent-space Normal Map RGBA buffer from a grayscale/color diffuse image. */
export function generateNormalMapRgba(w: number, h: number, rgba: Uint8Array, strength = 2.0): Uint8Array {
  const lum = (x: number, y: number): number => {
    const wx = ((x % w) + w) % w;
    const wy = ((y % h) + h) % h;
    const i = (wy * w + wx) * 4;
    return (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) / 255;
  };
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = lum(x - 1, y - 1);
      const t = lum(x, y - 1);
      const tr = lum(x + 1, y - 1);
      const l = lum(x - 1, y);
      const r = lum(x + 1, y);
      const bl = lum(x - 1, y + 1);
      const b = lum(x, y + 1);
      const br = lum(x + 1, y + 1);
      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);
      const i = (y * w + x) * 4;
      out[i] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      out[i + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      out[i + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
      out[i + 3] = 255;
    }
  }
  return out;
}

/** Generates a full mipmap chain from largest (index 0) down to 1x1. */
export function generateMipChain(w: number, h: number, rgba: Uint8Array): { w: number; h: number; data: Uint8Array }[] {
  const mips: { w: number; h: number; data: Uint8Array }[] = [{ w, h, data: rgba }];
  let cw = w;
  let ch = h;
  let cur = rgba;
  while (cw > 1 || ch > 1) {
    const nw = Math.max(1, cw >> 1);
    const nh = Math.max(1, ch >> 1);
    const next = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        let r = 0, g = 0, b = 0, a = 0;
        for (let dy = 0; dy < 2; dy++) {
          const sy = Math.min(ch - 1, y * 2 + dy);
          for (let dx = 0; dx < 2; dx++) {
            const sx = Math.min(cw - 1, x * 2 + dx);
            const si = (sy * cw + sx) * 4;
            r += cur[si];
            g += cur[si + 1];
            b += cur[si + 2];
            a += cur[si + 3];
          }
        }
        const di = (y * nw + x) * 4;
        next[di] = r >> 2;
        next[di + 1] = g >> 2;
        next[di + 2] = b >> 2;
        next[di + 3] = a >> 2;
      }
    }
    mips.push({ w: nw, h: nh, data: next });
    cw = nw;
    ch = nh;
    cur = next;
  }
  return mips;
}

const toRgb565 = (r: number, g: number, b: number): number =>
  (((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3)) & 0xffff;

function encodeDxtColorBlock(out: Uint8Array, off: number, block: Uint8Array): void {
  let minR = 255, minG = 255, minB = 255;
  let maxR = 0, maxG = 0, maxB = 0;
  for (let i = 0; i < 16; i++) {
    const r = block[i * 4];
    const g = block[i * 4 + 1];
    const b = block[i * 4 + 2];
    if (r < minR) minR = r;
    if (g < minG) minG = g;
    if (b < minB) minB = b;
    if (r > maxR) maxR = r;
    if (g > maxG) maxG = g;
    if (b > maxB) maxB = b;
  }
  let c0 = toRgb565(maxR, maxG, maxB);
  let c1 = toRgb565(minR, minG, minB);
  if (c0 < c1) {
    const tmp = c0;
    c0 = c1;
    c1 = tmp;
  }
  const p0 = c565(c0);
  const p1 = c565(c1);
  const pal: [number, number, number][] = [
    p0,
    p1,
    [Math.round((2 * p0[0] + p1[0]) / 3), Math.round((2 * p0[1] + p1[1]) / 3), Math.round((2 * p0[2] + p1[2]) / 3)],
    [Math.round((p0[0] + 2 * p1[0]) / 3), Math.round((p0[1] + 2 * p1[1]) / 3), Math.round((p0[2] + 2 * p1[2]) / 3)]
  ];
  let indices = 0;
  for (let i = 0; i < 16; i++) {
    const r = block[i * 4];
    const g = block[i * 4 + 1];
    const b = block[i * 4 + 2];
    let best = 0;
    let bestD = Infinity;
    for (let k = 0; k < 4; k++) {
      const dr = r - pal[k][0];
      const dg = g - pal[k][1];
      const db = b - pal[k][2];
      const d = dr * dr + dg * dg + db * db;
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    indices |= best << (2 * i);
  }
  out[off] = c0 & 0xff;
  out[off + 1] = (c0 >> 8) & 0xff;
  out[off + 2] = c1 & 0xff;
  out[off + 3] = (c1 >> 8) & 0xff;
  out[off + 4] = indices & 0xff;
  out[off + 5] = (indices >>> 8) & 0xff;
  out[off + 6] = (indices >>> 16) & 0xff;
  out[off + 7] = (indices >>> 24) & 0xff;
}

/** Pure TypeScript DXT1 (BC1) block encoder. */
export function encodeDxt1(w: number, h: number, rgba: Uint8Array): Uint8Array {
  const bw = Math.max(1, (w + 3) >> 2);
  const bh = Math.max(1, (h + 3) >> 2);
  const out = new Uint8Array(bw * bh * 8);
  const block = new Uint8Array(64);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      for (let py = 0; py < 4; py++) {
        const sy = Math.min(h - 1, by * 4 + py);
        for (let px = 0; px < 4; px++) {
          const sx = Math.min(w - 1, bx * 4 + px);
          const si = (sy * w + sx) * 4;
          const di = (py * 4 + px) * 4;
          block[di] = rgba[si];
          block[di + 1] = rgba[si + 1];
          block[di + 2] = rgba[si + 2];
          block[di + 3] = rgba[si + 3];
        }
      }
      encodeDxtColorBlock(out, (by * bw + bx) * 8, block);
    }
  }
  return out;
}

/** Pure TypeScript DXT5 (BC3) block encoder (interpolated alpha + DXT1 color). */
export function encodeDxt5(w: number, h: number, rgba: Uint8Array): Uint8Array {
  const bw = Math.max(1, (w + 3) >> 2);
  const bh = Math.max(1, (h + 3) >> 2);
  const out = new Uint8Array(bw * bh * 16);
  const block = new Uint8Array(64);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let minA = 255;
      let maxA = 0;
      for (let py = 0; py < 4; py++) {
        const sy = Math.min(h - 1, by * 4 + py);
        for (let px = 0; px < 4; px++) {
          const sx = Math.min(w - 1, bx * 4 + px);
          const si = (sy * w + sx) * 4;
          const di = (py * 4 + px) * 4;
          block[di] = rgba[si];
          block[di + 1] = rgba[si + 1];
          block[di + 2] = rgba[si + 2];
          const a = rgba[si + 3];
          block[di + 3] = a;
          if (a < minA) minA = a;
          if (a > maxA) maxA = a;
        }
      }
      const off = (by * bw + bx) * 16;
      const a0 = maxA;
      const a1 = minA;
      const pal: number[] = [a0, a1];
      if (a0 > a1) {
        for (let k = 1; k <= 6; k++) pal.push(Math.round(((7 - k) * a0 + k * a1) / 7));
      } else {
        for (let k = 1; k <= 4; k++) pal.push(Math.round(((5 - k) * a0 + k * a1) / 5));
        pal.push(0, 255);
      }
      let bits = 0n;
      for (let i = 0; i < 16; i++) {
        const a = block[i * 4 + 3];
        let best = 0;
        let bestD = 999;
        for (let k = 0; k < 8; k++) {
          const d = Math.abs(a - pal[k]);
          if (d < bestD) {
            bestD = d;
            best = k;
          }
        }
        bits |= BigInt(best) << BigInt(3 * i);
      }
      out[off] = a0;
      out[off + 1] = a1;
      for (let k = 0; k < 6; k++) out[off + 2 + k] = Number((bits >> BigInt(8 * k)) & 0xffn);
      encodeDxtColorBlock(out, off + 8, block);
    }
  }
  return out;
}

export interface VtfEncodeOpts {
  format?: 'dxt1' | 'dxt5' | 'rgba8888';
  mipmaps?: boolean;
  clamp?: boolean;
  normal?: boolean;
}

/**
 * Encodes an RGBA8888 image as a valid Source Engine VTF v7.2 file with optional
 * DXT1/DXT5 compression, full mipmap pyramid, bilinear resampling, and reflectivity calc.
 */
export function encodeVtfAdvanced(w: number, h: number, rgba: Uint8Array, opts?: VtfEncodeOpts): Uint8Array {
  const tw = pow2Ceil(Math.max(4, Math.min(1024, Math.round(w))));
  const th = pow2Ceil(Math.max(4, Math.min(1024, Math.round(h))));
  const basePixels = resampleRgbaBilinear(rgba, w, h, tw, th);
  const format = opts?.format ?? 'dxt5';
  const fmtCode = format === 'dxt1' ? 13 : format === 'dxt5' ? 15 : 0;
  const wantMips = opts?.mipmaps !== false;
  const mips = wantMips ? generateMipChain(tw, th, basePixels) : [{ w: tw, h: th, data: basePixels }];

  // Compute average reflectivity RGB (linear-ish approximation)
  let sr = 0, sg = 0, sb = 0;
  const nPx = tw * th;
  for (let i = 0; i < nPx; i++) {
    sr += basePixels[i * 4];
    sg += basePixels[i * 4 + 1];
    sb += basePixels[i * 4 + 2];
  }
  const refR = sr / (nPx * 255);
  const refG = sg / (nPx * 255);
  const refB = sb / (nPx * 255);

  // VTF stores mips from smallest (1x1) to largest (tw x th)
  const encodedMips = mips
    .slice()
    .reverse()
    .map((m) => (format === 'dxt1' ? encodeDxt1(m.w, m.h, m.data) : format === 'dxt5' ? encodeDxt5(m.w, m.h, m.data) : m.data));

  const headerSize = 80;
  const totalData = encodedMips.reduce((s, b) => s + b.length, 0);
  const out = new Uint8Array(headerSize + totalData);
  const dv = new DataView(out.buffer);
  out[0] = 0x56;
  out[1] = 0x54;
  out[2] = 0x46;
  out[3] = 0x00;
  dv.setUint32(4, 7, true);
  dv.setUint32(8, 2, true);
  dv.setUint32(12, headerSize, true);
  dv.setUint16(16, tw, true);
  dv.setUint16(18, th, true);
  let flags = 0;
  if (opts?.clamp) flags |= 0x0c; // CLAMP_S | CLAMP_T
  if (!wantMips) flags |= 0x100 | 0x200; // NOMIP | NOLOD
  if (format === 'dxt5' || format === 'rgba8888') flags |= 0x2000; // EIGHTBITALPHA
  if (opts?.normal) flags |= 0x80; // NORMAL
  dv.setUint32(20, flags, true);
  dv.setUint16(24, 1, true);
  dv.setUint16(26, 0, true);
  dv.setFloat32(32, refR, true);
  dv.setFloat32(36, refG, true);
  dv.setFloat32(40, refB, true);
  dv.setFloat32(48, 1.0, true);
  dv.setInt32(52, fmtCode, true);
  out[56] = mips.length;
  dv.setInt32(57, -1, true);
  out[61] = 0;
  out[62] = 0;
  dv.setUint16(63, 1, true);

  let cursor = headerSize;
  for (const chunk of encodedMips) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}
