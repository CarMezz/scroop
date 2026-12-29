import { Socket } from 'node:net';
import { fromSource, toSource, V3 } from '../shared/types';

/**
 * Source Engine `-netconport` TCP remote console bridge.
 * Connects strictly to localhost (`127.0.0.1`) so SrcCoop can sync camera, hot-reload maps,
 * run live debug commands, and orchestrate true HDR+LDR `buildcubemaps` without guessing timers.
 */
export class NetconBridge {
  private sock: Socket | null = null;
  private connected = false;
  private port = 21215;
  private buffer = '';
  private waiters: { re: RegExp; resolve: (line: string | null) => void; timer: NodeJS.Timeout }[] = [];
  onLog: (text: string) => void = () => {};

  get isConnected(): boolean {
    return this.connected && !!this.sock;
  }

  get currentPort(): number {
    return this.port;
  }

  connect(port = 21215, host = '127.0.0.1', timeoutMs = 2500): Promise<boolean> {
    this.disconnect();
    this.port = Math.max(1024, Math.min(65535, Math.floor(port)));
    return new Promise((resolve) => {
      const sock = new Socket();
      let settled = false;
      const done = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        if (!ok) sock.destroy();
        resolve(ok);
      };
      sock.setTimeout(timeoutMs);
      sock.on('timeout', () => {
        if (!this.connected) done(false);
      });
      sock.on('connect', () => {
        sock.setTimeout(0);
        this.sock = sock;
        this.connected = true;
        this.onLog(`[netcon] Connected to ${host}:${this.port}\n`);
        done(true);
      });
      sock.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        this.onLog(text);
        this.buffer += text;
        const lines = this.buffer.split(/\r?\n/);
        this.buffer = lines.pop() ?? '';
        for (const line of lines) {
          for (let i = this.waiters.length - 1; i >= 0; i--) {
            const w = this.waiters[i];
            if (w.re.test(line)) {
              clearTimeout(w.timer);
              this.waiters.splice(i, 1);
              w.resolve(line);
            }
          }
        }
      });
      sock.on('error', (err) => {
        if (!this.connected) {
          this.onLog(`[netcon] Connection failed: ${err.message}\n`);
          done(false);
        }
      });
      sock.on('close', () => {
        if (this.sock === sock) {
          this.sock = null;
          this.connected = false;
          for (const w of this.waiters) {
            clearTimeout(w.timer);
            w.resolve(null);
          }
          this.waiters = [];
          this.onLog('[netcon] Disconnected\n');
        }
      });
      sock.connect(this.port, host);
    });
  }

  disconnect(): void {
    if (this.sock) {
      this.sock.destroy();
      this.sock = null;
    }
    this.connected = false;
    this.buffer = '';
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      w.resolve(null);
    }
    this.waiters = [];
  }

  sendCommand(cmd: string): boolean {
    if (!this.isConnected || !this.sock) return false;
    const clean = cmd.replace(/[\r\n]/g, ' ').trim();
    if (!clean) return false;
    this.sock.write(`${clean}\n`);
    return true;
  }

  waitFor(pattern: RegExp, timeoutMs = 4000): Promise<string | null> {
    if (!this.isConnected) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) this.waiters.splice(idx, 1);
        resolve(null);
      }, timeoutMs);
      this.waiters.push({ re: pattern, resolve, timer });
    });
  }

  async getPlayerPos(): Promise<{ pos: V3; yaw: number; pitch: number } | null> {
    if (!this.isConnected) return null;
    const waiter = this.waitFor(/setpos\s+[-+]?[\d.]+\s+[-+]?[\d.]+\s+[-+]?[\d.]+/i, 2000);
    this.sendCommand('getpos');
    const line = await waiter;
    if (!line) return null;
    const mp = /setpos\s+([-+]?[\d.]+)\s+([-+]?[\d.]+)\s+([-+]?[\d.]+)/i.exec(line);
    if (!mp) return null;
    const pos = fromSource([Number(mp[1]), Number(mp[2]), Number(mp[3])]);
    const ma = /setang\s+([-+]?[\d.]+)\s+([-+]?[\d.]+)/i.exec(line);
    const pitchSrc = ma ? Number(ma[1]) : 0;
    const yawSrc = ma ? Number(ma[2]) : 0;
    // Source yaw 0 = +X, 90 = +Y (-Z in Three). Editor yaw 0 = -Z.
    const yaw = ((yawSrc - 90) * Math.PI) / 180;
    const pitch = (-pitchSrc * Math.PI) / 180;
    return { pos, yaw, pitch };
  }

  setPlayerPos(pos: V3, yaw: number, pitch: number): boolean {
    const sp = toSource(pos);
    const pitchSrc = Math.round(((-pitch * 180) / Math.PI) * 100) / 100;
    const yawSrc = Math.round((((yaw * 180) / Math.PI) + 90) * 100) / 100;
    return this.sendCommand(`sv_cheats 1; noclip 1; setpos ${sp[0]} ${sp[1]} ${sp[2]}; setang ${pitchSrc} ${yawSrc} 0`);
  }

  /**
   * Orchestrates a complete HDR + LDR `buildcubemaps` sequence over `-netconport`,
   * waiting for engine completion echoes instead of blind timers.
   */
  async buildCubemapsHdrLdr(mapSlug: string, log: (t: string) => void): Promise<boolean> {
    if (!this.isConnected) return false;
    const marker = `__SRCOOP_CM_${Date.now()}__`;
    log(`[netcon] Baking HDR + LDR cubemaps for ${mapSlug}...\n`);
    this.sendCommand('sv_cheats 1');
    this.sendCommand('mat_specular 0');
    this.sendCommand('mat_hdr_level 2');
    this.sendCommand(`map ${mapSlug}`);
    await new Promise((r) => setTimeout(r, 3000));
    const hdrDone = this.waitFor(new RegExp(`${marker}_HDR`), 45000);
    this.sendCommand(`buildcubemaps; echo ${marker}_HDR`);
    await hdrDone;
    log('[netcon] HDR cubemaps complete, running LDR pass...\n');
    this.sendCommand('mat_hdr_level 0');
    const ldrDone = this.waitFor(new RegExp(`${marker}_LDR`), 45000);
    this.sendCommand(`buildcubemaps; echo ${marker}_LDR`);
    await ldrDone;
    this.sendCommand('mat_hdr_level 2');
    this.sendCommand('mat_specular 1');
    this.sendCommand(`map ${mapSlug}`);
    log('[netcon] Cubemaps baked (HDR + LDR) and map reloaded!\n');
    return true;
  }
}
