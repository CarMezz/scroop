import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron';
import { spawn, ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import * as Y from 'yjs';
import { parsePointfile } from '../shared/pointfile';
import type { CompileRequest, CompileResult, CompilerSettings, FileFilter, FileResult, HostInfo, Preset, SteamGame, V3 } from '../shared/types';

// ---------- window ----------

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1500,
    height: 900,
    backgroundColor: '#1d1d1d',
    title: 'SrcCoop Blockout',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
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

// ---------- Steam auto-detect ----------

const STEAM_GAMES: { dir: string; label: string; game: string; exe: string }[] = [
  { dir: 'Half-Life 2', label: 'Half-Life 2', game: 'hl2', exe: 'hl2.exe' },
  { dir: 'Half-Life 2 Deathmatch', label: 'Half-Life 2: Deathmatch', game: 'hl2mp', exe: 'hl2.exe' },
  { dir: 'Source SDK Base 2013 Singleplayer', label: 'Source SDK Base 2013 SP', game: 'hl2', exe: 'hl2.exe' },
  { dir: 'Source SDK Base 2013 Multiplayer', label: 'Source SDK Base 2013 MP', game: 'hl2mp', exe: 'hl2.exe' },
  { dir: 'Counter-Strike Source', label: 'Counter-Strike: Source', game: 'cstrike', exe: 'hl2.exe' }
];

function steamLibraries(): string[] {
  const roots = new Set<string>();
  const pf = [process.env['ProgramFiles(x86)'], process.env['ProgramFiles'], 'C:\\Program Files (x86)', 'C:\\Program Files'];
  for (const p of pf) if (p) roots.add(join(p, 'Steam'));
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

function detectSteam(): SteamGame[] {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const found: SteamGame[] = [];
  for (const lib of steamLibraries())
    for (const g of STEAM_GAMES) {
      const root = join(lib, 'steamapps', 'common', g.dir);
      const binDir = join(root, 'bin');
      const gameDir = join(root, g.game);
      if (existsSync(join(binDir, 'vbsp' + ext)) && existsSync(join(gameDir, 'gameinfo.txt')))
        found.push({ label: g.label, binDir, gameDir, gameExe: join(root, g.exe) });
    }
  return found;
}

// ---------- compile & run ----------

let current: ChildProcess | null = null;
let cancelled = false;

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
const mapSlug = (n: string): string => n.toLowerCase().replace(/[^a-z0-9_]/g, '_') || 'srcoop_map';

interface PresetDef {
  vvis: string[] | null; // null = skip vvis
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

function launchGame(s: CompilerSettings, name: string, log: (t: string) => void): void {
  if (!s.gameExe || !existsSync(s.gameExe)) {
    log('Game exe is not set, skipping launch.\n');
    return;
  }
  const g = spawn(s.gameExe, ['-game', s.gameDir, ...splitArgs(s.launchArgs), '+map', name], {
    cwd: dirname(s.gameExe),
    detached: true,
    stdio: 'ignore'
  });
  g.on('error', (err) => log(`Launch failed: ${err.message}\n`));
  g.unref();
  log(`Launching game: +map ${name}\n`);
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

  const ext = process.platform === 'win32' ? '.exe' : '';
  const tools = ['vbsp', 'vvis', 'vrad'].map((n) => join(s.binDir, n + ext));
  if (!s.binDir || !s.gameDir || tools.some((t) => !existsSync(t))) {
    log('Set "Bin dir" (with vbsp/vvis/vrad) and "Game dir" in Settings first (Settings -> Auto-detect Steam).\n');
    return fail;
  }
  if (!existsSync(join(s.gameDir, 'gameinfo.txt'))) {
    log('gameinfo.txt not found in Game dir.\n');
    return fail;
  }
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
  const mapsDir = join(s.gameDir, 'maps');
  mkdirSync(mapsDir, { recursive: true });
  copyFileSync(base + '.bsp', join(mapsDir, name + '.bsp'));
  log(`\n=== Done in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${join(mapsDir, name + '.bsp')} ===\n`);
  if (req.run) launchGame(s, name, log);
  return { ok: true, leak: null };
}

// ---------- embedded co-op server ----------
// Binary frames: 0 = Yjs update, 1 = awareness JSON, 2 = chat JSON, 3 = ping JSON, 4 = hello JSON (client only).

let wss: WebSocketServer | null = null;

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
}

const PROTOCOL = 2;

function hostStart(port: number, password: string): Promise<HostInfo> {
  hostStop();
  return new Promise((resolve, reject) => {
    const doc = new Y.Doc();
    const server = new WebSocketServer({ host: '0.0.0.0', port, maxPayload: 16 * 1024 * 1024 });
    const authed = new WeakSet<WebSocket>();
    server.on('error', (err) => reject(err));
    server.on('listening', () => {
      wss = server;
      resolve({ port, ips: localIps() });
    });
    server.on('connection', (ws) => {
      ws.on('error', () => ws.terminate());
      const admit = (): void => {
        authed.add(ws);
        ws.send(frame(0, Y.encodeStateAsUpdate(doc)), { binary: true });
      };
      // Anyone who never says hello is dropped (also covers a password-less port scan).
      const timer = setTimeout(() => {
        if (!authed.has(ws)) ws.close(4001, 'no hello');
      }, 4000);
      ws.on('close', () => clearTimeout(timer));
      ws.on('message', (data, isBinary) => {
        if (!isBinary) return;
        const buf = data as Buffer;
        if (buf.length < 1) return;
        if (buf[0] === 4) {
          if (authed.has(ws)) return;
          try {
            const h = JSON.parse(buf.subarray(1).toString('utf8')) as { pw?: string; v?: number };
            if (h.v !== PROTOCOL) return void ws.close(4002, 'version');
            if (password && h.pw !== password) return void ws.close(4001, 'password');
            clearTimeout(timer);
            admit();
          } catch {
            ws.close(4001, 'bad hello');
          }
          return;
        }
        if (!authed.has(ws) || buf[0] > 3) return;
        if (buf[0] === 0) {
          try {
            Y.applyUpdate(doc, new Uint8Array(buf.buffer, buf.byteOffset + 1, buf.length - 1));
          } catch {
            return;
          }
        }
        for (const c of server.clients) if (c !== ws && c.readyState === 1 && authed.has(c)) c.send(buf, { binary: true });
      });
    });
  });
}

// ---------- IPC ----------

const autosavePath = (): string => join(app.getPath('userData'), 'autosave.srcoop.json');

function registerIpc(): void {
  const winOf = (sender: Electron.WebContents): BrowserWindow | null => BrowserWindow.fromWebContents(sender);

  ipcMain.handle('file:save', async (e, o: { defaultName: string; filters: FileFilter[]; content: string; path?: string }) => {
    if (o.path) {
      await writeFile(o.path, o.content, 'utf8');
      return o.path;
    }
    const w = winOf(e.sender);
    const opts: Electron.SaveDialogOptions = { defaultPath: o.defaultName, filters: o.filters };
    const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return null;
    await writeFile(r.filePath, o.content, 'utf8');
    return r.filePath;
  });

  ipcMain.handle('file:open', async (e, o: { filters: FileFilter[] }): Promise<FileResult | null> => {
    const w = winOf(e.sender);
    const opts: Electron.OpenDialogOptions = { properties: ['openFile'], filters: o.filters };
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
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
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
  });

  ipcMain.handle('settings:get', () => loadSettings());
  ipcMain.handle('settings:set', (_e, s: CompilerSettings) => {
    writeFileSync(settingsPath(), JSON.stringify({ ...DEFAULTS, ...s }, null, 2));
  });
  ipcMain.handle('steam:detect', () => detectSteam());

  ipcMain.handle('compile', (e, req: CompileRequest) =>
    compile(req, (t) => {
      if (!e.sender.isDestroyed()) e.sender.send('compile-log', t);
    })
  );
  ipcMain.handle('compile:cancel', () => {
    cancelled = true;
    current?.kill();
  });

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

  ipcMain.handle('host:start', (_e, port: number, password: string) => hostStart(port, String(password ?? '')));
  ipcMain.handle('host:stop', () => hostStop());
}

Menu.setApplicationMenu(null);
app.whenReady().then(() => {
  registerIpc();
  createWindow();
});
app.on('window-all-closed', () => {
  hostStop();
  app.quit();
});
