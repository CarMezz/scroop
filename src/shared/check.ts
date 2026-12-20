import { checkAreaportalBrush } from './optimize';
import { parseSourceVec } from './ops';
import { NON_SEALING, SceneData, V3 } from './types';

export interface Issue {
  level: 'error' | 'warn' | 'info';
  text: string;
  ids: string[];
}

export interface ConnectionRow {
  output: string;
  target: string;
  input: string;
  param: string;
  delay: string;
  refires: string;
}

/** Parses `Output,target,Input,param,delay,refires` lines into structured connection rows. */
export function parseConnections(outputs: string): { rows: ConnectionRow[]; badLines: string[] } {
  const rows: ConnectionRow[] = [];
  const badLines: string[] = [];
  for (const raw of (outputs ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    const parts = line.split(',');
    if (parts.length < 3 || !parts[0].trim() || !parts[1].trim() || !parts[2].trim()) {
      badLines.push(line);
      continue;
    }
    rows.push({
      output: parts[0].trim(),
      target: parts[1].trim(),
      input: parts[2].trim(),
      param: (parts[3] ?? '').trim(),
      delay: (parts[4] ?? '0').trim() || '0',
      refires: (parts[5] ?? '-1').trim() || '-1'
    });
  }
  return { rows, badLines };
}

export function formatConnections(rows: ConnectionRow[]): string {
  return rows
    .filter((r) => r.output.trim() && r.target.trim() && r.input.trim())
    .map((r) => `${r.output.trim()},${r.target.trim()},${r.input.trim()},${r.param.trim()},${r.delay.trim() || '0'},${r.refires.trim() || '-1'}`)
    .join('\n');
}

const SPAWNS = [
  'info_player_start',
  'info_player_coop',
  'info_player_deathmatch',
  'info_player_terrorist',
  'info_player_counterterrorist'
];
const LIGHTS = ['light', 'light_spot', 'light_environment'];
const SPECIAL_TARGETS = new Set(['!self', '!activator', '!caller', '!player', '!pvsplayer', '!picker']);

function matchesTarget(pattern: string, names: Set<string>): boolean {
  if (SPECIAL_TARGETS.has(pattern.toLowerCase())) return true;
  if (names.has(pattern)) return true;
  if (pattern.includes('*')) {
    const re = new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
    for (const n of names) if (re.test(n)) return true;
  }
  return false;
}

/**
 * Comprehensive map sanity check:
 * - Missing geometry, player spawns, or lights
 * - Identical overlapping brushes (z-fighting)
 * - Broken I/O connections (malformed lines or missing targetname)
 * - Missing required properties (teleporter target, changelevel map, empty prop model)
 * - Voxel flood-fill leak detection (honoring func_detail & NON_SEALING materials)
 */
export function checkScene(s: SceneData): Issue[] {
  const out: Issue[] = [];
  if (!s.brushes.length) out.push({ level: 'error', text: 'The map has no brushes.', ids: [] });
  if (!s.entities.some((e) => SPAWNS.includes(e.classname)))
    out.push({ level: 'warn', text: 'No player spawn (info_player_start / _coop / _deathmatch).', ids: [] });
  if (!s.entities.some((e) => LIGHTS.includes(e.classname)))
    out.push({ level: 'warn', text: 'No light entity: the map will compile fullbright.', ids: [] });

  // Z-fighting check (ignore triggers/ladders sharing space with geometry)
  const seen = new Map<string, string>();
  for (const b of s.brushes) {
    if (b.ent?.classname.startsWith('trigger_') || b.ent?.classname === 'func_ladder') continue;
    const key = `${b.pos}|${b.size}|${b.shape}|${b.ent?.classname ?? ''}`;
    const first = seen.get(key);
    if (first) out.push({ level: 'warn', text: 'Two identical brushes overlap (z-fighting).', ids: [first, b.id] });
    else seen.set(key, b.id);
  }

  // Collect all targetnames (deduplicating multi-solid brush groups) for I/O & duplicate validation
  const names = new Set<string>();
  const nameOwners = new Map<string, string[]>();
  const seenGroupNames = new Set<string>();
  const recordName = (id: string, tn: string): void => {
    names.add(tn);
    const arr = nameOwners.get(tn) ?? [];
    arr.push(id);
    nameOwners.set(tn, arr);
  };
  for (const b of s.brushes) {
    const tn = b.ent?.props.targetname?.trim();
    if (!tn || !b.ent) continue;
    if (b.group) {
      const gk = `${b.group}::${b.ent.classname}::${tn}`;
      if (seenGroupNames.has(gk)) continue;
      seenGroupNames.add(gk);
    }
    recordName(b.id, tn);
  }
  for (const e of s.entities) {
    const tn = e.props.targetname?.trim();
    if (tn) recordName(e.id, tn);
  }
  for (const [tn, ids] of nameOwners) {
    if (ids.length > 1) {
      out.push({ level: 'info', text: `Targetname "${tn}" is shared by ${ids.length} entities (fine for linked doors/spawners; otherwise make unique).`, ids });
    }
  }

  const targetedPatterns: string[] = [];
  const checkIo = (id: string, label: string, outputs: string): void => {
    const { rows, badLines } = parseConnections(outputs);
    if (badLines.length) {
      out.push({ level: 'warn', text: `${label}: malformed connection line "${badLines[0]}" (expected Output,target,Input,param,delay,refires).`, ids: [id] });
    }
    for (const r of rows) {
      targetedPatterns.push(r.target);
      if (!matchesTarget(r.target, names)) {
        out.push({ level: 'warn', text: `${label}: output ${r.output} targets "${r.target}", which does not exist on the map.`, ids: [id] });
      }
    }
  };

  // Pre-collect sealing world brushes for func_areaportal checks
  const sealingWorld = s.brushes.filter((b) => !b.ent && !NON_SEALING.has(b.material));

  for (const b of s.brushes) {
    if (!b.ent) continue;
    checkIo(b.id, b.ent.classname, b.ent.outputs);
    if (b.ent.classname === 'func_areaportal') {
      const msg = checkAreaportalBrush(b, sealingWorld);
      if (msg) out.push({ level: 'warn', text: msg, ids: [b.id] });
    }
    if (b.ent.classname === 'func_detail' && (b.ent.outputs.trim() || b.ent.props.targetname?.trim())) {
      out.push({ level: 'info', text: 'func_detail is baked into static geometry on compile; targetname and I/O outputs are ignored.', ids: [b.id] });
    }
    if (b.ent.classname === 'trigger_teleport') {
      const tgt = b.ent.props.target?.trim() ?? '';
      if (!tgt || !matchesTarget(tgt, names))
        out.push({ level: 'warn', text: `trigger_teleport has no valid destination target${tgt ? ` ("${tgt}")` : ''}.`, ids: [b.id] });
    }
    if (b.ent.classname === 'trigger_changelevel' && !b.ent.props.map?.trim()) {
      out.push({ level: 'warn', text: 'trigger_changelevel has no "map" property set.', ids: [b.id] });
    }
    if (b.ent.classname === 'func_ladder') {
      out.push({
        level: 'warn',
        text: 'func_ladder (brush) does not work for climbing in Half-Life 2 SP / SDK 2013 SP (acts like an invisible wall). Use func_useableladder instead (or keep only for CS:S / HL2:DM / TF2 / L4D2 / GMod).',
        ids: [b.id]
      });
    }
  }

  for (const e of s.entities) {
    checkIo(e.id, e.classname, e.outputs);
    if (e.classname === 'func_useableladder') {
      const p0 = parseSourceVec(e.props.point0);
      const p1 = parseSourceVec(e.props.point1);
      if (!p0 || !p1) {
        out.push({ level: 'warn', text: 'func_useableladder is missing valid "point0" or "point1" Source coordinates ("x y z").', ids: [e.id] });
      } else if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]) < 8) {
        out.push({ level: 'warn', text: 'func_useableladder point0 and point1 are too close together to climb.', ids: [e.id] });
      }
    }
    if (e.classname.startsWith('prop_') && !e.props.model?.trim()) {
      out.push({ level: 'warn', text: `${e.classname} has an empty "model" path.`, ids: [e.id] });
    }
    if (e.classname === 'npc_maker') {
      const nt = e.props.NPCType?.trim() ?? '';
      if (!nt || !nt.toLowerCase().startsWith('npc_')) {
        out.push({ level: 'warn', text: `npc_maker has missing or invalid NPCType${nt ? ` ("${nt}")` : ''}.`, ids: [e.id] });
      }
    }
  }

  // Flag brush doors that have neither Use/Touch/Starts-Open flags nor any incoming I/O link
  for (const b of s.brushes) {
    const cls = b.ent?.classname;
    if (cls !== 'func_door' && cls !== 'func_door_rotating') continue;
    const flags = Number(b.ent?.props.spawnflags ?? '0') || 0;
    if ((flags & 1) !== 0 || (flags & 256) !== 0 || (flags & 1024) !== 0) continue;
    const tn = b.ent?.props.targetname?.trim() ?? '';
    const isTargeted = !!tn && targetedPatterns.some((pat) => matchesTarget(pat, new Set([tn])));
    if (!isTargeted) {
      out.push({ level: 'warn', text: `${cls}${tn ? ` "${tn}"` : ''} has no button/trigger targeting it and lacks Use (+USE) or Touch spawnflags.`, ids: [b.id] });
    }
  }

  // Voxel flood-fill leak check
  const world = s.brushes.filter((b) => !b.ent && !NON_SEALING.has(b.material));
  // Every point entity receives an `origin` in exportVmf, so vbsp flood-fills from all of them!
  const starts = s.entities;
  if (!world.length || !starts.length) {
    if (s.brushes.length && !world.length) {
      out.push({ level: 'error', text: 'Leak: there are no sealing world brushes (func_detail, clip and triggers do not seal).', ids: [] });
    }
    return out;
  }

  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const b of world)
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], b.pos[i] - b.size[i] / 2);
      hi[i] = Math.max(hi[i], b.pos[i] + b.size[i] / 2);
    }
  let c = 8;
  const dims = (): V3 => [0, 1, 2].map((i) => Math.ceil((hi[i] - lo[i]) / c) + 4) as V3;
  while (dims().reduce((a, b) => a * b, 1) > 4_000_000) c *= 2;
  const [nx, ny, nz] = dims();
  const org = lo.map((v) => v - 2 * c) as V3;
  const idx = (x: number, y: number, z: number): number => x + nx * (y + ny * z);
  const grid = new Uint8Array(nx * ny * nz); // 1 = solid
  for (const b of world) {
    const a = [0, 1, 2].map((i) => Math.max(0, Math.floor((b.pos[i] - b.size[i] / 2 - org[i]) / c + 1e-6)));
    const z = [0, 1, 2].map((i) => Math.min([nx, ny, nz][i] - 1, Math.ceil((b.pos[i] + b.size[i] / 2 - org[i]) / c - 1e-6) - 1));
    for (let k = a[2]; k <= z[2]; k++) for (let j = a[1]; j <= z[1]; j++) for (let i = a[0]; i <= z[0]; i++) grid[idx(i, j, k)] = 1;
  }

  const region = new Int32Array(nx * ny * nz);
  const regionLeaks: boolean[] = [false];
  const leaked: string[] = [];
  const buried: string[] = [];
  const outside: string[] = [];
  for (const e of starts) {
    const p = [0, 1, 2].map((i) => Math.floor((e.pos[i] - org[i]) / c));
    if (p[0] < 0 || p[1] < 0 || p[2] < 0 || p[0] >= nx || p[1] >= ny || p[2] >= nz) {
      outside.push(e.id);
      continue;
    }
    const start = idx(p[0], p[1], p[2]);
    if (grid[start]) {
      buried.push(e.id);
      continue;
    }
    if (!region[start]) {
      const id = regionLeaks.push(false) - 1;
      const stack = [start];
      region[start] = id;
      while (stack.length) {
        const cur = stack.pop()!;
        const x = cur % nx;
        const y = Math.floor(cur / nx) % ny;
        const z = Math.floor(cur / (nx * ny));
        if (x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1) regionLeaks[id] = true;
        const nb = [
          x > 0 ? cur - 1 : -1, x < nx - 1 ? cur + 1 : -1,
          y > 0 ? cur - nx : -1, y < ny - 1 ? cur + nx : -1,
          z > 0 ? cur - nx * ny : -1, z < nz - 1 ? cur + nx * ny : -1
        ];
        for (const n of nb)
          if (n >= 0 && !grid[n] && !region[n]) {
            region[n] = id;
            stack.push(n);
          }
      }
    }
    if (regionLeaks[region[start]]) leaked.push(e.id);
  }
  if (leaked.length) out.push({ level: 'error', text: `Leak: ${leaked.length} entit${leaked.length > 1 ? 'ies reach' : 'y reaches'} the void. The room is not sealed.`, ids: leaked });
  if (outside.length) out.push({ level: 'error', text: `${outside.length} entit${outside.length > 1 ? 'ies are' : 'y is'} outside the map (leak).`, ids: outside });
  if (buried.length) out.push({ level: 'warn', text: `${buried.length} entit${buried.length > 1 ? 'ies are' : 'y is'} inside solid geometry.`, ids: buried });
  if (!leaked.length && !outside.length) out.push({ level: 'info', text: 'No leaks found (approximate check).', ids: [] });
  return out;
}
