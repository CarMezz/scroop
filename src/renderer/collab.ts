import * as Y from 'yjs';
import type { Peer, V3 } from '../shared/types';

export type LocalState = Pick<Peer, 'pos' | 'yaw' | 'pitch' | 'sel'>;
type Wire = LocalState & { id: string; name: string; color: string };
interface PingWire { name: string; color: string; pos: V3 }

const enc = new TextEncoder();
const dec = new TextDecoder();
const PROTOCOL = 2;

function frame(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(payload.length + 1);
  out[0] = type;
  out.set(payload, 1);
  return out;
}

const validV3 = (v: unknown): v is V3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const safeColor = (c: unknown): string => (typeof c === 'string' && /^hsl\(\d{1,3}, \d{1,3}%, \d{1,3}%\)$/.test(c) ? c : 'hsl(200, 70%, 60%)');

/**
 * Wire format: 1 type byte + payload.
 * 0 = Yjs update, 1 = awareness JSON, 2 = chat JSON, 3 = ping JSON, 4 = hello JSON (client -> server only).
 */
export class Collab {
  onStatus: (s: string) => void = () => {};
  onChat: (from: string, text: string) => void = () => {};
  onPeers: (p: Peer[]) => void = () => {};
  onPing: (p: PingWire) => void = () => {};
  /** Called right before the first state from the host is applied when joining (clear the local scene here). */
  onBeforeSync: () => void = () => {};
  connected = false;
  name = 'Player';

  private doc: Y.Doc;
  private getLocal: () => LocalState;
  private ws: WebSocket | null = null;
  private peers = new Map<string, Peer>();
  private timer = 0;
  private id = Math.random().toString(36).slice(2, 10);
  readonly color = `hsl(${Math.floor(Math.random() * 360)}, 70%, 60%)`;
  private lastSent = '';
  private lastBeat = 0;
  private synced = false;

  constructor(doc: Y.Doc, getLocal: () => LocalState) {
    this.doc = doc;
    this.getLocal = getLocal;
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'remote') this.send(0, update);
    });
  }

  get peerList(): Peer[] {
    return [...this.peers.values()];
  }

  /** join = true replaces the local scene with the host's (only once the host accepted us). */
  connect(url: string, name: string, password: string, join: boolean): void {
    this.disconnect();
    this.name = name.trim().slice(0, 16) || 'Player';
    this.synced = !join;
    this.onStatus('connecting...');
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
      this.send(4, enc.encode(JSON.stringify({ pw: password, v: PROTOCOL })));
      if (!join) this.send(0, Y.encodeStateAsUpdate(this.doc));
      this.timer = window.setInterval(() => this.tick(), 100);
      this.onStatus(`connected: ${url}`);
    };
    ws.onmessage = (ev) => this.recv(new Uint8Array(ev.data as ArrayBuffer));
    ws.onerror = () => this.onStatus('connection error');
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.cleanup(ev.code === 4001 ? 'wrong password' : ev.code === 4002 ? 'incompatible version' : 'disconnected');
    };
  }

  disconnect(): void {
    const ws = this.ws;
    if (!ws) return;
    this.ws = null;
    ws.close();
    this.cleanup('offline');
  }

  sendChat(text: string): void {
    this.send(2, enc.encode(JSON.stringify({ name: this.name, text })));
  }

  sendPing(pos: V3): void {
    this.send(3, enc.encode(JSON.stringify({ name: this.name, color: this.color, pos })));
  }

  private cleanup(status: string): void {
    window.clearInterval(this.timer);
    this.ws = null;
    this.connected = false;
    this.peers.clear();
    this.onPeers([]);
    this.onStatus(status);
  }

  private send(type: number, payload: Uint8Array): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(frame(type, payload).buffer as ArrayBuffer);
  }

  private recv(data: Uint8Array): void {
    if (data.length < 1) return;
    const payload = data.subarray(1);
    try {
      if (data[0] === 0) {
        if (!this.synced) {
          this.synced = true;
          this.onBeforeSync();
        }
        Y.applyUpdate(this.doc, payload, 'remote');
      } else if (data[0] === 1) {
        const w = JSON.parse(dec.decode(payload)) as Wire;
        if (typeof w.id !== 'string' || w.id === this.id || !validV3(w.pos)) return;
        this.peers.set(w.id, {
          id: w.id,
          name: String(w.name).slice(0, 16),
          color: safeColor(w.color),
          pos: w.pos,
          yaw: Number(w.yaw) || 0,
          pitch: Number(w.pitch) || 0,
          sel: typeof w.sel === 'string' ? w.sel : null,
          seen: Date.now()
        });
        this.onPeers([...this.peers.values()]);
      } else if (data[0] === 2) {
        const c = JSON.parse(dec.decode(payload)) as { name: string; text: string };
        this.onChat(String(c.name).slice(0, 24), String(c.text).slice(0, 500));
      } else if (data[0] === 3) {
        const p = JSON.parse(dec.decode(payload)) as PingWire;
        if (validV3(p.pos)) this.onPing({ name: String(p.name).slice(0, 16), color: safeColor(p.color), pos: p.pos });
      }
    } catch {
      /* ignore malformed frame */
    }
  }

  private tick(): void {
    const now = Date.now();
    const w: Wire = { id: this.id, name: this.name, color: this.color, ...this.getLocal() };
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
        pruned = true;
      }
    if (pruned) this.onPeers([...this.peers.values()]);
  }
}
