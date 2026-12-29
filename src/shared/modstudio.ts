import type { ColorCorrectionCfg } from './types';

export interface GameProfile {
  id: 'hl2' | 'hl2mp' | 'cstrike' | 'tf' | 'portal' | 'portal2' | 'l4d2' | 'bms' | 'gmod';
  label: string;
  defaultSpawn: string;
  usesBrushLadder: boolean;
  recommendedMats: string[];
  recommendedEntities: string[];
}

const PROFILES: Record<GameProfile['id'], GameProfile> = {
  hl2: {
    id: 'hl2',
    label: 'Half-Life 2 / SDK 2013 SP',
    defaultSpawn: 'info_player_start',
    usesBrushLadder: false,
    recommendedMats: ['CONCRETE/CONCRETEFLOOR001A', 'BRICK/BRICKWALL003A', 'METAL/METALWALL001A', 'TILE/TILEFLOOR001A'],
    recommendedEntities: ['info_player_start', 'item_suit', 'npc_zombie', 'npc_combine_s', 'func_useableladder', 'info_node']
  },
  hl2mp: {
    id: 'hl2mp',
    label: 'Half-Life 2: Deathmatch / SDK MP',
    defaultSpawn: 'info_player_deathmatch',
    usesBrushLadder: true,
    recommendedMats: ['CONCRETE/CONCRETEFLOOR001A', 'METAL/METALWALL001A', 'DEV/DEV_MEASUREGENERIC01B'],
    recommendedEntities: ['info_player_deathmatch', 'weapon_physcannon', 'weapon_smg1', 'weapon_shotgun', 'item_healthkit', 'func_ladder']
  },
  cstrike: {
    id: 'cstrike',
    label: 'Counter-Strike: Source',
    defaultSpawn: 'info_player_terrorist',
    usesBrushLadder: true,
    recommendedMats: ['CONCRETE/CONCRETEFLOOR001A', 'BRICK/BRICKWALL003A', 'PLASTER/PLASTERWALL001A'],
    recommendedEntities: ['info_player_terrorist', 'info_player_counterterrorist', 'func_ladder', 'prop_physics', 'env_cubemap']
  },
  tf: {
    id: 'tf',
    label: 'Team Fortress 2',
    defaultSpawn: 'info_player_teamspawn',
    usesBrushLadder: true,
    recommendedMats: ['CONCRETE/CONCRETEFLOOR001A', 'WOOD/WOODFLOOR001A', 'METAL/METALWALL001A'],
    recommendedEntities: ['info_player_start', 'prop_static', 'func_door', 'trigger_multiple', 'env_cubemap']
  },
  portal: {
    id: 'portal',
    label: 'Portal',
    defaultSpawn: 'info_player_start',
    usesBrushLadder: false,
    recommendedMats: ['TILE/TILEFLOOR001A', 'CONCRETE/CONCRETEWALL001A', 'METAL/METALWALL001A', 'GLASS/GLASSWINDOW001A'],
    recommendedEntities: ['info_player_start', 'func_door', 'func_button', 'trigger_once', 'light_spot']
  },
  portal2: {
    id: 'portal2',
    label: 'Portal 2',
    defaultSpawn: 'info_player_start',
    usesBrushLadder: false,
    recommendedMats: ['TILE/TILEFLOOR001A', 'CONCRETE/CONCRETEWALL001A', 'METAL/METALWALL001A', 'GLASS/GLASSWINDOW001A'],
    recommendedEntities: ['info_player_start', 'func_door', 'func_button', 'logic_relay', 'ambient_generic']
  },
  l4d2: {
    id: 'l4d2',
    label: 'Left 4 Dead 2',
    defaultSpawn: 'info_player_start',
    usesBrushLadder: true,
    recommendedMats: ['CONCRETE/CONCRETEFLOOR001A', 'BRICK/BRICKWALL003A', 'WOOD/WOODFLOOR001A'],
    recommendedEntities: ['info_player_start', 'func_ladder', 'prop_door_rotating', 'env_fog_controller', 'info_node']
  },
  bms: {
    id: 'bms',
    label: 'Black Mesa',
    defaultSpawn: 'info_player_start',
    usesBrushLadder: false,
    recommendedMats: ['TILE/TILEFLOOR001A', 'CONCRETE/CONCRETEWALL001A', 'METAL/METALWALL001A'],
    recommendedEntities: ['info_player_start', 'item_suit', 'func_useableladder', 'info_node', 'light_spot']
  },
  gmod: {
    id: 'gmod',
    label: "Garry's Mod",
    defaultSpawn: 'info_player_start',
    usesBrushLadder: true,
    recommendedMats: ['DEV/DEV_MEASUREGENERIC01', 'CONCRETE/CONCRETEFLOOR001A', 'NATURE/GRASSFLOOR002A'],
    recommendedEntities: ['info_player_start', 'info_player_deathmatch', 'func_ladder', 'func_physbox', 'prop_physics']
  }
};

