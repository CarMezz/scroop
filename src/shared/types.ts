export type V3 = [number, number, number];

export const GRID_SIZES = [1, 2, 4, 8, 16, 32, 64, 128] as const;

export const TRIGGER_MAT = 'TOOLS/TOOLSTRIGGER';
export const LADDER_MAT = 'TOOLS/TOOLSINVISIBLELADDER';
export const DEFAULT_SKY = 'sky_day01_01';

export const MATERIALS = [
  'DEV/DEV_MEASUREGENERIC01',
  'DEV/DEV_MEASUREGENERIC01B',
  'DEV/DEV_MEASUREWALL01A',
  'DEV/GRAYGRID',
  'DEV/REFLECTIVITY_30',
  'DEV/REFLECTIVITY_50',
  'DEV/REFLECTIVITY_70',
  'TOOLS/TOOLSNODRAW',
  'TOOLS/TOOLSPLAYERCLIP',
  'TOOLS/TOOLSSKYBOX',
  TRIGGER_MAT
] as const;

/** Materials that do not stop vbsp's leak flood fill. */
export const NON_SEALING = new Set<string>([TRIGGER_MAT, LADDER_MAT, 'TOOLS/TOOLSPLAYERCLIP', 'TOOLS/TOOLSCLIP']);

export const SHAPES = ['box', 'wedge0', 'wedge1', 'wedge2', 'wedge3', 'cyl8', 'cyl12', 'cyl16', 'cyl24'] as const;
export type Shape = (typeof SHAPES)[number];
export const SHAPE_LABEL: Record<Shape, string> = {
  box: 'Box',
  wedge0: 'Ramp  (rises +X)',
  wedge1: 'Ramp  (rises +Y)',
  wedge2: 'Ramp  (rises -X)',
  wedge3: 'Ramp  (rises -Y)',
  cyl8: 'Cylinder 8',
  cyl12: 'Cylinder 12',
  cyl16: 'Cylinder 16',
  cyl24: 'Cylinder 24'
};
export const isShape = (s: unknown): s is Shape => typeof s === 'string' && (SHAPES as readonly string[]).includes(s);

export interface EntityDef {
  brush: boolean;
  shape: 'box' | 'sphere';
  color: number;
  props: Record<string, string>;
  /** Draw a direction arrow from the `angles` property. */
  arrow?: boolean;
}

export const ENTITY_DEFS: Record<string, EntityDef> = {
  // --- point entities ---
  info_player_start: { brush: false, shape: 'box', color: 0x43d17a, props: { angles: '0 0 0' }, arrow: true },
  info_player_coop: { brush: false, shape: 'box', color: 0x2bb673, props: { angles: '0 0 0' }, arrow: true },
  info_player_deathmatch: { brush: false, shape: 'box', color: 0x7bd88f, props: { angles: '0 0 0' }, arrow: true },
  info_target: { brush: false, shape: 'box', color: 0x9aa0a6, props: { targetname: '' } },
  light: { brush: false, shape: 'sphere', color: 0xffe14d, props: { _light: '255 255 255 300' } },
  light_spot: {
    brush: false,
    shape: 'sphere',
    color: 0xffd23c,
    props: { _light: '255 255 255 300', angles: '-90 0 0', _cone: '45', _inner_cone: '30' },
    arrow: true
  },
  light_environment: {
    brush: false,
    shape: 'sphere',
    color: 0xff9a3c,
    props: { _light: '255 255 255 200', _ambient: '200 220 255 40', pitch: '-45', angles: '0 0 0' },
    arrow: true
  },
  prop_static: { brush: false, shape: 'box', color: 0x5aa9ff, props: { model: 'models/props_c17/oildrum001.mdl', angles: '0 0 0' }, arrow: true },
  prop_physics: { brush: false, shape: 'box', color: 0x4f8fe0, props: { model: 'models/props_c17/oildrum001.mdl', angles: '0 0 0' }, arrow: true },
  prop_dynamic: { brush: false, shape: 'box', color: 0x6fb6ff, props: { model: 'models/props_c17/oildrum001.mdl', solid: '6', angles: '0 0 0' }, arrow: true },
  npc_zombie: { brush: false, shape: 'box', color: 0xe05a5a, props: { angles: '0 0 0' }, arrow: true },
  npc_combine_s: { brush: false, shape: 'box', color: 0xd04a8a, props: { angles: '0 0 0', model: 'models/combine_soldier.mdl' }, arrow: true },
  item_healthkit: { brush: false, shape: 'box', color: 0xff6b6b, props: {} },
  item_battery: { brush: false, shape: 'box', color: 0x5ec8ff, props: {} },
  weapon_smg1: { brush: false, shape: 'box', color: 0xc9a227, props: {} },
  weapon_shotgun: { brush: false, shape: 'box', color: 0xc98a27, props: {} },
  logic_relay: { brush: false, shape: 'box', color: 0xb48ead, props: { targetname: '' } },
  // --- brush entities ---
  func_detail: { brush: true, shape: 'box', color: 0x58c4dd, props: {} },
  func_brush: { brush: true, shape: 'box', color: 0xb48ead, props: { targetname: '' } },
  func_illusionary: { brush: true, shape: 'box', color: 0x8fbcbb, props: {} },
  func_wall: { brush: true, shape: 'box', color: 0xa3be8c, props: {} },
  func_breakable: { brush: true, shape: 'box', color: 0xebcb8b, props: { health: '50', targetname: '' } },
  func_door: { brush: true, shape: 'box', color: 0xd08770, props: { targetname: '', speed: '100', movedir: '0 0 0', lip: '4', wait: '3' } },
  func_ladder: { brush: true, shape: 'box', color: 0xbf9b6f, props: {} },
  trigger_once: { brush: true, shape: 'box', color: 0xd8892b, props: { spawnflags: '1' } },
  trigger_multiple: { brush: true, shape: 'box', color: 0xe0a030, props: { spawnflags: '1', wait: '1' } },
  trigger_hurt: { brush: true, shape: 'box', color: 0xe05050, props: { spawnflags: '1', damage: '10' } },
  trigger_push: { brush: true, shape: 'box', color: 0x50b0e0, props: { spawnflags: '1', pushdir: '0 0 0', speed: '200' } },
  trigger_teleport: { brush: true, shape: 'box', color: 0xa070e0, props: { spawnflags: '1', target: '' } }
};

