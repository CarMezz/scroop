import * as Y from 'yjs';
import type { Peer, PeerPlaytestState, V3 } from '../shared/types';

export type LocalState = Pick<Peer, 'pos' | 'yaw' | 'pitch' | 'sel'> & { playtest?: PeerPlaytestState };
type Wire = LocalState & { id: string; name: string; color: string; role?: Peer['role'] };
export interface PingWire { name: string; color: string; pos: V3 }
export interface PlaytestEventWire {
  from: string;
  name: string;
  color: string;
  kind: 'use' | 'door' | 'break' | 'shoot' | 'trigger';
  targetId?: string;
  pos?: V3;
  endPos?: V3;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
export const PROTOCOL = 3;

export function encodeFrame(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(payload.length + 1);
  out[0] = type;
  out.set(payload, 1);
  return out;
}

const validV3 = (v: unknown): v is V3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const safeColor = (c: unknown): string => (typeof c === 'string' && /^hsl\(\d{1,3}, \d{1,3}%, \d{1,3}%\)$/.test(c) ? c : 'hsl(200, 70%, 60%)');

/**
 * Wire format: 1 type byte + payload.
 * 0 = Yjs incremental update
 * 1 = awareness JSON
 * 2 = chat JSON
 * 3 = ping JSON
 * 4 = hello JSON (client -> server only)
 * 5 = authoritative initial Yjs snapshot from server -> client on admit
 *
 * RECONNECT SAFETY:
 * - While `synced === false` (guest waiting for initial room state), NO local Yjs updates
 *   are ever transmitted to the server.
 * - Right before applying the server's initial state (`type 5` or first `type 0`),
 *   `onPrepareFreshDoc()` creates and attaches a brand-new `Y.Doc` (instead of `.clear()`ing
 *   the old `Y.Doc`!), guaranteeing ZERO CRDT tombstones and ZERO map deletion on reconnect!
 */
export class Collab {
  onStatus: (s: string) => void = () => {};
  onChat: (from: string, text: string) => void = () => {};
  onPeers: (p: Peer[]) => void = () => {};
  onPing: (p: PingWire) => void = () => {};
  onPresence: (kind: 'join' | 'leave', peer: Peer) => void = () => {};
  onPlaytestEvent: (ev: PlaytestEventWire) => void = () => {};
  onAssetData: (rel: string, data: Uint8Array) => void = () => {};
  onRoleChange: (role: 'host' | 'editor' | 'spectator') => void = () => {};
  role: 'host' | 'editor' | 'spectator' = 'editor';
  /**
   * Called right before the initial host snapshot is applied when joining or reconnecting.
   * Must return a brand-new `Y.Doc` wired to the viewport (never `.clear()` an existing synced doc!).
   */
  onPrepareFreshDoc: () => Y.Doc = () => this.doc;
  connected = false;
  isJoinSession = false;
  autoReconnect = true;
  name = 'Player';
  private isHostSession = false;

  private doc!: Y.Doc;
  private onDocUpdate: (update: Uint8Array, origin: unknown) => void;
  private getLocal: () => LocalState;
  private ws: WebSocket | null = null;
  private peers = new Map<string, Peer>();
  private timer = 0;
  private reconnectTimer = 0;
  private reconnectAttempts = 0;
  private manualClose = false;
  private lastUrl = '';
  private lastPass = '';
  private id = Math.random().toString(36).slice(2, 10);
  readonly color = `hsl(${Math.floor(Math.random() * 360)}, 70%, 60%)`;
  private lastSent = '';
  private lastBeat = 0;
  private synced = false;

  constructor(doc: Y.Doc, getLocal: () => LocalState) {
    this.getLocal = getLocal;
    this.onDocUpdate = (update: Uint8Array, origin: unknown) => {
      // CRITICAL: never emit local updates while waiting for initial server sync!
      if (origin !== 'remote' && origin !== 'local-init' && this.synced && this.connected) {
        this.send(0, update);
      }
    };
    this.setDoc(doc);
  }

