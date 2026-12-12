import type { CustomMatRequest, GameTemplate, ResolveResult, SteamGame } from './types';

export interface FsLike {
  exists(p: string): boolean;
  listDirs(p: string): string[];
}
export interface PathLike {
  join(...p: string[]): string;
  dirname(p: string): string;
  basename(p: string): string;
}
export interface Env {
  fs: FsLike;
  path: PathLike;
  /** '.exe' on Windows, '' elsewhere. */
  ext: string;
}

/** Steam games that ship vbsp/vvis/vrad. dir = folder under steamapps/common. */
export const STEAM_GAMES = [
  { dir: 'Source SDK Base 2013 Singleplayer', label: 'Source SDK Base 2013 SP', game: 'hl2', exe: 'hl2', appId: 243730 },
  { dir: 'Source SDK Base 2013 Multiplayer', label: 'Source SDK Base 2013 MP', game: 'hl2mp', exe: 'hl2', appId: 243750 },
  { dir: 'Half-Life 2', label: 'Half-Life 2', game: 'hl2', exe: 'hl2', appId: 220 },
  { dir: 'Half-Life 2 Deathmatch', label: 'Half-Life 2: Deathmatch', game: 'hl2mp', exe: 'hl2', appId: 320 },
  { dir: 'Counter-Strike Source', label: 'Counter-Strike: Source', game: 'cstrike', exe: 'hl2', appId: 240 },
  { dir: 'Portal', label: 'Portal', game: 'portal', exe: 'hl2', appId: 400 },
  { dir: 'Team Fortress 2', label: 'Team Fortress 2', game: 'tf', exe: 'hl2', appId: 440 },
  { dir: 'Portal 2', label: 'Portal 2', game: 'portal2', exe: 'portal2', appId: 620 },
  { dir: 'Left 4 Dead 2', label: 'Left 4 Dead 2', game: 'left4dead2', exe: 'left4dead2', appId: 550 },
  { dir: 'Black Mesa', label: 'Black Mesa', game: 'bms', exe: 'bms', appId: 362890 },
  { dir: 'GarrysMod', label: "Garry's Mod", game: 'garrysmod', exe: 'hl2', appId: 4000 }
] as const;

const KNOWN_EXES = ['hl2', 'hl2_win64', 'tf_win64', 'cstrike_win64', 'portal2', 'left4dead2', 'bms', 'gmod'];

/** Installed Steam games with Source tools, then every sourcemod (built with the best available tools). */
export function findGames(libs: string[], env: Env): SteamGame[] {
  const { fs, path, ext } = env;
  const games: SteamGame[] = [];
  for (const lib of libs)
    for (const g of STEAM_GAMES) {
      const root = path.join(lib, 'steamapps', 'common', g.dir);
      const binCandidates = [path.join(root, 'bin'), path.join(root, 'bin', 'x64')];
      const binDir = binCandidates.find((b) => fs.exists(path.join(b, 'vbsp' + ext))) ?? '';
      // For SDK 2013 SP, prefer episodic or sourcetest if hl2 has no client.dll, but gameinfo.txt is in hl2/episodic/sourcetest
      const gameDir = path.join(root, g.game);
      if (binDir && fs.exists(path.join(gameDir, 'gameinfo.txt'))) {
        let gameExe = path.join(root, g.exe + ext);
        if (!fs.exists(gameExe)) {
          const alt = [
            ...KNOWN_EXES.map((e) => path.join(root, e + ext)),
            ...KNOWN_EXES.map((e) => path.join(root, 'bin', 'win64', e + ext))
          ].find((p) => fs.exists(p));
          if (alt) gameExe = alt;
        }
        games.push({ label: g.label, binDir, gameDir, gameExe, appId: g.appId });
      }
    }
  const base = games[0];
  if (!base) return games;
  for (const lib of libs) {
    const mods = path.join(lib, 'steamapps', 'sourcemods');
    for (const name of fs.listDirs(mods)) {
      const gameDir = path.join(mods, name);
      if (fs.exists(path.join(gameDir, 'gameinfo.txt')))
        games.push({ label: `Mod: ${name}`, binDir: base.binDir, gameDir, gameExe: base.gameExe, appId: base.appId });
    }
  }
  return games;
}