/** Resolves a tailored Source game profile from SteamAppId or game folder name. */
export function getGameProfile(appId?: number, gameFolder?: string): GameProfile {
  const f = (gameFolder ?? '').toLowerCase().replace(/\\/g, '/').split('/').pop() ?? '';
  if (appId === 240 || f === 'cstrike') return PROFILES.cstrike;
  if (appId === 320 || appId === 243750 || f === 'hl2mp') return PROFILES.hl2mp;
  if (appId === 440 || f === 'tf') return PROFILES.tf;
  if (appId === 400 || f === 'portal') return PROFILES.portal;
  if (appId === 620 || f === 'portal2') return PROFILES.portal2;
  if (appId === 550 || f === 'left4dead2') return PROFILES.l4d2;
  if (appId === 362890 || f === 'bms') return PROFILES.bms;
  if (appId === 4000 || f === 'garrysmod') return PROFILES.gmod;
  return PROFILES.hl2;
}

// ---------- WAV Loop Cue Injector ----------

const tdAscii = new TextDecoder('ascii');
const teAscii = new TextEncoder();

function writeFourCC(buf: Uint8Array, off: number, s: string): void {
  buf.set(teAscii.encode(s.slice(0, 4).padEnd(4, ' ')), off);
}

/**
 * Injects Source-Engine-compatible loop markers (`cue ` + `LIST/adtl/ltxt` smpl-free loop)
 * into a standard RIFF/WAVE PCM buffer so `ambient_generic` loops seamlessly in HL2.
 */
export function injectWavLoopCue(wav: Uint8Array): Uint8Array {
  if (wav.length < 44) throw new Error('WAV file too small');
  if (tdAscii.decode(wav.subarray(0, 4)) !== 'RIFF' || tdAscii.decode(wav.subarray(8, 12)) !== 'WAVE') {
    throw new Error('Not a valid RIFF/WAVE file');
  }
  const dv = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let blockAlign = 0;
  let dataBytes = 0;
  const keptChunks: Uint8Array[] = [];

  let p = 12;
  while (p + 8 <= wav.length) {
    const id = tdAscii.decode(wav.subarray(p, p + 4));
    const size = dv.getUint32(p + 4, true);
    const total = 8 + size + (size & 1);
    if (p + 8 + size > wav.length) break;
    const chunk = wav.subarray(p, Math.min(wav.length, p + total));
    if (id === 'fmt ' && size >= 14) {
      blockAlign = dv.getUint16(p + 8 + 12, true) || 1;
    } else if (id === 'data') {
      dataBytes = size;
    }
    // Strip existing cue/smpl/adtl LIST chunks so we can write a clean loop cue
    const isAdtlList = id === 'LIST' && size >= 4 && tdAscii.decode(wav.subarray(p + 8, p + 12)) === 'adtl';
    if (id !== 'cue ' && id !== 'smpl' && !isAdtlList) {
      keptChunks.push(chunk);
    }
    p += total;
  }
  if (!dataBytes || !blockAlign) throw new Error('WAV missing fmt/data chunk');
  const numSamples = Math.max(1, Math.floor(dataBytes / blockAlign));

  // `cue ` chunk: 1 cue point at sample 0
  const cueChunk = new Uint8Array(8 + 4 + 24);
  const cdv = new DataView(cueChunk.buffer);
  writeFourCC(cueChunk, 0, 'cue ');
  cdv.setUint32(4, 28, true);
  cdv.setUint32(8, 1, true); // dwCuePoints
  cdv.setUint32(12, 1, true); // dwName = 1
  cdv.setUint32(16, 0, true); // dwPosition
  writeFourCC(cueChunk, 20, 'data'); // fccChunk
  cdv.setUint32(24, 0, true); // dwChunkStart
  cdv.setUint32(28, 0, true); // dwBlockStart
  cdv.setUint32(32, 0, true); // dwSampleOffset

  // `LIST` (`adtl`) with `ltxt` spanning full sample length (Source engine reads this as loop end!)
  const ltxtBodySize = 20;
  const listSize = 4 + 8 + ltxtBodySize;
  const listChunk = new Uint8Array(8 + listSize);
  const ldv = new DataView(listChunk.buffer);
  writeFourCC(listChunk, 0, 'LIST');
  ldv.setUint32(4, listSize, true);
  writeFourCC(listChunk, 8, 'adtl');
  writeFourCC(listChunk, 12, 'ltxt');
  ldv.setUint32(16, ltxtBodySize, true);
  ldv.setUint32(20, 1, true); // dwName = 1
  ldv.setUint32(24, numSamples, true); // dwSampleLength
  writeFourCC(listChunk, 28, 'rgn '); // dwPurposeID

  let bodyLen = 4; // 'WAVE'
  for (const c of keptChunks) bodyLen += c.length;
  bodyLen += cueChunk.length + listChunk.length;

  const out = new Uint8Array(8 + bodyLen);
  const odv = new DataView(out.buffer);
  writeFourCC(out, 0, 'RIFF');
  odv.setUint32(4, bodyLen, true);
  writeFourCC(out, 8, 'WAVE');
  let cursor = 12;
  for (const c of keptChunks) {
    out.set(c, cursor);
    cursor += c.length;
  }
  out.set(cueChunk, cursor);
  cursor += cueChunk.length;
  out.set(listChunk, cursor);
  return out;
}

