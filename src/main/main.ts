import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron';
import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { homedir, networkInterfaces } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import * as nodePath from 'node:path';
import { AssetStore, readDonorResource } from './assets';
import { LocalMcpServer } from './mcp';
import { NetconBridge } from './netcon';
import { inspectBsp, parsePrtFile, patchBspEntities, readBspEntities } from '../shared/bsp';
import {
  generateQcFile,
  generateSmdReference,
  parseGlbMesh,
  parseObjMesh
} from '../shared/modelConvert';
import {
  CaptionEntry,
  generateCloseCaptionsTxt,
  generateColorCorrectionLut,
  generateSkillCfg,
  generateSoundscapesManifest,
  generateSoundscapesTxt,
  generateWeaponScript,
  injectWavLoopCue,
  SkillBalanceCfg,
  SoundscapeDef,
  WeaponScriptCfg
} from '../shared/modstudio';
import { exportVmf } from '../shared/vmfExporter';
import { collectSceneAssetRefs } from '../shared/optimize';
import {
  generateDialogTitlesEntries,
  generateGameMenuRes,
  generateGuiVmt,
  generateLoadingDialogRes,
  GuiLoadResult,
  GuiSavePayload,
  GuiSaveResult,
  ModGuiConfig,
  normalizeModGui,
  patchHudLayoutRes,
  patchSchemeColors
} from '../shared/gui';
import { WebSocket, WebSocketServer } from 'ws';
import * as Y from 'yjs';
import {
  Env,
  findGames,
  gameSlug,
  makeCustomVmt,
  makeGameInfo,
  parseSteamAppId,
  resolveGameFolder,
  safeGameName
} from '../shared/gamePaths';
import { parseVmt } from '../shared/kv';
import { parsePointfile } from '../shared/pointfile';
import { buildStarterScene, templateStarterKind } from '../shared/prefabs';
import { normalizeScene } from '../shared/scene';
import { encodeVtfAdvanced, encodeVtfRgba, generateNormalMapRgba } from '../shared/vtf';
import type {
  CampaignMapNode,
  ChangelevelIssue,
  ColorCorrectionCfg,
  CompileRequest,
  CompileResult,
  CompilerSettings,
  CreateGameRequest,
  CreateGameResult,
  CustomMatInfo,
  CustomMatRequest,
  FileFilter,
  FileResult,
  GameTemplate,
  HostInfo,
  ImportModelRequest,
  ImportSoundRequest,
  ImportTextureRequest,
  Preset,
  ProjectChapterEntry,
  ProjectInfo,
  ProjectMapEntry,
  ResolveResult,
  SteamGame,
  V3,
  WorkshopPackageResult
} from '../shared/types';

// ---------- window ----------

function createWindow(): void {
  // .ico нужен только Windows; на Linux/macOS окну подходит .png
  const iconFiles = process.platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png'];
  const iconCandidates = iconFiles.flatMap((f) => [
    join(__dirname, '../../assets', f),
    join(app.getAppPath(), 'assets', f)
  ]);
  const icon = iconCandidates.find((p) => existsSync(p));
  const win = new BrowserWindow({
    width: 1560,
    height: 940,
    backgroundColor: '#1a1a1a',
    title: 'SrcCoop Blockout',
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (devUrl) {
      try {
        if (new URL(targetUrl).origin === new URL(devUrl).origin) return;
      } catch {
        /* block malformed url */
      }
    }
    event.preventDefault();
  });
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Close without saving', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Unsaved changes',
      message: 'You have unsaved changes. Close SrcCoop Blockout anyway?'
    });
    if (choice === 0) event.preventDefault();
  });
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
  win.webContents.on('did-finish-load', () => {
    if (!win.isDestroyed()) {
      win.focus();
      win.webContents.focus();
    }
  });
}

// ---------- settings ----------

const DEFAULTS: CompilerSettings = {
  binDir: '',
  gameDir: '',
  gameExe: '',
  launchArgs: '-novid -console -windowed -noborder',
  preset: 'fast',
  threads: 0,
  vbspArgs: '',
  vvisArgs: '',
  vradArgs: ''
};
const settingsPath = (): string => join(app.getPath('userData'), 'settings.json');

function loadSettings(): CompilerSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(readFileSync(settingsPath(), 'utf8')) };
  } catch {
    return { ...DEFAULTS };
  }
}

// ---------- game detection & standalone mod binaries ----------

const realEnv = (): Env => ({
  ext: process.platform === 'win32' ? '.exe' : '',
  path: nodePath,
  fs: {
    exists: (p) => existsSync(p),
    listDirs: (p) => {
      try {
        return readdirSync(p, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name);
      } catch {
        return [];
      }
    }
  }
});

function steamLibraries(): string[] {
  const roots = new Set<string>();
  const pf = [
    process.env['ProgramFiles(x86)'],
    process.env['ProgramFiles'],
    'C:\\Program Files (x86)',
    'C:\\Program Files',
    'C:\\Games',
    'D:\\Games'
  ];
  for (const p of pf) if (p) roots.add(join(p, 'Steam'));
  for (const d of ['C:', 'D:', 'E:', 'F:']) {
    roots.add(`${d}\\Steam`);
    roots.add(`${d}\\SteamLibrary`);
  }
  if (process.platform === 'win32') {
    try {
      const reg = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 1500
      });
      const m = reg.match(/SteamPath\s+REG_SZ\s+(.+)/i);
      if (m?.[1]) roots.add(m[1].trim().replace(/\//g, '\\'));
    } catch {
      /* registry unavailable */
    }
  } else {
    const home = homedir();
    roots.add(join(home, '.steam', 'steam'));
    roots.add(join(home, '.local', 'share', 'Steam'));
    roots.add(join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'));
    roots.add(join(home, 'snap', 'steam', 'common', '.local', 'share', 'Steam'));
  }
  for (const root of [...roots]) {
    try {
      const vdf = readFileSync(join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8');
      for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) roots.add(m[1].replace(/\\\\/g, '\\'));
    } catch {
      /* no steam here */
    }
  }
  return [...roots];
}

const detectSteam = (): SteamGame[] => findGames(steamLibraries(), realEnv());

async function pickGameFolder(win: BrowserWindow | null): Promise<ResolveResult | null> {
  const opts: Electron.OpenDialogOptions = {
    title: 'Pick your game or mod folder (or the Steam game folder)',
    properties: ['openDirectory']
  };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (win && !win.isDestroyed()) {
    win.focus();
    win.webContents.focus();
  }
  if (r.canceled || r.filePaths.length === 0) return null;
  return resolveGameFolder(r.filePaths[0], realEnv(), detectSteam());
}

const mapSlug = (n: string): string => n.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '') || 'srcoop_map';

function writeUtf16LeBom(filePath: string, text: string): void {
  const bom = Buffer.from([0xff, 0xfe]);
  writeFileSync(filePath, Buffer.concat([bom, Buffer.from(text, 'utf16le')]));
}