/**
 * Works out the three paths from any folder the user picks: the Steam game root, its bin folder,
 * a game folder (hl2, my own mod...) or a folder that contains one. Falls back to the tools of an installed base game.
 */
export function resolveGameFolder(pickedIn: string, env: Env, known: SteamGame[]): ResolveResult {
  const { fs, path, ext } = env;
  const notes: string[] = [];
  const hasInfo = (d: string): boolean => fs.exists(path.join(d, 'gameinfo.txt'));
  const hasTools = (d: string): boolean => fs.exists(path.join(d, 'vbsp' + ext));

  let picked = pickedIn;
  if (hasTools(picked) && !hasInfo(picked)) {
    picked = path.dirname(picked);
    if (path.basename(picked).toLowerCase() === 'bin') picked = path.dirname(picked);
  }

  let gameDir = '';
  if (hasInfo(picked)) gameDir = picked;
  else {
    const subs = fs.listDirs(picked).filter((n) => hasInfo(path.join(picked, n)));
    if (subs.length) {
      const wanted: string[] = STEAM_GAMES.map((g) => g.game);
      const best = subs.find((n) => wanted.includes(n)) ?? subs[0];
      gameDir = path.join(picked, best);
      if (subs.length > 1) notes.push(`Several game folders found (${subs.join(', ')}). Using "${best}".`);
    }
  }
  if (!gameDir) {
    notes.push('No gameinfo.txt here. Pick the folder of your game or mod (the one that contains gameinfo.txt), or its Steam game folder.');
    return { game: null, notes };
  }
  notes.push(`Game folder: ${gameDir}`);

  const up = path.dirname(gameDir);
  const binCandidates = [
    path.join(picked, 'bin'),
    path.join(picked, 'bin', 'x64'),
    path.join(up, 'bin'),
    path.join(up, 'bin', 'x64'),
    path.join(path.dirname(up), 'bin'),
    picked
  ];
  let binDir = binCandidates.find(hasTools) ?? '';
  let exeRoots = [path.dirname(binDir || picked), path.dirname(path.dirname(binDir || picked)), picked, up];
  let matchedAppId: number | undefined;
  if (!binDir) {
    const base = known.find((g) => g.binDir);
    if (!base) {
      notes.push('Compiler tools (vbsp, vvis, vrad) not found. Install "Source SDK Base 2013 Singleplayer" from Steam (Library -> Tools), then try again.');
      return { game: null, notes };
    }
    binDir = base.binDir;
    matchedAppId = base.appId;
    exeRoots = [path.dirname(base.gameExe), ...exeRoots];
    notes.push(`Compiler tools: using ${base.label}.`);
  } else notes.push(`Compiler tools: ${binDir}`);

  let gameExe = '';
  outer: for (const r of exeRoots) {
    for (const sub of ['', path.join('bin', 'win64')]) {
      const dir = sub ? path.join(r, sub) : r;
      for (const exeName of KNOWN_EXES) {
        const e = path.join(dir, exeName + ext);
        if (fs.exists(e)) {
          gameExe = e;
          break outer;
        }
      }
    }
  }
  if (!gameExe) notes.push('Game executable not found: maps will compile, but "Run game" will not launch anything. You can set the exe in Settings -> Advanced.');
  return { game: { label: path.basename(gameDir), binDir, gameDir, gameExe, appId: matchedAppId }, notes };
}

export const safeGameName = (s: string): string => s.replace(/[^\w \-]/g, '').trim().slice(0, 40);
export const gameSlug = (s: string): string => safeGameName(s).toLowerCase().replace(/[\s\-]+/g, '_').replace(/^_+|_+$/g, '') || 'my_game';

export interface GameInfoOptions {
  author?: string;
  template?: GameTemplate;
  appId?: number;
  /** Base game folder name (e.g. 'hl2', 'hl2mp', 'episodic', 'cstrike', 'portal'). */
  baseGameFolder?: string;
}

