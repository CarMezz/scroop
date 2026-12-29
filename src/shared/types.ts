import type { AssetIndex, AssetThumb, MaterialMeta, ModelBounds, ModelMeshData } from './assettypes';
import type { GuiLoadResult, GuiSavePayload, GuiSaveResult } from './gui';
import type { BspInfo, PrtData } from './bsp';
import type { CaptionEntry, SkillBalanceCfg, SoundscapeDef, WeaponScriptCfg } from './modstudio';
export type V3 = [number, number, number];

export const GRID_SIZES = [1, 2, 4, 8, 16, 32, 64, 128, 256] as const;

export const TRIGGER_MAT = 'TOOLS/TOOLSTRIGGER';
export const LADDER_MAT = 'TOOLS/TOOLSINVISIBLELADDER';
export const CLIP_MAT = 'TOOLS/TOOLSPLAYERCLIP';
export const SKY_MAT = 'TOOLS/TOOLSSKYBOX';
export const NODRAW_MAT = 'TOOLS/TOOLSNODRAW';
export const DEFAULT_SKY = 'sky_day01_01';

export const MATERIAL_GROUPS: { label: string; labelRu: string; items: readonly string[] }[] = [
  {
    label: 'Dev & Blockout',
    labelRu: 'Блокаут (Dev)',
    items: [
      'DEV/DEV_MEASUREGENERIC01',
      'DEV/DEV_MEASUREGENERIC01B',
      'DEV/DEV_MEASUREWALL01A',
      'DEV/DEV_MEASURECRATE01',
      'DEV/GRAYGRID',
      'DEV/REFLECTIVITY_10',
      'DEV/REFLECTIVITY_30',
      'DEV/REFLECTIVITY_50',
      'DEV/REFLECTIVITY_70',
      'DEV/REFLECTIVITY_90'
    ]
  },
  {
    label: 'Source Tools',
    labelRu: 'Служебные (Tools)',
    items: [
      NODRAW_MAT,
      SKY_MAT,
      CLIP_MAT,
      'TOOLS/TOOLSNPCCLIP',
      'TOOLS/TOOLSCLIP',
      TRIGGER_MAT,
      LADDER_MAT,
      'TOOLS/TOOLSINVISIBLE',
      'TOOLS/TOOLSSKIP',
      'TOOLS/TOOLSHINT',
      'TOOLS/TOOLSAREAPORTAL',
      'TOOLS/TOOLSBLACK'
    ]
  },
  {
    label: 'World Surfaces (HL2 / SDK)',
    labelRu: 'Материалы мира (HL2)',
    items: [
      'CONCRETE/CONCRETEFLOOR001A',
      'CONCRETE/CONCRETEWALL001A',
      'BRICK/BRICKWALL003A',
      'METAL/METALFLOOR001A',
      'METAL/METALWALL001A',
      'WOOD/WOODFLOOR001A',
      'PLASTER/PLASTERWALL001A',
      'TILE/TILEFLOOR001A',
      'GLASS/GLASSWINDOW001A',
      'NATURE/DIRTFLOOR001A',
      'NATURE/GRASSFLOOR002A',
      'LIGHTS/WHITE001'
    ]
  }
];

export const MATERIALS = [
  'DEV/DEV_MEASUREGENERIC01',
  'DEV/DEV_MEASUREGENERIC01B',
  'DEV/DEV_MEASUREWALL01A',
  'DEV/DEV_MEASURECRATE01',
  'DEV/GRAYGRID',
  'DEV/REFLECTIVITY_10',
  'DEV/REFLECTIVITY_30',
  'DEV/REFLECTIVITY_50',
  'DEV/REFLECTIVITY_70',
  'DEV/REFLECTIVITY_90',
  NODRAW_MAT,
  SKY_MAT,
  CLIP_MAT,
  'TOOLS/TOOLSNPCCLIP',
  'TOOLS/TOOLSCLIP',
  TRIGGER_MAT,
  LADDER_MAT,
  'TOOLS/TOOLSINVISIBLE',
  'TOOLS/TOOLSSKIP',
  'TOOLS/TOOLSHINT',
  'TOOLS/TOOLSAREAPORTAL',
  'TOOLS/TOOLSBLACK',
  'CONCRETE/CONCRETEFLOOR001A',
  'CONCRETE/CONCRETEWALL001A',
  'BRICK/BRICKWALL003A',
  'METAL/METALFLOOR001A',
  'METAL/METALWALL001A',
  'WOOD/WOODFLOOR001A',
  'PLASTER/PLASTERWALL001A',
  'TILE/TILEFLOOR001A',
  'GLASS/GLASSWINDOW001A',
  'NATURE/DIRTFLOOR001A',
  'NATURE/GRASSFLOOR002A',
  'LIGHTS/WHITE001'
] as const;

/** Materials that do not stop vbsp's leak flood fill. */
export const NON_SEALING = new Set<string>([
  TRIGGER_MAT,
  LADDER_MAT,
  CLIP_MAT,
  'TOOLS/TOOLSNPCCLIP',
  'TOOLS/TOOLSCLIP',
  'TOOLS/TOOLSINVISIBLE',
  'TOOLS/TOOLSSKIP',
  'TOOLS/TOOLSHINT',
  'TOOLS/TOOLSAREAPORTAL',
  'GLASS/GLASSWINDOW001A'
]);

export const SHAPES = [
  'box',
  'wedge0',
  'wedge1',
  'wedge2',
  'wedge3',
  'wedge_top0',
  'wedge_top1',
  'wedge_top2',
  'wedge_top3',
  'prism0',
  'prism1',
  'prism2',
  'prism3',
  'gable0',
  'gable1',
  'pyramid',
  'cone8',
  'cone12',
  'cone16',
  'cyl8',
  'cyl12',
  'cyl16',
  'cyl24'
] as const;

export type Shape = (typeof SHAPES)[number];

export const SHAPE_LABEL: Record<Shape, string> = {
  box: 'Box',
  wedge0: 'Wedge +X',
  wedge1: 'Wedge +Y',
  wedge2: 'Wedge -X',
  wedge3: 'Wedge -Y',
  wedge_top0: 'Inv Wedge +X',
  wedge_top1: 'Inv Wedge +Y',
  wedge_top2: 'Inv Wedge -X',
  wedge_top3: 'Inv Wedge -Y',
  prism0: 'Corner 45 (+X+Y)',
  prism1: 'Corner 45 (-X+Y)',
  prism2: 'Corner 45 (-X-Y)',
  prism3: 'Corner 45 (+X-Y)',
  gable0: 'Gable X',
  gable1: 'Gable Y',
  pyramid: 'Pyramid',
  cone8: 'Cone 8',
  cone12: 'Cone 12',
  cone16: 'Cone 16',
  cyl8: 'Cylinder 8',
  cyl12: 'Cylinder 12',
  cyl16: 'Cylinder 16',
  cyl24: 'Cylinder 24'
};

