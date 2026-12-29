import {
  Brush,
  BrushEnt,
  ColorCorrectionCfg,
  CordonBox,
  DEFAULT_SKY,
  defOf,
  Displacement,
  ENTITY_DEFS,
  Entity,
  FaceUv,
  isShape,
  MATERIALS,
  SceneData,
  SceneMeta,
  StickyNote,
  TRIGGER_MAT,
  V3
} from './types';

const isV3 = (v: unknown): v is V3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

export function cleanProps(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || k.length > 64 || typeof v === 'object') continue;
    out[k.replace(/["\r\n]/g, '')] = String(v ?? '').replace(/["\r\n]/g, '').slice(0, 512);
  }
  return out;
}

const cleanText = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 16000) : '');
const cleanTag = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().replace(/[^\w\- ]/g, '').slice(0, 48);
  return s || undefined;
};

function cleanPolys(raw: unknown): V3[][] | undefined {
  if (!Array.isArray(raw) || raw.length < 4 || raw.length > 64) return undefined;
  const out: V3[][] = [];
  for (const face of raw) {
    if (!Array.isArray(face) || face.length < 3 || face.length > 32) return undefined;
    const pts: V3[] = [];
    for (const p of face) {
      if (!isV3(p)) return undefined;
      pts.push([Math.max(-0.55, Math.min(0.55, p[0])), Math.max(-0.55, Math.min(0.55, p[1])), Math.max(-0.55, Math.min(0.55, p[2]))]);
    }
    out.push(pts);
  }
  return out;
}

function cleanFaceMats(raw: unknown): Record<number, string> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<number, string> = {};
  let any = false;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0 || idx > 64 || typeof v !== 'string' || !v.trim()) continue;
    out[idx] = v.trim().slice(0, 128);
    any = true;
  }
  return any ? out : undefined;
}

function cleanFaceUvs(raw: unknown): Record<number, FaceUv> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<number, FaceUv> = {};
  let any = false;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0 || idx > 64 || !v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    const uv: FaceUv = {};
    if (typeof o.scale === 'number' && Number.isFinite(o.scale) && o.scale >= 0.01 && o.scale <= 64) uv.scale = o.scale;
    if (Array.isArray(o.shift) && o.shift.length === 2 && o.shift.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      uv.shift = [o.shift[0] as number, o.shift[1] as number];
    }
    if (typeof o.rot === 'number' && Number.isFinite(o.rot)) uv.rot = ((o.rot % 360) + 360) % 360;
    if (typeof o.lightmap === 'number' && Number.isFinite(o.lightmap) && o.lightmap >= 2 && o.lightmap <= 256) uv.lightmap = Math.round(o.lightmap);
    if (o.align === 'face' || o.align === 'world') uv.align = o.align;
    if (Object.keys(uv).length > 0) {
      out[idx] = uv;
      any = true;
    }
  }
  return any ? out : undefined;
}

function cleanDisp(raw: unknown): Displacement | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const d = raw as Record<string, unknown>;
  const power = d.power === 4 ? 4 : d.power === 3 ? 3 : d.power === 2 ? 2 : null;
  if (!power || !Array.isArray(d.heights)) return undefined;
  const side = (1 << power) + 1;
  const want = side * side;
  if (d.heights.length !== want || !d.heights.every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined;
  const alphas =
    Array.isArray(d.alphas) && d.alphas.length === want && d.alphas.every((n) => typeof n === 'number' && Number.isFinite(n))
      ? (d.alphas as number[]).map((n) => Math.max(0, Math.min(255, Math.round(n))))
      : undefined;
  const faceIdx = typeof d.faceIdx === 'number' && Number.isInteger(d.faceIdx) && d.faceIdx >= 0 && d.faceIdx < 6 ? d.faceIdx : undefined;
  const offsets =
    Array.isArray(d.offsets) && d.offsets.length === want && d.offsets.every((v) => isV3(v))
      ? (d.offsets as V3[]).map(([x, y, z]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100, Math.round(z * 100) / 100] as V3)
      : undefined;
  return {
    power,
    heights: (d.heights as number[]).map((n) => Math.round(n * 100) / 100),
    ...(alphas ? { alphas } : {}),
    ...(faceIdx !== undefined ? { faceIdx } : {}),
    ...(offsets ? { offsets } : {})
  };
}

