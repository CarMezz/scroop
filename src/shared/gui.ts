import type { Entity, V3 } from './types';

export type GuiThemePresetId = 'hl2' | 'combine' | 'blackmesa' | 'horror' | 'cyber' | 'retro' | 'custom';
export type GuiFontFamily = 'Tahoma' | 'Verdana' | 'Segoe UI' | 'Consolas' | 'Arial';
export type CrosshairStyle = 'brackets' | 'dot' | 'cross';

export interface GuiTheme {
  preset: GuiThemePresetId;
  accent: string;
  fg: string;
  bg: string;
  panelBg: string;
  buttonBg: string;
  buttonHoverBg: string;
  danger: string;
  fontFamily: GuiFontFamily;
  hudFontSize: number;
  crosshairStyle: CrosshairStyle;
  crosshairColor: string;
}

export interface GuiMenuItem {
  id: string;
  label: string;
  command: string;
  onlyInGame?: boolean;
  notInGame?: boolean;
  notSingle?: boolean;
  notMulti?: boolean;
}

export interface HudPanelCfg {
  id: string;
  label: string;
  xpos: string;
  ypos: string;
  wide: number;
  tall: number;
  visible: boolean;
}

export interface GuiDialogChoice {
  label: string;
  /** Entity targetname to trigger (OnUser1 / Trigger) in F6 Playtest. */
  target: string;
}

export interface GuiDialogCard {
  id: string;
  title: string;
  speaker: string;
  text: string;
  accentColor?: string;
  portraitDataUrl?: string;
  position: 'bottom' | 'center' | 'top';
  holdTime: number;
  typewriter: boolean;
  choices: GuiDialogChoice[];
}

export interface GuiBranding {
  showLogo: boolean;
  logoText: string;
  logoDataUrl?: string;
  bgDataUrl?: string;
  loadingDataUrl?: string;
  loadingTitle: string;
  loadingTip: string;
  writeLoadingRes: boolean;
}

export interface ModGuiConfig {
  version: 1;
  theme: GuiTheme;
  menu: GuiMenuItem[];
  hud: HudPanelCfg[];
  dialogs: GuiDialogCard[];
  branding: GuiBranding;
}

export interface GuiSaveImage {
  w: number;
  h: number;
  rgba: Uint8Array;
}

export interface GuiSavePayload {
  gui: ModGuiConfig;
  images?: {
    logo?: GuiSaveImage;
    bg?: GuiSaveImage;
    loading?: GuiSaveImage;
  };
}

export interface GuiSaveResult {
  ok: boolean;
  filesWritten: string[];
  notes: string[];
}

export interface GuiLoadResult {
  gui: ModGuiConfig | null;
  hasDonorSchemes: boolean;
  hasDonorHudLayout: boolean;
}

export const GUI_THEME_PRESETS: Record<Exclude<GuiThemePresetId, 'custom'>, Omit<GuiTheme, 'preset'>> = {
  hl2: {
    accent: '#ffcc33',
    fg: '#f2e8cf',
    bg: '#141410',
    panelBg: '#181610',
    buttonBg: '#2b2618',
    buttonHoverBg: '#5e4918',
    danger: '#e0483e',
    fontFamily: 'Tahoma',
    hudFontSize: 22,
    crosshairStyle: 'brackets',
    crosshairColor: '#ffd455'
  },
  combine: {
    accent: '#4cc9f0',
    fg: '#e4f3fc',
    bg: '#0c141d',
    panelBg: '#0f1b28',
    buttonBg: '#162c40',
    buttonHoverBg: '#214d72',
    danger: '#ff5c72',
    fontFamily: 'Segoe UI',
    hudFontSize: 20,
    crosshairStyle: 'brackets',
    crosshairColor: '#66ddff'
  },
  blackmesa: {
    accent: '#ff8a1f',
    fg: '#f7ece0',
    bg: '#17120e',
    panelBg: '#1e1612',
    buttonBg: '#362319',
    buttonHoverBg: '#693a1a',
    danger: '#ef4444',
    fontFamily: 'Verdana',
    hudFontSize: 22,
    crosshairStyle: 'cross',
    crosshairColor: '#ffaa44'
  },
  horror: {
    accent: '#c93838',
    fg: '#e0d6d4',
    bg: '#0b090a',
    panelBg: '#140f10',
    buttonBg: '#261719',
    buttonHoverBg: '#521b20',
    danger: '#ff2e2e',
    fontFamily: 'Consolas',
    hudFontSize: 18,
    crosshairStyle: 'dot',
    crosshairColor: '#e05a5a'
  },
  cyber: {
    accent: '#00f5d4',
    fg: '#e8fffc',
    bg: '#090e14',
    panelBg: '#0e1621',
    buttonBg: '#182436',
    buttonHoverBg: '#145a5c',
    danger: '#ff4d94',
    fontFamily: 'Consolas',
    hudFontSize: 20,
    crosshairStyle: 'cross',
    crosshairColor: '#00f5d4'
  },
  retro: {
    accent: '#5cff6c',
    fg: '#d8ffe0',
    bg: '#081209',
    panelBg: '#0d1c0f',
    buttonBg: '#163019',
    buttonHoverBg: '#245c2a',
    danger: '#ff6b4a',
    fontFamily: 'Consolas',
    hudFontSize: 20,
    crosshairStyle: 'brackets',
    crosshairColor: '#5cff6c'
  }
};