  /** Rebinds Collab to a fresh Y.Doc (used when starting a new map or joining/reconnecting to a room). */
  setDoc(next: Y.Doc): void {
    if (this.doc === next) return;
    if (this.doc) this.doc.off('update', this.onDocUpdate);
    this.doc = next;
    this.doc.on('update', this.onDocUpdate);
  }

  get currentDoc(): Y.Doc {
    return this.doc;
  }

  get canReconnect(): boolean {
    return !this.connected && !!this.lastUrl && this.isJoinSession;
  }

  get peerList(): Peer[] {
    return [...this.peers.values()];
  }

  /** join = true replaces the local scene with the host's (using a fresh Y.Doc once the host accepts us). */
  connect(url: string, name: string, password: string, join: boolean, isRetry = false): void {
    this.clearReconnectTimer();
    this.closeSocketOnly();
    this.manualClose = false;
    if (!isRetry) this.reconnectAttempts = 0;
    this.lastUrl = url;
    this.lastPass = password;
    this.isJoinSession = join;
    this.isHostSession = !join;
    this.role = join ? 'editor' : 'host';
    this.name = name.trim().slice(0, 16) || 'Player';
    this.synced = !join;
    this.onStatus(isRetry ? `reconnecting (${this.reconnectAttempts})...` : 'connecting...');
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.onStatus('bad address');
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.reconnectAttempts = 0;
      this.send(4, enc.encode(JSON.stringify({ pw: password, v: PROTOCOL, isHost: this.isHostSession })));
      if (!join) this.send(0, Y.encodeStateAsUpdate(this.doc));
      window.clearInterval(this.timer);
      this.timer = window.setInterval(() => this.tick(), 100);
      this.onStatus(join ? `syncing: ${url}` : `hosting: ${url}`);
    };
    ws.onmessage = (ev) => this.recv(new Uint8Array(ev.data as ArrayBuffer));
    ws.onerror = () => {
      if (!this.connected) this.onStatus('connection error');
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      const fatal = ev.code === 4001 || ev.code === 4002;
      const reason =
        ev.code === 4001 ? 'wrong password' :
        ev.code === 4002 ? 'incompatible version' :
        ev.code === 4004 ? 'kicked by host' :
        'disconnected';
      this.cleanup(reason);
      if (!this.manualClose && !fatal && this.autoReconnect && this.isJoinSession && this.lastUrl && this.reconnectAttempts < 6) {
        this.reconnectAttempts++;
        const delay = Math.min(8000, 1200 * this.reconnectAttempts);
        this.onStatus(`disconnected — auto-reconnecting in ${(delay / 1000).toFixed(1)}s...`);
        this.reconnectTimer = window.setTimeout(() => {
          this.connect(this.lastUrl, this.name, this.lastPass, true, true);
        }, delay);
      }
    };
  }

  reconnectNow(): void {
    if (!this.lastUrl) return;
    this.connect(this.lastUrl, this.name, this.lastPass, this.isJoinSession, false);
  }

  disconnect(): void {
    this.manualClose = true;
    this.clearReconnectTimer();
    this.closeSocketOnly();
    this.cleanup('offline');
  }

  sendChat(text: string): void {
    this.send(2, enc.encode(JSON.stringify({ name: this.name, text })));
  }

  sendPing(pos: V3): void {
    this.send(3, enc.encode(JSON.stringify({ name: this.name, color: this.color, pos })));
  }

  sendPlaytestEvent(ev: Omit<PlaytestEventWire, 'from' | 'name' | 'color'>): void {
    if (!this.connected) return;
    const msg: PlaytestEventWire = { from: this.id, name: this.name, color: this.color, ...ev };
    this.send(6, enc.encode(JSON.stringify(msg)));
  }

  requestAsset(rel: string): void {
    if (!this.connected || !rel) return;
    this.send(7, enc.encode(JSON.stringify({ op: 'get', rel })));
  }