export const POINT_CLASSES = Object.keys(ENTITY_DEFS).filter((k) => !ENTITY_DEFS[k].brush);
export const BRUSH_CLASSES = Object.keys(ENTITY_DEFS).filter((k) => ENTITY_DEFS[k].brush);

const FALLBACK_POINT: EntityDef = { brush: false, shape: 'box', color: 0xc77dff, props: {} };
const FALLBACK_BRUSH: EntityDef = { brush: true, shape: 'box', color: 0xc77dff, props: {} };
export const defOf = (classname: string, brush = false): EntityDef =>
  ENTITY_DEFS[classname] ?? (brush ? FALLBACK_BRUSH : FALLBACK_POINT);

/** Three.js space: Y-up. Position is the AABB center, size is full extents. */
export interface BrushEnt {
  classname: string;
  props: Record<string, string>;
  /** One connection per line: `Output,target,Input,param,delay,refires`. */
  outputs: string;
}

export interface Brush {
  id: string;
  pos: V3;
  size: V3;
  material: string;
  shape: Shape;
  ent?: BrushEnt;
}

export interface Entity {
  id: string;
  classname: string;
  pos: V3;
  size: V3;
  props: Record<string, string>;
  outputs: string;
}

export interface SceneMeta {
  skyname: string;
}

export interface SceneData {
  version: 2;
  meta: SceneMeta;
  brushes: Brush[];
  entities: Entity[];
}

export function effectiveMaterial(b: Brush): string {
  const c = b.ent?.classname ?? '';
  if (c.startsWith('trigger_')) return TRIGGER_MAT;
  if (c === 'func_ladder') return LADDER_MAT;
  return b.material;
}

export interface Peer {
  id: string;
  name: string;
  color: string;
  pos: V3;
  yaw: number;
  pitch: number;
  sel: string | null;
  seen: number;
}

export type Preset = 'quick' | 'fast' | 'normal' | 'final';

export interface CompilerSettings {
  binDir: string;
  gameDir: string;
  gameExe: string;
  launchArgs: string;
  preset: Preset;
  threads: number;
  vbspArgs: string;
  vvisArgs: string;
  vradArgs: string;
}

export interface SteamGame {
  label: string;
  binDir: string;
  gameDir: string;
  gameExe: string;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface FileResult {
  path: string;
  content: string;
}

export interface CompileRequest {
  mapName: string;
  vmf: string;
  run: boolean;
  /** Skip compilation and only launch the game with the last built map. */
  runOnly?: boolean;
}

export interface CompileResult {
  ok: boolean;
  /** Leak path in Source coordinates, if vbsp reported a leak. */
  leak: V3[] | null;
}

export interface HostInfo {
  port: number;
  ips: string[];
}

export interface ElectronApi {
  platform: string;
  /** With `path` the file is written silently, otherwise a save dialog is shown. */
  saveFile(o: { defaultName: string; filters: FileFilter[]; content: string; path?: string }): Promise<string | null>;
  openFile(o: { filters: FileFilter[] }): Promise<FileResult | null>;
  pickPath(kind: 'dir' | 'file'): Promise<string | null>;
  getSettings(): Promise<CompilerSettings>;
  setSettings(s: CompilerSettings): Promise<void>;
  detectSteam(): Promise<SteamGame[]>;
  compile(req: CompileRequest): Promise<CompileResult>;
  cancelCompile(): Promise<void>;
  onLog(cb: (text: string) => void): void;
  autosaveWrite(content: string): Promise<void>;
  autosaveRead(): Promise<string | null>;
  autosaveClear(): Promise<void>;
  hostStart(port: number, password: string): Promise<HostInfo>;
  hostStop(): Promise<void>;
}

declare global {
  interface Window {
    api?: ElectronApi;
  }
}

/** Three (Y-up) -> Source (Z-up). */
export const toSource = (v: V3): V3 => [Math.round(v[0]), Math.round(-v[2]), Math.round(v[1])];
/** Source (Z-up) -> Three (Y-up). */
export const fromSource = (v: V3): V3 => [v[0], v[2], -v[1]];
/** Swaps Y/Z; converts sizes between Three and Source (own inverse). */
export const swapYZ = (v: V3): V3 => [v[0], v[2], v[1]];