export const isShape = (s: unknown): s is Shape => typeof s === 'string' && (SHAPES as readonly string[]).includes(s);

export type EntityCategory =
  | 'Player & Spawns'
  | 'Lighting & Sky'
  | 'Props & Models'
  | 'NPCs & Enemies'
  | 'Items & Weapons'
  | 'Logic & Game Flow'
  | 'Audio & FX'
  | 'Brush: World & Detail'
  | 'Brush: Doors & Movers'
  | 'Brush: Triggers';

export interface EntityDef {
  brush: boolean;
  shape: 'box' | 'sphere';
  color: number;
  props: Record<string, string>;
  /** Draw a direction arrow from the `angles` property. */
  arrow?: boolean;
  category?: EntityCategory;
  desc?: string;
  flags?: [number, string][];
  outputs?: string[];
  inputs?: string[];
}

const TRIG_FLAGS: [number, string][] = [
  [1, 'Players / Clients'],
  [2, 'NPCs'],
  [4, 'Pushables'],
  [8, 'Physics Objects'],
  [64, 'Everything']
];

const DOOR_FLAGS: [number, string][] = [
  [1, 'Starts Open'],
  [4, 'Non-solid to Player'],
  [32, 'Toggle (stays open)'],
  [256, 'Use (+USE) Opens'],
  [512, 'NPCs Can\'t Open'],
  [1024, 'Touch Opens'],
  [2048, 'Starts Locked']
];