  sendAdminAction(action: 'kick' | 'role', targetPeerId: string, role?: 'editor' | 'spectator'): void {
    if (!this.connected || this.role !== 'host') return;
    this.send(8, enc.encode(JSON.stringify({ action, targetPeerId, role })));
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = 0;
    }
  }

  private closeSocketOnly(): void {
    const ws = this.ws;
    if (!ws) return;
    this.ws = null;
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  }

  private cleanup(status: string): void {
    window.clearInterval(this.timer);
    this.ws = null;
    this.connected = false;
    this.synced = false;
    this.peers.clear();
    this.onPeers([]);
    this.onStatus(status);
  }

  private send(type: number, payload: Uint8Array): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(encodeFrame(type, payload).buffer as ArrayBuffer);
  }

  /** Processes one binary protocol frame (also exposed for deterministic unit tests). */
  recv(data: Uint8Array): void {
    if (data.length < 1) return;
    const kind = data[0];
    const payload = data.subarray(1);
    try {
      if (kind === 5 || kind === 0) {
        if (!this.synced) {
          // Swap to a brand-new Y.Doc BEFORE applying server snapshot so old tombstones NEVER wipe the room!
          const fresh = this.onPrepareFreshDoc();
          this.setDoc(fresh);
          Y.applyUpdate(this.doc, payload, 'remote');
          this.synced = true;
          this.onStatus(`connected: ${this.lastUrl}`);
          return;
        }
        Y.applyUpdate(this.doc, payload, 'remote');
      } else if (kind === 1) {
        const w = JSON.parse(dec.decode(payload)) as Wire;
        if (typeof w.id !== 'string' || w.id === this.id || !validV3(w.pos)) return;
        const isNew = !this.peers.has(w.id);
        const peerObj: Peer = {
          id: w.id,
          name: String(w.name).slice(0, 16),
          color: safeColor(w.color),
          pos: w.pos,
          yaw: Number(w.yaw) || 0,
          pitch: Number(w.pitch) || 0,
          sel: typeof w.sel === 'string' ? w.sel : null,
          seen: Date.now(),
          ...(w.role ? { role: w.role } : {}),
          ...(w.playtest && validV3(w.playtest.pos) ? { playtest: w.playtest } : {})
        };
        this.peers.set(w.id, peerObj);
        if (isNew) this.onPresence('join', peerObj);
        this.onPeers([...this.peers.values()]);
      } else if (kind === 2) {
        const c = JSON.parse(dec.decode(payload)) as { name: string; text: string };
        this.onChat(String(c.name).slice(0, 24), String(c.text).slice(0, 500));
      } else if (kind === 3) {
        const p = JSON.parse(dec.decode(payload)) as PingWire;
        if (validV3(p.pos)) this.onPing({ name: String(p.name).slice(0, 16), color: safeColor(p.color), pos: p.pos });
      } else if (kind === 6) {
        const ev = JSON.parse(dec.decode(payload)) as PlaytestEventWire;
        if (ev && ev.from !== this.id && typeof ev.kind === 'string') {
          this.onPlaytestEvent(ev);
        }
      } else if (kind === 7) {
        const msg = JSON.parse(dec.decode(payload)) as { op?: string; rel?: string; b64?: string };
        if (msg.op === 'data' && typeof msg.rel === 'string' && typeof msg.b64 === 'string') {
          const binStr = atob(msg.b64);
          const bytes = new Uint8Array(binStr.length);
          for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
          this.onAssetData(msg.rel, bytes);
        }
      } else if (kind === 8) {
        const msg = JSON.parse(dec.decode(payload)) as { kind?: string; role?: 'host' | 'editor' | 'spectator' };
        if (msg.kind === 'role' && msg.role) {
          this.role = msg.role;
          this.onRoleChange(msg.role);
        }
      }
    } catch {
      /* ignore malformed frame */
    }
  }

  private tick(): void {
    const now = Date.now();
    const w: Wire = { id: this.id, name: this.name, color: this.color, role: this.role, ...this.getLocal() };
    const s = JSON.stringify(w);
    if (s !== this.lastSent || now - this.lastBeat > 1000) {
      this.send(1, enc.encode(s));
      this.lastSent = s;
      this.lastBeat = now;
    }
    let pruned = false;
    for (const [id, p] of this.peers)
      if (now - p.seen > 5000) {
        this.peers.delete(id);
        this.onPresence('leave', p);
        pruned = true;
      }
    if (pruned) this.onPeers([...this.peers.values()]);
  }
}