function readModMeta(gameDir: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(join(gameDir, 'srcoop.project.json'), 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function readModChapters(gameDir: string): ProjectChapterEntry[] {
  const meta = readModMeta(gameDir);
  const titleMap =
    meta.chapterTitles && typeof meta.chapterTitles === 'object'
      ? (meta.chapterTitles as Record<string, string>)
      : {};
  const cfgDir = join(gameDir, 'cfg');
  const out: ProjectChapterEntry[] = [];
  try {
    for (const f of readdirSync(cfgDir)) {
      const m = /^chapter(\d+)\.cfg$/i.exec(f);
      if (!m) continue;
      const num = Number(m[1]);
      if (!Number.isInteger(num) || num < 1 || num > 32) continue;
      const txt = readFileSync(join(cfgDir, f), 'utf8');
      const mm = txt.match(/^\s*map\s+([a-z0-9_\-]+)/im);
      if (!mm?.[1]) continue;
      const title = typeof titleMap[String(num)] === 'string' ? titleMap[String(num)] : undefined;
      out.push({ num, map: mm[1].toLowerCase(), ...(title ? { title } : {}) });
    }
  } catch {
    /* no cfg dir yet */
  }
  return out.sort((a, b) => a.num - b.num);
}

function escKv(s: string): string {
  return s.replace(/[\\"\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
}

function writeModChapterFiles(
  gameDir: string,
  modTitle: string,
  slug: string,
  chapters: ProjectChapterEntry[],
  menuBgMap?: string
): void {
  const cfgDir = join(gameDir, 'cfg');
  const scriptsDir = join(gameDir, 'scripts');
  const resDir = join(gameDir, 'resource');
  mkdirSync(cfgDir, { recursive: true });
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(resDir, { recursive: true });

  const sorted = [...chapters].sort((a, b) => a.num - b.num);
  for (const ch of sorted) {
    writeFileSync(join(cfgDir, `chapter${ch.num}.cfg`), `map ${ch.map}\n`, 'utf8');
  }

  const bgFallback = menuBgMap || sorted[0]?.map || '';
  const bgPath = join(scriptsDir, 'chapterbackgrounds.txt');
  if (bgFallback) {
    const bgRows = sorted.length
      ? sorted.map((c) => `\t${c.num}\t"${c.num === 1 && menuBgMap ? menuBgMap : c.map}"`).join('\n')
      : `\t1\t"${bgFallback}"`;
    const menuRows = `\t1\t"${bgFallback}"`;
    writeFileSync(
      bgPath,
      `"chapters"\n{\n${bgRows}\n}\n"BackgroundMaps"\n{\n${menuRows}\n}\n`,
      'utf8'
    );
  } else if (existsSync(bgPath)) {
    try {
      rmSync(bgPath);
    } catch {
      /* ignore */
    }
  }

  const cleanSlug = mapSlug(slug);
  let guiTokens: [string, string][] = [];
  let guiTitles = '';
  try {
    const guiRaw = join(gameDir, 'srcoop.gui.json');
    if (existsSync(guiRaw)) {
      const gui = normalizeModGui(JSON.parse(readFileSync(guiRaw, 'utf8')), modTitle);
      guiTokens.push(...generateGameMenuRes(gui, cleanSlug).tokens);
      const dt = generateDialogTitlesEntries(gui, cleanSlug);
      guiTitles = dt.titlesBlock;
      guiTokens.push(...dt.tokens);
    }
  } catch {
    /* ignore malformed gui json */
  }
  const titleLines = sorted
    .map(
      (c) =>
        `CHAPTER${c.num}_TITLE\n{\n\t#${cleanSlug}_Chapter${c.num}_Title\n}\n`
    )
    .join('\n');
  const titlesPath = join(scriptsDir, 'titles.txt');
  if (titleLines || guiTitles) {
    const header = `$position -1 0.42\n$effect 2\n$color 255 220 140\n$color2 255 255 255\n$fadein 0.04\n$fadeout 0.8\n$holdtime 3.5\n$fxtime 0.25\n\n`;
    writeFileSync(titlesPath, (titleLines ? header + titleLines : '') + (guiTitles ? `\n${guiTitles}` : ''), 'utf8');
  } else if (existsSync(titlesPath)) {
    try {
      rmSync(titlesPath);
    } catch {
      /* ignore */
    }
  }

  const buildTokens = (langLabel: string, fallbackPrefix: string): string => {
    const toks: string[] = [`\t\t"${cleanSlug}_GameTitle"\t"${escKv(modTitle)}"`];
    for (const c of sorted) {
      const label = escKv(c.title || `${fallbackPrefix} ${c.num}: ${c.map}`);
      toks.push(`\t\t"${cleanSlug}_Chapter${c.num}_Title"\t"${label}"`);
      toks.push(`\t\t"HL2_Chapter${c.num}_Title"\t"${label}"`);
    }
    for (const [k, v] of guiTokens) toks.push(`\t\t"${k}"\t"${escKv(v)}"`);
    return `"lang"\n{\n\t"Language" "${langLabel}"\n\t"Tokens"\n\t{\n${toks.join('\n')}\n\t}\n}\n`;
  };
  writeUtf16LeBom(join(resDir, `${cleanSlug}_english.txt`), buildTokens('English', 'Chapter'));
  writeUtf16LeBom(join(resDir, `${cleanSlug}_russian.txt`), buildTokens('Russian', 'Глава'));

  const metaPath = join(gameDir, 'srcoop.project.json');
  if (existsSync(metaPath)) {
    const meta = readModMeta(gameDir);
    const chapterTitles: Record<string, string> = {};
    for (const c of sorted) if (c.title) chapterTitles[String(c.num)] = c.title;
    const ch1 = sorted.find((c) => c.num === 1);
    writeFileSync(
      metaPath,
      JSON.stringify(
        {
          ...meta,
          ...(ch1 ? { startMap: ch1.map } : {}),
          ...(bgFallback ? { menuBgMap: bgFallback } : {}),
          chapterTitles
        },
        null,
        2
      ),
      'utf8'
    );
  }
}

function writeChapterConfigs(gameDir: string, startMap: string, menuBgMap?: string, chapterTitle?: string): void {
  const slug = basename(gameDir);
  let title = slug;
  try {
    const gi = readFileSync(join(gameDir, 'gameinfo.txt'), 'utf8');
    const m = gi.match(/^\s*game\s+"([^"]+)"/im);
    if (m?.[1]) title = m[1];
  } catch {
    /* ignore */
  }
  const existing = readModChapters(gameDir).filter((c) => c.num !== 1);
  const ch1: ProjectChapterEntry = {
    num: 1,
    map: startMap,
    ...(chapterTitle ? { title: escKv(chapterTitle) } : {})
  };
  writeModChapterFiles(gameDir, title, slug, [ch1, ...existing], menuBgMap);
}

function setProjectChapter(name: string, chapterNum: number, chapterTitle?: string, alsoMenuBg = false): ProjectInfo | null {
  const s = loadSettings();
  if (!s.gameDir || !existsSync(join(s.gameDir, 'gameinfo.txt'))) return null;
  const gameDir = s.gameDir;
  const slug = basename(gameDir);
  const num = Math.floor(Number(chapterNum));
  if (!Number.isInteger(num) || num < 0 || num > 15) return getProjectInfo();

  const mapName = mapSlug(name);
  let title = slug;
  try {
    const gi = readFileSync(join(gameDir, 'gameinfo.txt'), 'utf8');
    const m = gi.match(/^\s*game\s+"([^"]+)"/im);
    if (m?.[1]) title = m[1];
  } catch {
    /* ignore */
  }

  let chapters = readModChapters(gameDir);
  if (num === 0) {
    chapters = chapters.filter((c) => c.map !== mapName);
    try {
      for (const f of readdirSync(join(gameDir, 'cfg'))) {
        const m = /^chapter(\d+)\.cfg$/i.exec(f);
        if (!m) continue;
        const n = Number(m[1]);
        if (!chapters.some((c) => c.num === n)) {
          try {
            rmSync(join(gameDir, 'cfg', f));
          } catch {
            /* ignore */
          }
        }
      }
    } catch {
      /* no cfg dir */
    }
  } else {
    chapters = chapters.filter((c) => c.num !== num);
    chapters.push({ num, map: mapName, ...(chapterTitle?.trim() ? { title: escKv(chapterTitle) } : {}) });
  }
  writeModChapterFiles(gameDir, title, slug, chapters, alsoMenuBg ? mapName : undefined);
  return getProjectInfo();
}

const WORKSHOP_SKIP_DIRS = new Set(['maps_src', 'bin', 'save', 'screenshots', 'cache', 'downloads']);
const WORKSHOP_SKIP_FILES = new Set(['srcoop.project.json', 'srcoop.gui.json', 'config.cfg', 'sound.cache', 'console.log', 'voice_ban.dt']);

function copyModForRelease(srcDir: string, dstDir: string): number {
  let count = 0;
  mkdirSync(dstDir, { recursive: true });
  for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
    const low = ent.name.toLowerCase();
    if (ent.isDirectory()) {
      if (WORKSHOP_SKIP_DIRS.has(low)) continue;
      count += copyModForRelease(join(srcDir, ent.name), join(dstDir, ent.name));
      continue;
    }
    if (!ent.isFile()) continue;
    if (WORKSHOP_SKIP_FILES.has(low) || /\.(vmf|vmx|log|lin|pts|bak|dem|cache|srcoop\.json)$/i.test(low)) continue;
    copyFileSync(join(srcDir, ent.name), join(dstDir, ent.name));
    count++;
  }
  return count;
}

async function prepareWorkshopPackage(win: BrowserWindow | null): Promise<WorkshopPackageResult> {
  const s = loadSettings();
  if (!s.gameDir || !existsSync(join(s.gameDir, 'gameinfo.txt'))) {
    return { ok: false, notes: ['No active mod with gameinfo.txt is selected.'] };
  }
  const gameDir = s.gameDir;
  const slug = basename(gameDir);
  const gi = readFileSync(join(gameDir, 'gameinfo.txt'), 'utf8');
  const title = gi.match(/^\s*game\s+"([^"]+)"/im)?.[1] ?? slug;
  const appId = parseSteamAppId(gi) ?? 220;

  const opts: Electron.OpenDialogOptions = {
    title: 'Pick output folder for Workshop / release package (not inside sourcemods)',
    defaultPath: dirname(dirname(gameDir)),
    properties: ['openDirectory', 'createDirectory']
  };
  const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (win && !win.isDestroyed()) {
    win.focus();
    win.webContents.focus();
  }
  if (picked.canceled || !picked.filePaths.length) return { ok: false, notes: ['Cancelled.'] };

  const chosen = picked.filePaths[0];
  if (/sourcemods([\\/]|$)/i.test(chosen)) {
    return { ok: false, notes: ['Pick a folder outside steamapps/sourcemods so Steam does not detect a duplicate mod.'] };
  }
  const outDir = join(chosen, `${slug}_workshop`);
  setLastWorkshopDir(outDir);
  const contentDir = join(outDir, 'content');
  if (existsSync(contentDir)) rmSync(contentDir, { recursive: true, force: true });
  const filesCopied = copyModForRelease(gameDir, contentDir);

  const vdf =
    `"workshopitem"\n{\n` +
    `\t"appid"\t\t"${appId}"\n` +
    `\t"publishedfileid"\t"0"\n` +
    `\t"contentfolder"\t"${contentDir.replace(/\\/g, '\\\\')}"\n` +
    `\t"previewfile"\t"${join(outDir, 'preview.png').replace(/\\/g, '\\\\')}"\n` +
    `\t"visibility"\t"2"\n` +
    `\t"title"\t\t"${escKv(title)}"\n` +
    `\t"description"\t"Built with SrcCoop Blockout"\n` +
    `\t"changenote"\t"Initial release"\n}\n`;
  writeFileSync(join(outDir, 'workshopitem.vdf'), vdf, 'utf8');

  const readme =
    `=== ${title} — Workshop / Release Package ===\n\n` +
    `Clean mod files (without maps_src / bin DLLs / saves / caches / VMF / logs): ${contentDir}\n` +
    `Files copied: ${filesCopied}\n\n` +
    `Note: Base-game bin/ DLLs and local user files (save/, screenshots/, config.cfg) are excluded so the mod uses the player's installed game binaries cleanly.\n\n` +
    `Before publishing:\n` +
    `1. Add a 512x512+ preview image at: ${join(outDir, 'preview.png')}\n` +
    `2. Check maps/*.bsp and resource/${slug}_*.txt are up to date.\n\n` +
    `Option A — Half-Life 2 (20th Anniversary) in-game Workshop Manager:\n` +
    `  1) Launch HL2, open console (~) and run: sv_cheats 1; developer 1; workshop_open_manager\n` +
    `  2) Click New Item -> choose Campaign (for maps/chapters) or Content, fill title/preview, point to content/.\n\n` +
    `Option B — SteamCMD (uses your own Steam account & Steam Guard, no password stored in editor):\n` +
    `  steamcmd +login YOUR_STEAM_LOGIN +workshop_build_item "${join(outDir, 'workshopitem.vdf')}" +quit\n\n` +
    `Note: visibility is set to "2" (hidden draft) in workshopitem.vdf so you can verify before making it public.\n`;
  writeFileSync(join(outDir, 'README_WORKSHOP.txt'), readme, 'utf8');

  return {
    ok: true,
    outDir,
    filesCopied,
    notes: [
      `Prepared clean package (${filesCopied} files) in: ${outDir}`,
      `Generated workshopitem.vdf (hidden draft, AppId ${appId}) and README_WORKSHOP.txt.`
    ]
  };
}

let lastWorkshopDir = '';
const lastWorkshopFile = (): string => join(app.getPath('userData'), 'last-workshop.txt');
function getLastWorkshopDir(): string {
  if (lastWorkshopDir) return lastWorkshopDir;
  try {
    const saved = readFileSync(lastWorkshopFile(), 'utf8').trim();
    if (saved) lastWorkshopDir = saved;
  } catch {
    /* not saved yet */
  }
  return lastWorkshopDir;
}
function setLastWorkshopDir(dir: string): void {
  lastWorkshopDir = dir;
  try {
    writeFileSync(lastWorkshopFile(), dir, 'utf8');
  } catch {
    /* ignore */
  }
}

function resolveModFileCaseInsensitive(rootDir: string, relPosix: string): string | null {
  const exact = join(rootDir, relPosix);
  if (existsSync(exact)) return exact;
  if (process.platform === 'win32') return null;
  let cur = rootDir;
  for (const seg of relPosix.split('/').filter(Boolean)) {
    try {
      const target = seg.toLowerCase();
      const hit = readdirSync(cur).find((entry) => entry.toLowerCase() === target);
      if (!hit) return null;
      cur = join(cur, hit);
    } catch {
      return null;
    }
  }
  return existsSync(cur) ? cur : null;
}

function collectModFilesForBspzip(
  gameDir: string,
  refs: { materials: string[]; models: string[]; sounds: string[]; skyname?: string }
): [string, string][] {
  const found = new Map<string, string>();
  const tryAdd = (relRaw: string): boolean => {
    const rel = relRaw.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    if (!rel || found.has(rel)) return found.has(rel);
    const abs = resolveModFileCaseInsensitive(gameDir, rel);
    if (abs) {
      found.set(rel, abs);
      return true;
    }
    return false;
  };
  const visitVmt = (matPath: string, depth = 0): void => {
    if (depth > 4) return;
    const rel = `materials/${matPath.replace(/\\/g, '/').replace(/\.vmt$/i, '').replace(/^materials\//i, '').toLowerCase()}.vmt`;
    if (!tryAdd(rel)) return;
    try {
      const vmtAbs = found.get(rel);
      if (!vmtAbs) return;
      const info = parseVmt(readFileSync(vmtAbs, 'utf8'));
      if (!info) return;
      if (info.include) visitVmt(info.include, depth + 1);
      for (const k of ['$basetexture', '$basetexture2', '$hdrbasetexture', '$bumpmap', '$normalmap', '$detail', '$envmapmask']) {
        const val = info.params[k];
        if (!val) continue;
        const vtfRel = `materials/${val.replace(/\\/g, '/').replace(/\.vtf$/i, '').replace(/^materials\//i, '').toLowerCase()}.vtf`;
        tryAdd(vtfRel);
      }
    } catch {
      /* ignore broken vmt */
    }
  };
  for (const m of refs.materials) visitVmt(m);
  for (const mdl of refs.models) {
    const stem = mdl.replace(/\\/g, '/').replace(/\.mdl$/i, '').toLowerCase();
    if (tryAdd(`${stem}.mdl`)) {
      for (const ext of ['.vvd', '.dx80.vtx', '.dx90.vtx', '.sw.vtx', '.phy', '.ani']) tryAdd(`${stem}${ext}`);
    }
  }
  for (const snd of refs.sounds) {
    const rel = `sound/${snd.replace(/\\/g, '/').replace(/^sound\//i, '').toLowerCase()}`;
    tryAdd(rel);
  }
  if (refs.skyname) {
    const sky = refs.skyname.replace(/[^\w-]/g, '').toLowerCase();
    for (const face of ['up', 'dn', 'lf', 'rt', 'ft', 'bk']) {
      visitVmt(`skybox/${sky}${face}`);
      visitVmt(`skybox/${sky}hdr${face}`);
    }
  }
  tryAdd('detail.vbsp');
  try {
    const scDir = join(gameDir, 'scripts');
    if (existsSync(scDir)) {
      for (const f of readdirSync(scDir)) {
        if (/^soundscapes_.*\.txt$/i.test(f)) tryAdd(`scripts/${f}`);
      }
    }
  } catch {
    /* ignore */
  }
  return [...found.entries()];
}