function cleanNotes(raw: unknown): StickyNote[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: StickyNote[] = [];
  for (const n of raw) {
    if (!n || typeof n !== 'object') continue;
    const o = n as Record<string, unknown>;
    if (typeof o.id !== 'string' || !o.id || !isV3(o.pos) || typeof o.text !== 'string') continue;
    out.push({
      id: o.id.slice(0, 64),
      pos: o.pos,
      author: typeof o.author === 'string' ? o.author.slice(0, 24) : 'Mapper',
      color: typeof o.color === 'string' && /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : '#ffd166',
      text: o.text.slice(0, 500),
      ...(o.resolved === true ? { resolved: true } : {}),
      createdAt: typeof o.createdAt === 'number' && Number.isFinite(o.createdAt) ? o.createdAt : Date.now()
    });
  }
  return out.length ? out : undefined;
}

function cleanColorCorrection(raw: unknown): ColorCorrectionCfg | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const num = (v: unknown, fb: number, lo: number, hi: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb;
  const v3 = (v: unknown, fb: [number, number, number]): [number, number, number] =>
    isV3(v) ? [v[0], v[1], v[2]] : fb;
  return {
    name: typeof o.name === 'string' && o.name.trim() ? o.name.replace(/[^\w\-]/g, '_').slice(0, 32) : 'srcoop',
    exposure: num(o.exposure, 0, -2, 2),
    contrast: num(o.contrast, 1, 0.4, 2.5),
    saturation: num(o.saturation, 1, 0, 2.5),
    temperature: num(o.temperature, 0, -1, 1),
    tint: num(o.tint, 0, -1, 1),
    lift: v3(o.lift, [0, 0, 0]),
    gain: v3(o.gain, [1, 1, 1])
  };
}