/** Extracts `SteamAppId` from a `gameinfo.txt` string, if present. */
export function parseSteamAppId(gameInfoText: string): number | null {
  const m = gameInfoText.match(/^\s*SteamAppId\s+(\d+)/im);
  return m ? Number(m[1]) : null;
}

/**
 * Adapts an existing base game's `gameinfo.txt` (preserving its exact SteamAppId, 64-bit/Anniversary mounts,
 * episodic/hl2_complete/VPK entries!) or generates a clean fallback when `base` is empty.
 *
 * CRITICAL FOR PREVENTING "Engine Error: Could not load library client":
 * 1. Preserves the base game's real `SteamAppId` and VPK search paths that match its `client.dll` / `server.dll`.
 * 2. Rewrites any `|gameinfo_path|` references in the base game's `SearchPaths` to `|all_source_engine_paths|<baseFolder>/...`
 *    so moving `gameinfo.txt` into `sourcemods/<mod>` never breaks relative mounts!
 * 3. Prepends `game+mod+mod_write+default_write_path |gameinfo_path|.` and `gamebin |gameinfo_path|bin` at the top of `SearchPaths`.
 */
export function makeGameInfo(base: string, title: string, opts?: GameInfoOptions): string {
  const name = safeGameName(title) || 'My Game';
  if (!opts?.baseGameFolder) {
    return base
      .replace(/^(\s*game\s+)"[^"]*"/im, `$1"${name}"`)
      .replace(/^(\s*title\s+)"[^"]*"/im, `$1"${name.toUpperCase()}"`);
  }

  const bg = opts.baseGameFolder;
  const author = safeGameName(opts.author ?? '') || 'Indie Developer';

  // When actual base gameinfo.txt content is provided, adapt it losslessly!
  if (base && /SearchPaths/i.test(base)) {
    let out = base
      .replace(/^(\s*game\s+)"[^"]*"/im, `$1"${name}"`)
      .replace(/^(\s*title\s+)"[^"]*"/im, `$1"${name.toUpperCase()}"`);

    // Rewrite relative |gameinfo_path| mounts inside SearchPaths to |all_source_engine_paths|<bg>
    out = out.replace(/\|gameinfo_path\|\.\.[\\/]?/gi, '|all_source_engine_paths|');
    out = out.replace(/\|gameinfo_path\|\.(?=["\s\r\n]|$)/gi, `|all_source_engine_paths|${bg}`);
    out = out.replace(/\|gameinfo_path\|/gi, `|all_source_engine_paths|${bg}/`);

    // Inject our mod's own root and bin right at the start of SearchPaths {
    const modHeader =
      `\t\t\tgame+mod+mod_write+default_write_path\t|gameinfo_path|.\n` +
      `\t\t\tgamebin\t\t\t\t|gameinfo_path|bin\n` +
      `\t\t\tgamebin\t\t\t\t|all_source_engine_paths|${bg}/bin\n`;
    out = out.replace(/(SearchPaths\s*\{[\r\n]+)/i, `$1${modHeader}`);
    return out;
  }

  // Fallback synthetic gameinfo.txt when base text isn't supplied (e.g. unit tests)
  const mp = opts.template === 'coop' || bg === 'hl2mp' || bg === 'cstrike';
  const appId = opts.appId ?? (mp ? 243750 : 243730);
  const gameType = mp ? 'multiplayer_only' : 'singleplayer_only';

  const extraMounts =
    bg !== 'hl2'
      ? `\t\t\tgame+mod\t\t\t|all_source_engine_paths|${bg}/${bg}_pak.vpk\n` +
        `\t\t\tgame\t\t\t\t|all_source_engine_paths|${bg}/${bg}_textures.vpk\n` +
        `\t\t\tgame\t\t\t\t|all_source_engine_paths|${bg}/${bg}_sound_misc.vpk\n` +
        `\t\t\tgame\t\t\t\t|all_source_engine_paths|${bg}/${bg}_misc.vpk\n` +
        `\t\t\tgame\t\t\t\t|all_source_engine_paths|${bg}\n`
      : '';

  return (
    `"GameInfo"\n{\n` +
    `\tgame\t\t"${name}"\n` +
    `\ttitle\t\t"${name.toUpperCase()}"\n` +
    `\tdeveloper\t"${author}"\n` +
    `\ttype\t\t${gameType}\n` +
    `\ticon\t\t"resource/game"\n\n` +
    `\tFileSystem\n\t{\n` +
    `\t\tSteamAppId\t\t\t\t${appId}\n` +
    `\t\tSearchPaths\n\t\t{\n` +
    `\t\t\tgame+mod+mod_write+default_write_path\t|gameinfo_path|.\n` +
    `\t\t\tgamebin\t\t\t\t|gameinfo_path|bin\n` +
    `\t\t\tgamebin\t\t\t\t|all_source_engine_paths|${bg}/bin\n` +
    extraMounts +
    `\t\t\tgame_lv\t\t\t\t|all_source_engine_paths|hl2/hl2_lv.vpk\n` +
    `\t\t\tgame\t\t\t\t|all_source_engine_paths|hl2/hl2_sound_vo_english.vpk\n` +
    `\t\t\tgame\t\t\t\t|all_source_engine_paths|hl2/hl2_pak.vpk\n` +
    `\t\t\tgame\t\t\t\t|all_source_engine_paths|hl2/hl2_textures.vpk\n` +
    `\t\t\tgame\t\t\t\t|all_source_engine_paths|hl2/hl2_sound_misc.vpk\n` +
    `\t\t\tgame\t\t\t\t|all_source_engine_paths|hl2/hl2_misc.vpk\n` +
    `\t\t\tplatform\t\t\t|all_source_engine_paths|platform/platform_misc.vpk\n` +
    `\t\t\tgame\t\t\t\t|all_source_engine_paths|hl2\n` +
    `\t\t\tplatform\t\t\t|all_source_engine_paths|platform\n` +
    `\t\t}\n` +
    `\t}\n}\n`
  );
}

function hexToRgbFloat(hex: string): [string, string, string] {
  const m = hex.trim().replace(/^#/, '');
  const n = /^[0-9a-f]{6}$/i.test(m) ? parseInt(m, 16) : 0xcccccc;
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return [r.toFixed(3), g.toFixed(3), b.toFixed(3)];
}

export function makeCustomVmt(req: CustomMatRequest): string {
  const [r, g, b] = hexToRgbFloat(req.color);
  const surf = (req.surfaceprop || 'concrete').replace(/[^\w]/g, '');
  if (req.pattern === 'neon') {
    return (
      `"UnlitGeneric"\n{\n` +
      `\t"$basetexture" "lights/white001"\n` +
      `\t"$color" "[${r} ${g} ${b}]"\n` +
      `\t"$surfaceprop" "${surf}"\n` +
      `\t"%keywords" "srcoop,custom,neon"\n}\n`
    );
  }
  if (req.pattern === 'glass') {
    return (
      `"LightmappedGeneric"\n{\n` +
      `\t"$basetexture" "lights/white001"\n` +
      `\t"$color" "[${r} ${g} ${b}]"\n` +
      `\t"$translucent" "1"\n` +
      `\t"$alpha" "0.42"\n` +
      `\t"$envmap" "env_cubemap"\n` +
      `\t"$envmaptint" "[0.25 0.25 0.25]"\n` +
      `\t"$surfaceprop" "glass"\n` +
      `\t"%keywords" "srcoop,custom,glass"\n}\n`
    );
  }
  const baseTex =
    req.pattern === 'grid'
      ? 'dev/graygrid'
      : req.pattern === 'brick'
        ? 'brick/brickwall003a'
        : req.pattern === 'metal'
          ? 'metal/metalwall001a'
          : 'dev/reflectivity_90b';
  const envmap = req.pattern === 'metal' ? `\t"$envmap" "env_cubemap"\n\t"$envmaptint" "[0.15 0.15 0.15]"\n` : '';
  return (
    `"LightmappedGeneric"\n{\n` +
    `\t"$basetexture" "${baseTex}"\n` +
    `\t"$color" "[${r} ${g} ${b}]"\n` +
    envmap +
    `\t"$surfaceprop" "${surf}"\n` +
    `\t"%keywords" "srcoop,custom"\n}\n`
  );
}