function checkProjectChangelevels(): ChangelevelIssue[] {
  const s = loadSettings();
  if (!s.gameDir) return [];
  const mapsDir = join(s.gameDir, 'maps_src');
  if (!existsSync(mapsDir)) return [];

  const scenes = new Map<string, ReturnType<typeof normalizeScene>>();
  for (const f of readdirSync(mapsDir)) {
    if (!/\.srcoop\.json$|\.json$/i.test(f)) continue;
    const slug = f.replace(/\.srcoop\.json$|\.json$/i, '').toLowerCase();
    try {
      scenes.set(slug, normalizeScene(JSON.parse(readFileSync(join(mapsDir, f), 'utf8'))));
    } catch {
      /* skip invalid json */
    }
  }

  const out: ChangelevelIssue[] = [];
  for (const [srcSlug, sc] of scenes) {
    for (const b of sc.brushes) {
      if (b.ent?.classname !== 'trigger_changelevel') continue;
      const target = (b.ent.props.map ?? '').trim().replace(/\.bsp$/i, '').toLowerCase();
      const lm = (b.ent.props.landmark ?? '').trim();
      if (!target) {
        out.push({ sourceMap: srcSlug, targetMap: '', landmark: lm, pos: b.pos, problem: 'no_target_map', message: `${srcSlug}: trigger_changelevel has no target map.` });
        continue;
      }
      const targetScene = scenes.get(target);
      if (!targetScene) {
        out.push({ sourceMap: srcSlug, targetMap: target, landmark: lm, pos: b.pos, problem: 'no_target_map', message: `${srcSlug} -> ${target}: target map "${target}.srcoop.json" not found in maps_src/.` });
        continue;
      }
      if (!lm) {
        out.push({ sourceMap: srcSlug, targetMap: target, landmark: '', pos: b.pos, problem: 'missing_landmark_prop', message: `${srcSlug} -> ${target}: trigger_changelevel is missing "landmark" keyvalue.` });
        continue;
      }
      const hasLm = targetScene.entities.some((e) => e.classname === 'info_landmark' && (e.props.targetname ?? '').trim().toLowerCase() === lm.toLowerCase());
      if (!hasLm) {
        out.push({ sourceMap: srcSlug, targetMap: target, landmark: lm, pos: b.pos, problem: 'missing_target_landmark', message: `${srcSlug} -> ${target}: target map is missing info_landmark "${lm}".` });
      }
    }
  }
  return out;
}

function addReturnLandmark(targetMap: string, landmarkName: string, pos: V3): { ok: boolean; msg: string } {
  const s = loadSettings();
  if (!s.gameDir) return { ok: false, msg: 'No active mod.' };
  const slug = mapSlug(targetMap);
  const lm = landmarkName.trim();
  if (!lm) return { ok: false, msg: 'Landmark name is empty.' };
  const mapsDir = join(s.gameDir, 'maps_src');
  const p1 = join(mapsDir, `${slug}.srcoop.json`);
  const p2 = join(mapsDir, `${slug}.json`);
  const target = existsSync(p1) ? p1 : existsSync(p2) ? p2 : '';
  if (!target) return { ok: false, msg: `Map "${slug}" not found in maps_src/.` };
  try {
    const sc = normalizeScene(JSON.parse(readFileSync(target, 'utf8')));
    if (sc.entities.some((e) => e.classname === 'info_landmark' && (e.props.targetname ?? '').trim().toLowerCase() === lm.toLowerCase())) {
      return { ok: true, msg: `${slug} already has info_landmark "${lm}".` };
    }
    sc.entities.push({
      id: `lm_${Date.now().toString(36)}`,
      classname: 'info_landmark',
      pos: [Math.round(pos[0]), Math.round(pos[1]), Math.round(pos[2])],
      size: [16, 16, 16],
      props: { targetname: lm },
      outputs: ''
    });
    writeFileSync(target, JSON.stringify(sc, null, 2), 'utf8');
    return { ok: true, msg: `Added info_landmark "${lm}" to ${slug}.` };
  } catch (e) {
    return { ok: false, msg: (e as Error).message };
  }
}

async function saveWorkshopPreview(win: BrowserWindow | null, pngDataUrl: string): Promise<string | null> {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(pngDataUrl ?? '');
  if (!m) return null;
  const buf = Buffer.from(m[1], 'base64');
  const wsDir = getLastWorkshopDir();
  if (wsDir && existsSync(wsDir)) {
    const target = join(wsDir, 'preview.png');
    writeFileSync(target, buf);
    return target;
  }
  const s = loadSettings();
  const opts: Electron.SaveDialogOptions = {
    title: 'Save Workshop preview image (preview.png)',
    defaultPath: s.gameDir ? join(dirname(dirname(s.gameDir)), 'preview.png') : 'preview.png',
    filters: [{ name: 'PNG Image', extensions: ['png'] }]
  };
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (win && !win.isDestroyed()) {
    win.focus();
    win.webContents.focus();
  }
  if (r.canceled || !r.filePath) return null;
  writeFileSync(r.filePath, buf);
  return r.filePath;
}

function loadModGui(): GuiLoadResult {
  const s = loadSettings();
  if (!s.gameDir || !existsSync(join(s.gameDir, 'gameinfo.txt'))) {
    return { gui: null, hasDonorSchemes: false, hasDonorHudLayout: false };
  }
  const roots = [...new Set(detectSteam().map((g) => dirname(g.gameDir)))];
  const hasDonorSchemes = !!readDonorResource(s.gameDir, roots, 'resource/sourcescheme.res') || !!readDonorResource(s.gameDir, roots, 'resource/clientscheme.res');
  const hasDonorHudLayout = !!readDonorResource(s.gameDir, roots, 'scripts/hudlayout.res');
  let gui: ModGuiConfig | null = null;
  try {
    const p = join(s.gameDir, 'srcoop.gui.json');
    if (existsSync(p)) {
      let title = basename(s.gameDir);
      try {
        const gi = readFileSync(join(s.gameDir, 'gameinfo.txt'), 'utf8');
        const m = gi.match(/^\s*game\s+"([^"]+)"/im);
        if (m?.[1]) title = m[1];
      } catch {
        /* ignore */
      }
      gui = normalizeModGui(JSON.parse(readFileSync(p, 'utf8')), title);
    }
  } catch {
    gui = null;
  }
  return { gui, hasDonorSchemes, hasDonorHudLayout };
}

function saveModGui(payload: GuiSavePayload): GuiSaveResult {
  const s = loadSettings();
  if (!s.gameDir || !existsSync(join(s.gameDir, 'gameinfo.txt'))) {
    return { ok: false, filesWritten: [], notes: ['Configure or create a Source mod first (Mod / Game).'] };
  }
  const gameDir = s.gameDir;
  const slug = mapSlug(basename(gameDir));
  let modTitle = basename(gameDir);
  try {
    const gi = readFileSync(join(gameDir, 'gameinfo.txt'), 'utf8');
    const m = gi.match(/^\s*game\s+"([^"]+)"/im);
    if (m?.[1]) modTitle = m[1];
  } catch {
    /* ignore */
  }
  const gui = normalizeModGui(payload.gui, modTitle);
  const filesWritten: string[] = [];
  const notes: string[] = [];
  const roots = [...new Set(detectSteam().map((g) => dirname(g.gameDir)))];

  const writeRel = (rel: string, content: string | Uint8Array): void => {
    const abs = join(gameDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    filesWritten.push(rel.replace(/\\/g, '/'));
  };

  // 1. Source project GUI metadata (skipped from Workshop pack; keeps full lossless state)
  writeRel('srcoop.gui.json', JSON.stringify(gui, null, 2));

  // 2. Main Menu (resource/GameMenu.res)
  const gm = generateGameMenuRes(gui, slug);
  writeRel('resource/GameMenu.res', gm.res);

  // 3. HUD Layout (scripts/HudLayout.res) — patches donor when found so extra HL2 panels stay intact
  const donorHud = readDonorResource(gameDir, roots, 'scripts/hudlayout.res');
  writeRel('scripts/HudLayout.res', patchHudLayoutRes(donorHud, gui));
  if (!donorHud) {
    notes.push('Donor scripts/hudlayout.res not found in base VPKs — wrote clean core HUD layout.');
  }

  // 4. Schemes (SourceScheme.res & ClientScheme.res) — only overwrite when donor base file is found!
  const donorSource = readDonorResource(gameDir, roots, 'resource/sourcescheme.res');
  const donorClient = readDonorResource(gameDir, roots, 'resource/clientscheme.res');
  if (donorSource) writeRel('resource/SourceScheme.res', patchSchemeColors(donorSource, gui.theme));
  if (donorClient) writeRel('resource/ClientScheme.res', patchSchemeColors(donorClient, gui.theme));
  if (!donorSource && !donorClient) {
    writeRel('resource/srcoop_scheme_colors.res', patchSchemeColors(null, gui.theme));
    notes.push('Base SourceScheme/ClientScheme not found in VPKs — wrote reference color snippet (did not overwrite engine schemes).');
  }

  // 5. Dialog runtime file for F6 Playtest + merged localization & titles.txt
  writeRel('scripts/srcoop_dialogs.json', JSON.stringify(gui.dialogs, null, 2));
  const chapters = readModChapters(gameDir);
  const meta = readModMeta(gameDir);
  const savedBg = typeof meta.menuBgMap === 'string' && meta.menuBgMap ? meta.menuBgMap : undefined;
  writeModChapterFiles(gameDir, modTitle, slug, chapters, savedBg);
  filesWritten.push(`resource/${slug}_english.txt`, `resource/${slug}_russian.txt`);
  if (gui.dialogs.length || chapters.length) filesWritten.push('scripts/titles.txt');

  // 6. Optional LoadingDialog.res
  if (gui.branding.writeLoadingRes) {
    writeRel('resource/ui/LoadingDialog.res', generateLoadingDialogRes(gui));
  }

  // 7. VTF Branding images (logo, menu background, loading art)
  const imgs = payload.images;
  if (imgs?.logo && imgs.logo.rgba?.length) {
    const rgba = imgs.logo.rgba instanceof Uint8Array ? imgs.logo.rgba : new Uint8Array(imgs.logo.rgba);
    writeRel('materials/vgui/srcoop_logo.vtf', encodeVtfRgba(imgs.logo.w, imgs.logo.h, rgba, true));
    writeRel('materials/vgui/srcoop_logo.vmt', generateGuiVmt('vgui/srcoop_logo'));
  }
  if (imgs?.bg && imgs.bg.rgba?.length) {
    const rgba = imgs.bg.rgba instanceof Uint8Array ? imgs.bg.rgba : new Uint8Array(imgs.bg.rgba);
    const vtf = encodeVtfRgba(imgs.bg.w, imgs.bg.h, rgba, true);
    writeRel('materials/console/background01.vtf', vtf);
    writeRel('materials/console/background01.vmt', generateGuiVmt('console/background01'));
    writeRel('materials/console/background01_widescreen.vtf', vtf);
    writeRel('materials/console/background01_widescreen.vmt', generateGuiVmt('console/background01_widescreen'));
  }
  if (imgs?.loading && imgs.loading.rgba?.length) {
    const rgba = imgs.loading.rgba instanceof Uint8Array ? imgs.loading.rgba : new Uint8Array(imgs.loading.rgba);
    writeRel('materials/vgui/srcoop_loading.vtf', encodeVtfRgba(imgs.loading.w, imgs.loading.h, rgba, true));
    writeRel('materials/vgui/srcoop_loading.vmt', generateGuiVmt('vgui/srcoop_loading'));
  }

  notes.unshift(`Saved ${filesWritten.length} GUI file(s) to ${gameDir}`);
  return { ok: true, filesWritten, notes };
}