export const MENU_COMMAND_PRESETS: { label: string; command: string }[] = [
  { label: 'Resume Game', command: 'ResumeGame' },
  { label: 'New Game', command: 'OpenNewGameDialog' },
  { label: 'Save Game', command: 'OpenSaveGameDialog' },
  { label: 'Load Game', command: 'OpenLoadGameDialog' },
  { label: 'Bonus Maps / Challenges', command: 'OpenBonusMapsDialog' },
  { label: 'Options', command: 'OpenOptionsDialog' },
  { label: 'Create Server (MP)', command: 'OpenCreateMultiplayerGameDialog' },
  { label: 'Server Browser (MP)', command: 'OpenServerBrowser' },
  { label: 'Disconnect', command: 'Disconnect' },
  { label: 'Toggle Console', command: 'engine toggleconsole' },
  { label: 'Quit', command: 'Quit' }
];

export const DEFAULT_MENU_ITEMS: GuiMenuItem[] = [
  { id: 'resume', label: 'Resume Game', command: 'ResumeGame', onlyInGame: true },
  { id: 'newgame', label: 'New Game', command: 'OpenNewGameDialog' },
  { id: 'savegame', label: 'Save Game', command: 'OpenSaveGameDialog', onlyInGame: true },
  { id: 'loadgame', label: 'Load Game', command: 'OpenLoadGameDialog' },
  { id: 'options', label: 'Options', command: 'OpenOptionsDialog' },
  { id: 'console', label: 'Console', command: 'engine toggleconsole' },
  { id: 'disconnect', label: 'Disconnect', command: 'Disconnect', onlyInGame: true },
  { id: 'quit', label: 'Quit', command: 'Quit' }
];

export const DEFAULT_HUD_PANELS: HudPanelCfg[] = [
  { id: 'HudHealth', label: 'Health (HP)', xpos: '16', ypos: '432', wide: 102, tall: 36, visible: true },
  { id: 'HudSuit', label: 'Suit (HEV)', xpos: '140', ypos: '432', wide: 108, tall: 36, visible: true },
  { id: 'HudAmmo', label: 'Ammo / Speed', xpos: 'r150', ypos: '432', wide: 136, tall: 36, visible: true },
  { id: 'HudAmmoSecondary', label: 'Alt Ammo', xpos: 'r76', ypos: '432', wide: 60, tall: 36, visible: true },
  { id: 'HudSuitPower', label: 'Aux Power', xpos: '16', ypos: '396', wide: 102, tall: 26, visible: true },
  { id: 'HudCrosshair', label: 'Crosshair', xpos: 'c-12', ypos: 'c-12', wide: 24, tall: 24, visible: true },
  { id: 'HudHintDisplay', label: 'Hint Display', xpos: 'c-120', ypos: '340', wide: 240, tall: 32, visible: true },
  { id: 'HudCloseCaption', label: 'Subtitles', xpos: 'c-180', ypos: '360', wide: 360, tall: 56, visible: true },
  { id: 'HudSquadStatus', label: 'Squad', xpos: 'r120', ypos: '382', wide: 104, tall: 42, visible: true },
  { id: 'HudWeaponSelection', label: 'Weapons', xpos: 'c-160', ypos: '16', wide: 320, tall: 34, visible: true }
];