export const ENTITY_DEFS: Record<string, EntityDef> = {
  // --- Player & Spawns ---
  info_player_start: {
    brush: false, shape: 'box', color: 0x43d17a, props: { angles: '0 0 0' }, arrow: true,
    category: 'Player & Spawns', desc: 'Singleplayer spawn point (72u tall player).'
  },
  info_player_coop: {
    brush: false, shape: 'box', color: 0x2bb673, props: { angles: '0 0 0' }, arrow: true,
    category: 'Player & Spawns', desc: 'Co-op multiplayer spawn point.'
  },
  info_player_deathmatch: {
    brush: false, shape: 'box', color: 0x7bd88f, props: { angles: '0 0 0' }, arrow: true,
    category: 'Player & Spawns', desc: 'Deathmatch / HL2MP spawn point.'
  },
  info_player_terrorist: {
    brush: false, shape: 'box', color: 0xe09f3e, props: { angles: '0 0 0' }, arrow: true,
    category: 'Player & Spawns', desc: 'CS:S Terrorist spawn point.'
  },
  info_player_counterterrorist: {
    brush: false, shape: 'box', color: 0x4ea8de, props: { angles: '0 0 0' }, arrow: true,
    category: 'Player & Spawns', desc: 'CS:S Counter-Terrorist spawn point.'
  },
  info_target: {
    brush: false, shape: 'box', color: 0x9aa0a6, props: { targetname: '', angles: '0 0 0' }, arrow: true,
    category: 'Player & Spawns', desc: 'Named target point for teleporters, cameras, lasers, and NPCs.'
  },
  info_teleport_destination: {
    brush: false, shape: 'box', color: 0xb185db, props: { targetname: '', angles: '0 0 0' }, arrow: true,
    category: 'Player & Spawns', desc: 'Exact landing pad and facing angle for trigger_teleport.'
  },
  info_landmark: {
    brush: false, shape: 'box', color: 0x48cae4, props: { targetname: '' },
    category: 'Player & Spawns', desc: 'Reference anchor linking two maps for trigger_changelevel.'
  },
  info_ladder_dismount: {
    brush: false, shape: 'box', color: 0xd4a373, props: {},
    category: 'Player & Spawns', desc: 'Safe dismount point near the top or bottom of a func_useableladder.'
  },
  info_node: {
    brush: false, shape: 'sphere', color: 0x90be6d, props: {},
    category: 'Player & Spawns', desc: 'Ground AI navigation node for NPC pathfinding.'
  },

  // --- Lighting & Sky ---
  light: {
    brush: false, shape: 'sphere', color: 0xffe14d, props: { _light: '255 255 255 300', targetname: '' },
    category: 'Lighting & Sky', desc: 'Omnidirectional point light.',
    inputs: ['TurnOn', 'TurnOff', 'Toggle'],
    flags: [[1, 'Initially Dark']]
  },
  light_spot: {
    brush: false, shape: 'sphere', color: 0xffd23c,
    props: { _light: '255 255 255 400', angles: '-90 0 0', pitch: '-90', _cone: '45', _inner_cone: '30', targetname: '' },
    arrow: true, category: 'Lighting & Sky', desc: 'Cone spotlight.',
    inputs: ['TurnOn', 'TurnOff', 'Toggle'],
    flags: [[1, 'Initially Dark']]
  },
  light_environment: {
    brush: false, shape: 'sphere', color: 0xff9a3c,
    props: { _light: '255 245 225 250', _ambient: '180 205 240 60', pitch: '-45', angles: '0 30 0', SunSpreadAngle: '2' },
    arrow: true, category: 'Lighting & Sky', desc: 'Sunlight and sky ambient light emitted by TOOLSSKYBOX.'
  },
  point_spotlight: {
    brush: false, shape: 'sphere', color: 0xfff3b0,
    props: { targetname: '', angles: '0 0 0', rendercolor: '255 255 255', spotlightlength: '500', spotlightwidth: '50', spawnflags: '3' },
    arrow: true, category: 'Lighting & Sky', desc: 'Volumetric light beam with halo.',
    inputs: ['LightOn', 'LightOff'],
    flags: [[1, 'Start On'], [2, 'No Dynamic Light']]
  },
  env_fog_controller: {
    brush: false, shape: 'sphere', color: 0xa8dadc,
    props: { targetname: 'fog', fogenable: '1', fogcolor: '160 175 190', fogstart: '256', fogend: '2800', fogmaxdensity: '0.85' },
    category: 'Lighting & Sky', desc: 'Atmospheric distance fog.',
    inputs: ['TurnOn', 'TurnOff', 'SetStartDist', 'SetEndDist', 'SetColor']
  },
  shadow_control: {
    brush: false, shape: 'sphere', color: 0x6c757d,
    props: { angles: '45 30 0', color: '128 128 128', distance: '75' },
    arrow: true, category: 'Lighting & Sky', desc: 'Controls dynamic NPC/prop shadow direction and color.'
  },
  env_tonemap_controller: {
    brush: false, shape: 'sphere', color: 0xe9c46a,
    props: { targetname: 'tonemap' },
    category: 'Lighting & Sky', desc: 'HDR exposure and bloom controller.',
    inputs: ['SetAutoExposureMin', 'SetAutoExposureMax', 'SetBloomScale']
  },
  env_cubemap: {
    brush: false, shape: 'sphere', color: 0xc0e8f9,
    props: { cubemapsize: '0' },
    category: 'Lighting & Sky', desc: 'Reflection probe for shiny surfaces and weapon scopes.'
  },
  sky_camera: {
    brush: false, shape: 'sphere', color: 0x3fb6e8,
    props: { scale: '16', fogenable: '0' },
    category: 'Lighting & Sky', desc: '3D Skybox origin camera (1/16th scale miniature sky world).'
  },

  // --- Props & Models ---
  prop_static: {
    brush: false, shape: 'box', color: 0x5aa9ff,
    props: { model: 'models/props_c17/oildrum001.mdl', angles: '0 0 0', solid: '6' }, arrow: true,
    category: 'Props & Models', desc: 'Static baked world model (cheapest, cannot move).'
  },
  prop_physics: {
    brush: false, shape: 'box', color: 0x4f8fe0,
    props: { model: 'models/props_c17/oildrum001.mdl', angles: '0 0 0', targetname: '' }, arrow: true,
    category: 'Props & Models', desc: 'Physics-simulated object (can be picked up, pushed, broken).',
    outputs: ['OnBreak', 'OnTakeDamage', 'OnPlayerUse'],
    inputs: ['Break', 'Kill', 'Wake', 'Sleep', 'EnableMotion', 'DisableMotion'],
    flags: [[2, 'Start Asleep'], [8, 'Motion Disabled'], [256, 'Generate Output on +USE']]
  },
  prop_dynamic: {
    brush: false, shape: 'box', color: 0x6fb6ff,
    props: { model: 'models/props_c17/oildrum001.mdl', solid: '6', angles: '0 0 0', targetname: '', DefaultAnim: '' }, arrow: true,
    category: 'Props & Models', desc: 'Animated or parentable model.',
    inputs: ['SetAnimation', 'TurnOn', 'TurnOff', 'EnableCollision', 'DisableCollision', 'Kill']
  },
  prop_door_rotating: {
    brush: false, shape: 'box', color: 0xe07a5f,
    props: { model: 'models/props_c17/door01_left.mdl', angles: '0 0 0', targetname: '', speed: '100', distance: '90', hardware: '1' }, arrow: true,
    category: 'Props & Models', desc: 'Standard HL2 hinged door with handle hardware.',
    outputs: ['OnOpen', 'OnClose', 'OnFullyOpen', 'OnFullyClosed', 'OnLockedUse'],
    inputs: ['Open', 'Close', 'Toggle', 'Lock', 'Unlock'],
    flags: [[2048, 'Starts Locked'], [32768, 'Ignore Player +USE']]
  },

  // --- NPCs & Enemies ---
  npc_zombie: {
    brush: false, shape: 'box', color: 0xe05a5a, props: { angles: '0 0 0', targetname: '' }, arrow: true,
    category: 'NPCs & Enemies', outputs: ['OnDeath', 'OnDamaged', 'OnFoundPlayer'], inputs: ['Kill', 'Wake']
  },
  npc_fastzombie: {
    brush: false, shape: 'box', color: 0xd62828, props: { angles: '0 0 0', targetname: '' }, arrow: true,
    category: 'NPCs & Enemies', outputs: ['OnDeath', 'OnDamaged'], inputs: ['Kill']
  },
  npc_headcrab: {
    brush: false, shape: 'box', color: 0xf77f00, props: { angles: '0 0 0', targetname: '' }, arrow: true,
    category: 'NPCs & Enemies', outputs: ['OnDeath'], inputs: ['Kill']
  },
  npc_combine_s: {
    brush: false, shape: 'box', color: 0xd04a8a,
    props: { angles: '0 0 0', model: 'models/combine_soldier.mdl', additionalequipment: 'weapon_smg1', targetname: '' }, arrow: true,
    category: 'NPCs & Enemies', outputs: ['OnDeath', 'OnDamaged', 'OnFoundPlayer'], inputs: ['Kill', 'Assault']
  },
  npc_metropolice: {
    brush: false, shape: 'box', color: 0x9b5de5,
    props: { angles: '0 0 0', additionalequipment: 'weapon_pistol', targetname: '' }, arrow: true,
    category: 'NPCs & Enemies', outputs: ['OnDeath', 'OnDamaged'], inputs: ['Kill']
  },
  npc_citizen: {
    brush: false, shape: 'box', color: 0x4cc9f0,
    props: { angles: '0 0 0', citizentype: '1', additionalequipment: 'weapon_smg1', targetname: '' }, arrow: true,
    category: 'NPCs & Enemies', outputs: ['OnDeath', 'OnPlayerUse'], inputs: ['Kill']
  },
  npc_turret_floor: {
    brush: false, shape: 'box', color: 0xff595e,
    props: { angles: '0 0 0', targetname: '' }, arrow: true,
    category: 'NPCs & Enemies', outputs: ['OnDeploy', 'OnRetire', 'OnTipped'], inputs: ['Enable', 'Disable', 'Toggle', 'SelfDestruct']
  },
  npc_maker: {
    brush: false, shape: 'box', color: 0xff006e,
    props: { targetname: 'spawner1', NPCType: 'npc_zombie', MaxNPCCount: '3', SpawnFrequency: '2', MaxLiveChildren: '2', spawnflags: '16' }, arrow: true,
    category: 'NPCs & Enemies', desc: 'Spawns NPCs on demand or on a timer.',
    outputs: ['OnSpawnNPC', 'OnAllSpawned', 'OnAllSpawnedDead', 'OnAllLiveChildrenDead'],
    inputs: ['Spawn', 'Enable', 'Disable', 'Toggle']
  },

  // --- Items & Weapons ---
  item_suit: {
    brush: false, shape: 'box', color: 0xff9f1c, props: { spawnflags: '0' },
    category: 'Items & Weapons', desc: 'HEV Suit (enables HUD, armor, sprint, flashlight!).', outputs: ['OnPlayerTouch']
  },
  item_healthkit: { brush: false, shape: 'box', color: 0xff6b6b, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerTouch'] },
  item_healthvial: { brush: false, shape: 'box', color: 0xff8fa3, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerTouch'] },
  item_battery: { brush: false, shape: 'box', color: 0x5ec8ff, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerTouch'] },
  item_ammo_pistol: { brush: false, shape: 'box', color: 0xd4a373, props: {}, category: 'Items & Weapons' },
  item_ammo_smg1: { brush: false, shape: 'box', color: 0xe9c46a, props: {}, category: 'Items & Weapons' },
  item_box_buckshot: { brush: false, shape: 'box', color: 0xe76f51, props: {}, category: 'Items & Weapons' },
  item_item_crate: {
    brush: false, shape: 'box', color: 0xbc6c25,
    props: { ItemClass: 'item_healthkit', ItemCount: '2', angles: '0 0 0' }, arrow: true,
    category: 'Items & Weapons', desc: 'Breakable wooden supply crate containing items.', outputs: ['OnBreak']
  },
  weapon_crowbar: { brush: false, shape: 'box', color: 0xe63946, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerPickup'] },
  weapon_physcannon: { brush: false, shape: 'box', color: 0xff9f1c, props: {}, category: 'Items & Weapons', desc: 'Gravity Gun!', outputs: ['OnPlayerPickup'] },
  weapon_pistol: { brush: false, shape: 'box', color: 0xcca43b, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerPickup'] },
  weapon_357: { brush: false, shape: 'box', color: 0xd4a373, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerPickup'] },
  weapon_smg1: { brush: false, shape: 'box', color: 0xc9a227, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerPickup'] },
  weapon_ar2: { brush: false, shape: 'box', color: 0x4895ef, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerPickup'] },
  weapon_shotgun: { brush: false, shape: 'box', color: 0xc98a27, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerPickup'] },
  weapon_crossbow: { brush: false, shape: 'box', color: 0x8ac926, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerPickup'] },
  weapon_rpg: { brush: false, shape: 'box', color: 0xff595e, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerPickup'] },
  weapon_frag: { brush: false, shape: 'box', color: 0x6a994e, props: {}, category: 'Items & Weapons', outputs: ['OnPlayerPickup'] },

  // --- Logic & Game Flow ---
  logic_auto: {
    brush: false, shape: 'box', color: 0xf4a261, props: { spawnflags: '1' },
    category: 'Logic & Game Flow', desc: 'Fires automatically when the map starts.',
    outputs: ['OnMapSpawn', 'OnNewGame', 'OnLoadGame', 'OnMapTransition'],
    flags: [[1, 'Remove on fire']]
  },
  logic_relay: {
    brush: false, shape: 'box', color: 0xb48ead, props: { targetname: '', StartDisabled: '0' },
    category: 'Logic & Game Flow', desc: 'Reusable script hub / subroutine.',
    outputs: ['OnTrigger', 'OnSpawn'],
    inputs: ['Trigger', 'Enable', 'Disable', 'Toggle', 'CancelPending'],
    flags: [[1, 'Only trigger once'], [2, 'Allow fast retrigger']]
  },
  logic_timer: {
    brush: false, shape: 'box', color: 0xa3be8c, props: { targetname: '', RefireTime: '3', StartDisabled: '0' },
    category: 'Logic & Game Flow', desc: 'Fires OnTimer periodically.',
    outputs: ['OnTimer', 'OnTimerHigh', 'OnTimerLow'],
    inputs: ['Enable', 'Disable', 'Toggle', 'FireTimer', 'ResetTimer']
  },
  logic_branch: {
    brush: false, shape: 'box', color: 0x88c0d0, props: { targetname: '', InitialValue: '0' },
    category: 'Logic & Game Flow', desc: 'Boolean if/else switch (Test -> OnTrue / OnFalse).',
    outputs: ['OnTrue', 'OnFalse'],
    inputs: ['SetValue', 'SetValueTest', 'Toggle', 'ToggleTest', 'Test']
  },
  math_counter: {
    brush: false, shape: 'box', color: 0x81a1c1, props: { targetname: '', startvalue: '0', min: '0', max: '3' },
    category: 'Logic & Game Flow', desc: 'Counts objectives, keys, kills, or buttons.',
    outputs: ['OnHitMax', 'OnHitMin', 'OutValue'],
    inputs: ['Add', 'Subtract', 'SetValue', 'Multiply', 'Divide']
  },
  logic_case: {
    brush: false, shape: 'box', color: 0xd08770, props: { targetname: '', Case01: '1', Case02: '2' },
    category: 'Logic & Game Flow', desc: 'Multi-way switch or PickRandom selector.',
    outputs: ['OnCase01', 'OnCase02', 'OnCase03', 'OnCase04', 'OnDefault'],
    inputs: ['InValue', 'PickRandom', 'PickRandomShuffle']
  },
  game_text: {
    brush: false, shape: 'box', color: 0xffd166,
    props: {
      targetname: 'hud_title', message: 'CHAPTER 1', x: '-1', y: '0.4',
      effect: '2', color: '255 220 140', color2: '255 255 255',
      fadein: '0.05', fadeout: '0.8', holdtime: '3.5', fxtime: '0.25', channel: '1', spawnflags: '1'
    },
    category: 'Logic & Game Flow', desc: 'Displays styled text / chapter title / objective on screen.',
    inputs: ['Display'],
    flags: [[1, 'All Players']]
  },
  env_hudhint: {
    brush: false, shape: 'box', color: 0xffe66d,
    props: { targetname: 'hint1', message: 'Press +USE (E) to interact', spawnflags: '1' },
    category: 'Logic & Game Flow', desc: 'Shows a Source HUD control/tutorial prompt.',
    inputs: ['ShowHudHint', 'HideHudHint'],
    flags: [[1, 'All Players']]
  },
  env_fade: {
    brush: false, shape: 'box', color: 0x7209b7,
    props: { targetname: 'fade_in', duration: '1.5', holdtime: '0.2', renderamt: '255', rendercolor: '0 0 0', spawnflags: '1' },
    category: 'Logic & Game Flow', desc: 'Fades player screen from/to black or color.',
    inputs: ['Fade'],
    flags: [[1, 'Fade From (fade in)'], [2, 'Modulate'], [8, 'Stay Out']]
  },
  game_end: {
    brush: false, shape: 'box', color: 0xef476f,
    props: { targetname: 'end_game' },
    category: 'Logic & Game Flow', desc: 'Ends the current game / match cleanly.',
    inputs: ['EndGame']
  },
  point_clientcommand: {
    brush: false, shape: 'box', color: 0x8338ec,
    props: { targetname: 'clientcmd' },
    category: 'Logic & Game Flow', desc: 'Runs console commands on the player (e.g. disconnect, map).',
    inputs: ['Command']
  },
  point_servercommand: {
    brush: false, shape: 'box', color: 0x3a86ff,
    props: { targetname: 'servercmd' },
    category: 'Logic & Game Flow', desc: 'Runs server console cvars / map transitions.',
    inputs: ['Command']
  },

  // --- Audio & FX ---
  ambient_generic: {
    brush: false, shape: 'sphere', color: 0x06d6a0,
    props: { targetname: 'snd1', message: 'ambient/atmosphere/city_rumble_loop1.wav', health: '10', radius: '1250', spawnflags: '0' },
    category: 'Audio & FX', desc: 'Plays a sound effect or music loop.',
    inputs: ['PlaySound', 'StopSound', 'ToggleSound', 'Volume', 'FadeOut'],
    flags: [[1, 'Play Everywhere'], [16, 'Start Silent'], [32, 'Is NOT Looped']]
  },
  env_shake: {
    brush: false, shape: 'sphere', color: 0xfb5607,
    props: { targetname: 'shake1', amplitude: '8', duration: '2', frequency: '40', radius: '800', spawnflags: '0' },
    category: 'Audio & FX', desc: 'Camera earthquake / explosion shake.',
    inputs: ['StartShake', 'StopShake'],
    flags: [[1, 'GlobalShake (entire map)']]
  },
  env_explosion: {
    brush: false, shape: 'sphere', color: 0xff4d6d,
    props: { targetname: 'boom1', iMagnitude: '100', spawnflags: '0' },
    category: 'Audio & FX', desc: 'Fireball explosion + blast damage on Explode input.',
    inputs: ['Explode'],
    flags: [[1, 'No Damage'], [2, 'Repeatable']]
  },
  env_spark: {
    brush: false, shape: 'sphere', color: 0xffbe0b,
    props: { targetname: 'spark1', MaxDelay: '2', Magnitude: '2', TrailLength: '1', spawnflags: '64' },
    category: 'Audio & FX', desc: 'Electrical sparks emitter.',
    inputs: ['StartSpark', 'StopSpark', 'ToggleSpark', 'SparkOnce'],
    flags: [[64, 'Start ON'], [128, 'Glow']]
  },
  infodecal: {
    brush: false, shape: 'box', color: 0xf28482,
    props: { texture: 'decals/decalgraffiti001a', angles: '0 0 0' },
    arrow: true, category: 'Audio & FX', desc: 'Projects a decal texture onto the nearest solid surface.'
  },
  info_overlay: {
    brush: false, shape: 'box', color: 0xf6bd60,
    props: { material: 'decals/decalgraffiti001a', angles: '0 0 0', StartU: '0', EndU: '1', StartV: '0', EndV: '1', BasisNormal: '0 0 1' },
    arrow: true, category: 'Audio & FX', desc: 'Projected brush overlay (cracks, puddles, markings, signage).'
  },

  // --- Brush: World & Detail ---
  func_detail: {
    brush: true, shape: 'box', color: 0x58c4dd, props: {},
    category: 'Brush: World & Detail', desc: 'Detail geometry: does not split visleaves (faster vvis!), does NOT seal leaks.'
  },
  func_brush: {
    brush: true, shape: 'box', color: 0xb48ead, props: { targetname: '', StartDisabled: '0', Solidity: '0' },
    category: 'Brush: World & Detail', desc: 'Toggleable brush that can appear, disappear, or change solidity.',
    inputs: ['Enable', 'Disable', 'Toggle', 'Kill']
  },
  func_illusionary: {
    brush: true, shape: 'box', color: 0x8fbcbb, props: {},
    category: 'Brush: World & Detail', desc: 'Visible non-solid brush (players walk right through it).'
  },
  func_wall: {
    brush: true, shape: 'box', color: 0xa3be8c, props: {},
    category: 'Brush: World & Detail', desc: 'Legacy solid brush entity.'
  },
  func_areaportal: {
    brush: true, shape: 'box', color: 0x4cc9f0, props: { targetname: '', StartOpen: '1' },
    category: 'Brush: World & Detail', desc: 'Optimization portal placed inside doorways (link to door target).',
    inputs: ['Open', 'Close', 'Toggle']
  },
  func_water_analog: {
    brush: true, shape: 'box', color: 0x0096c7, props: { targetname: '', movedir: '90 0 0', speed: '32', movedistance: '64' },
    category: 'Brush: World & Detail', desc: 'Moving water volume.',
    inputs: ['Open', 'Close', 'SetPosition']
  },

  // --- Brush: Doors & Movers ---
  func_door: {
    brush: true, shape: 'box', color: 0xd08770,
    props: { targetname: '', speed: '120', movedir: '0 0 0', lip: '4', wait: '3', spawnflags: '0' },
    category: 'Brush: Doors & Movers', desc: 'Sliding brush door.',
    outputs: ['OnOpen', 'OnClose', 'OnFullyOpen', 'OnFullyClosed', 'OnLockedUse'],
    inputs: ['Open', 'Close', 'Toggle', 'Lock', 'Unlock'],
    flags: DOOR_FLAGS
  },
  func_door_rotating: {
    brush: true, shape: 'box', color: 0xe07a5f,
    props: { targetname: '', speed: '100', distance: '90', wait: '3', spawnflags: '0' },
    category: 'Brush: Doors & Movers', desc: 'Rotating brush door around its center.',
    outputs: ['OnOpen', 'OnClose', 'OnFullyOpen', 'OnFullyClosed'],
    inputs: ['Open', 'Close', 'Toggle', 'Lock', 'Unlock'],
    flags: DOOR_FLAGS
  },
  func_movelinear: {
    brush: true, shape: 'box', color: 0xf4a261,
    props: { targetname: 'lift1', movedir: '-90 0 0', speed: '100', movedistance: '128', blockdamage: '0' },
    category: 'Brush: Doors & Movers', desc: 'Elevator / platform moving linearly between Open and Close.',
    outputs: ['OnFullyOpen', 'OnFullyClosed'],
    inputs: ['Open', 'Close', 'SetPosition', 'SetSpeed']
  },
  func_button: {
    brush: true, shape: 'box', color: 0x90be6d,
    props: { targetname: '', speed: '40', movedir: '0 0 0', lip: '2', wait: '2', spawnflags: '1025' },
    category: 'Brush: Doors & Movers', desc: 'Interactive button pressed with +USE (E) or damage.',
    outputs: ['OnPressed', 'OnIn', 'OnOut', 'OnDamaged'],
    inputs: ['Press', 'Lock', 'Unlock'],
    flags: [[1, 'Don\'t Move'], [32, 'Toggle'], [256, 'Touch Activates'], [512, 'Damage Activates'], [1024, '+USE Activates'], [2048, 'Starts Locked']]
  },
  func_breakable: {
    brush: true, shape: 'box', color: 0xebcb8b,
    props: { health: '40', targetname: '', material: '0' },
    category: 'Brush: Doors & Movers', desc: 'Shattering glass, wood, or rock brush (material: 0=Glass, 1=Wood, 2=Metal, 4=Rock).',
    outputs: ['OnBreak', 'OnHealthChanged'],
    inputs: ['Break', 'RemoveHealth'],
    flags: [[1, 'Only Break on Trigger'], [2, 'Break on Touch'], [4, 'Break on Pressure']]
  },
  func_physbox: {
    brush: true, shape: 'box', color: 0x4ea8de,
    props: { targetname: '', health: '0', massScale: '1' },
    category: 'Brush: Doors & Movers', desc: 'Custom brush with full Havok physics simulation!',
    outputs: ['OnBreak', 'OnDamaged', 'OnPlayerUse'],
    inputs: ['Break', 'Wake', 'Sleep', 'EnableMotion', 'DisableMotion']
  },
  func_ladder: {
    brush: true, shape: 'box', color: 0xbf9b6f, props: {},
    category: 'Brush: Doors & Movers', desc: 'Brush ladder volume (CS:S / HL2:DM / TF2 / L4D2 / GMod only — in HL2 SP use func_useableladder).'
  },
  func_useableladder: {
    brush: false, shape: 'box', color: 0xd9a05b,
    props: { targetname: '', point0: '0 0 0', point1: '0 0 128', StartDisabled: '0' },
    category: 'Brush: Doors & Movers', desc: 'HL2 / SDK 2013 SP climbable ladder point entity (Source world coords point0=bottom, point1=top).',
    inputs: ['Enable', 'Disable'],
    outputs: ['OnPlayerGotOnLadder', 'OnPlayerGotOffLadder']
  },

  // --- Brush: Triggers ---
  trigger_once: {
    brush: true, shape: 'box', color: 0xd8892b, props: { spawnflags: '1', targetname: '', StartDisabled: '0' },
    category: 'Brush: Triggers', desc: 'Invisible zone that fires once when entered, then removes itself.',
    outputs: ['OnTrigger', 'OnStartTouch'],
    inputs: ['Enable', 'Disable', 'Toggle', 'Kill'],
    flags: TRIG_FLAGS
  },
  trigger_multiple: {
    brush: true, shape: 'box', color: 0xe0a030, props: { spawnflags: '1', wait: '1', targetname: '', StartDisabled: '0' },
    category: 'Brush: Triggers', desc: 'Repeatable zone trigger (sensors, auto-doors, zones).',
    outputs: ['OnTrigger', 'OnStartTouch', 'OnEndTouch', 'OnStartTouchAll', 'OnEndTouchAll'],
    inputs: ['Enable', 'Disable', 'Toggle', 'TouchTest'],
    flags: TRIG_FLAGS
  },
  trigger_hurt: {
    brush: true, shape: 'box', color: 0xe05050, props: { spawnflags: '1', damage: '20', damagetype: '0', targetname: '' },
    category: 'Brush: Triggers', desc: 'Damages or kills players/NPCs inside (pits, lasers, acid, fire).',
    outputs: ['OnHurt', 'OnHurtPlayer'],
    inputs: ['Enable', 'Disable', 'Toggle'],
    flags: TRIG_FLAGS
  },
  trigger_push: {
    brush: true, shape: 'box', color: 0x50b0e0, props: { spawnflags: '1', pushdir: '0 0 0', speed: '350', targetname: '' },
    category: 'Brush: Triggers', desc: 'Wind / jump-pad / conveyor belt force volume.',
    inputs: ['Enable', 'Disable', 'Toggle'],
    flags: TRIG_FLAGS
  },
  trigger_teleport: {
    brush: true, shape: 'box', color: 0xa070e0, props: { spawnflags: '1', target: '', targetname: '' },
    category: 'Brush: Triggers', desc: 'Teleports touching entities to the named target entity.',
    outputs: ['OnStartTouch'],
    inputs: ['Enable', 'Disable', 'Toggle'],
    flags: TRIG_FLAGS
  },
  trigger_changelevel: {
    brush: true, shape: 'box', color: 0x06d6a0, props: { map: 'ch2_next', landmark: 'lm_ch1_ch2', spawnflags: '0' },
    category: 'Brush: Triggers', desc: 'Transitions the player seamlessly to the next map in your game!',
    outputs: ['OnLevelChange'],
    inputs: ['ChangeLevel'],
    flags: [[2, 'Disable Touch (trigger via ChangeLevel input)'], [4, 'To Previous Chapter']]
  },
  trigger_autosave: {
    brush: true, shape: 'box', color: 0x52b788, props: { spawnflags: '1' },
    category: 'Brush: Triggers', desc: 'Saves a singleplayer checkpoint when the player walks through.'
  },
  trigger_gravity: {
    brush: true, shape: 'box', color: 0x72efdd, props: { spawnflags: '1', gravity: '0.35' },
    category: 'Brush: Triggers', desc: 'Changes gravity multiplier (e.g. 0.3 for low-gravity moon jump).'
  },
  // --- v1.0.0 Source Entities ---
  path_track: {
    brush: false, shape: 'box', color: 0x48bfe3,
    props: { targetname: '', target: '', orientationtype: '1' }, arrow: true,
    category: 'Logic & Game Flow', desc: 'Waypoint node for func_tracktrain paths.',
    outputs: ['OnPass'],
    inputs: ['EnablePath', 'DisablePath', 'TogglePath']
  },
  func_tracktrain: {
    brush: true, shape: 'box', color: 0x56cfe1,
    props: { targetname: '', target: '', startspeed: '100', speed: '100', height: '4', wheels: '50', orientationtype: '1', spawnflags: '0' },
    category: 'Brush: Doors & Movers', desc: 'Brush train / tram moving along a chain of path_track nodes.',
    inputs: ['SetSpeed', 'SetSpeedDir', 'StartForward', 'StartBackward', 'Stop', 'Resume', 'Toggle', 'TeleportToPathTrack']
  },
  move_rope: {
    brush: false, shape: 'sphere', color: 0xffd166,
    props: { targetname: '', NextKey: '', Slack: '25', Width: '2', RopeMaterial: 'cable/cable.vmt', Subdiv: '2' },
    category: 'Audio & FX', desc: 'Start point of a dangling physical rope/cable (links to keyframe_rope via NextKey).',
    inputs: ['Break']
  },
  keyframe_rope: {
    brush: false, shape: 'sphere', color: 0xf4a261,
    props: { targetname: '', NextKey: '', Slack: '25', Width: '2', RopeMaterial: 'cable/cable.vmt', Subdiv: '2' },
    category: 'Audio & FX', desc: 'Continuation or endpoint node for move_rope cables.',
    inputs: ['Break']
  },
  env_soundscape: {
    brush: false, shape: 'sphere', color: 0x06d6a0,
    props: { targetname: '', soundscape: 'Nothing', radius: '256', StartDisabled: '0' },
    category: 'Audio & FX', desc: 'Triggers an ambient soundscape (DSP reverb + layered audio) when entered.',
    inputs: ['Enable', 'Disable', 'Toggle']
  },
  color_correction: {
    brush: false, shape: 'sphere', color: 0x9b5de5,
    props: { targetname: 'cc1', filename: 'materials/correction/srcoop.raw', minfalloff: '-1', maxfalloff: '-1', maxweight: '1.0', fadeInDuration: '1', fadeOutDuration: '1', StartDisabled: '0' },
    category: 'Lighting & Sky', desc: 'Applies a 32x32x32 .raw 3D color-grading LUT across the map or radius.',
    inputs: ['Enable', 'Disable']
  },
  func_instance: {
    brush: false, shape: 'box', color: 0x80ed99,
    props: { targetname: '', file: '', angles: '0 0 0', fixup_style: '0' }, arrow: true,
    category: 'Logic & Game Flow', desc: 'References an external VMF prefab instance file with name fixup.'
  },
  game_ui: {
    brush: false, shape: 'box', color: 0xf15bb5,
    props: { targetname: 'ui_ctrl', FieldOfView: '-1', spawnflags: '32' },
    category: 'Logic & Game Flow', desc: 'Captures player WASD/mouse buttons for vanilla HL2 interactive UI & branching dialogs.',
    flags: [[32, 'Freeze Player'], [64, 'Hide Weapon'], [128, '+USE Deactivates'], [256, 'Jump Deactivates']],
    outputs: ['PlayerOn', 'PlayerOff', 'PressedForward', 'PressedBack', 'PressedMoveLeft', 'PressedMoveRight', 'PressedAttack', 'PressedAttack2'],
    inputs: ['Activate', 'Deactivate']
  }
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

export interface FaceUv {
  scale?: number;
  shift?: [number, number];
  rot?: number;
  lightmap?: number;
  align?: 'world' | 'face';
}

export interface StickyNote {
  id: string;
  pos: V3;
  author: string;
  color: string;
  text: string;
  resolved?: boolean;
  createdAt: number;
}

export interface ColorCorrectionCfg {
  name: string;
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  lift: [number, number, number];
  gain: [number, number, number];
}

export interface Displacement {
  power: 2 | 3 | 4;
  /** Row-major height offsets ((2^power + 1)^2 values: 25 for power 2, 81 for power 3, 289 for power 4). */
  heights: number[];
  /** Optional blend alpha values per vertex (0..255, same length as heights) for two-layer texture blending. */
  alphas?: number[];
  /** Optional face index on a box brush (defaults to top +Y face when omitted). */
  faceIdx?: number;
  /** Optional 3D sculptural vertex offsets (same length as heights). */
  offsets?: V3[];
}

export interface CordonBox {
  lo: V3;
  hi: V3;
  active: boolean;
}

export interface Brush {
  id: string;
  pos: V3;
  size: V3;
  material: string;
  shape: Shape;
  ent?: BrushEnt;
  /** Arbitrary 3D Euler rotation in degrees [rx, ry, rz] around `pos` (Three YXZ order). */
  rot?: V3;
  /** Custom convex polyhedron faces in normalized [-0.5..0.5]^3 local space (from Clip Tool or VMF import). */
  polys?: V3[][];
  /** Per-face material overrides (face index -> material path). */
  faceMats?: Record<number, string>;
  /** Per-face UV/lightmap/alignment overrides (face index -> FaceUv). */
  faceUvs?: Record<number, FaceUv>;
  /** Texture UV offset [shiftU, shiftV]. */
  uvShift?: [number, number];
  /** Source Engine displacement terrain on top face of box brush. */
  disp?: Displacement;
  /** Shared group ID: selects together and merges multi-solid brush entities on VMF export. */
  group?: string;
  /** User layer / visgroup tag. */
  layer?: string;
  /** Texture UV scale (default 0.25). */
  uvScale?: number;
  /** Texture UV rotation in degrees (default 0). */
  uvRot?: number;
  /** Lightmap scale in luxels (default 16). */
  lightmap?: number;
  /** Prevent accidental transform/delete when locked. */
  locked?: boolean;
}

export interface Entity {
  id: string;
  classname: string;
  pos: V3;
  size: V3;
  props: Record<string, string>;
  outputs: string;
  group?: string;
  layer?: string;
  locked?: boolean;
}

export interface SceneMeta {
  skyname: string;
  /** Displayed as chapter/map title in Source (`worldspawn` `message`). */
  title?: string;
  /** Optional Hammer cordon bounds for fast sub-map test compiles. */
  cordon?: CordonBox;
  /** Collaborative 3D sticky notes (editor-only, never exported to VMF). */
  notes?: StickyNote[];
  /** Live color correction LUT settings for editor/F6 preview & .raw export. */
  colorCorrection?: ColorCorrectionCfg;
}

export interface SceneData {
  version: 2;
  meta: SceneMeta;
  brushes: Brush[];
  entities: Entity[];
}

export function effectiveMaterial(b: Brush): string {
  const c = b.ent?.classname ?? '';
  if (c === 'func_areaportal') return 'TOOLS/TOOLSAREAPORTAL';
  if (c.startsWith('trigger_')) return TRIGGER_MAT;
  if (c === 'func_ladder') return LADDER_MAT;
  return b.material;
}

export interface PeerPlaytestState {
  active: boolean;
  pos: V3;
  yaw: number;
  pitch: number;
  hp: number;
  flash: boolean;
  weapon: string;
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
  role?: 'host' | 'editor' | 'spectator';
  playtest?: PeerPlaytestState;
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
  netconEnabled?: boolean;
  netconPort?: number;
  mcpEnabled?: boolean;
  mcpPort?: number;
}

export interface SteamGame {
  label: string;
  binDir: string;
  gameDir: string;
  gameExe: string;
  appId?: number;
}

export interface ResolveResult {
  game: SteamGame | null;
  /** Human-readable findings and problems, shown to the user. */
  notes: string[];
}

export type GameTemplate = 'story' | 'horror' | 'coop' | 'puzzle' | 'sandbox';

export interface CreateGameRequest {
  name: string;
  author?: string;
  template?: GameTemplate;
  /** Optional custom parent folder; defaults to Steam's sourcemods. */
  parentDir?: string;
}

export interface CreateGameResult extends ResolveResult {
  starterMap?: string;
  starterMapPath?: string;
}

export interface ProjectMapEntry {
  name: string;
  hasJson: boolean;
  hasBsp: boolean;
  isStart: boolean;
  isMenuBg: boolean;
  chapter?: number;
  chapterTitle?: string;
}

export interface ProjectChapterEntry {
  num: number;
  map: string;
  title?: string;
}

export interface CustomMatInfo {
  material: string;
  color: string;
  pattern: string;
  surfaceprop: string;
}

export interface ProjectInfo {
  gameDir: string;
  title: string;
  slug: string;
  startMap: string;
  menuBgMap: string;
  maps: ProjectMapEntry[];
  chapters: ProjectChapterEntry[];
  customMaterials: CustomMatInfo[];
}

export interface WorkshopPackageResult {
  ok: boolean;
  outDir?: string;
  filesCopied?: number;
  notes: string[];
}

export interface CustomMatRequest {
  name: string;
  color: string;
  pattern: 'grid' | 'flat' | 'brick' | 'metal' | 'neon' | 'glass';
  surfaceprop: string;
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
  /** Referenced asset paths (materials/models/sounds/skyname) so bspzip can embed mod-local custom files. */
  assetRefs?: { materials: string[]; models: string[]; sounds: string[]; skyname?: string };
  /** Embed custom loose mod files into the compiled .bsp using bspzip.exe when available. */
  packBsp?: boolean;
}

export interface ChangelevelIssue {
  sourceMap: string;
  targetMap: string;
  landmark: string;
  pos: V3;
  problem: 'no_target_map' | 'missing_landmark_prop' | 'missing_target_landmark';
  message: string;
}

export interface CompileResult {
  ok: boolean;
  /** Leak path in Source coordinates, if vbsp reported a leak. */
  leak: V3[] | null;
  /** Path to generated .prt visleaf portal file, when present. */
  prtPath?: string | null;
  /** Parsed portals ready for viewport overlay, when available. */
  portals?: V3[][] | null;
}

export interface CampaignMapNode {
  name: string;
  chapter?: number;
  title?: string;
  hasJson: boolean;
  hasBsp: boolean;
  links: { targetMap: string; landmark: string; valid: boolean }[];
}

export interface ImportTextureRequest {
  name: string;
  folder?: string;
  w: number;
  h: number;
  rgba: Uint8Array;
  format?: 'dxt1' | 'dxt5' | 'rgba8888';
  mipmaps?: boolean;
  generateNormal?: boolean;
  normalStrength?: number;
  decal?: boolean;
  blendSecondMat?: string;
  surfaceprop?: string;
}

export interface ImportModelRequest {
  name: string;
  fileName: string;
  bytes: Uint8Array;
  scale?: number;
  staticProp?: boolean;
  surfaceprop?: string;
  mass?: number;
}

export interface ImportSoundRequest {
  name: string;
  bytes: Uint8Array;
  loopCue?: boolean;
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
  /** Installed Steam games with Source tools plus sourcemods. */
  detectSteam(): Promise<SteamGame[]>;
  /** Folder dialog; figures out bin/game/exe from whatever folder was picked. null = cancelled. */
  pickGameFolder(): Promise<ResolveResult | null>;
  /** Creates a new mod folder (gameinfo.txt + configs + starter maps) next to the user's other sourcemods. */
  createGame(req: string | CreateGameRequest): Promise<CreateGameResult>;
  getProjectInfo(): Promise<ProjectInfo | null>;
  openProjectMap(name: string): Promise<FileResult | null>;
  saveProjectMap(name: string, content: string): Promise<string | null>;
  setProjectStartMap(name: string, alsoMenuBg: boolean): Promise<ProjectInfo | null>;
  setProjectChapter?(name: string, chapterNum: number, chapterTitle?: string, alsoMenuBg?: boolean): Promise<ProjectInfo | null>;
  prepareWorkshopPackage?(): Promise<WorkshopPackageResult>;
  saveWorkshopPreview?(pngDataUrl: string): Promise<string | null>;
  saveChapterThumb?(chapterNum: number, width: number, height: number, rgba: Uint8Array): Promise<string | null>;
  guiLoad?(): Promise<GuiLoadResult>;
  guiSave?(payload: GuiSavePayload): Promise<GuiSaveResult>;
  checkChangelevels?(): Promise<ChangelevelIssue[]>;
  addReturnLandmark?(targetMap: string, landmarkName: string, pos: V3): Promise<{ ok: boolean; msg: string }>;
  createCustomMaterial(req: CustomMatRequest): Promise<CustomMatInfo>;
  launchModMenu(): Promise<boolean>;
  compile(req: CompileRequest): Promise<CompileResult>;
  buildCubemaps?(mapName: string): Promise<boolean>;
  cancelCompile(): Promise<void>;
  onLog(cb: (text: string) => void): void;
  autosaveWrite(content: string): Promise<void>;
  autosaveRead(): Promise<string | null>;
  autosaveClear(): Promise<void>;
  hostStart(port: number, password: string, initialUpdate?: Uint8Array): Promise<HostInfo>;
  hostStop(): Promise<void>;
  focusWindow?(): Promise<void>;
  loadGameFgds?(): Promise<{ files: string[]; texts: string[] }>;
  /** Scans the active game/mod (loose folders and VPKs) for materials, models and sounds. */
  assetsIndex(): Promise<AssetIndex | null>;
  assetThumb(materialPath: string, maxDim?: number): Promise<AssetThumb | null>;
  assetSkybox?(skyname: string): Promise<Record<'ft' | 'bk' | 'up' | 'dn' | 'rt' | 'lf', AssetThumb> | null>;
  assetModelBounds(modelPath: string): Promise<ModelBounds | null>;
  assetModelMesh?(modelPath: string, skin?: number, body?: number): Promise<ModelMeshData | null>;
  assetMaterialMeta?(materialPath: string): Promise<MaterialMeta | null>;
  assetVtfThumb?(vtfPath: string, maxDim?: number): Promise<AssetThumb | null>;
  assetSound(soundPath: string): Promise<Uint8Array | null>;
  // v1.0.0 Live HL2 Bridge (-netconport)
  netconConnect?(port?: number): Promise<boolean>;
  netconDisconnect?(): Promise<void>;
  netconStatus?(): Promise<{ connected: boolean; port: number }>;
  netconCmd?(cmd: string): Promise<boolean>;
  netconGetPos?(): Promise<{ pos: V3; yaw: number; pitch: number } | null>;
  netconSetPos?(pos: V3, yaw: number, pitch: number): Promise<boolean>;
  onNetconLog?(cb: (text: string) => void): void;
  // v1.0.0 Local MCP Server (127.0.0.1)
  mcpStart?(port?: number): Promise<{ ok: boolean; port: number; error?: string }>;
  mcpStop?(): Promise<void>;
  mcpStatus?(): Promise<{ running: boolean; port: number }>;
  onMcpRequest?(cb: (req: { reqId: string; tool: string; args: Record<string, unknown> }) => void): void;
  sendMcpResponse?(reqId: string, result: unknown, error?: string): void;
  // v1.0.0 BSP / PRT Inspector & EntSpy
  bspInspect?(mapName?: string): Promise<{ path: string; info: BspInfo; entities: string } | null>;
  bspPatchEntities?(filePath: string, newEntities: string): Promise<{ ok: boolean; path?: string; error?: string }>;
  prtLoad?(filePath?: string): Promise<{ path: string; data: PrtData } | null>;
  // v1.0.0 Asset & Mod Studio
  importTexture?(req: ImportTextureRequest): Promise<{ ok: boolean; material?: string; files?: string[]; error?: string }>;
  importModel?(req: ImportModelRequest): Promise<{ ok: boolean; model?: string; log?: string; error?: string }>;
  importSound?(req: ImportSoundRequest): Promise<{ ok: boolean; sound?: string; error?: string }>;
  saveSoundscapes?(fileName: string, entries: SoundscapeDef[]): Promise<{ ok: boolean; path?: string; error?: string }>;
  saveColorCorrectionLut?(cfg: ColorCorrectionCfg): Promise<{ ok: boolean; path?: string; filename?: string; error?: string }>;
  saveWeaponScript?(cfg: WeaponScriptCfg): Promise<{ ok: boolean; path?: string; error?: string }>;
  saveSkillCfg?(cfg: SkillBalanceCfg): Promise<{ ok: boolean; path?: string; error?: string }>;
  saveCloseCaptions?(language: string, entries: CaptionEntry[]): Promise<{ ok: boolean; path?: string; compiled?: boolean; log?: string; error?: string }>;
  getCampaignGraph?(): Promise<CampaignMapNode[]>;
  batchCompile?(): Promise<{ ok: boolean; results: { map: string; ok: boolean; error?: string }[] }>;
  hostAdmin?(action: 'kick' | 'role', targetPeerId: string, role?: 'editor' | 'spectator'): Promise<boolean>;
  readModFileRaw?(relPath: string): Promise<Uint8Array | null>;
  writeModFileRaw?(relPath: string, data: Uint8Array): Promise<boolean>;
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