function saveChapterThumb(chapterNum: number, width: number, height: number, rgba: Uint8Array): string | null {
  const s = loadSettings();
  if (!s.gameDir || !existsSync(s.gameDir)) return null;
  const n = Math.floor(Number(chapterNum));
  if (!Number.isInteger(n) || n < 1 || n > 15) return null;
  const outDir = join(s.gameDir, 'materials', 'vgui', 'chapters');
  mkdirSync(outDir, { recursive: true });
  const vtfBytes = encodeVtfRgba(width, height, rgba, true);
  const vtfPath = join(outDir, `chapter${n}.vtf`);
  writeFileSync(vtfPath, vtfBytes);
  const vmt =
    `"UnlitGeneric"\n{\n` +
    `\t"$basetexture" "vgui/chapters/chapter${n}"\n` +
    `\t"$vertexcolor" "1"\n` +
    `\t"$vertexalpha" "1"\n` +
    `\t"$nolod" "1"\n` +
    `\t"$ignorez" "1"\n}\n`;
  writeFileSync(join(outDir, `chapter${n}.vmt`), vmt, 'utf8');
  return vtfPath;
}

function hasClientDll(binDir: string): boolean {
  return (
    existsSync(join(binDir, 'client.dll')) ||
    existsSync(join(binDir, 'x64', 'client.dll')) ||
    existsSync(join(binDir, 'client.so')) ||
    existsSync(join(binDir, 'linux64', 'client.so'))
  );
}

function copyDllsFlat(srcDir: string, dstDir: string): number {
  if (!existsSync(srcDir)) return 0;
  let copied = 0;
  mkdirSync(dstDir, { recursive: true });
  for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
    if (!ent.isFile()) continue;
    if (!/\.(dll|so|dylib)$/i.test(ent.name)) continue;
    const dst = join(dstDir, ent.name);
    if (!existsSync(dst)) {
      copyFileSync(join(srcDir, ent.name), dst);
      copied++;
    }
  }
  return copied;
}

/**
 * Finds the base game folder that actually holds `client.dll` / `server.dll` (32-bit `bin/` and/or 64-bit `bin/x64/`)
 * and copies those game binaries directly into `<modDir>/bin/` and `<modDir>/bin/x64/`.
 * This prevents Source Engine's `"Engine Error: Could not load library client"` across 32-bit & 64-bit builds!
 */
function provisionModBinaries(modDir: string, base: SteamGame): { copied: number; sourceGameDir: string } {
  const engineRoot = dirname(base.gameDir);
  const candidates = [
    base.gameDir,
    join(engineRoot, 'episodic'),
    join(engineRoot, 'sourcetest'),
    join(engineRoot, 'hl2'),
    join(engineRoot, 'hl2mp')
  ];
  const donorGameDir = candidates.find((d) => hasClientDll(join(d, 'bin'))) ?? base.gameDir;
  const srcBin = join(donorGameDir, 'bin');
  const dstBin = join(modDir, 'bin');
  let copied = copyDllsFlat(srcBin, dstBin);
  copied += copyDllsFlat(join(srcBin, 'x64'), join(dstBin, 'x64'));
  copied += copyDllsFlat(join(srcBin, 'linux64'), join(dstBin, 'linux64'));
  return { copied, sourceGameDir: donorGameDir };
}

/**
 * Auto-repairs previously created sourcemods that lack `bin/client.dll` (or `bin/x64/client.dll`)
 * or have mismatched `SteamAppId` / synthetic `gameinfo.txt` paths.
 */
function repairModIfNeeded(gameDir: string, log?: (t: string) => void): void {
  if (!gameDir || !existsSync(join(gameDir, 'gameinfo.txt'))) return;
  const isCustomMod = /sourcemods/i.test(gameDir) || existsSync(join(gameDir, 'srcoop.project.json'));
  if (!isCustomMod) return;
  if (hasClientDll(join(gameDir, 'bin'))) return;

  const known = detectSteam().filter((g) => !g.label.startsWith('Mod:'));
  if (!known.length) return;
  const giText = readFileSync(join(gameDir, 'gameinfo.txt'), 'utf8');
  const isMp = /multiplayer_only/i.test(giText);
  const base = (isMp ? known.find((g) => /MP|Deathmatch/i.test(g.label)) : known.find((g) => /2013 SP|Half-Life 2$/i.test(g.label))) ?? known[0];

  try {
    const { copied, sourceGameDir } = provisionModBinaries(gameDir, base);
    const titleMatch = giText.match(/^\s*game\s+"([^"]+)"/im);
    const title = titleMatch?.[1] ?? basename(gameDir);
    const donorInfoPath = join(sourceGameDir, 'gameinfo.txt');
    if (existsSync(donorInfoPath)) {
      const baseInfo = readFileSync(donorInfoPath, 'utf8');
      const fixedInfo = makeGameInfo(baseInfo, title, {
        baseGameFolder: basename(sourceGameDir).toLowerCase(),
        appId: base.appId
      });
      writeFileSync(join(gameDir, 'gameinfo.txt'), fixedInfo, 'utf8');
    }
    if (copied > 0) {
      log?.(`Auto-provisioned ${copied} game binary DLL(s) (client/server) into ${join(gameDir, 'bin')}\n`);
    }
  } catch (e) {
    log?.(`Mod binary repair warning: ${(e as Error).message}\n`);
  }
}

function createGame(reqIn: string | CreateGameRequest): CreateGameResult {
  const req: CreateGameRequest = typeof reqIn === 'string' ? { name: reqIn, template: 'story' } : reqIn;
  const known = detectSteam();
  const nonMods = known.filter((g) => !g.label.startsWith('Mod:'));
  const wantMp = req.template === 'coop';
  const base =
    (wantMp ? nonMods.find((g) => /MP|Deathmatch/i.test(g.label)) : nonMods.find((g) => /2013 SP|Half-Life 2$/i.test(g.label))) ??
    nonMods[0];

  const title = safeGameName(String(req.name ?? ''));
  if (!title) return { game: null, notes: ['Type a name for your game first.'] };
  if (!base) {
    return {
      game: null,
      notes: ['Install "Source SDK Base 2013 Singleplayer" (or Half-Life 2) from Steam first: a new game uses its engine and compiler tools.']
    };
  }

  const slug = gameSlug(title);
  const template: GameTemplate = req.template ?? 'story';
  const author = safeGameName(req.author ?? '') || 'Indie Developer';
  const parent =
    req.parentDir?.trim() ||
    join(steamLibraries().find((l) => existsSync(join(l, 'steamapps'))) ?? steamLibraries()[0], 'steamapps', 'sourcemods');
  const dir = join(parent, slug);
  const startMap = 'ch1_start';
  const starterPath = join(dir, 'maps_src', `${startMap}.srcoop.json`);

  if (existsSync(join(dir, 'gameinfo.txt'))) {
    repairModIfNeeded(dir);
    const existing = resolveGameFolder(dir, realEnv(), known);
    let starterMap: string | undefined;
    try {
      if (existsSync(starterPath)) starterMap = readFileSync(starterPath, 'utf8');
    } catch {
      /* ignore */
    }
    existing.notes.unshift(`Opened & verified existing mod folder: ${dir}`);
    return { ...existing, starterMap, starterMapPath: existsSync(starterPath) ? starterPath : undefined };
  }

  let copiedDlls = 0;
  try {
    for (const sub of ['bin', 'maps', 'maps_src', 'cfg', 'scripts', 'resource', 'materials/srcoop', 'sound', 'models']) {
      mkdirSync(join(dir, sub), { recursive: true });
    }
    const { copied, sourceGameDir } = provisionModBinaries(dir, base);
    copiedDlls = copied;
    const baseFolder = basename(sourceGameDir).toLowerCase();
    const donorInfoPath = join(sourceGameDir, 'gameinfo.txt');
    const rawBaseInfo = existsSync(donorInfoPath) ? readFileSync(donorInfoPath, 'utf8') : '';
    const gameInfo = makeGameInfo(rawBaseInfo, title, {
      author,
      template,
      appId: base.appId,
      baseGameFolder: baseFolder
    });
    writeFileSync(join(dir, 'gameinfo.txt'), gameInfo, 'utf8');
    writeFileSync(join(dir, 'cfg', 'game.cfg'), `// ${title}\nhostname "${title}"\nsv_lan 0\n`, 'utf8');
    writeFileSync(join(dir, 'cfg', 'autoexec.cfg'), `con_enable 1\n`, 'utf8');
    writeChapterConfigs(dir, startMap, startMap);

    const starterScene = buildStarterScene(templateStarterKind(template), `${title}: Chapter 1`);
    const starterJson = JSON.stringify(starterScene, null, 2);
    writeFileSync(starterPath, starterJson, 'utf8');

    writeFileSync(
      join(dir, 'srcoop.project.json'),
      JSON.stringify({ title, author, slug, template, startMap, menuBgMap: startMap, createdAt: Date.now() }, null, 2),
      'utf8'
    );
  } catch (e) {
    return { game: null, notes: [`Cannot create ${dir}: ${(e as Error).message}`] };
  }

  const r = resolveGameFolder(dir, realEnv(), known);
  r.notes.unshift(
    `Created Source mod "${title}" in: ${dir} (copied ${copiedDlls} client/server DLLs from ${base.label})`,
    `Starter map saved to: ${starterPath}. Press F5 to compile and launch right away.`
  );
  return { ...r, starterMap: readFileSync(starterPath, 'utf8'), starterMapPath: starterPath };
}

function getProjectInfo(): ProjectInfo | null {
  const s = loadSettings();
  if (!s.gameDir || !existsSync(join(s.gameDir, 'gameinfo.txt'))) return null;
  const gameDir = s.gameDir;
  const slug = basename(gameDir);
  let title = slug;
  let startMap = '';
  let menuBgMap = '';

  try {
    const gi = readFileSync(join(gameDir, 'gameinfo.txt'), 'utf8');
    const m = gi.match(/^\s*game\s+"([^"]+)"/im);
    if (m?.[1]) title = m[1];
  } catch {
    /* ignore */
  }
  try {
    const ch1 = readFileSync(join(gameDir, 'cfg', 'chapter1.cfg'), 'utf8');
    const m = ch1.match(/^\s*map\s+([a-z0-9_\-]+)/im);
    if (m?.[1]) startMap = m[1].toLowerCase();
  } catch {
    /* ignore */
  }
  try {
    const bg = readFileSync(join(gameDir, 'scripts', 'chapterbackgrounds.txt'), 'utf8');
    const m = bg.match(/\b1\s+"([^"]+)"/);
    if (m?.[1]) menuBgMap = m[1].toLowerCase();
  } catch {
    /* ignore */
  }

  const mapSet = new Map<string, { hasJson: boolean; hasBsp: boolean }>();
  const ensure = (n: string): { hasJson: boolean; hasBsp: boolean } => {
    const k = n.toLowerCase();
    let v = mapSet.get(k);
    if (!v) {
      v = { hasJson: false, hasBsp: false };
      mapSet.set(k, v);
    }
    return v;
  };

  try {
    for (const f of readdirSync(join(gameDir, 'maps_src'))) {
      if (/\.srcoop\.json$|\.json$/i.test(f)) ensure(f.replace(/\.srcoop\.json$|\.json$/i, '')).hasJson = true;
    }
  } catch {
    /* no maps_src yet */
  }
  try {
    for (const f of readdirSync(join(gameDir, 'maps'))) {
      if (/\.bsp$/i.test(f)) ensure(f.replace(/\.bsp$/i, '')).hasBsp = true;
    }
  } catch {
    /* no maps yet */
  }

  const chapters = readModChapters(gameDir);
  const byMap = new Map<string, ProjectChapterEntry>();
  for (const ch of chapters) if (!byMap.has(ch.map)) byMap.set(ch.map, ch);

  const maps: ProjectMapEntry[] = [...mapSet.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, info]) => {
      const ch = byMap.get(name);
      return {
        name,
        hasJson: info.hasJson,
        hasBsp: info.hasBsp,
        isStart: name === startMap,
        isMenuBg: name === menuBgMap,
        ...(ch ? { chapter: ch.num, ...(ch.title ? { chapterTitle: ch.title } : {}) } : {})
      };
    });

  let customMaterials: CustomMatInfo[] = [];
  try {
    const raw = JSON.parse(readFileSync(join(gameDir, 'materials', 'srcoop', 'srcoop_materials.json'), 'utf8'));
    if (Array.isArray(raw)) customMaterials = raw;
  } catch {
    /* none yet */
  }

  return { gameDir, title, slug, startMap, menuBgMap, maps, chapters, customMaterials };
}

