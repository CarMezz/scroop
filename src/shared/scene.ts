import { Brush, BrushEnt, DEFAULT_SKY, defOf, ENTITY_DEFS, Entity, isShape, MATERIALS, SceneData, SceneMeta, TRIGGER_MAT, V3 } from './types';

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
    // v1 stored brush entities (trigger_once) as sized entities; they are brushes now.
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
  const meta: SceneMeta = title ? { skyname: sky, title } : { skyname: sky };
  return { version: 2, meta, brushes, entities };
}