/** Validates and upgrades a scene (v1 or v2) loaded from disk or the network. Throws on garbage. */
export function normalizeScene(raw: unknown): SceneData {
  if (!raw || typeof raw !== 'object') throw new Error('not a .srcoop.json map');
  const d = raw as Record<string, unknown>;
  if (!Array.isArray(d.brushes) || !Array.isArray(d.entities)) throw new Error('not a .srcoop.json map');

  const seen = new Set<string>();
  const brushes: Brush[] = [];
  const entities: Entity[] = [];
  const take = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length < 64 && !seen.has(id) && !!seen.add(id);
  const size3 = (v: unknown, fb: V3): V3 => (isV3(v) ? (v.map((n) => Math.max(1, n)) as V3) : fb);

  for (const b of d.brushes as Record<string, unknown>[]) {
    if (!b || !take(b.id) || !isV3(b.pos) || !isV3(b.size)) continue;
    let ent: BrushEnt | undefined;
    const e = b.ent as Record<string, unknown> | undefined;
    if (e && typeof e.classname === 'string' && e.classname)
      ent = { classname: e.classname.slice(0, 64), props: cleanProps(e.props), outputs: cleanText(e.outputs) };
    const group = cleanTag(b.group);
    const layer = cleanTag(b.layer);
    const rot = isV3(b.rot) && b.rot.some((x) => Math.abs(x) > 1e-4) ? (b.rot.map((x) => Math.round(x * 100) / 100) as V3) : undefined;
    const polys = cleanPolys(b.polys);
    const faceMats = cleanFaceMats(b.faceMats);
    const faceUvs = cleanFaceUvs(b.faceUvs);
    const disp = cleanDisp(b.disp);
    const uvShift =
      Array.isArray(b.uvShift) && b.uvShift.length === 2 && b.uvShift.every((n) => typeof n === 'number' && Number.isFinite(n))
        ? ([b.uvShift[0], b.uvShift[1]] as [number, number])
        : undefined;
    const uvScale = typeof b.uvScale === 'number' && Number.isFinite(b.uvScale) && b.uvScale >= 0.01 && b.uvScale <= 64 ? b.uvScale : undefined;
    const uvRot = typeof b.uvRot === 'number' && Number.isFinite(b.uvRot) ? ((b.uvRot % 360) + 360) % 360 : undefined;
    const lightmap = typeof b.lightmap === 'number' && Number.isFinite(b.lightmap) && b.lightmap >= 2 && b.lightmap <= 256 ? Math.round(b.lightmap) : undefined;
    const locked = b.locked === true ? true : undefined;
    brushes.push({
      id: b.id as string,
      pos: b.pos,
      size: size3(b.size, [64, 64, 64]),
      material: typeof b.material === 'string' && b.material.trim() ? b.material.trim().slice(0, 128) : MATERIALS[0],
      shape: isShape(b.shape) ? b.shape : 'box',
      ...(ent ? { ent } : {}),
      ...(rot ? { rot } : {}),
      ...(polys ? { polys } : {}),
      ...(faceMats ? { faceMats } : {}),
      ...(faceUvs ? { faceUvs } : {}),
      ...(disp ? { disp } : {}),
      ...(uvShift ? { uvShift } : {}),
      ...(group ? { group } : {}),
      ...(layer ? { layer } : {}),
      ...(uvScale !== undefined ? { uvScale } : {}),
      ...(uvRot !== undefined ? { uvRot } : {}),
      ...(lightmap !== undefined ? { lightmap } : {}),
      ...(locked ? { locked } : {})
    });
  }

  for (const e of d.entities as Record<string, unknown>[]) {
    if (!e || typeof e.classname !== 'string' || !e.classname || !isV3(e.pos) || !take(e.id)) continue;
    const classname = e.classname.slice(0, 64);
    const group = cleanTag(e.group);
    const layer = cleanTag(e.layer);
    const locked = e.locked === true ? true : undefined;
    if (ENTITY_DEFS[classname]?.brush) {
      brushes.push({
        id: e.id as string,
        pos: e.pos,
        size: size3(e.size, [64, 64, 64]),
        material: TRIGGER_MAT,
        shape: 'box',
        ent: { classname, props: cleanProps(e.props), outputs: cleanText(e.outputs) },
        ...(group ? { group } : {}),
        ...(layer ? { layer } : {}),
        ...(locked ? { locked } : {})
      });
      continue;
    }
    entities.push({
      id: e.id as string,
      classname,
      pos: e.pos,
      size: [16, 16, 16],
      props: { ...defOf(classname).props, ...cleanProps(e.props) },
      outputs: cleanText(e.outputs),
      ...(group ? { group } : {}),
      ...(layer ? { layer } : {}),
      ...(locked ? { locked } : {})
    });
  }

  const rawMeta = (d.meta ?? {}) as Record<string, unknown>;
  const sky = typeof rawMeta.skyname === 'string' && /^[\w-]{1,64}$/.test(rawMeta.skyname) ? rawMeta.skyname : DEFAULT_SKY;
  const title = typeof rawMeta.title === 'string' ? rawMeta.title.replace(/["\r\n]/g, '').trim().slice(0, 128) : '';
  let cordon: CordonBox | undefined;
  const rc = rawMeta.cordon as Record<string, unknown> | undefined;
  if (rc && isV3(rc.lo) && isV3(rc.hi)) {
    cordon = { lo: rc.lo, hi: rc.hi, active: rc.active === true };
  }
  const notes = cleanNotes(rawMeta.notes);
  const colorCorrection = cleanColorCorrection(rawMeta.colorCorrection);
  const meta: SceneMeta = {
    skyname: sky,
    ...(title ? { title } : {}),
    ...(cordon ? { cordon } : {}),
    ...(notes ? { notes } : {}),
    ...(colorCorrection ? { colorCorrection } : {})
  };
  return { version: 2, meta, brushes, entities };
}