function createCustomMaterial(req: CustomMatRequest): CustomMatInfo {
  const s = loadSettings();
  if (!s.gameDir || !existsSync(s.gameDir)) throw new Error('Configure or create a game first.');
  const clean = mapSlug(req.name);
  const matDir = join(s.gameDir, 'materials', 'srcoop');
  mkdirSync(matDir, { recursive: true });
  const vmtPath = join(matDir, `${clean}.vmt`);
  writeFileSync(vmtPath, makeCustomVmt(req), 'utf8');

  const material = `SRCOOP/${clean.toUpperCase()}`;
  const entry: CustomMatInfo = {
    material,
    color: /^#[0-9a-f]{6}$/i.test(req.color) ? req.color : '#8899aa',
    pattern: req.pattern,
    surfaceprop: req.surfaceprop || 'concrete'
  };

  const manifestPath = join(matDir, 'srcoop_materials.json');
  let list: CustomMatInfo[] = [];
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    /* create fresh */
  }
  list = [entry, ...list.filter((x) => x.material !== material)];
  writeFileSync(manifestPath, JSON.stringify(list, null, 2), 'utf8');
  return entry;
}

function loadGameFgds(): { files: string[]; texts: string[] } {
  const s = loadSettings();
  const dirs = new Set<string>();
  if (s.binDir) {
    dirs.add(s.binDir);
    dirs.add(dirname(s.binDir));
    dirs.add(join(dirname(s.binDir), 'bin'));
  }
  if (s.gameDir) dirs.add(s.gameDir);
  const files: string[] = [];
  const texts: string[] = [];
  for (const d of dirs) {
    try {
      for (const f of readdirSync(d)) {
        if (!/\.fgd$/i.test(f)) continue;
        const full = join(d, f);
        const content = readFileSync(full, 'utf8');
        files.push(f);
        texts.push(content);
      }
    } catch {
      /* ignore */
    }
  }
  return { files, texts };
}

// ---------- compile & run ----------

let current: ChildProcess | null = null;
let cancelled = false;
let compilingMain = false;

interface StepResult {
  code: number;
  out: string;
}

function runStep(exe: string, args: string[], log: (t: string) => void): Promise<StepResult> {
  return new Promise((resolve) => {
    log(`\n> ${basename(exe)} ${args.join(' ')}\n`);
    let out = '';
    const p = spawn(exe, args, { cwd: dirname(exe), windowsHide: true });
    current = p;
    const feed = (d: Buffer): void => {
      const t = d.toString();
      out = (out + t).slice(-400000);
      log(t);
    };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    p.on('error', (err) => {
      log(`ERROR: ${err.message}\n`);
      resolve({ code: -1, out });
    });
    p.on('close', (code) => {
      current = null;
      resolve({ code: code ?? -1, out });
    });
  });
}

const splitArgs = (s: string): string[] => (s.match(/"[^"]*"|\S+/g) ?? []).map((a) => a.replace(/^"|"$/g, ''));

interface PresetDef {
  vvis: string[] | null;
  vrad: string[];
}
const PRESETS: Record<Preset, PresetDef> = {
  quick: { vvis: null, vrad: ['-fast'] },
  fast: { vvis: ['-fast'], vrad: ['-fast'] },
  normal: { vvis: [], vrad: [] },
  final: { vvis: [], vrad: ['-final'] }
};

function readLeak(base: string): V3[] | null {
  for (const ext of ['.lin', '.pts']) {
    try {
      const pts = parsePointfile(readFileSync(base + ext, 'utf8'));
      if (pts.length > 1) return pts;
    } catch {
      /* not there */
    }
  }
  return null;
}

function prepareGameEnv(s: CompilerSettings): { engineRoot: string; appId: number | null; env: NodeJS.ProcessEnv } {
  const exeDir = dirname(s.gameExe);
  let engineRoot = exeDir;
  if (basename(exeDir).toLowerCase() === 'win64' && basename(dirname(exeDir)).toLowerCase() === 'bin') {
    engineRoot = dirname(dirname(exeDir));
  }
  let appId: number | null = null;
  try {
    appId = parseSteamAppId(readFileSync(join(s.gameDir, 'gameinfo.txt'), 'utf8'));
  } catch {
    /* ignore */
  }
  const extraPaths = [
    join(engineRoot, 'bin', 'x64'),
    join(engineRoot, 'bin', 'win64'),
    join(engineRoot, 'bin'),
    join(s.gameDir, 'bin', 'x64'),
    join(s.gameDir, 'bin'),
    s.binDir
  ].filter(Boolean);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: [...extraPaths, process.env.PATH ?? ''].join(delimiter),
    ...(appId ? { SteamAppId: String(appId), SteamGameId: String(appId) } : {})
  };
  return { engineRoot, appId, env };
}

function launchGame(s: CompilerSettings, name: string | null, log: (t: string) => void): boolean {
  if (!s.gameExe || !existsSync(s.gameExe)) {
    log('Game exe is not set, skipping launch.\n');
    return false;
  }
  repairModIfNeeded(s.gameDir, log);
  const { engineRoot, appId, env } = prepareGameEnv(s);
  const userArgs = splitArgs(s.launchArgs);
  const steamFlag = userArgs.includes('-steam') ? [] : ['-steam'];
  const ncPort = Math.max(1024, Math.min(65535, Math.floor(s.netconPort ?? 21215)));
  const netconArgs = s.netconEnabled !== false && !userArgs.includes('-netconport') ? ['-netconport', String(ncPort)] : [];
  const mapArgs = name ? ['+map', name] : [];
  const g = spawn(s.gameExe, [...steamFlag, '-game', s.gameDir, ...netconArgs, ...userArgs, ...mapArgs], {
    cwd: engineRoot,
    env,
    detached: true,
    stdio: 'ignore'
  });
  g.on('error', (err) => log(`Launch failed: ${err.message}\n`));
  g.unref();
  log(name ? `Launching game (AppId ${appId ?? 'auto'}): +map ${name}\n` : `Launching mod main menu (AppId ${appId ?? 'auto'}): -game "${s.gameDir}"\n`);
  return true;
}

const netcon = new NetconBridge();
const mcpServer = new LocalMcpServer();
let lastCompiledPrtPath: string | null = null;
const pendingMcp = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

function buildCubemaps(mapName: string, log: (t: string) => void): boolean {
  const s = loadSettings();
  if (!s.gameExe || !existsSync(s.gameExe) || !s.gameDir) {
    log('Configure Game dir & Game exe in Paths first.\n');
    return false;
  }
  const slug = mapSlug(mapName);
  if (!existsSync(join(s.gameDir, 'maps', `${slug}.bsp`))) {
    log(`Compiled BSP not found: maps/${slug}.bsp. Run F5 compile first.\n`);
    return false;
  }
  if (netcon.isConnected) {
    void netcon.buildCubemapsHdrLdr(slug, log);
    return true;
  }
  repairModIfNeeded(s.gameDir, log);
  const { engineRoot, env } = prepareGameEnv(s);
  const args = [
    '-steam', '-game', s.gameDir, '-novid', '-windowed', '-noborder',
    '+sv_cheats', '1', '+mat_specular', '0', '+map', slug, '+buildcubemaps', '+wait', '60', '+quit'
  ];
  const g = spawn(s.gameExe, args, { cwd: engineRoot, env, detached: true, stdio: 'ignore' });
  g.on('error', (err) => log(`Cubemap build failed: ${err.message}\n`));
  g.unref();
  log(`[cubemaps] Launched game to bake cubemaps into maps/${slug}.bsp (auto-quits when done). Tip: connect Live HL2 Bridge for automatic HDR+LDR pass!\n`);
  return true;
}

async function compile(req: CompileRequest, log: (t: string) => void): Promise<CompileResult> {
  const fail: CompileResult = { ok: false, leak: null };
  const s = loadSettings();
  const name = mapSlug(req.mapName);
  if (req.runOnly) {
    if (!s.gameDir) {
      log('Set "Game dir" in Settings first.\n');
      return fail;
    }
    launchGame(s, name, log);
    return { ok: true, leak: null };
  }
  if (compilingMain) {
    log('A compile is already running. Wait or click Abort first.\n');
    return fail;
  }
  compilingMain = true;
  try {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const tools = ['vbsp', 'vvis', 'vrad'].map((n) => join(s.binDir, n + ext));
    if (!s.binDir || !s.gameDir || tools.some((t) => !existsSync(t))) {
      log('The game is not set up yet (or its folders moved). Open Paths -> Select Game... and pick one.\n');
      return fail;
    }
    if (!existsSync(join(s.gameDir, 'gameinfo.txt'))) {
      log('gameinfo.txt not found in Game dir.\n');
      return fail;
    }
    repairModIfNeeded(s.gameDir, log);

    const dir = join(app.getPath('userData'), 'build');
    mkdirSync(dir, { recursive: true });
    const base = join(dir, name);
    writeFileSync(base + '.vmf', req.vmf);
    for (const e of ['.lin', '.pts', '.bsp']) {
      try {
        await unlink(base + e);
      } catch {
        /* nothing to delete */
      }
    }
    log(`Wrote ${base}.vmf\n`);

    const preset = PRESETS[s.preset] ?? PRESETS.fast;
    const th = s.threads > 0 ? ['-threads', String(Math.floor(s.threads))] : [];
    const steps: { exe: string; args: string[] }[] = [{ exe: tools[0], args: [...splitArgs(s.vbspArgs), '-game', s.gameDir, base + '.vmf'] }];
    if (preset.vvis) steps.push({ exe: tools[1], args: [...preset.vvis, ...th, ...splitArgs(s.vvisArgs), '-game', s.gameDir, base] });
    steps.push({ exe: tools[2], args: [...preset.vrad, ...th, ...splitArgs(s.vradArgs), '-game', s.gameDir, base] });

    cancelled = false;
    const t0 = Date.now();
    for (const [i, st] of steps.entries()) {
      log(`\n=== [${i + 1}/${steps.length}] ${basename(st.exe)} (${s.preset}) ===`);
      const r = await runStep(st.exe, st.args, log);
      if (cancelled) {
        log('\n=== Cancelled ===\n');
        return fail;
      }
      if (i === 0 && /leaked/i.test(r.out)) {
        const leak = readLeak(base);
        log('\n=== LEAK: the map is not sealed. The leak path is drawn in the viewport (red line). ===\n');
        return { ok: false, leak };
      }
      if (r.code !== 0) {
        log(`\n=== ${basename(st.exe)} failed (exit ${r.code}) ===\n`);
        return fail;
      }
    }
    if (!existsSync(base + '.bsp')) {
      log('\n=== BSP was not produced ===\n');
      return fail;
    }
    const bspzipExe = join(s.binDir, 'bspzip' + ext);
    if (req.packBsp !== false && req.assetRefs && existsSync(bspzipExe)) {
      const customFiles = collectModFilesForBspzip(s.gameDir, req.assetRefs);
      if (customFiles.length > 0) {
        const listPath = base + '_bspzip.txt';
        const packedPath = base + '_packed.bsp';
        const listText = customFiles.map(([rel, abs]) => `${rel}\n${abs}`).join('\n') + '\n';
        writeFileSync(listPath, listText, 'utf8');
        try {
          log(`\n=== [bspzip] Packing ${customFiles.length} custom mod file(s) into ${name}.bsp ===`);
          const zr = await runStep(bspzipExe, ['-addlist', base + '.bsp', listPath, packedPath], log);
          if (zr.code === 0 && existsSync(packedPath)) {
            copyFileSync(packedPath, base + '.bsp');
          } else {
            log('WARNING: bspzip returned non-zero exit code; continuing with unpacked BSP.\n');
          }
        } finally {
          for (const tmp of [listPath, packedPath]) {
            try {
              if (existsSync(tmp)) rmSync(tmp);
            } catch {
              /* ignore */
            }
          }
        }
      }
    }
    const mapsDir = join(s.gameDir, 'maps');
    mkdirSync(mapsDir, { recursive: true });
    copyFileSync(base + '.bsp', join(mapsDir, name + '.bsp'));
    let prtPath: string | null = null;
    let portals: V3[][] | null = null;
    if (existsSync(base + '.prt')) {
      prtPath = base + '.prt';
      lastCompiledPrtPath = prtPath;
      try {
        portals = parsePrtFile(readFileSync(prtPath, 'utf8')).portals;
      } catch {
        portals = null;
      }
    }
    log(`\n=== Done in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${join(mapsDir, name + '.bsp')} ===\n`);
    if (req.run) {
      if (netcon.isConnected) {
        netcon.sendCommand(`map ${name}`);
        log(`[netcon] Hot-reloaded map ${name} in running HL2!\n`);
      } else {
        launchGame(s, name, log);
      }
    }
    return { ok: true, leak: null, prtPath, portals };
  } finally {
    compilingMain = false;
  }
}

