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
      const binDir = path.join(root, 'bin');
      const gameDir = path.join(root, g.game);
      if (fs.exists(path.join(binDir, 'vbsp' + ext)) && fs.exists(path.join(gameDir, 'gameinfo.txt'))) {
        let gameExe = path.join(root, g.exe + ext);
        if (!fs.exists(gameExe)) {
          const alt = KNOWN_EXES.map((e) => path.join(root, e + ext)).find((p) => fs.exists(p));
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

  // Picked the bin folder itself: continue from the game root above it.
  let picked = pickedIn;
  if (hasTools(picked) && !hasInfo(picked)) picked = path.dirname(picked);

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
  let exeRoots = [path.dirname(binDir || picked), picked, up];
  if (!binDir) {
    const base = known.find((g) => g.binDir);
    if (!base) {
      notes.push('Compiler tools (vbsp, vvis, vrad) not found. Install "Source SDK Base 2013 Singleplayer" from Steam (Library -> Tools), then try again.');
      return { game: null, notes };
    }
    binDir = base.binDir;
    exeRoots = [path.dirname(base.gameExe), ...exeRoots];
    notes.push(`Compiler tools: using ${base.label}.`);
  } else notes.push(`Compiler tools: ${binDir}`);

  let gameExe = '';
  outer: for (const r of exeRoots) {
    for (const exeName of KNOWN_EXES) {
      const e = path.join(r, exeName + ext);
      if (fs.exists(e)) {
        gameExe = e;
        break outer;
      }
    }
  }
  if (!gameExe) notes.push('Game executable not found: maps will compile, but "Run game" will not launch anything. You can set the exe in Settings -> Advanced.');
  return { game: { label: path.basename(gameDir), binDir, gameDir, gameExe }, notes };
}

export const safeGameName = (s: string): string => s.replace(/[^\w \-]/g, '').trim().slice(0, 40);
export const gameSlug = (s: string): string => safeGameName(s).toLowerCase().replace(/[\s\-]+/g, '_').replace(/^_+|_+$/g, '') || 'my_game';

export interface GameInfoOptions {
  author?: string;
  template?: GameTemplate;
  appId?: number;
  /** Base game folder name (e.g. 'hl2', 'hl2mp', 'episodic'). When set, generates a guaranteed-bootable standalone SearchPaths block. */
  baseGameFolder?: string;
}

/**
 * Generates or updates a `gameinfo.txt` for a standalone Source mod:
 * - If `opts.baseGameFolder` is provided, generates a clean, bootable Source 2013 / HL2 `gameinfo.txt`
 *   with proper `gamebin |all_source_engine_paths|<base>/bin` and VPK mounts so `client.dll`/`server.dll` always load!
 * - Otherwise rewrites `game` and `title` in an existing `gameinfo.txt` string (preserving backward compatibility).
 */
export function makeGameInfo(base: string, title: string, opts?: GameInfoOptions): string {
  const name = safeGameName(title) || 'My Game';
  if (!opts?.baseGameFolder) {
    return base
      .replace(/^(\s*game\s+)"[^"]*"/im, `$1"${name}"`)
      .replace(/^(\s*title\s+)"[^"]*"/im, `$1"${name.toUpperCase()}"`);
  }

  const author = safeGameName(opts.author ?? '') || 'Indie Studio';
  const mp = opts.template === 'coop' || opts.baseGameFolder === 'hl2mp' || opts.baseGameFolder === 'cstrike';
  const appId = opts.appId ?? (mp ? 243750 : 243730);
  const bg = opts.baseGameFolder;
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

/**
 * Generates a ready-to-use Source Engine `.vmt` material file using built-in HL2/SDK base textures
 * tinted with `$color` and configured with real `$surfaceprop` physics & footsteps — zero VTFEdit required!
 */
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