// ---------- Soundscapes ----------

export interface SoundscapeDef {
  name: string;
  dsp: number;
  loopSound: string;
  loopVolume: number;
  loopPitch?: number;
  randomSounds?: { sound: string; volume: number; minTime: number; maxTime: number }[];
}

const escKv = (s: string): string => s.replace(/\\/g, '\\\\').replace(/["\r\n]/g, '');

export function generateSoundscapesTxt(entries: SoundscapeDef[]): string {
  const blocks: string[] = [];
  for (const e of entries) {
    const safeName = e.name.replace(/[^\w.\-]/g, '_') || 'srcoop.custom';
    const lines = [`"${safeName}"`, '{', `\t"dsp"\t"${Math.max(0, Math.min(134, Math.round(e.dsp)))}"`];
    if (e.loopSound.trim()) {
      lines.push(
        `\t"playlooping"`,
        '\t{',
        `\t\t"volume"\t"${Math.max(0, Math.min(1, e.loopVolume)).toFixed(2)}"`,
        `\t\t"pitch"\t"${Math.max(50, Math.min(200, Math.round(e.loopPitch ?? 100)))}"`,
        `\t\t"wave"\t"${escKv(e.loopSound.replace(/\\/g, '/').replace(/^sound\//i, ''))}"`,
        '\t}'
      );
    }
    for (const r of e.randomSounds ?? []) {
      if (!r.sound.trim()) continue;
      lines.push(
        `\t"playrandom"`,
        '\t{',
        `\t\t"time"\t"${Math.max(1, r.minTime)},${Math.max(r.minTime, r.maxTime)}"`,
        `\t\t"volume"\t"${Math.max(0, Math.min(1, r.volume)).toFixed(2)}"`,
        `\t\t"pitch"\t"90,110"`,
        `\t\t"rndwave"`,
        '\t\t{',
        `\t\t\t"wave"\t"${escKv(r.sound.replace(/\\/g, '/').replace(/^sound\//i, ''))}"`,
        '\t\t}',
        '\t}'
      );
    }
    lines.push('}');
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n') + '\n';
}

export function generateSoundscapesManifest(files: string[]): string {
  const entries = files.map((f) => `\t"file"\t"${escKv(f.replace(/\\/g, '/'))}"`).join('\n');
  return `"soundscapelist"\n{\n${entries}\n}\n`;
}

// ---------- Color Correction 3D LUT (.raw, 32x32x32 RGB8 = 98304 bytes) ----------

export const CC_PRESETS: Record<string, ColorCorrectionCfg> = {
  neutral: { name: 'neutral', exposure: 0, contrast: 1.0, saturation: 1.0, temperature: 0, tint: 0, lift: [0, 0, 0], gain: [1, 1, 1] },
  horror: { name: 'horror', exposure: -0.18, contrast: 1.32, saturation: 0.45, temperature: -0.18, tint: 0.08, lift: [0.01, 0.01, 0.02], gain: [0.92, 0.88, 0.96] },
  noir: { name: 'noir', exposure: -0.05, contrast: 1.45, saturation: 0.0, temperature: 0, tint: 0, lift: [0, 0, 0], gain: [1.05, 1.05, 1.05] },
  wasteland: { name: 'wasteland', exposure: 0.05, contrast: 1.12, saturation: 0.85, temperature: 0.25, tint: -0.04, lift: [0.02, 0.01, 0], gain: [1.08, 0.98, 0.86] },
  combine: { name: 'combine', exposure: -0.04, contrast: 1.18, saturation: 0.72, temperature: -0.28, tint: 0.02, lift: [0, 0.02, 0.04], gain: [0.88, 0.98, 1.08] },
  cyber: { name: 'cyber', exposure: -0.06, contrast: 1.28, saturation: 1.3, temperature: -0.1, tint: 0.22, lift: [0.02, 0, 0.04], gain: [1.05, 0.95, 1.14] }
};

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

export function applyColorGradeRgb(r: number, g: number, b: number, cfg: ColorCorrectionCfg): [number, number, number] {
  const expMul = Math.pow(2, cfg.exposure);
  let rr = r * expMul;
  let gg = g * expMul;
  let bb = b * expMul;
  // White balance (temperature + tint)
  rr += cfg.temperature * 0.14;
  bb -= cfg.temperature * 0.14;
  gg += cfg.tint * 0.1;
  rr -= cfg.tint * 0.05;
  bb -= cfg.tint * 0.05;
  // Lift / gain
  rr = rr * cfg.gain[0] + cfg.lift[0];
  gg = gg * cfg.gain[1] + cfg.lift[1];
  bb = bb * cfg.gain[2] + cfg.lift[2];
  // Contrast around 0.5
  rr = (rr - 0.5) * cfg.contrast + 0.5;
  gg = (gg - 0.5) * cfg.contrast + 0.5;
  bb = (bb - 0.5) * cfg.contrast + 0.5;
  // Saturation
  const lum = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
  rr = lum + (rr - lum) * cfg.saturation;
  gg = lum + (gg - lum) * cfg.saturation;
  bb = lum + (bb - lum) * cfg.saturation;
  return [clamp01(rr), clamp01(gg), clamp01(bb)];
}

/** Generates a Source Engine 32×32×32 RGB8 `.raw` color correction LUT (98304 bytes). */
export function generateColorCorrectionLut(cfg: ColorCorrectionCfg): Uint8Array {
  const size = 32;
  const out = new Uint8Array(size * size * size * 3);
  let p = 0;
  for (let bz = 0; bz < size; bz++) {
    const b = bz / (size - 1);
    for (let gy = 0; gy < size; gy++) {
      const g = gy / (size - 1);
      for (let rx = 0; rx < size; rx++) {
        const r = rx / (size - 1);
        const [or, og, ob] = applyColorGradeRgb(r, g, b, cfg);
        out[p++] = Math.round(or * 255);
        out[p++] = Math.round(og * 255);
        out[p++] = Math.round(ob * 255);
      }
    }
  }
  return out;
}

/** Builds a CSS filter approximation for live preview in the editor & F6 Playtest. */
export function colorCorrectionToCssFilter(cfg: ColorCorrectionCfg | undefined): string {
  if (!cfg) return '';
  const bright = Math.max(0.3, Math.min(2.2, Math.pow(2, cfg.exposure)));
  const contrast = Math.max(0.4, Math.min(2.2, cfg.contrast));
  const sat = Math.max(0, Math.min(2.5, cfg.saturation));
  const sepia = cfg.temperature > 0 ? Math.min(0.45, cfg.temperature * 0.45) : 0;
  const hue = cfg.temperature < 0 ? Math.round(cfg.temperature * 20) : Math.round(cfg.tint * 18);
  return `brightness(${bright.toFixed(2)}) contrast(${contrast.toFixed(2)}) saturate(${sat.toFixed(2)})${sepia > 0.01 ? ` sepia(${sepia.toFixed(2)})` : ''}${hue !== 0 ? ` hue-rotate(${hue}deg)` : ''}`;
}

// ---------- Weapon Scripts & Skill Balance ----------

export interface WeaponScriptCfg {
  classname: string;
  printName: string;
  bucket: number;
  bucketPos: number;
  clipSize: number;
  defaultClip: number;
  primaryAmmo: string;
  damage: number;
  viewmodel: string;
  playermodel: string;
  shootSound: string;
}

export function generateWeaponScript(cfg: WeaponScriptCfg): string {
  return (
    `"WeaponData"\n{\n` +
    `\t"printname"\t"${escKv(cfg.printName)}"\n` +
    `\t"viewmodel"\t"${escKv(cfg.viewmodel)}"\n` +
    `\t"playermodel"\t"${escKv(cfg.playermodel)}"\n` +
    `\t"anim_prefix"\t"python"\n` +
    `\t"bucket"\t"${Math.max(0, Math.min(5, Math.round(cfg.bucket)))}"\n` +
    `\t"bucket_position"\t"${Math.max(0, Math.min(5, Math.round(cfg.bucketPos)))}"\n` +
    `\t"clip_size"\t"${Math.max(-1, Math.round(cfg.clipSize))}"\n` +
    `\t"default_clip"\t"${Math.max(0, Math.round(cfg.defaultClip))}"\n` +
    `\t"primary_ammo"\t"${escKv(cfg.primaryAmmo)}"\n` +
    `\t"secondary_ammo"\t"None"\n` +
    `\t"weight"\t"3"\n` +
    `\t"autoswitchto"\t"0"\n` +
    `\t"autoswitchfrom"\t"0"\n` +
    `\t"damage"\t"${Math.max(1, Math.round(cfg.damage))}"\n` +
    `\t"SoundData"\n\t{\n` +
    `\t\t"single_shot"\t"${escKv(cfg.shootSound)}"\n` +
    `\t}\n}\n`
  );
}

export interface SkillBalanceCfg {
  playerMaxHealth?: number;
  plrDmgPistol: number;
  plrDmgSmg1: number;
  plrDmgBuckshot: number;
  plrDmgCrowbar: number;
  zombieHealth: number;
  combineHealth: number;
  npcDmgScale: number;
  maxAmmoPistol: number;
  maxAmmoSmg1: number;
}

export const SKILL_PRESETS: Record<'classic' | 'hardcore' | 'horror', SkillBalanceCfg> = {
  classic: {
    plrDmgPistol: 5,
    plrDmgSmg1: 4,
    plrDmgBuckshot: 8,
    plrDmgCrowbar: 10,
    zombieHealth: 50,
    combineHealth: 50,
    npcDmgScale: 1.0,
    maxAmmoPistol: 150,
    maxAmmoSmg1: 225
  },
  hardcore: {
    plrDmgPistol: 7,
    plrDmgSmg1: 5,
    plrDmgBuckshot: 11,
    plrDmgCrowbar: 12,
    zombieHealth: 75,
    combineHealth: 80,
    npcDmgScale: 1.8,
    maxAmmoPistol: 90,
    maxAmmoSmg1: 120
  },
  horror: {
    plrDmgPistol: 6,
    plrDmgSmg1: 4,
    plrDmgBuckshot: 12,
    plrDmgCrowbar: 15,
    zombieHealth: 90,
    combineHealth: 65,
    npcDmgScale: 2.2,
    maxAmmoPistol: 45,
    maxAmmoSmg1: 60
  }
};

export function generateSkillCfg(cfg: SkillBalanceCfg): string {
  const s = cfg.npcDmgScale;
  return [
    '// Generated by SrcCoop Blockout v1.0.0 Mod Studio',
    `sk_plr_dmg_pistol ${Math.round(cfg.plrDmgPistol)}`,
    `sk_plr_dmg_smg1 ${Math.round(cfg.plrDmgSmg1)}`,
    `sk_plr_dmg_buckshot ${Math.round(cfg.plrDmgBuckshot)}`,
    `sk_plr_dmg_crowbar ${Math.round(cfg.plrDmgCrowbar)}`,
    `sk_zombie_health ${Math.round(cfg.zombieHealth)}`,
    `sk_combine_s_health ${Math.round(cfg.combineHealth)}`,
    `sk_zombie_dmg_one_slash ${Math.round(10 * s)}`,
    `sk_zombie_dmg_both_slash ${Math.round(25 * s)}`,
    `sk_npc_dmg_pistol ${Math.round(3 * s)}`,
    `sk_npc_dmg_smg1 ${Math.round(3 * s)}`,
    `sk_max_pistol ${Math.round(cfg.maxAmmoPistol)}`,
    `sk_max_smg1 ${Math.round(cfg.maxAmmoSmg1)}`,
    ''
  ].join('\n');
}

// ---------- Closed Captions / Subtitles ----------

export interface CaptionEntry {
  token: string;
  text: string;
  color?: string;
}

export function generateCloseCaptionsTxt(language: string, entries: CaptionEntry[]): string {
  const rows = entries
    .filter((e) => e.token.trim() && e.text.trim())
    .map((e) => {
      const tok = e.token.replace(/[^\w.\-]/g, '_');
      const col = e.color && /^#[0-9a-f]{6}$/i.test(e.color) ? `<clr:${parseInt(e.color.slice(1, 3), 16)},${parseInt(e.color.slice(3, 5), 16)},${parseInt(e.color.slice(5, 7), 16)}>` : '';
      return `\t\t"${tok}"\t"${col}${escKv(e.text)}"`;
    });
  return `"lang"\n{\n\t"Language"\t"${escKv(language || 'english')}"\n\t"Tokens"\n\t{\n${rows.join('\n')}\n\t}\n}\n`;
}
