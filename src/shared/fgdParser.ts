import { BRUSH_CLASSES, ENTITY_DEFS, EntityCategory, EntityDef, POINT_CLASSES } from './types';

interface RawFgdClass {
  kind: 'base' | 'point' | 'solid';
  name: string;
  bases: string[];
  desc: string;
  model: string;
  props: Record<string, string>;
  flags: [number, string][];
  inputs: string[];
  outputs: string[];
}

/**
 * Parses Valve Forge Game Data (`.fgd`) entity definitions (`@BaseClass`, `@PointClass`, `@SolidClass`)
 * with inheritance, default KeyValues, `spawnflags`, `input`, and `output` declarations.
 */
export function parseFgd(text: string): Record<string, EntityDef> {
  // Strip // line comments
  const clean = text.replace(/\/\/[^\r\n]*/g, '');
  const classes = new Map<string, RawFgdClass>();

  // Header up to the opening `[`; the body is then read with bracket-depth matching (nested `= [ ... ]` blocks are common).
  const headerRe = /@(BaseClass|PointClass|SolidClass)([\s\S]*?)=\s*([A-Za-z0-9_]+)\s*(?::\s*"([^"]*)")?\s*\[/g;
  let m: RegExpExecArray | null;
  while ((m = headerRe.exec(clean)) !== null) {
    const kindStr = m[1];
    const headerOpts = m[2] ?? '';
    const name = m[3];
    const desc = (m[4] ?? '').replace(/\s+/g, ' ').trim();
    const bodyStart = headerRe.lastIndex;
    let depth = 1;
    let end = bodyStart;
    let inStr = false;
    for (; end < clean.length; end++) {
      const ch = clean[end];
      if (ch === '"') inStr = !inStr;
      else if (!inStr) {
        if (ch === '[') depth++;
        else if (ch === ']' && --depth === 0) break;
      }
    }
    const body = clean.slice(bodyStart, end);
    headerRe.lastIndex = Math.min(clean.length, end + 1);

    const kind: RawFgdClass['kind'] = kindStr === 'BaseClass' ? 'base' : kindStr === 'SolidClass' ? 'solid' : 'point';
    const bases: string[] = [];
    for (const bm of headerOpts.matchAll(/base\s*\(([^)]+)\)/gi)) {
      for (const b of bm[1].split(',')) {
        const bt = b.trim();
        if (bt) bases.push(bt);
      }
    }
    let model = '';
    const sm = headerOpts.match(/studio\s*\(\s*"([^"]+)"\s*\)/i);
    if (sm?.[1]) model = sm[1];

    const props: Record<string, string> = {};
    const flags: [number, string][] = [];
    const inputs: string[] = [];
    const outputs: string[] = [];

    // Extract inputs & outputs
    for (const io of body.matchAll(/\b(input|output)\s+([A-Za-z0-9_]+)\s*\(/gi)) {
      if (io[1].toLowerCase() === 'input') inputs.push(io[2]);
      else outputs.push(io[2]);
    }

    // Extract spawnflags block
    const sfMatch = body.match(/\bspawnflags\s*\(\s*flags\s*\)\s*=\s*\[([\s\S]*?)\]/i);
    if (sfMatch) {
      for (const fm of sfMatch[1].matchAll(/(\d+)\s*:\s*"([^"]+)"/g)) {
        const bit = Number(fm[1]);
        if (Number.isFinite(bit) && bit > 0) flags.push([bit, fm[2].trim()]);
      }
    }

    // Extract simple keyvalue defaults: name(type) : "Label" : default
    const bodyNoNested = body.replace(/=\s*\[[\s\S]*?\]/g, '');
    for (const kv of bodyNoNested.matchAll(/^\s*([A-Za-z0-9_]+)\s*\(\s*([A-Za-z0-9_]+)\s*\)\s*(?::\s*"[^"]*")?\s*(?::\s*("[^"]*"|[^\s:\r\n]+))?/gm)) {
      const key = kv[1];
      const type = kv[2].toLowerCase();
      if (key === 'spawnflags' || key.toLowerCase() === 'input' || key.toLowerCase() === 'output') continue;
      const rawDef = (kv[3] ?? '').replace(/^"|"$/g, '');
      if (key === 'origin' || key === 'id') continue;
      if (rawDef || key === 'targetname' || key === 'angles' || key === 'model' || type === 'target_destination') {
        props[key] = rawDef;
      }
    }
    if (model && !props.model) props.model = model;

    classes.set(name, { kind, name, bases, desc, model, props, flags, inputs, outputs });
  }

  // Resolve base inheritance recursively
  const resolve = (name: string, seen = new Set<string>()): RawFgdClass | null => {
    const c = classes.get(name);
    if (!c || seen.has(name)) return null;
    seen.add(name);
    const props: Record<string, string> = {};
    const flagMap = new Map<number, string>();
    const inSet = new Set<string>();
    const outSet = new Set<string>();
    let model = c.model;

    for (const bName of c.bases) {
      const b = resolve(bName, new Set(seen));
      if (!b) continue;
      Object.assign(props, b.props);
      for (const [bit, lbl] of b.flags) flagMap.set(bit, lbl);
      for (const i of b.inputs) inSet.add(i);
      for (const o of b.outputs) outSet.add(o);
      if (!model && b.model) model = b.model;
    }
    Object.assign(props, c.props);
    for (const [bit, lbl] of c.flags) flagMap.set(bit, lbl);
    for (const i of c.inputs) inSet.add(i);
    for (const o of c.outputs) outSet.add(o);

    return {
      ...c,
      model,
      props,
      flags: [...flagMap.entries()],
      inputs: [...inSet],
      outputs: [...outSet]
    };
  };

  const out: Record<string, EntityDef> = {};
  for (const [name, raw] of classes) {
    if (raw.kind === 'base') continue;
    const r = resolve(name);
    if (!r) continue;
    const brush = r.kind === 'solid';
    const low = name.toLowerCase();
    let category: EntityCategory = brush
      ? low.startsWith('trigger_')
        ? 'Brush: Triggers'
        : low.includes('door') || low.includes('move') || low.includes('button') || low.includes('plat') || low.includes('train')
          ? 'Brush: Doors & Movers'
          : 'Brush: World & Detail'
      : low.startsWith('light') || low.startsWith('env_fog') || low.startsWith('sky_')
        ? 'Lighting & Sky'
        : low.startsWith('npc_') || low.startsWith('monster_')
          ? 'NPCs & Enemies'
          : low.startsWith('weapon_') || low.startsWith('item_')
            ? 'Items & Weapons'
            : low.startsWith('prop_')
              ? 'Props & Models'
              : low.startsWith('info_player') || low.startsWith('info_')
                ? 'Player & Spawns'
                : low.startsWith('ambient_') || low.startsWith('env_')
                  ? 'Audio & FX'
                  : 'Logic & Game Flow';

    let hash = 0;
    for (const ch of low) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const palette = [0x5aa9ff, 0x43d17a, 0xe0a030, 0xd08770, 0xb48ead, 0x58c4dd, 0xebcb8b, 0xe05a5a];
    out[name] = {
      brush,
      shape: low.startsWith('light') || low.startsWith('ambient_') || low.startsWith('env_') ? 'sphere' : 'box',
      color: palette[hash % palette.length],
      props: r.props,
      arrow: 'angles' in r.props || low.startsWith('info_player') || low.startsWith('prop_') || low.startsWith('npc_'),
      category,
      desc: r.desc || undefined,
      ...(r.flags.length ? { flags: r.flags } : {}),
      ...(r.inputs.length ? { inputs: r.inputs } : {}),
      ...(r.outputs.length ? { outputs: r.outputs } : {})
    };
  }
  return out;
}

/** Merges parsed `.fgd` definitions into global `ENTITY_DEFS`, `POINT_CLASSES`, and `BRUSH_CLASSES`. Returns count added/updated. */
export function registerFgdEntities(text: string): number {
  const parsed = parseFgd(text);
  let count = 0;
  for (const [name, def] of Object.entries(parsed)) {
    const existing = ENTITY_DEFS[name];
    if (existing) {
      // Enrich existing definition without losing curated defaults/colors
      ENTITY_DEFS[name] = {
        ...def,
        ...existing,
        props: { ...def.props, ...existing.props },
        flags: existing.flags?.length ? existing.flags : def.flags,
        inputs: [...new Set([...(existing.inputs ?? []), ...(def.inputs ?? [])])],
        outputs: [...new Set([...(existing.outputs ?? []), ...(def.outputs ?? [])])]
      };
    } else {
      ENTITY_DEFS[name] = def;
      if (def.brush) {
        if (!BRUSH_CLASSES.includes(name)) BRUSH_CLASSES.push(name);
      } else if (!POINT_CLASSES.includes(name)) {
        POINT_CLASSES.push(name);
      }
    }
    count++;
  }
  POINT_CLASSES.sort();
  BRUSH_CLASSES.sort();
  return count;
}