// ---------- embedded local co-op server (LAN / Hamachi / ZeroTier / Tailscale) ----------

interface HostClientMeta {
  ws: WebSocket;
  peerId: string;
  role: 'host' | 'editor' | 'spectator';
  msgTimes: number[];
}

let wss: WebSocketServer | null = null;
const hostClients = new Map<WebSocket, HostClientMeta>();

function frame(type: number, payload: Uint8Array): Buffer {
  const out = Buffer.alloc(payload.length + 1);
  out[0] = type;
  out.set(payload, 1);
  return out;
}

function localIps(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces()))
    for (const n of list ?? []) if (n.family === 'IPv4' && !n.internal) out.push(n.address);
  return out;
}

function hostStop(): void {
  if (!wss) return;
  for (const c of wss.clients) c.terminate();
  wss.close();
  wss = null;
  hostClients.clear();
}

function hostAdminAction(action: 'kick' | 'role', targetPeerId: string, role?: 'editor' | 'spectator'): boolean {
  for (const [ws, meta] of hostClients) {
    if (meta.peerId !== targetPeerId || meta.role === 'host') continue;
    if (action === 'kick') {
      ws.close(4004, 'kicked by host');
      return true;
    }
    if (action === 'role' && (role === 'editor' || role === 'spectator')) {
      meta.role = role;
      ws.send(frame(8, Buffer.from(JSON.stringify({ kind: 'role', role }), 'utf8')), { binary: true });
      return true;
    }
  }
  return false;
}

const PROTOCOL = 3;
const MAX_CLIENTS = 16;

function hostStart(port: number, password: string, initialUpdate?: Uint8Array): Promise<HostInfo> {
  const safePort = Math.floor(Number(port));
  if (!Number.isInteger(safePort) || safePort < 1 || safePort > 65535) {
    return Promise.reject(new Error('Invalid port (1–65535).'));
  }
  hostStop();
  return new Promise((resolve, reject) => {
    const doc = new Y.Doc();
    if (initialUpdate && initialUpdate.byteLength > 0) {
      try {
        Y.applyUpdate(doc, new Uint8Array(initialUpdate));
      } catch {
        /* ignore malformed seed */
      }
    }
    let settled = false;
    const server = new WebSocketServer({ host: '0.0.0.0', port: safePort, maxPayload: 16 * 1024 * 1024 });
    const authed = new WeakSet<WebSocket>();
    server.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      } else if (wss === server) {
        wss = null;
      }
    });
    server.on('listening', () => {
      settled = true;
      wss = server;
      resolve({ port: safePort, ips: localIps() });
    });
    server.on('connection', (ws, req) => {
      if (server.clients.size > MAX_CLIENTS) {
        ws.close(4003, 'server full');
        return;
      }
      ws.on('error', () => ws.terminate());
      const remoteAddr = req.socket.remoteAddress ?? '';
      const isLoopback = remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1';
      const admit = (isHostFlag: boolean): void => {
        authed.add(ws);
        const role: HostClientMeta['role'] = isHostFlag && isLoopback ? 'host' : 'editor';
        hostClients.set(ws, { ws, peerId: '', role, msgTimes: [] });
        ws.send(frame(5, Y.encodeStateAsUpdate(doc)), { binary: true });
        ws.send(frame(8, Buffer.from(JSON.stringify({ kind: 'role', role }), 'utf8')), { binary: true });
      };
      const timer = setTimeout(() => {
        if (!authed.has(ws)) ws.close(4001, 'no hello');
      }, 4000);
      ws.on('close', () => {
        clearTimeout(timer);
        hostClients.delete(ws);
      });
      ws.on('message', (data, isBinary) => {
        if (!isBinary) return;
        const buf = data as Buffer;
        if (buf.length < 1) return;
        const kind = buf[0];
        if (kind === 4) {
          if (authed.has(ws)) return;
          try {
            const h = JSON.parse(buf.subarray(1).toString('utf8')) as { pw?: string; v?: number; isHost?: boolean };
            if (h.v !== PROTOCOL) return void ws.close(4002, 'version');
            if (password && h.pw !== password) return void ws.close(4001, 'password');
            clearTimeout(timer);
            admit(h.isHost === true);
          } catch {
            ws.close(4001, 'bad hello');
          }
          return;
        }
        if (!authed.has(ws)) return;
        const meta = hostClients.get(ws);
        if (!meta) return;

        // Frame 0: Yjs incremental scene update (blocked for read-only spectators!)
        if (kind === 0) {
          if (meta.role === 'spectator') return;
          try {
            Y.applyUpdate(doc, new Uint8Array(buf.buffer, buf.byteOffset + 1, buf.length - 1));
          } catch {
            return;
          }
          for (const c of server.clients) if (c !== ws && c.readyState === 1 && authed.has(c)) c.send(buf, { binary: true });
          return;
        }
        // Frame 1: awareness JSON (capture peerId so host admin can target it)
        if (kind === 1) {
          try {
            const w = JSON.parse(buf.subarray(1).toString('utf8')) as { id?: string };
            if (typeof w.id === 'string') meta.peerId = w.id.slice(0, 32);
          } catch {
            /* ignore */
          }
          for (const c of server.clients) if (c !== ws && c.readyState === 1 && authed.has(c)) c.send(buf, { binary: true });
          return;
        }
        // Frame 2 (chat) & Frame 3 (ping): rate-limit 12 msgs / 3s
        if (kind === 2 || kind === 3) {
          const now = Date.now();
          meta.msgTimes = meta.msgTimes.filter((t) => now - t < 3000);
          if (meta.msgTimes.length >= 12) return;
          meta.msgTimes.push(now);
          for (const c of server.clients) if (c !== ws && c.readyState === 1 && authed.has(c)) c.send(buf, { binary: true });
          return;
        }
        // Frame 6: Co-op F6 Playtest event relay
        if (kind === 6) {
          for (const c of server.clients) if (c !== ws && c.readyState === 1 && authed.has(c)) c.send(buf, { binary: true });
          return;
        }
        // Frame 7: Custom mod asset request/chunk over existing ws:// link (safe path, <= 8 MB)
        if (kind === 7) {
          try {
            const reqObj = JSON.parse(buf.subarray(1).toString('utf8')) as { op?: string; rel?: string };
            if (reqObj.op === 'get' && typeof reqObj.rel === 'string') {
              const cleanRel = reqObj.rel.replace(/\\/g, '/').replace(/^\/+/, '');
              if (!cleanRel || cleanRel.includes('..') || !/^(materials|models|sound)\//i.test(cleanRel)) return;
              const s = loadSettings();
              if (!s.gameDir) return;
              const abs = resolveModFileCaseInsensitive(s.gameDir, cleanRel);
              if (!abs) return;
              const raw = readFileSync(abs);
              if (raw.length > 8 * 1024 * 1024) return;
              const payload = JSON.stringify({ op: 'data', rel: cleanRel, b64: raw.toString('base64') });
              ws.send(frame(7, Buffer.from(payload, 'utf8')), { binary: true });
            }
          } catch {
            /* ignore malformed asset req */
          }
          return;
        }
        // Frame 8: Host-only admin action (kick / set role)
        if (kind === 8 && meta.role === 'host') {
          try {
            const cmd = JSON.parse(buf.subarray(1).toString('utf8')) as { action?: string; targetPeerId?: string; role?: 'editor' | 'spectator' };
            if ((cmd.action === 'kick' || cmd.action === 'role') && typeof cmd.targetPeerId === 'string') {
              hostAdminAction(cmd.action, cmd.targetPeerId, cmd.role);
            }
          } catch {
            /* ignore */
          }
        }
      });
    });
  });
}

// ---------- IPC ----------

const autosavePath = (): string => join(app.getPath('userData'), 'autosave.srcoop.json');

const assetStore = new AssetStore();