export const cleanTokenId = (s: string): string =>
  s.replace(/[^a-zA-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '') || 'item';

export const escGuiKv = (s: string): string =>
  s.replace(/[\\"\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();

const validHex = (v: unknown, fb: string): string =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toLowerCase() : fb;

export function defaultModGui(modTitle = 'My Source Mod'): ModGuiConfig {
  const base = GUI_THEME_PRESETS.hl2;
  return {
    version: 1,
    theme: { preset: 'hl2', ...base },
    menu: DEFAULT_MENU_ITEMS.map((m) => ({ ...m })),
    hud: DEFAULT_HUD_PANELS.map((p) => ({ ...p })),
    dialogs: [
      {
        id: 'intro_01',
        title: 'Opening Transmission',
        speaker: 'RADIO',
        text: 'Welcome to the sector. Proceed to the airlock and inspect the relay terminal.',
        accentColor: base.accent,
        position: 'bottom',
        holdTime: 6,
        typewriter: true,
        choices: [
          { label: 'Understood, moving out.', target: '' },
          { label: 'Repeat status.', target: '' }
        ]
      }
    ],
    branding: {
      showLogo: true,
      logoText: modTitle,
      loadingTitle: modTitle,
      loadingTip: 'Press E to interact. Press F for flashlight.',
      writeLoadingRes: false
    }
  };
}

export function normalizeModGui(raw: unknown, modTitle = 'My Source Mod'): ModGuiConfig {
  const def = defaultModGui(modTitle);
  if (!raw || typeof raw !== 'object') return def;
  const r = raw as Partial<ModGuiConfig>;
  const tr = (r.theme ?? {}) as Partial<GuiTheme>;
  const presetIds: GuiThemePresetId[] = ['hl2', 'combine', 'blackmesa', 'horror', 'cyber', 'retro', 'custom'];
  const fonts: GuiFontFamily[] = ['Tahoma', 'Verdana', 'Segoe UI', 'Consolas', 'Arial'];
  const chStyles: CrosshairStyle[] = ['brackets', 'dot', 'cross'];
  const theme: GuiTheme = {
    preset: presetIds.includes(tr.preset as GuiThemePresetId) ? (tr.preset as GuiThemePresetId) : def.theme.preset,
    accent: validHex(tr.accent, def.theme.accent),
    fg: validHex(tr.fg, def.theme.fg),
    bg: validHex(tr.bg, def.theme.bg),
    panelBg: validHex(tr.panelBg, def.theme.panelBg),
    buttonBg: validHex(tr.buttonBg, def.theme.buttonBg),
    buttonHoverBg: validHex(tr.buttonHoverBg, def.theme.buttonHoverBg),
    danger: validHex(tr.danger, def.theme.danger),
    fontFamily: fonts.includes(tr.fontFamily as GuiFontFamily) ? (tr.fontFamily as GuiFontFamily) : def.theme.fontFamily,
    hudFontSize: Math.max(12, Math.min(32, Math.round(Number(tr.hudFontSize) || def.theme.hudFontSize))),
    crosshairStyle: chStyles.includes(tr.crosshairStyle as CrosshairStyle) ? (tr.crosshairStyle as CrosshairStyle) : def.theme.crosshairStyle,
    crosshairColor: validHex(tr.crosshairColor, def.theme.crosshairColor)
  };
  const menu: GuiMenuItem[] = Array.isArray(r.menu)
    ? r.menu
        .filter((x): x is GuiMenuItem => !!x && typeof x === 'object' && typeof x.label === 'string' && typeof x.command === 'string')
        .slice(0, 24)
        .map((m, i) => ({
          id: cleanTokenId(m.id || `btn_${i + 1}`),
          label: m.label.slice(0, 64),
          command: m.command.slice(0, 128),
          ...(m.onlyInGame ? { onlyInGame: true } : {}),
          ...(m.notInGame ? { notInGame: true } : {}),
          ...(m.notSingle ? { notSingle: true } : {}),
          ...(m.notMulti ? { notMulti: true } : {})
        }))
    : def.menu;
  const hudMap = new Map<string, HudPanelCfg>();
  if (Array.isArray(r.hud)) {
    for (const p of r.hud) {
      if (!p || typeof p !== 'object' || typeof p.id !== 'string') continue;
      hudMap.set(p.id, {
        id: cleanTokenId(p.id),
        label: typeof p.label === 'string' ? p.label.slice(0, 48) : p.id,
        xpos: String(p.xpos ?? '0').trim() || '0',
        ypos: String(p.ypos ?? '0').trim() || '0',
        wide: Math.max(12, Math.min(640, Math.round(Number(p.wide) || 100))),
        tall: Math.max(12, Math.min(480, Math.round(Number(p.tall) || 32))),
        visible: p.visible !== false
      });
    }
  }
  const hud: HudPanelCfg[] = DEFAULT_HUD_PANELS.map((dp) => hudMap.get(dp.id) ?? { ...dp });
  const dialogs: GuiDialogCard[] = Array.isArray(r.dialogs)
    ? r.dialogs
        .filter((d): d is GuiDialogCard => !!d && typeof d === 'object' && typeof d.text === 'string')
        .slice(0, 64)
        .map((d, i) => ({
          id: cleanTokenId(d.id || `dlg_${i + 1}`).toLowerCase(),
          title: typeof d.title === 'string' ? d.title.slice(0, 80) : `Dialog ${i + 1}`,
          speaker: typeof d.speaker === 'string' ? d.speaker.slice(0, 48) : 'NPC',
          text: d.text.slice(0, 1000),
          ...(typeof d.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(d.accentColor) ? { accentColor: d.accentColor.toLowerCase() } : {}),
          ...(typeof d.portraitDataUrl === 'string' && d.portraitDataUrl.startsWith('data:image/') ? { portraitDataUrl: d.portraitDataUrl } : {}),
          position: d.position === 'top' || d.position === 'center' ? d.position : 'bottom',
          holdTime: Math.max(1, Math.min(60, Number(d.holdTime) || 6)),
          typewriter: d.typewriter !== false,
          choices: Array.isArray(d.choices)
            ? d.choices
                .filter((c): c is GuiDialogChoice => !!c && typeof c === 'object' && typeof c.label === 'string')
                .slice(0, 4)
                .map((c) => ({ label: c.label.slice(0, 96), target: typeof c.target === 'string' ? c.target.trim().slice(0, 64) : '' }))
            : []
        }))
    : def.dialogs;
  const br = (r.branding ?? {}) as Partial<GuiBranding>;
  const branding: GuiBranding = {
    showLogo: br.showLogo !== false,
    logoText: typeof br.logoText === 'string' ? br.logoText.slice(0, 64) : def.branding.logoText,
    ...(typeof br.logoDataUrl === 'string' && br.logoDataUrl.startsWith('data:image/') ? { logoDataUrl: br.logoDataUrl } : {}),
    ...(typeof br.bgDataUrl === 'string' && br.bgDataUrl.startsWith('data:image/') ? { bgDataUrl: br.bgDataUrl } : {}),
    ...(typeof br.loadingDataUrl === 'string' && br.loadingDataUrl.startsWith('data:image/') ? { loadingDataUrl: br.loadingDataUrl } : {}),
    loadingTitle: typeof br.loadingTitle === 'string' ? br.loadingTitle.slice(0, 80) : def.branding.loadingTitle,
    loadingTip: typeof br.loadingTip === 'string' ? br.loadingTip.slice(0, 160) : def.branding.loadingTip,
    writeLoadingRes: br.writeLoadingRes === true
  };
  return { version: 1, theme, menu, hud, dialogs, branding };
}

/** Converts a Source VGUI coordinate (`"16"`, `"r150"`, `"c-120"`) into pixels on a 640x480 axis. */
export function parseSourceCoord(val: string | number, axisSize: number): number {
  const s = String(val ?? '0').trim().toLowerCase();
  if (s.startsWith('r')) {
    const n = Number(s.slice(1));
    return Number.isFinite(n) ? axisSize - n : 0;
  }
  if (s.startsWith('c')) {
    const n = Number(s.slice(1) || '0');
    return Number.isFinite(n) ? axisSize / 2 + n : axisSize / 2;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

/** Formats a pixel coordinate back into Source VGUI notation (`l`, `r`, or `c` anchored). */
export function formatSourceCoord(px: number, axisSize: number, anchor?: 'l' | 'r' | 'c'): string {
  const rounded = Math.round(px);
  const mode = anchor ?? (rounded > axisSize * 0.65 ? 'r' : 'l');
  if (mode === 'r') return `r${Math.round(axisSize - rounded)}`;
  if (mode === 'c') {
    const off = Math.round(rounded - axisSize / 2);
    return off === 0 ? 'c' : `c${off > 0 ? off : off}`;
  }
  return String(Math.max(0, rounded));
}

export function hexToSourceRgba(hex: string, alpha = 255): string {
  const clean = hex.trim().replace(/^#/, '');
  const n = /^[0-9a-f]{6}$/i.test(clean) ? parseInt(clean, 16) : 0xffffff;
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `${r} ${g} ${b} ${Math.max(0, Math.min(255, Math.round(alpha)))}`;
}

/** Generates valid Source Engine `resource/GameMenu.res` + localization tokens. */
export function generateGameMenuRes(gui: ModGuiConfig, slug: string): { res: string; tokens: [string, string][] } {
  const prefix = cleanTokenId(slug);
  const tokens: [string, string][] = [];
  const rows: string[] = [];
  gui.menu.forEach((item, idx) => {
    const tokKey = `${prefix}_Menu_${cleanTokenId(item.id)}_${idx + 1}`;
    const safeLabel = escGuiKv(item.label || 'Button');
    const safeCmd = escGuiKv(item.command || 'Quit');
    tokens.push([tokKey, safeLabel]);
    const flags: string[] = [];
    if (item.onlyInGame) flags.push(`\t\t"OnlyInGame"\t"1"`);
    if (item.notInGame) flags.push(`\t\t"notInGame"\t"1"`);
    if (item.notSingle) flags.push(`\t\t"notsingle"\t"1"`);
    if (item.notMulti) flags.push(`\t\t"notmulti"\t"1"`);
    rows.push(
      `\t"${idx + 1}"\n\t{\n` +
        `\t\t"label"\t\t"#${tokKey}"\n` +
        `\t\t"command"\t"${safeCmd}"\n` +
        (flags.length ? `${flags.join('\n')}\n` : '') +
        `\t}`
    );
  });
  return {
    res: `"GameMenu"\n{\n${rows.join('\n')}\n}\n`,
    tokens
  };
}

/**
 * Patches an existing donor `scripts/hudlayout.res` in place (preserving all unedited HL2 panels
 * such as HudDamageIndicator, HudZoom, HudWeaponSelection internals), or generates a clean fallback.
 */
export function patchHudLayoutRes(donorRes: string | null, gui: ModGuiConfig): string {
  const byId = new Map(gui.hud.map((p) => [p.id.toLowerCase(), p]));
  if (donorRes && /Resource\/HudLayout\.res/i.test(donorRes)) {
    const lines = donorRes.split(/\r?\n/);
    const out: string[] = [];
    let depth = 0;
    let activePanel: HudPanelCfg | null = null;
    let pendingKey: string | null = null;
    const seen = new Set<string>();
    const setProp = (line: string, p: HudPanelCfg): string => {
      const m = /^(\s*")([^"]+)("\s+")([^"]*)(".*)$/.exec(line);
      if (!m) return line;
      const k = m[2].toLowerCase();
      if (k === 'xpos') return `${m[1]}${m[2]}${m[3]}${escGuiKv(p.xpos)}${m[5]}`;
      if (k === 'ypos') return `${m[1]}${m[2]}${m[3]}${escGuiKv(p.ypos)}${m[5]}`;
      if (k === 'wide') return `${m[1]}${m[2]}${m[3]}${Math.round(p.wide)}${m[5]}`;
      if (k === 'tall') return `${m[1]}${m[2]}${m[3]}${Math.round(p.tall)}${m[5]}`;
      if (k === 'visible') return `${m[1]}${m[2]}${m[3]}${p.visible ? '1' : '0'}${m[5]}`;
      if (k === 'enabled') return `${m[1]}${m[2]}${m[3]}${p.visible ? '1' : '0'}${m[5]}`;
      return line;
    };
    for (const line of lines) {
      const trimmed = line.trim();
      if (depth === 1 && !trimmed.startsWith('//')) {
        const km = /^"?([A-Za-z0-9_]+)"?(\s*\{)?/.exec(trimmed);
        if (km && km[1] && trimmed !== '{' && trimmed !== '}') pendingKey = km[1].toLowerCase();
      }
      if (trimmed.includes('{')) {
        const opens = (trimmed.match(/\{/g) ?? []).length;
        if (depth === 1 && pendingKey) {
          activePanel = byId.get(pendingKey) ?? null;
          if (activePanel) seen.add(activePanel.id.toLowerCase());
          pendingKey = null;
        }
        depth += opens;
        out.push(line);
        continue;
      }
      if (trimmed.includes('}')) {
        const closes = (trimmed.match(/\}/g) ?? []).length;
        depth = Math.max(0, depth - closes);
        if (depth < 2) activePanel = null;
        out.push(line);
        continue;
      }
      out.push(depth === 2 && activePanel ? setProp(line, activePanel) : line);
    }
    if (seen.size > 0) return out.join('\n');
  }
  const blocks = gui.hud.map(
    (p) =>
      `\t${p.id}\n\t{\n` +
      `\t\t"fieldName"\t"${p.id}"\n` +
      `\t\t"visible"\t"${p.visible ? '1' : '0'}"\n` +
      `\t\t"enabled"\t"${p.visible ? '1' : '0'}"\n` +
      `\t\t"xpos"\t\t"${escGuiKv(p.xpos)}"\n` +
      `\t\t"ypos"\t\t"${escGuiKv(p.ypos)}"\n` +
      `\t\t"wide"\t\t"${Math.round(p.wide)}"\n` +
      `\t\t"tall"\t\t"${Math.round(p.tall)}"\n\t}`
  );
  return `"Resource/HudLayout.res"\n{\n${blocks.join('\n')}\n}\n`;
}

/**
 * Safely patches color tokens inside a real donor `ClientScheme.res` or `SourceScheme.res`.
 * Preserves every font, border, and panel definition so vanilla HL2 renders cleanly.
 */
export function patchSchemeColors(baseRes: string | null, theme: GuiTheme): string {
  const accent = hexToSourceRgba(theme.accent, 255);
  const accentDim = hexToSourceRgba(theme.accent, 190);
  const fg = hexToSourceRgba(theme.fg, 255);
  const bg = hexToSourceRgba(theme.bg, 220);
  const panelBg = hexToSourceRgba(theme.panelBg, 210);
  const btnBg = hexToSourceRgba(theme.buttonBg, 235);
  const btnHover = hexToSourceRgba(theme.buttonHoverBg, 255);
  const danger = hexToSourceRgba(theme.danger, 255);
  const map: Record<string, string> = {
    fgcolor: accent,
    brightfg: fg,
    damagedfg: danger,
    selectionnumberfg: accent,
    selectiontextfg: accent,
    selectionemptyboxbg: panelBg,
    selectionboxbg: panelBg,
    selectionselectedboxbg: btnHover,
    auxiliarytext: accentDim,
    orange: accent,
    orangedim: accentDim,
    bgcolor: bg,
    'frame.bgcolor': panelBg,
    'frametitlebar.bgcolor': btnBg,
    'frametitlebar.textcolor': fg,
    'button.textcolor': fg,
    'button.bgcolor': btnBg,
    'button.armedtextcolor': accent,
    'button.armedbgcolor': btnHover,
    'button.depressedtextcolor': accent,
    'button.depressedbgcolor': btnHover,
    'label.textcolor': fg,
    'label.brightcolor': accent,
    'textentry.bgcolor': bg,
    'textentry.textcolor': fg,
    'listpanel.bgcolor': bg,
    'listpanel.textcolor': fg,
    'listpanel.selectedbgcolor': btnHover,
    'listpanel.selectedtextcolor': accent,
    'menuitem.armedbgcolor': btnHover,
    'menuitem.armedtextcolor': accent,
    'progressbar.fgcolor': accent,
    'progressbar.bgcolor': bg
  };
  if (!baseRes) {
    const entries = Object.entries(map).map(([k, v]) => `\t\t"${k}"\t"${v}"`);
    return `// SrcCoop GUI color override snippet (donor scheme .res was not found in base VPKs)\n"Scheme"\n{\n\t"Colors"\n\t{\n${entries.join('\n')}\n\t}\n}\n`;
  }
  const lines = baseRes.split(/\r?\n/);
  const out: string[] = [];
  let inColorsOrBase = false;
  let depth = 0;
  let blockDepth = -1;
  let prevHeader = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('//')) {
      const hm = /^"?([A-Za-z0-9_]+)"?/.exec(trimmed);
      if (hm && !trimmed.startsWith('{') && !trimmed.startsWith('}')) prevHeader = hm[1].toLowerCase();
    }
    if (trimmed.includes('{')) {
      depth += (trimmed.match(/\{/g) ?? []).length;
      if (!inColorsOrBase && (prevHeader === 'colors' || prevHeader === 'basesettings')) {
        inColorsOrBase = true;
        blockDepth = depth;
      }
      out.push(line);
      continue;
    }
    if (trimmed.includes('}')) {
      depth = Math.max(0, depth - (trimmed.match(/\}/g) ?? []).length);
      if (inColorsOrBase && depth < blockDepth) {
        inColorsOrBase = false;
        blockDepth = -1;
      }
      out.push(line);
      continue;
    }
    if (inColorsOrBase && !trimmed.startsWith('//')) {
      const m = /^(\s*")([^"]+)("\s+")([^"]*)(".*)$/.exec(line);
      if (m && map[m[2].toLowerCase()]) {
        out.push(`${m[1]}${m[2]}${m[3]}${map[m[2].toLowerCase()]}${m[5]}`);
        continue;
      }
    }
    out.push(line);
  }
  return out.join('\n');
}

/** Generates `scripts/titles.txt` entries + localization tokens for dialog cards. */
export function generateDialogTitlesEntries(
  gui: ModGuiConfig,
  slug: string
): { titlesBlock: string; tokens: [string, string][] } {
  const prefix = cleanTokenId(slug);
  const tokens: [string, string][] = [];
  const blocks: string[] = [];
  for (const d of gui.dialogs) {
    const id = cleanTokenId(d.id).toUpperCase();
    const key = `${prefix}_DLG_${id}`;
    const full = d.speaker ? `${escGuiKv(d.speaker)}: ${escGuiKv(d.text)}` : escGuiKv(d.text);
    tokens.push([key, full]);
    const yPos = d.position === 'top' ? '0.12' : d.position === 'center' ? '0.44' : '0.76';
    const colRgb = hexToSourceRgba(d.accentColor ?? gui.theme.accent).split(' ').slice(0, 3).join(' ');
    const fgRgb = hexToSourceRgba(gui.theme.fg).split(' ').slice(0, 3).join(' ');
    blocks.push(
      `$position -1 ${yPos}\n` +
        `$effect ${d.typewriter ? 2 : 0}\n` +
        `$color ${colRgb}\n` +
        `$color2 ${fgRgb}\n` +
        `$fadein ${d.typewriter ? '0.03' : '0.2'}\n` +
        `$fadeout 0.4\n` +
        `$holdtime ${Math.max(1, d.holdTime).toFixed(1)}\n` +
        `$fxtime 0.2\n` +
        `DLG_${id}\n{\n\t#${key}\n}\n`
    );
  }
  return { titlesBlock: blocks.join('\n'), tokens };
}

/** Generates an `UnlitGeneric` VGUI VMT referencing a VTF under `materials/`. */
export function generateGuiVmt(vtfPathUnderMaterialsNoExt: string): string {
  const clean = vtfPathUnderMaterialsNoExt.replace(/\\/g, '/').replace(/^materials\//i, '').replace(/\.vtf$/i, '');
  return (
    `"UnlitGeneric"\n{\n` +
    `\t"$basetexture" "${clean}"\n` +
    `\t"$translucent" "1"\n` +
    `\t"$vertexcolor" "1"\n` +
    `\t"$vertexalpha" "1"\n` +
    `\t"$nolod" "1"\n` +
    `\t"$ignorez" "1"\n}\n`
  );
}

/** Generates a themed `resource/ui/LoadingDialog.res` using custom loading art and colors. */
export function generateLoadingDialogRes(gui: ModGuiConfig): string {
  const title = escGuiKv(gui.branding.loadingTitle || gui.branding.logoText || 'Loading...');
  const tip = escGuiKv(gui.branding.loadingTip || '');
  return (
    `"Resource/LoadingDialog.res"\n{\n` +
    `\t"LoadingDialog"\n\t{\n` +
    `\t\t"ControlName"\t"Frame"\n` +
    `\t\t"fieldName"\t"LoadingDialog"\n` +
    `\t\t"xpos"\t\t"c-190"\n` +
    `\t\t"ypos"\t\t"c-84"\n` +
    `\t\t"wide"\t\t"380"\n` +
    `\t\t"tall"\t\t"168"\n` +
    `\t\t"settitlebarvisible"\t"1"\n` +
    `\t\t"title"\t\t"${title}"\n` +
    `\t}\n` +
    `\t"InfoLabel"\n\t{\n` +
    `\t\t"ControlName"\t"Label"\n` +
    `\t\t"fieldName"\t"InfoLabel"\n` +
    `\t\t"xpos"\t\t"20"\n` +
    `\t\t"ypos"\t\t"44"\n` +
    `\t\t"wide"\t\t"340"\n` +
    `\t\t"tall"\t\t"24"\n` +
    `\t\t"labelText"\t"${tip || '#GameUI_ParseBaseline'}"\n` +
    `\t}\n` +
    `\t"Progress"\n\t{\n` +
    `\t\t"ControlName"\t"ProgressBar"\n` +
    `\t\t"fieldName"\t"Progress"\n` +
    `\t\t"xpos"\t\t"20"\n` +
    `\t\t"ypos"\t\t"78"\n` +
    `\t\t"wide"\t\t"340"\n` +
    `\t\t"tall"\t\t"20"\n` +
    `\t}\n` +
    `\t"CancelButton"\n\t{\n` +
    `\t\t"ControlName"\t"Button"\n` +
    `\t\t"fieldName"\t"CancelButton"\n` +
    `\t\t"xpos"\t\t"260"\n` +
    `\t\t"ypos"\t\t"120"\n` +
    `\t\t"wide"\t\t"100"\n` +
    `\t\t"tall"\t\t"26"\n` +
    `\t\t"labelText"\t"#GameUI_Cancel"\n` +
    `\t\t"command"\t"Cancel"\n` +
    `\t}\n}\n`
  );
}

/** Creates ready-to-insert entities for vanilla HL2: single `game_text`, or branching `game_text` + `game_ui` + `logic_relay` when choices exist! */
export function buildDialogEntities(card: GuiDialogCard, origin: V3, theme: GuiTheme): Entity[] {
  const id = cleanTokenId(card.id).toLowerCase();
  const yPos = card.position === 'top' ? '0.12' : card.position === 'center' ? '0.44' : '0.76';
  const c1 = hexToSourceRgba(card.accentColor ?? theme.accent).split(' ').slice(0, 3).join(' ');
  const c2 = hexToSourceRgba(theme.fg).split(' ').slice(0, 3).join(' ');
  const choiceKeys = ['W', 'D', 'S', 'A'];
  const choiceOutputs = ['PressedForward', 'PressedMoveRight', 'PressedBack', 'PressedMoveLeft'];
  const activeChoices = card.choices.slice(0, 4).filter((c) => c.label.trim());
  const suffix = activeChoices.length
    ? '\n' + activeChoices.map((c, i) => `[${choiceKeys[i]}] ${c.label}`).join('   ')
    : '';
  const baseText = card.speaker ? `${card.speaker}: ${card.text}` : card.text;
  const stamp = Date.now().toString(36);
  const textEnt: Entity = {
    id: `dlg_${id}_${stamp}`,
    classname: 'game_text',
    pos: [origin[0], origin[1] + 24, origin[2]],
    size: [16, 16, 16],
    props: {
      targetname: `dlg_${id}`,
      message: baseText + suffix,
      x: '-1',
      y: yPos,
      effect: card.typewriter ? '2' : '0',
      color: c1,
      color2: c2,
      fadein: card.typewriter ? '0.03' : '0.2',
      fadeout: '0.4',
      holdtime: String(Math.max(activeChoices.length ? 20 : 1, card.holdTime)),
      fxtime: '0.2',
      channel: '1',
      spawnflags: '1'
    },
    outputs: ''
  };
  if (!activeChoices.length) return [textEnt];

  const uiName = `dlg_${id}_ui`;
  const uiLines = activeChoices.flatMap((c, i) => {
    const out = choiceOutputs[i];
    const tgt = c.target.trim();
    const lines = [`${out},${uiName},Deactivate,,0,-1`];
    if (tgt) lines.push(`${out},${tgt},Trigger,,0.1,-1`);
    return lines;
  });
  const uiEnt: Entity = {
    id: `dlg_ui_${id}_${stamp}`,
    classname: 'game_ui',
    pos: [origin[0] + 24, origin[1] + 24, origin[2]],
    size: [16, 16, 16],
    props: {
      targetname: uiName,
      FieldOfView: '-1',
      spawnflags: '32'
    },
    outputs: uiLines.join('\n')
  };
  const relayEnt: Entity = {
    id: `dlg_r_${id}_${stamp}`,
    classname: 'logic_relay',
    pos: [origin[0] - 24, origin[1] + 24, origin[2]],
    size: [16, 16, 16],
    props: { targetname: `dlg_${id}_start`, StartDisabled: '0' },
    outputs: [`OnTrigger,dlg_${id},Display,,0,-1`, `OnTrigger,${uiName},Activate,,0.05,-1`].join('\n')
  };
  return [textEnt, uiEnt, relayEnt];
}
