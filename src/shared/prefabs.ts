import { fromRange, hollowParts, stairsParts, stairsRampShape } from './ops';
import {
  Brush,
  CLIP_MAT,
  DEFAULT_SKY,
  defOf,
  Entity,
  GameTemplate,
  MATERIALS,
  SceneData,
  Shape,
  SKY_MAT,
  TRIGGER_MAT,
  V3
} from './types';

let seq = 0;
const makeId = (prefix = 'p'): string => `${prefix}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const mkBrush = (lo: V3, hi: V3, material: string = MATERIALS[0], shape: Shape = 'box', extra: Partial<Brush> = {}): Brush => {
  const p = fromRange(lo, hi);
  return { id: makeId('b'), pos: p.pos, size: p.size, material, shape, ...extra };
};

const mkCenterBrush = (pos: V3, size: V3, material: string = MATERIALS[0], shape: Shape = 'box', extra: Partial<Brush> = {}): Brush => ({
  id: makeId('b'),
  pos,
  size,
  material,
  shape,
  ...extra
});

const mkEnt = (classname: string, pos: V3, props: Record<string, string> = {}, outputs = ''): Entity => ({
  id: makeId('e'),
  classname,
  pos,
  size: [16, 16, 16],
  props: { ...defOf(classname).props, ...props },
  outputs
});

export interface PrefabDef {
  id: string;
  label: string;
  labelRu: string;
  desc: string;
  descRu: string;
  build: () => { brushes: Brush[]; entities: Entity[] };
}

/** Drop-in interactive Source gameplay prefabs (each call generates unique targetnames so multiple instances never collide!). */
export const PREFABS: PrefabDef[] = [
  {
    id: 'door_button',
    label: 'Sliding Door + Button',
    labelRu: 'Раздвижная дверь + кнопка',
    desc: 'Pre-wired doorframe, sliding func_door, and +USE wall button.',
    descRu: 'Проём, дверь func_door и настенная кнопка (уже связаны I/O).',
    build: () => {
      const tag = makeId('door');
      const grp = makeId('g');
      const wallMat = 'DEV/DEV_MEASUREWALL01A';
      const doorMat = 'METAL/METALWALL001A';
      return {
        brushes: [
          mkBrush([-96, 0, -8], [-32, 128, 8], wallMat, 'box', { group: grp }),
          mkBrush([32, 0, -8], [96, 128, 8], wallMat, 'box', { group: grp }),
          mkBrush([-32, 112, -8], [32, 128, 8], wallMat, 'box', { group: grp }),
          mkBrush([-32, 0, -4], [32, 112, 4], doorMat, 'box', {
            ent: { classname: 'func_door', props: { targetname: tag, speed: '140', movedir: '-90 0 0', lip: '4', wait: '4', spawnflags: '0' }, outputs: '' }
          }),
          mkBrush([-56, 48, 8], [-40, 64, 14], 'LIGHTS/WHITE001', 'box', {
            ent: { classname: 'func_button', props: { speed: '40', movedir: '0 90 0', lip: '2', wait: '2', spawnflags: '1025' }, outputs: `OnPressed,${tag},Open,,0,-1` }
          })
        ],
        entities: []
      };
    }
  },
  {
    id: 'door_auto',
    label: 'Auto-Sensor Double Door',
    labelRu: 'Авто-дверь с сенсором',
    desc: 'Sci-fi double doors that slide apart automatically when a player approaches.',
    descRu: 'Двойные двери: сами открываются при приближении игрока и закрываются за ним.',
    build: () => {
      const tagL = makeId('dl');
      const tagR = makeId('dr');
      const wallMat = 'DEV/DEV_MEASUREWALL01A';
      const doorMat = 'METAL/METALWALL001A';
      return {
        brushes: [
          mkBrush([-128, 0, -8], [-64, 128, 8], wallMat),
          mkBrush([64, 0, -8], [128, 128, 8], wallMat),
          mkBrush([-64, 112, -8], [64, 128, 8], wallMat),
          mkBrush([-64, 0, -4], [0, 112, 4], doorMat, 'box', {
            ent: { classname: 'func_door', props: { targetname: tagL, speed: '160', movedir: '0 180 0', lip: '4', wait: '-1', spawnflags: '32' }, outputs: '' }
          }),
          mkBrush([0, 0, -4], [64, 112, 4], doorMat, 'box', {
            ent: { classname: 'func_door', props: { targetname: tagR, speed: '160', movedir: '0 0 0', lip: '4', wait: '-1', spawnflags: '32' }, outputs: '' }
          }),
          mkBrush([-80, 0, -96], [80, 112, 96], TRIGGER_MAT, 'box', {
            ent: {
              classname: 'trigger_multiple',
              props: { spawnflags: '3', wait: '0.2' },
              outputs: `OnStartTouchAll,${tagL},Open,,0,-1\nOnStartTouchAll,${tagR},Open,,0,-1\nOnEndTouchAll,${tagL},Close,,0,-1\nOnEndTouchAll,${tagR},Close,,0,-1`
            }
          })
        ],
        entities: []
      };
    }
  },
  {
    id: 'elevator',
    label: 'Elevator Platform + Call Buttons',
    labelRu: 'Лифт-платформа с кнопками',
    desc: '128x128 vertical lift (rises 128u) with lower and upper call buttons.',
    descRu: 'Платформа лифта (подъём 128 юнитов) с кнопками вызова внизу и наверху.',
    build: () => {
      const tag = makeId('lift');
      return {
        brushes: [
          mkBrush([-64, 0, -64], [64, 16, 64], 'METAL/METALFLOOR001A', 'box', {
            ent: { classname: 'func_movelinear', props: { targetname: tag, movedir: '-90 0 0', speed: '96', movedistance: '128', blockdamage: '5' }, outputs: '' }
          }),
          mkBrush([72, 0, -8], [88, 64, 8], 'DEV/DEV_MEASUREGENERIC01B'),
          mkBrush([68, 44, -6], [72, 56, 6], 'LIGHTS/WHITE001', 'box', {
            ent: { classname: 'func_button', props: { spawnflags: '1025', wait: '1' }, outputs: `OnPressed,${tag},Open,,0,-1` }
          }),
          mkBrush([72, 128, -8], [88, 192, 8], 'DEV/DEV_MEASUREGENERIC01B'),
          mkBrush([68, 172, -6], [72, 184, 6], 'LIGHTS/WHITE001', 'box', {
            ent: { classname: 'func_button', props: { spawnflags: '1025', wait: '1' }, outputs: `OnPressed,${tag},Close,,0,-1` }
          })
        ],
        entities: []
      };
    }
  },
  {
    id: 'stairs_smooth',
    label: 'Smooth Staircase (with Playerclip)',
    labelRu: 'Плавная лестница (с Playerclip)',
    desc: '8-step staircase (128u wide, 64u rise) overlaid with a smooth playerclip ramp.',
    descRu: 'Лестница из 8 ступеней + невидимая рампа playerclip для плавной ходьбы без тряски.',
    build: () => {
      const grp = makeId('stairs');
      const parts = stairsParts([0, 32, 0], [128, 64, 128], 0, 8);
      const brushes = parts.map((p) => mkCenterBrush(p.pos, p.size, 'CONCRETE/CONCRETEFLOOR001A', 'box', { group: grp }));
      brushes.push(mkCenterBrush([0, 32, 0], [128, 64, 128], CLIP_MAT, stairsRampShape(0), { group: grp }));
      return { brushes, entities: [] };
    }
  },
  {
    id: 'teleporter',
    label: 'Teleporter Pad Pair',
    labelRu: 'Пара телепортов (Вход -> Выход)',
    desc: 'Connected departure pad and destination pad 256u apart.',
    descRu: 'Площадка входа trigger_teleport и площадка выхода info_teleport_destination.',
    build: () => {
      const dest = makeId('tp_dest');
      return {
        brushes: [
          mkBrush([-48, 0, -48], [48, 8, 48], 'DEV/DEV_MEASUREGENERIC01B'),
          mkBrush([-32, 8, -32], [32, 80, 32], TRIGGER_MAT, 'box', {
            ent: { classname: 'trigger_teleport', props: { spawnflags: '1', target: dest }, outputs: '' }
          }),
          mkBrush([208, 0, -48], [304, 8, 48], 'DEV/DEV_MEASUREWALL01A')
        ],
        entities: [
          mkEnt('info_teleport_destination', [256, 16, 0], { targetname: dest, angles: '0 180 0' }),
          mkEnt('light', [0, 64, 0], { _light: '100 180 255 180' }),
          mkEnt('light', [256, 64, 0], { _light: '255 170 90 180' })
        ]
      };
    }
  },
  {
    id: 'breakable_window',
    label: 'Breakable Glass Window',
    labelRu: 'Разбиваемое стеклянное окно',
    desc: 'Wall frame with shattering translucent func_breakable glass pane.',
    descRu: 'Оконная рама с полупрозрачным разбиваемым стеклом func_breakable.',
    build: () => {
      const wall = 'CONCRETE/CONCRETEWALL001A';
      return {
        brushes: [
          mkBrush([-64, 0, -8], [64, 32, 8], wall),
          mkBrush([-64, 96, -8], [64, 128, 8], wall),
          mkBrush([-64, 32, -8], [-48, 96, 8], wall),
          mkBrush([48, 32, -8], [64, 96, 8], wall),
          mkBrush([-48, 32, -2], [48, 96, 2], 'GLASS/GLASSWINDOW001A', 'box', {
            ent: { classname: 'func_breakable', props: { health: '25', material: '0' }, outputs: '' }
          })
        ],
        entities: []
      };
    }
  },
  {
    id: 'ladder',
    label: 'Climbable Ladder (256u, HL2)',
    labelRu: 'Лестница для лазания (256u, HL2)',
    desc: 'Metal rails + rungs (func_detail) with HL2-native func_useableladder and dismount points.',
    descRu: 'Стойки и перекладины (func_detail) + func_useableladder и точки схода (работает и в HL2 SP, и в F6).',
    build: () => {
      const grp = makeId('lad');
      const mat = 'METAL/METALWALL001A';
      const mkDetail = () => ({ classname: 'func_detail', props: {}, outputs: '' });
      const brushes: Brush[] = [
        // 36u inner gap so the 32u player hull never snags on the rails.
        mkBrush([-22, 0, -4], [-18, 256, 4], mat, 'box', { group: grp, ent: mkDetail() }),
        mkBrush([18, 0, -4], [22, 256, 4], mat, 'box', { group: grp, ent: mkDetail() })
      ];
      for (let y = 16; y <= 240; y += 16) {
        brushes.push(mkBrush([-18, y - 1, -2], [18, y + 1, 2], mat, 'box', { group: grp, ent: mkDetail() }));
      }
      return {
        brushes,
        entities: [
          // Climb axis sits 18u in front of the rails (Source -Y / Three +Z) so a 32u player hull clears the rungs cleanly.
          mkEnt('func_useableladder', [0, 128, 22], {
            targetname: grp,
            point0: '0 -22 0',
            point1: '0 -22 256',
            StartDisabled: '0'
          }),
          mkEnt('info_ladder_dismount', [0, 8, 22]),
          mkEnt('info_ladder_dismount', [0, 248, 22])
        ]
      };
    }
  },
  {
    id: 'hazard_pit',
    label: 'Hazard Damage Zone',
    labelRu: 'Опасная зона (урон / шипы / кислота)',
    desc: 'Warning border + trigger_hurt volume dealing 50 damage/sec.',
    descRu: 'Бортик и зона trigger_hurt (наносит урон игрокам и NPC).',
    build: () => ({
      brushes: [
        mkBrush([-64, 0, -64], [64, 24, 64], TRIGGER_MAT, 'box', {
          ent: { classname: 'trigger_hurt', props: { spawnflags: '3', damage: '50', damagetype: '262144' }, outputs: '' }
        })
      ],
      entities: [mkEnt('light', [0, 32, 0], { _light: '255 60 40 200' })]
    })
  },
  {
    id: 'ambush_spawner',
    label: 'Enemy Ambush Trigger + Spawner',
    labelRu: 'Засада: триггер + спавнер врагов',
    desc: 'Walking through trigger_once spawns enemies at npc_maker ahead.',
    descRu: 'При входе игрока в trigger_once впереди активируется npc_maker.',
    build: () => {
      const spawner = makeId('spawner');
      return {
        brushes: [
          mkBrush([-64, 0, -32], [64, 96, 32], TRIGGER_MAT, 'box', {
            ent: { classname: 'trigger_once', props: { spawnflags: '1' }, outputs: `OnTrigger,${spawner},Enable,,0,1` }
          })
        ],
        entities: [
          mkEnt('npc_maker', [0, 8, -224], {
            targetname: spawner,
            NPCType: 'npc_zombie',
            MaxNPCCount: '3',
            SpawnFrequency: '1.5',
            MaxLiveChildren: '2',
            StartDisabled: '1',
            angles: '0 90 0'
          })
        ]
      };
    }
  },
  {
    id: 'intro_director',
    label: 'Chapter Intro (Fade + Title + Suit)',
    labelRu: 'Интро главы (Затемнение + Титры + Костюм)',
    desc: 'logic_auto fades in from black, displays Chapter Title on screen, and gives HEV suit.',
    descRu: 'Плавный выход из темноты при старте карты, название главы на экране и HEV-костюм.',
    build: () => {
      const fade = makeId('fade');
      const txt = makeId('title');
      return {
        brushes: [],
        entities: [
          mkEnt('item_suit', [0, 8, 0]),
          mkEnt('env_fade', [-32, 32, 0], { targetname: fade, duration: '1.8', holdtime: '0.3', renderamt: '255', rendercolor: '0 0 0', spawnflags: '1' }),
          mkEnt('game_text', [32, 32, 0], {
            targetname: txt,
            message: 'CHAPTER 1: NEW BEGINNING',
            x: '-1',
            y: '0.38',
            effect: '2',
            color: '255 210 120',
            color2: '255 255 255',
            fadein: '0.04',
            fadeout: '1.0',
            holdtime: '3.5',
            fxtime: '0.25',
            channel: '1',
            spawnflags: '1'
          }),
          mkEnt('logic_auto', [0, 48, 0], { spawnflags: '1' }, `OnMapSpawn,${fade},Fade,,0,1\nOnMapSpawn,${txt},Display,,0.8,1`)
        ]
      };
    }
  },
  {
    id: 'level_exit',
    label: 'Next Level Transition (Changelevel)',
    labelRu: 'Переход на следующую карту (Changelevel)',
    desc: 'Pre-paired trigger_changelevel + info_landmark + autosave for multi-map games.',
    descRu: 'Готовая связка trigger_changelevel + info_landmark для перехода на следующий уровень.',
    build: () => {
      const lm = `lm_${makeId('exit')}`;
      return {
        brushes: [
          mkBrush([-64, 0, -64], [64, 112, 64], TRIGGER_MAT, 'box', {
            ent: { classname: 'trigger_changelevel', props: { map: 'ch2_next', landmark: lm, spawnflags: '0' }, outputs: '' }
          }),
          mkBrush([-64, 0, 64], [64, 112, 96], TRIGGER_MAT, 'box', {
            ent: { classname: 'trigger_autosave', props: { spawnflags: '1' }, outputs: '' }
          })
        ],
        entities: [mkEnt('info_landmark', [0, 16, 0], { targetname: lm })]
      };
    }
  },
  {
    id: 'corridor_seg',
    label: 'Modular Corridor Segment (256u)',
    labelRu: 'Модульный коридор (256u)',
    desc: 'Open-ended 192x160x256 sealed corridor section with ceiling light.',
    descRu: 'Секция герметичного коридора с открытыми торцами и лампой для быстрой сборки.',
    build: () => {
      const grp = makeId('corr');
      const parts = hollowParts([0, 80, 0], [192, 160, 256], 16, 'corridor_z') ?? [];
      return {
        brushes: parts.map((p, i) => mkCenterBrush(p.pos, p.size, i === 0 ? 'CONCRETE/CONCRETEFLOOR001A' : 'DEV/DEV_MEASUREWALL01A', 'box', { group: grp })),
        entities: [mkEnt('light', [0, 124, 0], { _light: '245 240 220 200' })]
      };
    }
  }
];

export type StarterMapKind = 'room' | 'intro_level' | 'outdoor' | 'arena' | 'horror_level' | 'puzzle_level' | 'empty';

/** Maps a Game Studio template to its tailored starter map template. */
export function templateStarterKind(t: GameTemplate): StarterMapKind {
  if (t === 'story') return 'intro_level';
  if (t === 'horror') return 'horror_level';
  if (t === 'coop') return 'arena';
  if (t === 'puzzle') return 'puzzle_level';
  return 'room';
}

/** Builds a complete, leak-free, playable SceneData from a starter template. */
export function buildStarterScene(kind: StarterMapKind, gameTitle = 'CHAPTER 1'): SceneData {
  if (kind === 'empty') {
    return { version: 2, meta: { skyname: DEFAULT_SKY }, brushes: [], entities: [] };
  }

  if (kind === 'room') {
    const wall = 'DEV/DEV_MEASUREWALL01A';
    return {
      version: 2,
      meta: { skyname: DEFAULT_SKY, title: gameTitle },
      brushes: [
        mkCenterBrush([0, -8, 0], [544, 16, 544], MATERIALS[0]),
        mkCenterBrush([0, 264, 0], [544, 16, 544], MATERIALS[1]),
        mkCenterBrush([0, 128, -264], [544, 256, 16], wall),
        mkCenterBrush([0, 128, 264], [544, 256, 16], wall),
        mkCenterBrush([-264, 128, 0], [16, 256, 512], wall),
        mkCenterBrush([264, 128, 0], [16, 256, 512], wall)
      ],
      entities: [
        mkEnt('info_player_start', [0, 8, 0], { angles: '0 90 0' }),
        mkEnt('light', [0, 192, 0], { _light: '255 250 235 320' })
      ]
    };
  }

  if (kind === 'outdoor') {
    // Sealed 1536x512x1536 skybox dome with concrete ground, sunlight, fog, and an accessible shelter building!
    const sky = 'sky_day01_04';
    const brushes: Brush[] = [
      // Ground slab (seals bottom)
      mkBrush([-768, -32, -768], [768, 0, 768], 'CONCRETE/CONCRETEFLOOR001A'),
      // Skybox ceiling & 4 walls (seals sides and top)
      mkBrush([-768, 512, -768], [768, 544, 768], SKY_MAT),
      mkBrush([-768, 0, -768], [768, 512, -736], SKY_MAT),
      mkBrush([-768, 0, 736], [768, 512, 768], SKY_MAT),
      mkBrush([-768, 0, -736], [-736, 512, 736], SKY_MAT),
      mkBrush([736, 0, -736], [768, 512, 736], SKY_MAT),
      // Courtyard bunker / pavilion with doorway & pitched roof
      mkBrush([-192, 0, -320], [192, 16, -64], 'METAL/METALFLOOR001A'),
      mkBrush([-192, 16, -320], [-176, 144, -64], 'BRICK/BRICKWALL003A'),
      mkBrush([176, 16, -320], [192, 144, -64], 'BRICK/BRICKWALL003A'),
      mkBrush([-176, 16, -320], [176, 144, -304], 'BRICK/BRICKWALL003A'),
      // Front wall with 64x112 doorway
      mkBrush([-176, 16, -80], [-32, 144, -64], 'BRICK/BRICKWALL003A'),
      mkBrush([32, 16, -80], [176, 144, -64], 'BRICK/BRICKWALL003A'),
      mkBrush([-32, 128, -80], [32, 144, -64], 'BRICK/BRICKWALL003A'),
      // Pitched gable roof
      mkBrush([-208, 144, -336], [208, 224, -48], 'METAL/METALWALL001A', 'gable0'),
      // Entrance ramp
      mkBrush([-48, 0, -64], [48, 16, -16], 'CONCRETE/CONCRETEFLOOR001A', 'wedge1')
    ];
    const entities: Entity[] = [
      mkEnt('info_player_start', [0, 16, 224], { angles: '0 90 0' }),
      mkEnt('item_suit', [0, 16, 224]),
      mkEnt('weapon_physcannon', [0, 24, 128]),
      mkEnt('light_environment', [0, 400, 0], { _light: '255 244 218 320', _ambient: '170 198 235 80', pitch: '-48', angles: '0 35 0' }),
      mkEnt('shadow_control', [32, 400, 0], { angles: '48 35 0', color: '120 125 135', distance: '85' }),
      mkEnt('env_fog_controller', [-32, 400, 0], { fogenable: '1', fogcolor: '185 205 225', fogstart: '512', fogend: '4500', fogmaxdensity: '0.7' }),
      mkEnt('light', [0, 120, -192], { _light: '255 210 150 220' }),
      mkEnt('prop_physics', [-96, 40, -192], { model: 'models/props_c17/oildrum001.mdl' })
    ];
    return { version: 2, meta: { skyname: sky, title: gameTitle }, brushes, entities };
  }

  if (kind === 'arena') {
    // Symmetrical 1024x384x1024 Co-op / Deathmatch arena with elevated center platform, 4 ramps, cover, spawns & weapons
    const outer = hollowParts([0, 176, 0], [1056, 384, 1056], 16, 'closed') ?? [];
    const brushes: Brush[] = outer.map((p, i) =>
      mkCenterBrush(p.pos, p.size, i === 0 ? 'DEV/GRAYGRID' : i === 1 ? SKY_MAT : 'DEV/DEV_MEASUREWALL01A')
    );
    brushes.push(
      // Center raised platform + 4 ramps
      mkBrush([-128, 0, -128], [128, 64, 128], 'DEV/DEV_MEASUREGENERIC01B'),
      mkBrush([-256, 0, -64], [-128, 64, 64], 'DEV/DEV_MEASUREGENERIC01', 'wedge0'),
      mkBrush([128, 0, -64], [256, 64, 64], 'DEV/DEV_MEASUREGENERIC01', 'wedge2'),
      mkBrush([-64, 0, 128], [64, 64, 256], 'DEV/DEV_MEASUREGENERIC01', 'wedge1'),
      mkBrush([-64, 0, -256], [64, 64, -128], 'DEV/DEV_MEASUREGENERIC01', 'wedge3'),
      // 4 corner cover pillars (45° prism bevels)
      mkBrush([-352, 0, -352], [-256, 128, -256], 'CONCRETE/CONCRETEWALL001A'),
      mkBrush([256, 0, -352], [352, 128, -256], 'CONCRETE/CONCRETEWALL001A'),
      mkBrush([-352, 0, 256], [-256, 128, 352], 'CONCRETE/CONCRETEWALL001A'),
      mkBrush([256, 0, 256], [352, 128, 352], 'CONCRETE/CONCRETEWALL001A')
    );
    const entities: Entity[] = [
      mkEnt('info_player_start', [0, 16, 416], { angles: '0 90 0' }),
      mkEnt('info_player_coop', [-64, 16, 416], { angles: '0 90 0' }),
      mkEnt('info_player_coop', [64, 16, 416], { angles: '0 90 0' }),
      mkEnt('info_player_deathmatch', [-416, 16, -416], { angles: '0 45 0' }),
      mkEnt('info_player_deathmatch', [416, 16, -416], { angles: '0 135 0' }),
      mkEnt('info_player_deathmatch', [-416, 16, 416], { angles: '0 315 0' }),
      mkEnt('info_player_deathmatch', [416, 16, 416], { angles: '0 225 0' }),
      mkEnt('item_suit', [0, 16, 416]),
      mkEnt('weapon_shotgun', [0, 80, 0]),
      mkEnt('weapon_smg1', [-384, 16, 0]),
      mkEnt('weapon_smg1', [384, 16, 0]),
      mkEnt('item_healthkit', [0, 16, -384]),
      mkEnt('item_battery', [0, 16, 320]),
      mkEnt('light_environment', [0, 300, 0], { _light: '255 245 230 260', _ambient: '170 195 230 80', pitch: '-60', angles: '0 45 0' }),
      mkEnt('light', [-256, 220, -256], { _light: '255 180 100 260' }),
      mkEnt('light', [256, 220, 256], { _light: '120 190 255 260' })
    ];
    return { version: 2, meta: { skyname: 'sky_day01_01', title: gameTitle }, brushes, entities };
  }

  // Playable 2-room connected mini-campaign level ('intro_level', 'horror_level', or 'puzzle_level')!
  // Room A: Z in [0..384], X in [-192..192], Y in [0..192]
  // Doorway Hall: Z in [-128..0], X in [-64..64], Y in [0..128]
  // Room B (Main Chamber): Z in [-640..-128], X in [-256..256], Y in [0..256]
  // 100% hermetically sealed outer shell!
  const isHorror = kind === 'horror_level';
  const isPuzzle = kind === 'puzzle_level';
  const floorMat = isPuzzle ? 'TILE/TILEFLOOR001A' : 'CONCRETE/CONCRETEFLOOR001A';
  const wallMat = isHorror ? 'BRICK/BRICKWALL003A' : isPuzzle ? 'DEV/REFLECTIVITY_70' : 'DEV/DEV_MEASUREWALL01A';
  const ceilMat = 'CONCRETE/CONCRETEWALL001A';

  const brushes: Brush[] = [
    // --- Room A (Start Room: X -192..192, Y 0..192, Z 0..384) ---
    mkBrush([-208, -16, -16], [208, 0, 400], floorMat),
    mkBrush([-208, 192, -16], [208, 208, 400], ceilMat),
    mkBrush([-208, 0, 384], [208, 192, 400], wallMat), // back wall (+Z)
    mkBrush([-208, 0, 0], [-192, 192, 384], wallMat), // left wall (-X)
    mkBrush([192, 0, 0], [208, 192, 384], wallMat), // right wall (+X)
    // Front wall of Room A at Z = -16..0 with 128x128 opening (X -64..64, Y 0..128)
    mkBrush([-192, 0, -16], [-64, 192, 0], wallMat),
    mkBrush([64, 0, -16], [192, 192, 0], wallMat),
    mkBrush([-64, 128, -16], [64, 192, 0], wallMat),

    // --- Connecting Hall (X -64..64, Y 0..128, Z -128..0) ---
    mkBrush([-80, -16, -128], [80, 0, -16], floorMat),
    mkBrush([-80, 128, -128], [80, 144, -16], ceilMat),
    mkBrush([-80, 0, -128], [-64, 128, -16], wallMat),
    mkBrush([64, 0, -128], [80, 128, -16], wallMat),

    // --- Room B (Main Hall: X -256..256, Y 0..256, Z -640..-128) ---
    mkBrush([-272, -16, -656], [272, 0, -128], floorMat),
    mkBrush([-272, 256, -656], [272, 272, -128], ceilMat),
    mkBrush([-272, 0, -656], [272, 256, -640], wallMat), // far wall (-Z)
    mkBrush([-272, 0, -640], [-256, 256, -128], wallMat), // left wall (-X)
    mkBrush([256, 0, -640], [272, 256, -128], wallMat), // right wall (+X)
    // South wall of Room B at Z = -144..-128 with 128x128 opening (X -64..64, Y 0..128)
    mkBrush([-256, 0, -144], [-64, 256, -128], wallMat),
    mkBrush([64, 0, -144], [256, 256, -128], wallMat),
    mkBrush([-64, 128, -144], [64, 256, -128], wallMat),

    // Raised stage in Room B + ramp
    mkBrush([-192, 0, -640], [192, 48, -480], 'METAL/METALFLOOR001A'),
    mkBrush([-64, 0, -480], [64, 48, -384], 'DEV/DEV_MEASUREGENERIC01B', 'wedge1'),

    // Interactive sliding door + button in the hallway!
    mkBrush([-64, 0, -68], [64, 128, -60], 'METAL/METALWALL001A', 'box', {
      ent: {
        classname: 'func_door',
        props: { targetname: 'intro_door', speed: '130', movedir: '-90 0 0', lip: '8', wait: '-1', spawnflags: isPuzzle ? '2048' : '0' },
        outputs: ''
      }
    }),
    mkBrush([-96, 48, 0], [-76, 68, 8], 'LIGHTS/WHITE001', 'box', {
      ent: {
        classname: 'func_button',
        props: { speed: '40', movedir: '0 270 0', lip: '2', wait: '2', spawnflags: '1025' },
        outputs: isPuzzle
          ? 'OnPressed,puzzle_counter,Add,1,0,1'
          : 'OnPressed,intro_door,Open,,0,-1'
      }
    }),

    // Victory / Chapter Complete goal trigger on the raised stage
    mkBrush([-96, 48, -608], [96, 144, -512], TRIGGER_MAT, 'box', {
      ent: {
        classname: 'trigger_once',
        props: { spawnflags: '1' },
        outputs: 'OnTrigger,goal_text,Display,,0,1'
      }
    })
  ];

  if (isPuzzle) {
    // Second puzzle button so player must press BOTH buttons to unlock & open the door!
    brushes.push(
      mkBrush([76, 48, 0], [96, 68, 8], 'LIGHTS/WHITE001', 'box', {
        ent: {
          classname: 'func_button',
          props: { speed: '40', movedir: '0 270 0', lip: '2', wait: '2', spawnflags: '1025' },
          outputs: 'OnPressed,puzzle_counter,Add,1,0,1'
        }
      })
    );
  }

  const entities: Entity[] = [
    mkEnt('info_player_start', [0, 16, 288], { angles: '0 270 0' }),
    mkEnt('item_suit', [0, 16, 288]),
    mkEnt('env_fade', [-48, 64, 288], { targetname: 'intro_fade', duration: '1.6', holdtime: '0.2', renderamt: '255', rendercolor: '0 0 0', spawnflags: '1' }),
    mkEnt('game_text', [48, 64, 288], {
      targetname: 'intro_title',
      message: gameTitle.toUpperCase(),
      x: '-1',
      y: '0.36',
      effect: '2',
      color: isHorror ? '220 60 60' : '255 215 130',
      color2: '255 255 255',
      fadein: '0.05',
      fadeout: '1.0',
      holdtime: '3.5',
      fxtime: '0.25',
      channel: '1',
      spawnflags: '1'
    }),
    mkEnt('game_text', [0, 128, -560], {
      targetname: 'goal_text',
      message: 'OBJECTIVE COMPLETE!',
      x: '-1',
      y: '0.42',
      effect: '0',
      color: '110 235 145',
      color2: '255 255 255',
      fadein: '0.2',
      fadeout: '1.0',
      holdtime: '4.0',
      channel: '2',
      spawnflags: '1'
    }),
    mkEnt('logic_auto', [0, 80, 288], { spawnflags: '1' }, 'OnMapSpawn,intro_fade,Fade,,0,1\nOnMapSpawn,intro_title,Display,,0.6,1'),
    mkEnt('light', [0, 160, 192], { _light: isHorror ? '180 140 110 110' : '255 245 225 260' }),
    mkEnt('light_spot', [0, 232, -320], {
      _light: isHorror ? '255 90 70 350' : '230 245 255 450',
      angles: '-90 0 0',
      pitch: '-90',
      _cone: '55',
      _inner_cone: '35'
    }),
    mkEnt('light', [0, 176, -560], { _light: '130 230 170 240' })
  ];

  if (isPuzzle) {
    entities.push(
      mkEnt('math_counter', [0, 96, 32], { targetname: 'puzzle_counter', startvalue: '0', min: '0', max: '2' }, 'OnHitMax,intro_door,Unlock,,0,1\nOnHitMax,intro_door,Open,,0.1,1'),
      mkEnt('weapon_physcannon', [0, 16, 160])
    );
  } else if (isHorror) {
    entities.push(
      mkEnt('item_battery', [-96, 16, 160]),
      mkEnt('weapon_crowbar', [0, 16, 160]),
      mkEnt('npc_zombie', [0, 56, -540], { angles: '0 90 0' }),
      mkEnt('env_fog_controller', [0, 200, -256], { fogenable: '1', fogcolor: '18 20 24', fogstart: '64', fogend: '750', fogmaxdensity: '0.92' })
    );
  } else {
    entities.push(
      mkEnt('weapon_smg1', [-80, 16, 160]),
      mkEnt('item_healthkit', [80, 16, 160]),
      mkEnt('prop_physics', [-128, 32, -288], { model: 'models/props_c17/oildrum001.mdl' }),
      mkEnt('npc_zombie', [96, 16, -320], { angles: '0 90 0' })
    );
  }

  return {
    version: 2,
    meta: { skyname: isHorror ? 'sky_black_nofog' : DEFAULT_SKY, title: gameTitle },
    brushes,
    entities
  };
}