function registerIpc(): void {
  const winOf = (sender: Electron.WebContents): BrowserWindow | null => BrowserWindow.fromWebContents(sender);
  const restoreFocus = (w: BrowserWindow | null): void => {
    if (w && !w.isDestroyed()) {
      w.focus();
      w.webContents.focus();
    }
  };

  ipcMain.handle('win:focus', (e) => {
    restoreFocus(winOf(e.sender));
  });

  ipcMain.handle('fgd:load', () => loadGameFgds());

  // asset library (materials / models / sounds from the mod and the base game's VPKs)
  ipcMain.handle('assets:index', () => {
    const s = loadSettings();
    if (!s.gameDir) return null;
    const roots = [...new Set(detectSteam().map((g) => dirname(g.gameDir)))];
    return assetStore.build(s.gameDir, roots);
  });
  ipcMain.handle('assets:thumb', (_e, p: string, maxDim?: number) => assetStore.thumb(String(p), maxDim));
  ipcMain.handle('assets:skybox', (_e, skyname: string) => assetStore.skybox(String(skyname)));
  ipcMain.handle('assets:model', (_e, p: string) => assetStore.modelBounds(String(p)));
  ipcMain.handle('assets:model-mesh', (_e, p: string, skin?: number, body?: number) =>
    assetStore.modelMesh(String(p), skin ?? 0, body ?? 0)
  );
  ipcMain.handle('assets:mat-meta', (_e, p: string) => assetStore.materialMeta(String(p)));
  ipcMain.handle('assets:vtf-thumb', (_e, p: string, maxDim?: number) => assetStore.thumbForVtf(String(p), maxDim));
  ipcMain.handle('assets:sound', (_e, p: string) => {
    const b = assetStore.sound(String(p));
    return b ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : null;
  });

  // v1.0.0 Live HL2 Bridge (-netconport)
  netcon.onLog = (text) => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w && !w.isDestroyed()) w.webContents.send('netcon-log', text);
  };
  ipcMain.handle('netcon:connect', (_e, port?: number) => {
    const s = loadSettings();
    return netcon.connect(port ?? s.netconPort ?? 21215);
  });
  ipcMain.handle('netcon:disconnect', () => netcon.disconnect());
  ipcMain.handle('netcon:status', () => ({ connected: netcon.isConnected, port: netcon.currentPort }));
  ipcMain.handle('netcon:cmd', (_e, cmd: string) => netcon.sendCommand(String(cmd)));
  ipcMain.handle('netcon:getpos', () => netcon.getPlayerPos());
  ipcMain.handle('netcon:setpos', (_e, pos: V3, yaw: number, pitch: number) => netcon.setPlayerPos(pos, yaw, pitch));

  // v1.0.0 Local MCP Server (127.0.0.1 only, OFF by default)
  mcpServer.dispatch = (tool, args) =>
    new Promise((resolve, reject) => {
      const w = BrowserWindow.getAllWindows()[0];
      if (!w || w.isDestroyed()) return reject(new Error('No editor window'));
      const reqId = `mcp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const timer = setTimeout(() => {
        pendingMcp.delete(reqId);
        reject(new Error(`Tool "${tool}" timed out`));
      }, 20000);
      pendingMcp.set(reqId, { resolve, reject, timer });
      w.webContents.send('mcp:request', { reqId, tool, args });
    });
  ipcMain.on('mcp:response', (_e, payload: { reqId: string; result: unknown; error?: string }) => {
    const p = pendingMcp.get(payload.reqId);
    if (!p) return;
    pendingMcp.delete(payload.reqId);
    clearTimeout(p.timer);
    if (payload.error) p.reject(new Error(payload.error));
    else p.resolve(payload.result);
  });
  ipcMain.handle('mcp:start', (_e, port?: number) => {
    const s = loadSettings();
    return mcpServer.start(port ?? s.mcpPort ?? 3456);
  });
  ipcMain.handle('mcp:stop', () => mcpServer.stop());
  ipcMain.handle('mcp:status', () => ({ running: mcpServer.running, port: mcpServer.currentPort }));

  // v1.0.0 BSP / PRT Inspector & EntSpy
  ipcMain.handle('bsp:inspect', async (e, mapName?: string) => {
    const s = loadSettings();
    let target = '';
    if (mapName && s.gameDir) {
      const cand = join(s.gameDir, 'maps', `${mapSlug(mapName)}.bsp`);
      if (existsSync(cand)) target = cand;
    }
    if (!target) {
      const w = winOf(e.sender);
      const opts: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        filters: [{ name: 'Source BSP', extensions: ['bsp'] }]
      };
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
      restoreFocus(w);
      if (r.canceled || !r.filePaths.length) return null;
      target = r.filePaths[0];
    }
    const raw = readFileSync(target);
    const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const info = inspectBsp(bytes);
    if (!info) return null;
    const entities = readBspEntities(bytes) ?? '';
    return { path: target, info, entities };
  });
  ipcMain.handle('bsp:patch-entities', async (e, filePath: string, newEntities: string) => {
    try {
      const raw = readFileSync(filePath);
      const patched = patchBspEntities(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), String(newEntities));
      const w = winOf(e.sender);
      const opts: Electron.SaveDialogOptions = {
        defaultPath: filePath.replace(/\.bsp$/i, '_patched.bsp'),
        filters: [{ name: 'Source BSP', extensions: ['bsp'] }]
      };
      const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
      restoreFocus(w);
      if (r.canceled || !r.filePath) return { ok: false, error: 'Cancelled' };
      writeFileSync(r.filePath, patched);
      return { ok: true, path: r.filePath };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  ipcMain.handle('prt:load', async (e, filePath?: string) => {
    let target = filePath && existsSync(filePath) ? filePath : '';
    if (!target && lastCompiledPrtPath && existsSync(lastCompiledPrtPath)) target = lastCompiledPrtPath;
    if (!target) {
      const w = winOf(e.sender);
      const opts: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        filters: [{ name: 'Source Portal File', extensions: ['prt'] }]
      };
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
      restoreFocus(w);
      if (r.canceled || !r.filePaths.length) return null;
      target = r.filePaths[0];
    }
    const text = readFileSync(target, 'utf8');
    return { path: target, data: parsePrtFile(text) };
  });

  // v1.0.0 Asset Studio (PNG->VTF+Normal, OBJ/GLB->studiomdl, WAV cue loop)
  ipcMain.handle('project:import-texture', (_e, req: ImportTextureRequest) => {
    const s = loadSettings();
    if (!s.gameDir) return { ok: false, error: 'No active mod/game folder configured.' };
    const safeName = gameSlug(req.name || 'custom_tex');
    const folder = (req.folder || 'srcoop').replace(/[^a-z0-9_/\-]/gi, '').replace(/^\/+|\/+$/g, '') || 'srcoop';
    const outDir = join(s.gameDir, 'materials', folder);
    mkdirSync(outDir, { recursive: true });
    const rgba = req.rgba instanceof Uint8Array ? req.rgba : new Uint8Array(req.rgba);
    const vtfBytes = encodeVtfAdvanced(req.w, req.h, rgba, {
      format: req.format ?? 'dxt5',
      mipmaps: req.mipmaps !== false
    });
    const vtfFile = join(outDir, `${safeName}.vtf`);
    writeFileSync(vtfFile, vtfBytes);
    const files = [`materials/${folder}/${safeName}.vtf`];
    let bumpLine = '';
    if (req.generateNormal) {
      const nRgba = generateNormalMapRgba(req.w, req.h, rgba, req.normalStrength ?? 2.0);
      const nVtf = encodeVtfAdvanced(req.w, req.h, nRgba, { format: 'dxt1', mipmaps: req.mipmaps !== false, normal: true });
      writeFileSync(join(outDir, `${safeName}_normal.vtf`), nVtf);
      files.push(`materials/${folder}/${safeName}_normal.vtf`);
      bumpLine = `\t"$bumpmap" "${folder}/${safeName}_normal"\n`;
    }
    const surf = (req.surfaceprop || 'concrete').replace(/[^\w]/g, '');
    const matPath = `${folder}/${safeName}`;
    let vmt = '';
    if (req.blendSecondMat?.trim()) {
      vmt =
        `"WorldVertexTransition"\n{\n` +
        `\t"$basetexture" "${matPath}"\n` +
        `\t"$basetexture2" "${req.blendSecondMat.trim().replace(/\\/g, '/').replace(/^materials\//i, '').replace(/\.vmt$/i, '')}"\n` +
        bumpLine +
        `\t"$surfaceprop" "${surf}"\n` +
        `\t"%keywords" "srcoop,blend"\n}\n`;
    } else if (req.decal) {
      vmt =
        `"LightmappedGeneric"\n{\n` +
        `\t"$basetexture" "${matPath}"\n` +
        `\t"$decal" "1"\n\t"$decalscale" "0.25"\n\t"$translucent" "1"\n` +
        `\t"$surfaceprop" "${surf}"\n}\n`;
    } else {
      vmt =
        `"LightmappedGeneric"\n{\n` +
        `\t"$basetexture" "${matPath}"\n` +
        bumpLine +
        `\t"$surfaceprop" "${surf}"\n` +
        `\t"%keywords" "srcoop,custom"\n}\n`;
    }
    writeFileSync(join(outDir, `${safeName}.vmt`), vmt, 'utf8');
    files.push(`materials/${matPath}.vmt`);
    return { ok: true, material: matPath.toUpperCase(), files };
  });

  ipcMain.handle('project:import-model', async (e, req: ImportModelRequest) => {
    const s = loadSettings();
    if (!s.gameDir || !s.binDir) return { ok: false, error: 'Configure Game dir and Bin dir (studiomdl) first.' };
    const ext = process.platform === 'win32' ? '.exe' : '';
    const studiomdl = join(s.binDir, 'studiomdl' + ext);
    if (!existsSync(studiomdl)) return { ok: false, error: `studiomdl${ext} not found in ${s.binDir}` };
    try {
      const bytes = req.bytes instanceof Uint8Array ? req.bytes : new Uint8Array(req.bytes);
      const isGlb = /\.glb$/i.test(req.fileName);
      const mesh = isGlb ? parseGlbMesh(bytes) : parseObjMesh(Buffer.from(bytes).toString('utf8'));
      if (!mesh.triangles.length) return { ok: false, error: 'No triangles found in model file.' };
      const safeName = gameSlug(req.name || req.fileName.replace(/\.(obj|glb)$/i, '') || 'custom_prop');
      const srcDir = join(app.getPath('userData'), 'mdl_build', safeName);
      mkdirSync(srcDir, { recursive: true });
      const smdText = generateSmdReference(mesh, req.scale ?? 32, true);
      const refPath = join(srcDir, `${safeName}.smd`);
      writeFileSync(refPath, smdText, 'utf8');
      const qcText = generateQcFile({
        modelName: `srcoop/${safeName}.mdl`,
        smdRef: `${safeName}.smd`,
        smdPhys: req.staticProp ? undefined : `${safeName}.smd`,
        cdMaterials: `models/srcoop/${safeName}`,
        surfaceProp: req.surfaceprop || 'default',
        staticProp: req.staticProp !== false,
        mass: req.mass ?? 25
      });
      const qcPath = join(srcDir, `${safeName}.qc`);
      writeFileSync(qcPath, qcText, 'utf8');
      // Emit placeholder VMTs for every referenced material name so textures bind cleanly
      const matDir = join(s.gameDir, 'materials', 'models', 'srcoop', safeName);
      mkdirSync(matDir, { recursive: true });
      for (const m of mesh.materials) {
        const vm = join(matDir, `${m}.vmt`);
        if (!existsSync(vm)) {
          writeFileSync(vm, `"VertexLitGeneric"\n{\n\t"$basetexture" "dev/reflectivity_70"\n}\n`, 'utf8');
        }
      }
      const res = await runStep(studiomdl, ['-game', s.gameDir, '-nop4', qcPath], (t) => {
        if (!e.sender.isDestroyed()) e.sender.send('compile-log', t);
      });
      if (res.code !== 0) return { ok: false, error: `studiomdl exited with ${res.code}`, log: res.out };
      return { ok: true, model: `models/srcoop/${safeName}.mdl`, log: res.out };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('project:import-sound', (_e, req: ImportSoundRequest) => {
    const s = loadSettings();
    if (!s.gameDir) return { ok: false, error: 'No active mod/game folder configured.' };
    try {
      const extMatch = /\.(wav|mp3|ogg)$/i.exec(req.name);
      const ext = extMatch ? extMatch[0].toLowerCase() : '.wav';
      const stem = gameSlug(req.name.replace(/\.(wav|mp3|ogg)$/i, '') || 'custom_sound');
      const dir = join(s.gameDir, 'sound', 'srcoop');
      mkdirSync(dir, { recursive: true });
      let data: Uint8Array = req.bytes instanceof Uint8Array ? req.bytes : new Uint8Array(req.bytes);
      if (ext === '.wav' && req.loopCue) data = injectWavLoopCue(data);
      writeFileSync(join(dir, `${stem}${ext}`), data);
      return { ok: true, sound: `srcoop/${stem}${ext}` };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  // v1.0.0 Mod Studio scripts & LUT
  ipcMain.handle('project:save-soundscapes', (_e, fileName: string, entries: SoundscapeDef[]) => {
    const s = loadSettings();
    if (!s.gameDir) return { ok: false, error: 'No active mod/game folder configured.' };
    try {
      const scriptsDir = join(s.gameDir, 'scripts');
      mkdirSync(scriptsDir, { recursive: true });
      const safe = `soundscapes_${gameSlug(fileName || 'custom')}.txt`;
      const outPath = join(scriptsDir, safe);
      writeFileSync(outPath, generateSoundscapesTxt(entries), 'utf8');
      const allFiles = readdirSync(scriptsDir).filter((f) => /^soundscapes_.+\.txt$/i.test(f) && !/manifest/i.test(f));
      writeFileSync(join(scriptsDir, 'soundscapes_manifest.txt'), generateSoundscapesManifest(allFiles.map((f) => `scripts/${f}`)), 'utf8');
      return { ok: true, path: outPath };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('project:save-lut', (_e, cfg: ColorCorrectionCfg) => {
    const s = loadSettings();
    if (!s.gameDir) return { ok: false, error: 'No active mod/game folder configured.' };
    try {
      const dir = join(s.gameDir, 'materials', 'correction');
      mkdirSync(dir, { recursive: true });
      const stem = gameSlug(cfg.name || 'srcoop');
      const outPath = join(dir, `${stem}.raw`);
      writeFileSync(outPath, generateColorCorrectionLut(cfg));
      return { ok: true, path: outPath, filename: `materials/correction/${stem}.raw` };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('project:save-weapon', (_e, cfg: WeaponScriptCfg) => {
    const s = loadSettings();
    if (!s.gameDir) return { ok: false, error: 'No active mod/game folder configured.' };
    try {
      const dir = join(s.gameDir, 'scripts');
      mkdirSync(dir, { recursive: true });
      const cls = cfg.classname.replace(/[^a-z0-9_]/gi, '').toLowerCase() || 'weapon_pistol';
      const outPath = join(dir, `${cls}.txt`);
      writeFileSync(outPath, generateWeaponScript(cfg), 'utf8');
      return { ok: true, path: outPath };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('project:save-skill', (_e, cfg: SkillBalanceCfg) => {
    const s = loadSettings();
    if (!s.gameDir) return { ok: false, error: 'No active mod/game folder configured.' };
    try {
      const dir = join(s.gameDir, 'cfg');
      mkdirSync(dir, { recursive: true });
      const outPath = join(dir, 'skill.cfg');
      writeFileSync(outPath, generateSkillCfg(cfg), 'utf8');
      return { ok: true, path: outPath };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('project:save-captions', async (_e, language: string, entries: CaptionEntry[]) => {
    const s = loadSettings();
    if (!s.gameDir) return { ok: false, error: 'No active mod/game folder configured.' };
    try {
      const dir = join(s.gameDir, 'resource');
      mkdirSync(dir, { recursive: true });
      const lang = (language || 'english').replace(/[^a-z]/gi, '').toLowerCase();
      const txtPath = join(dir, `closecaption_${lang}.txt`);
      writeUtf16LeBom(txtPath, generateCloseCaptionsTxt(lang, entries));
      const ext = process.platform === 'win32' ? '.exe' : '';
      const comp = join(s.binDir, 'captioncompiler' + ext);
      if (s.binDir && existsSync(comp)) {
        const res = await runStep(comp, ['-game', s.gameDir, txtPath], () => {});
        return { ok: true, path: txtPath, compiled: res.code === 0, log: res.out };
      }
      return { ok: true, path: txtPath, compiled: false };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  // v1.0.0 Campaign graph & Batch Compile
  ipcMain.handle('project:campaign-graph', (): CampaignMapNode[] => {
    const info = getProjectInfo();
    if (!info) return [];
    const srcDir = join(info.gameDir, 'maps_src');
    const known = new Set(info.maps.map((m) => m.name.toLowerCase()));
    return info.maps.map((m) => {
      const links: CampaignMapNode['links'] = [];
      const p1 = join(srcDir, `${m.name}.srcoop.json`);
      if (existsSync(p1)) {
        try {
          const sc = normalizeScene(JSON.parse(readFileSync(p1, 'utf8')));
          for (const b of sc.brushes) {
            if (b.ent?.classname === 'trigger_changelevel') {
              const target = (b.ent.props.map ?? '').trim();
              const landmark = (b.ent.props.landmark ?? '').trim();
              if (target) links.push({ targetMap: target, landmark, valid: known.has(target.toLowerCase()) });
            }
          }
        } catch {
          /* skip invalid json */
        }
      }
      return {
        name: m.name,
        chapter: m.chapter,
        title: m.chapterTitle,
        hasJson: m.hasJson,
        hasBsp: m.hasBsp,
        links
      };
    });
  });

  ipcMain.handle('project:batch-compile', async (e) => {
    const info = getProjectInfo();
    if (!info) return { ok: false, results: [] };
    const srcDir = join(info.gameDir, 'maps_src');
    const results: { map: string; ok: boolean; error?: string }[] = [];
    const log = (t: string): void => {
      if (!e.sender.isDestroyed()) e.sender.send('compile-log', t);
    };
    for (const m of info.maps) {
      if (!m.hasJson) continue;
      const jp = join(srcDir, `${m.name}.srcoop.json`);
      if (!existsSync(jp)) continue;
      log(`\n########## Batch Compile: ${m.name} ##########\n`);
      try {
        const sc = normalizeScene(JSON.parse(readFileSync(jp, 'utf8')));
        const vmf = exportVmf(sc, { grid: 16, sealCordon: false });
        const assetRefs = collectSceneAssetRefs(sc);
        const r = await compile({ mapName: m.name, vmf, run: false, packBsp: true, assetRefs }, log);
        results.push({ map: m.name, ok: r.ok, ...(r.ok ? {} : { error: r.leak ? 'LEAK' : 'Compile failed' }) });
      } catch (err) {
        results.push({ map: m.name, ok: false, error: (err as Error).message });
      }
    }
    return { ok: results.every((r) => r.ok), results };
  });

  ipcMain.handle('host:admin', (_e, action: 'kick' | 'role', targetPeerId: string, role?: 'editor' | 'spectator') =>
    hostAdminAction(action, String(targetPeerId), role)
  );
  ipcMain.handle('project:read-raw', (_e, relPath: string) => {
    const s = loadSettings();
    if (!s.gameDir) return null;
    const clean = String(relPath).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.includes('..')) return null;
    const abs = resolveModFileCaseInsensitive(s.gameDir, clean);
    if (!abs) return null;
    const b = readFileSync(abs);
    return b.length <= 8 * 1024 * 1024 ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : null;
  });
  ipcMain.handle('project:write-raw', (_e, relPath: string, data: Uint8Array) => {
    const s = loadSettings();
    if (!s.gameDir) return false;
    const clean = String(relPath).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.includes('..') || !/^(materials|models|sound)\//i.test(clean)) return false;
    const target = join(s.gameDir, clean);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data instanceof Uint8Array ? data : new Uint8Array(data));
    return true;
  });

  ipcMain.handle('file:save', async (e, o: { defaultName: string; filters: FileFilter[]; content: string; path?: string }) => {
    if (o.path) {
      await writeFile(o.path, o.content, 'utf8');
      return o.path;
    }
    const w = winOf(e.sender);
    const opts: Electron.SaveDialogOptions = { defaultPath: o.defaultName, filters: o.filters };
    const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
    restoreFocus(w);
    if (r.canceled || !r.filePath) return null;
    await writeFile(r.filePath, o.content, 'utf8');
    return r.filePath;
  });

  ipcMain.handle('file:open', async (e, o: { filters: FileFilter[] }): Promise<FileResult | null> => {
    const w = winOf(e.sender);
    const opts: Electron.OpenDialogOptions = { properties: ['openFile'], filters: o.filters };
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
    restoreFocus(w);
    if (r.canceled || r.filePaths.length === 0) return null;
    return { path: r.filePaths[0], content: await readFile(r.filePaths[0], 'utf8') };
  });

  ipcMain.handle('path:pick', async (e, kind: 'dir' | 'file') => {
    const w = winOf(e.sender);
    const opts: Electron.OpenDialogOptions =
      kind === 'dir'
        ? { properties: ['openDirectory'] }
        : { properties: ['openFile'], filters: [{ name: 'Executable', extensions: ['exe'] }, { name: 'All', extensions: ['*'] }] };
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
    restoreFocus(w);
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
  });

  ipcMain.handle('settings:get', () => loadSettings());
  ipcMain.handle('settings:set', (_e, s: CompilerSettings) => {
    writeFileSync(settingsPath(), JSON.stringify({ ...DEFAULTS, ...s }, null, 2));
  });
  ipcMain.handle('steam:detect', () => detectSteam());
  ipcMain.handle('game:pick', (e) => pickGameFolder(winOf(e.sender)));
  ipcMain.handle('game:create', (_e, req: string | CreateGameRequest) => createGame(req));

  ipcMain.handle('project:info', () => getProjectInfo());
  ipcMain.handle('project:open-map', async (_e, name: string): Promise<FileResult | null> => {
    const s = loadSettings();
    if (!s.gameDir) return null;
    const slug = mapSlug(name);
    const p1 = join(s.gameDir, 'maps_src', `${slug}.srcoop.json`);
    if (existsSync(p1)) return { path: p1, content: await readFile(p1, 'utf8') };
    const p2 = join(s.gameDir, 'maps_src', `${slug}.json`);
    if (existsSync(p2)) return { path: p2, content: await readFile(p2, 'utf8') };
    return null;
  });
  ipcMain.handle('project:save-map', async (_e, name: string, content: string): Promise<string | null> => {
    const s = loadSettings();
    if (!s.gameDir) return null;
    const slug = mapSlug(name);
    const dir = join(s.gameDir, 'maps_src');
    mkdirSync(dir, { recursive: true });
    const target = join(dir, `${slug}.srcoop.json`);
    await writeFile(target, content, 'utf8');
    return target;
  });
  ipcMain.handle('project:set-start', (_e, name: string, alsoMenuBg: boolean): ProjectInfo | null => {
    const s = loadSettings();
    if (!s.gameDir || !existsSync(s.gameDir)) return null;
    const slug = mapSlug(name);
    writeChapterConfigs(s.gameDir, slug, alsoMenuBg ? slug : undefined);
    return getProjectInfo();
  });
  ipcMain.handle('project:set-chapter', (_e, name: string, chapterNum: number, chapterTitle?: string, alsoMenuBg?: boolean): ProjectInfo | null =>
    setProjectChapter(name, chapterNum, chapterTitle, alsoMenuBg)
  );
  ipcMain.handle('project:workshop-pack', (e) => prepareWorkshopPackage(winOf(e.sender)));
  ipcMain.handle('project:save-preview', (e, pngDataUrl: string) => saveWorkshopPreview(winOf(e.sender), String(pngDataUrl)));
  ipcMain.handle('project:save-chapter-thumb', (_e, chapterNum: number, w: number, h: number, rgba: Uint8Array) =>
    saveChapterThumb(chapterNum, w, h, rgba instanceof Uint8Array ? rgba : new Uint8Array(rgba))
  );
  ipcMain.handle('gui:load', () => loadModGui());
  ipcMain.handle('gui:save', (_e, payload: GuiSavePayload) => saveModGui(payload));
  ipcMain.handle('project:check-changelevels', () => checkProjectChangelevels());
  ipcMain.handle('project:add-landmark', (_e, targetMap: string, landmarkName: string, pos: V3) =>
    addReturnLandmark(String(targetMap), String(landmarkName), pos)
  );
  ipcMain.handle('project:create-mat', (_e, req: CustomMatRequest) => createCustomMaterial(req));
  ipcMain.handle('project:launch-menu', (e) => {
    const s = loadSettings();
    if (!s.gameDir) return false;
    return launchGame(s, null, (t) => {
      if (!e.sender.isDestroyed()) e.sender.send('compile-log', t);
    });
  });

  ipcMain.handle('compile', (e, req: CompileRequest) =>
    compile(req, (t) => {
      if (!e.sender.isDestroyed()) e.sender.send('compile-log', t);
    })
  );
  ipcMain.handle('compile:cancel', () => {
    cancelled = true;
    current?.kill();
  });
  ipcMain.handle('compile:cubemaps', (e, mapName: string) =>
    buildCubemaps(String(mapName), (t) => {
      if (!e.sender.isDestroyed()) e.sender.send('compile-log', t);
    })
  );

  ipcMain.handle('autosave:write', (_e, content: string) => writeFile(autosavePath(), content, 'utf8'));
  ipcMain.handle('autosave:read', async () => {
    try {
      return await readFile(autosavePath(), 'utf8');
    } catch {
      return null;
    }
  });
  ipcMain.handle('autosave:clear', async () => {
    try {
      await unlink(autosavePath());
    } catch {
      /* already gone */
    }
  });

  ipcMain.handle('host:start', (_e, port: number, password: string, initialUpdate?: Uint8Array) =>
    hostStart(port, String(password ?? ''), initialUpdate)
  );
  ipcMain.handle('host:stop', () => hostStop());
}

Menu.setApplicationMenu(null);
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w && !w.isDestroyed()) {
      if (w.isMinimized()) w.restore();
      w.focus();
    }
  });
  app.whenReady().then(() => {
    registerIpc();
    createWindow();
  });
}
app.on('window-all-closed', () => {
  netcon.disconnect();
  mcpServer.stop();
  hostStop();
  app.quit();
});
