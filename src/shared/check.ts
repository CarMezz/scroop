import { NON_SEALING, SceneData, V3 } from './types';

export interface Issue {
  level: 'error' | 'warn' | 'info';
  text: string;
  ids: string[];
}

const SPAWNS = ['info_player_start', 'info_player_coop', 'info_player_deathmatch'];
const LIGHTS = ['light', 'light_spot', 'light_environment'];

/**
 * Approximate map sanity check. Leak detection voxelises the sealing world brushes (boxes, conservatively)
 * and flood-fills from every point entity: a path to the outside is a real leak; tiny gaps may be missed.
 */
export function checkScene(s: SceneData): Issue[] {
  const out: Issue[] = [];
  if (!s.brushes.length) out.push({ level: 'error', text: 'The map has no brushes.', ids: [] });
  if (!s.entities.some((e) => SPAWNS.includes(e.classname)))
    out.push({ level: 'warn', text: 'No player spawn (info_player_start / _coop / _deathmatch).', ids: [] });
  if (!s.entities.some((e) => LIGHTS.includes(e.classname)))
    out.push({ level: 'warn', text: 'No light entity: the map will compile fullbright.', ids: [] });

  const seen = new Map<string, string>();
  for (const b of s.brushes) {
    const key = `${b.pos}|${b.size}|${b.shape}`;
    const first = seen.get(key);
    if (first) out.push({ level: 'warn', text: 'Two identical brushes overlap (z-fighting).', ids: [first, b.id] });
    else seen.set(key, b.id);
  }

  const world = s.brushes.filter((b) => !b.ent && !NON_SEALING.has(b.material));
  const starts = s.entities.filter((e) => e.classname !== 'info_target' && e.classname !== 'logic_relay');
  if (!world.length || !starts.length) return out;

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
        for (const n of nb) if (n >= 0 && !grid[n] && !region[n]) {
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
