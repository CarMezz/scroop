import * as THREE from 'three';
import type { ModelMeshData } from '../shared/assettypes';
import { buildThreeModelGroup, computeBrushFaceUv } from './viewport/textures';
import { GuiDialogCard, ModGuiConfig, parseSourceCoord } from '../shared/gui';
import { parseConnections } from '../shared/check';
import { aabbIntersectsConvex, convexSurfaceY } from '../shared/collision';
import { dispSide, sampleDisplacement, Solid, solidFor, solidForBrush, worldSolidForBrush } from '../shared/geometry';
import { parseSourceVec } from '../shared/ops';
import {
  Brush,
  CLIP_MAT,
  DEFAULT_SKY,
  effectiveMaterial,
  Entity,
  fromSource,
  LADDER_MAT,
  NODRAW_MAT,
  NON_SEALING,
  Peer,
  PeerPlaytestState,
  SceneData,
  Shape,
  SKY_MAT,
  TRIGGER_MAT,
  V3
} from '../shared/types';
import type { PlaytestEventWire } from './collab';
import { colorCorrectionToCssFilter } from '../shared/modstudio';
import { computeInfoNodeLinks } from '../shared/optimize';

interface SimBrush {
  id: string;
  data: Brush;
  mesh: THREE.Mesh;
  basePos: V3;
  curPos: V3;
  size: V3;
  shape: Shape;
  classname: string;
  targetname: string;
  solid: boolean;
  isTrigger: boolean;
  isLadder: boolean;
  enabled: boolean;
  killed: boolean;
  locked: boolean;
  moveOffset: V3;
  moveProgress: number;
  moveDir: -1 | 0 | 1;
  moveSpeed: number;
  rotDeg: number;
  rotDist: number;
  waitTime: number;
  waitTimer: number;
  inside: boolean;
  cooldown: number;
  health: number;
  outputs: string;
  props: Record<string, string>;
  worldSolid?: Solid;
  solidDirty?: boolean;
  inSkyScene?: boolean;
}

export type SkyboxFaces = Record<'ft' | 'bk' | 'up' | 'dn' | 'rt' | 'lf', { w: number; h: number; data: Uint8Array }>;

export interface PlaytestAssets {
  loadThumb?: (mat: string, maxDim?: number) => Promise<{ w: number; h: number; data: Uint8Array } | null>;
  loadSkybox?: (skyname: string) => Promise<SkyboxFaces | null>;
  loadModelBounds?: (mdl: string) => Promise<{ min: V3; max: V3 } | null>;
  loadModelMesh?: (mdl: string) => Promise<ModelMeshData | null>;
  loadSound?: (snd: string) => Promise<Uint8Array | null>;
}

interface SimEntity {
  id: string;
  data: Entity;
  classname: string;
  targetname: string;
  pos: V3;
  mesh?: THREE.Object3D;
  light?: THREE.Light;
  enabled: boolean;
  killed: boolean;
  value: number;
  minVal: number;
  maxVal: number;
  timerAcc: number;
  sparkAcc?: number;
  shuffled?: number[];
  hp: number;
  isNpc: boolean;
  isPickup: boolean;
  ladderA?: V3;
  ladderB?: V3;
  soundBuf?: AudioBuffer;
  soundSource?: AudioBufferSourceNode;
  soundGain?: GainNode;
  soundPlaying?: boolean;
  soundVol?: number;
  soundRadius?: number;
  soundLoop?: boolean;
  soundGlobal?: boolean;
  props: Record<string, string>;
  outputs: string;
}

interface PendingIO {
  at: number;
  target: string;
  input: string;
  param: string;
}

const MAT_COLOR: Record<string, [number, number]> = {
  'DEV/DEV_MEASUREGENERIC01': [0x888888, 1],
  'DEV/DEV_MEASUREGENERIC01B': [0x4c6e8f, 1],
  'DEV/DEV_MEASUREWALL01A': [0xb87238, 1],
  'DEV/DEV_MEASURECRATE01': [0x9e7442, 1],
  'DEV/GRAYGRID': [0x686868, 1],
  'DEV/REFLECTIVITY_10': [0x2a2a2a, 1],
  'DEV/REFLECTIVITY_30': [0x4a4a4a, 1],
  'DEV/REFLECTIVITY_50': [0x787878, 1],
  'DEV/REFLECTIVITY_70': [0xa6a6a6, 1],
  'DEV/REFLECTIVITY_90': [0xd2d2d2, 1],
  'CONCRETE/CONCRETEFLOOR001A': [0x75797d, 1],
  'CONCRETE/CONCRETEWALL001A': [0x878b8f, 1],
  'BRICK/BRICKWALL003A': [0x8a4538, 1],
  'METAL/METALFLOOR001A': [0x535e6b, 1],
  'METAL/METALWALL001A': [0x607080, 1],
  'WOOD/WOODFLOOR001A': [0x875a35, 1],
  'PLASTER/PLASTERWALL001A': [0xc2baa6, 1],
  'TILE/TILEFLOOR001A': [0x9bb0bc, 1],
  'GLASS/GLASSWINDOW001A': [0x80d8f0, 0.36],
  'NATURE/DIRTFLOOR001A': [0x614933, 1],
  'NATURE/GRASSFLOOR002A': [0x49733a, 1],
  'LIGHTS/WHITE001': [0xfff2cf, 1]
};

const INVISIBLE_PLAY_MATS = new Set<string>([
  TRIGGER_MAT,
  LADDER_MAT,
  CLIP_MAT,
  'TOOLS/TOOLSNPCCLIP',
  'TOOLS/TOOLSCLIP',
  'TOOLS/TOOLSINVISIBLE',
  'TOOLS/TOOLSSKIP',
  'TOOLS/TOOLSHINT',
  NODRAW_MAT,
  SKY_MAT
]);

function parseRgb(str: string | undefined, fallback = [255, 255, 255, 250]): [number, number, number, number] {
  if (!str) return fallback as [number, number, number, number];
  const n = str.trim().split(/\s+/).map(Number);
  return [
    Number.isFinite(n[0]) ? n[0] : fallback[0],
    Number.isFinite(n[1]) ? n[1] : fallback[1],
    Number.isFinite(n[2]) ? n[2] : fallback[2],
    Number.isFinite(n[3]) ? n[3] : fallback[3]
  ];
}

function sourceAnglesToThreeDir(str: string | undefined): V3 {
  const a = (str ?? '0 0 0').trim().split(/\s+/).map(Number);
  const p = ((Number.isFinite(a[0]) ? a[0] : 0) * Math.PI) / 180;
  const y = ((Number.isFinite(a[1]) ? a[1] : 0) * Math.PI) / 180;
  return [Math.cos(p) * Math.cos(y), -Math.sin(p), -Math.cos(p) * Math.sin(y)];
}

function sourceLightDir(angles: string | undefined, pitchProp: string | undefined): V3 {
  const a = (angles ?? '0 0 0').trim().split(/\s+/).map(Number);
  const pVal = pitchProp !== undefined && pitchProp !== '' ? Number(pitchProp) : Number.isFinite(a[0]) ? a[0] : -90;
  const p = ((Number.isFinite(pVal) ? pVal : -90) * Math.PI) / 180;
  const y = ((Number.isFinite(a[1]) ? a[1] : 0) * Math.PI) / 180;
  // In Source light_spot / light_environment, negative pitch points DOWN (-90 = straight down).
  return [Math.cos(p) * Math.cos(y), Math.sin(p), -Math.cos(p) * Math.sin(y)];
}

function buildSolidGeo(s: Solid, b?: Brush): THREE.BufferGeometry {
  const pos: number[] = [];
  const uvs: number[] = [];
  const geo = new THREE.BufferGeometry();
  let cursor = 0;
  s.faces.forEach((f, fi) => {
    if (f.length < 3) {
      geo.addGroup(cursor, 0, fi);
      return;
    }
    const start = cursor;
    const toWorld = (v: V3): V3 =>
      b ? [b.pos[0] + v[0] * b.size[0], b.pos[1] + v[1] * b.size[1], b.pos[2] + v[2] * b.size[2]] : v;
    const w0 = toWorld(s.verts[f[0]]);
    const w1 = toWorld(s.verts[f[1]]);
    const w2 = toWorld(s.verts[f[2]]);
    const ex1 = w1[0] - w0[0], ey1 = w1[1] - w0[1], ez1 = w1[2] - w0[2];
    const ex2 = w2[0] - w0[0], ey2 = w2[1] - w0[1], ez2 = w2[2] - w0[2];
    const fn: V3 = [ey1 * ez2 - ez1 * ey2, ez1 * ex2 - ex1 * ez2, ex1 * ey2 - ey1 * ex2];
    for (let i = 1; i < f.length - 1; i++) {
      for (const k of [0, i, i + 1]) {
        const v = s.verts[f[k]];
        pos.push(...v);
        if (b) {
          const [uu, vv] = computeBrushFaceUv(toWorld(v), fn, b);
          uvs.push(uu, vv);
        } else {
          uvs.push(0, 0);
        }
        cursor++;
      }
    }
    geo.addGroup(start, cursor - start, fi);
  });
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

function matPbrProps(key: string): { roughness: number; metalness: number; envMapIntensity: number } {
  if (/^METAL\//i.test(key) || /METAL|STEEL|IRON|PIPE|GRATE|BARREL|COMBINE/i.test(key)) {
    return { roughness: 0.36, metalness: 0.78, envMapIntensity: 1.05 };
  }
  if (/^GLASS\//i.test(key)) {
    return { roughness: 0.08, metalness: 0.1, envMapIntensity: 1.4 };
  }
  if (/^(TILE|CERAMIC|MARBLE|PLASTIC)\//i.test(key)) {
    return { roughness: 0.38, metalness: 0.05, envMapIntensity: 0.85 };
  }
  if (/^(CONCRETE|STONE|BRICK|PLASTER|WALL)\//i.test(key)) {
    return { roughness: 0.88, metalness: 0.0, envMapIntensity: 0.45 };
  }
  return { roughness: 0.82, metalness: 0.0, envMapIntensity: 0.4 };
}

function rgbaToCanvas(th: { w: number; h: number; data: Uint8Array }): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = th.w;
  c.height = th.h;
  const ctx = c.getContext('2d')!;
  const img = new ImageData(new Uint8ClampedArray(th.data), th.w, th.h);
  ctx.putImageData(img, 0, 0);
  return c;
}

function buildDispPlayGeo(b: Brush): THREE.BufferGeometry {
  const disp = b.disp!;
  const n = dispSide(disp.power);
  const sy = Math.max(1, b.size[1]);
  const pos: number[] = [];
  const uvs: number[] = [];
  const cols: number[] = [];
  const pt = (r: number, c: number): V3 => {
    const u = c / (n - 1);
    const v = r / (n - 1);
    const h = disp.heights[r * n + c] ?? 0;
    return [-0.5 + u, 0.5 + h / sy, 0.5 - v];
  };
  const alphaCol = (r: number, c: number): V3 => {
    const a = disp.alphas ? Math.max(0, Math.min(255, disp.alphas[r * n + c] ?? 0)) / 255 : 0;
    return [1 - 0.36 * a, 1 - 0.54 * a, 1 - 0.72 * a];
  };
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const p00 = pt(r, c);
      const p10 = pt(r, c + 1);
      const p11 = pt(r + 1, c + 1);
      const p01 = pt(r + 1, c);
      const c00 = alphaCol(r, c);
      const c10 = alphaCol(r, c + 1);
      const c11 = alphaCol(r + 1, c + 1);
      const c01 = alphaCol(r + 1, c);
      pos.push(...p00, ...p10, ...p11, ...p00, ...p11, ...p01);
      cols.push(...c00, ...c10, ...c11, ...c00, ...c11, ...c01);
      const u0 = (c / (n - 1)) * (b.size[0] / 128);
      const u1 = ((c + 1) / (n - 1)) * (b.size[0] / 128);
      const v0 = (r / (n - 1)) * (b.size[2] / 128);
      const v1 = ((r + 1) / (n - 1)) * (b.size[2] / 128);
      uvs.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  geo.computeVertexNormals();
  return geo;
}

function makeGridTexture(hex: number, name: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = `#${hex.toString(16).padStart(6, '0')}`;
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = 'rgba(255,255,255,0.14)';
  g.lineWidth = 1;
  if (/BRICK/i.test(name)) {
    g.strokeStyle = 'rgba(0,0,0,0.32)';
    for (let y = 0; y < 128; y += 16) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(128, y);
      g.stroke();
    }
  } else {
    for (let i = 32; i < 128; i += 32) {
      g.beginPath();
      g.moveTo(i, 0);
      g.lineTo(i, 128);
      g.moveTo(0, i);
      g.lineTo(128, i);
      g.stroke();
    }
    g.strokeRect(1, 1, 126, 126);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export interface PlaytestDom {
  overlay: HTMLElement;
  canvas: HTMLCanvasElement;
  hudStats: HTMLElement;
  hudPrompt: HTMLElement;
  hudBanner: HTMLElement;
  fadeEl: HTMLElement;
  dmgEl: HTMLElement;
  exitBtn: HTMLElement;
  launchRealBtn?: HTMLElement;
  crossEl?: HTMLElement;
  dialogEl?: HTMLElement;
  hudHealthEl?: HTMLElement;
  hudSuitEl?: HTMLElement;
  hudAmmoEl?: HTMLElement;
  hudPowerEl?: HTMLElement;
}

export class PlaytestSession {
  onExit: () => void = () => {};
  onChangeLevel: (nextMap: string) => void = () => {};
  onLaunchReal: () => void = () => {};
  onPlaytestEvent: (ev: Omit<PlaytestEventWire, 'from' | 'name' | 'color'>) => void = () => {};
  active = false;

  // v1.0.0 Co-op F6 Playtest avatars, weapon/Gravity Gun, physics props, water, A* nav & quicksave
  private remoteAvatars = new Map<string, { group: THREE.Group; light: THREE.SpotLight; target: THREE.Object3D }>();
  private weaponSlot: 1 | 2 | 3 = 2;
  private heldPhys: { target: SimBrush | SimEntity; vel: THREE.Vector3 } | null = null;
  private physVels = new Map<string, THREE.Vector3>();
  private navNodes: V3[] = [];
  private navAdj: number[][] = [];
  private inWater = false;
  private quickSave: { pos: V3; yaw: number; pitch: number; health: number; suit: number; weapon: 1 | 2 | 3 } | null = null;

  private dom: PlaytestDom;
  private gui: ModGuiConfig | null = null;
  private activeDialog: GuiDialogCard | null = null;
  private dlgElapsed = 0;
  private dlgTextEl: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private skyScene: THREE.Scene | null = null;
  private skyCam: THREE.PerspectiveCamera | null = null;
  private skyCamOrigin = new THREE.Vector3();
  private skyScale = 16;
  private skyCube: THREE.CubeTexture | null = null;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private hasSkyCube = false;
  private cam = new THREE.PerspectiveCamera(78, 1, 2, 16000);
  private flashlight = new THREE.SpotLight(0xfff6e0, 320, 1100, Math.PI / 5.5, 0.42, 1.1);
  private flashTarget = new THREE.Object3D();
  private tracers: { line: THREE.Line; born: number }[] = [];
  private sparks: { mesh: THREE.Points; vel: Float32Array; age: number; life: number }[] = [];
  private blasts: { mesh: THREE.Mesh; light?: THREE.PointLight; age: number; life: number; maxR: number }[] = [];
  private shakeAmp = 0;
  private shakeDur = 0;
  private shakeTime = 0;
  private ray = new THREE.Raycaster();

  private brushes: SimBrush[] = [];
  private entities: SimEntity[] = [];
  private ioQueue: PendingIO[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];
  private textures: THREE.Texture[] = [];
  private mdlDisposers: (() => void)[] = [];
  private audioCtx: AudioContext | null = null;
  private runToken = 0;

  private spawnPos: V3 = [0, 8, 0];
  private spawnYaw = 0;
  private pos = new THREE.Vector3(0, 8, 0);
  private vel = new THREE.Vector3(0, 0, 0);
  private yaw = 0;
  private pitch = 0;
  private grounded = false;
  private onLadderNow = false;
  private ladderJumpLock = 0;
  private crouched = false;
  private noclip = false;
  private flashOn = false;
  private gravityScale = 1;
  private health = 100;
  private suit = 0;
  private kills = 0;
  private fullbright = false;
  private simTime = 0;
  private lastT = 0;
  private raf = 0;
  private bannerTimer = 0;
  private hurtFlash = 0;
  private keys = new Set<string>();
  private boundHandlers: [EventTarget, string, EventListener][] = [];

  constructor(dom: PlaytestDom) {
    this.dom = dom;
    this.cam.rotation.order = 'YXZ';
    this.dom.exitBtn.addEventListener('click', () => this.stop());
    this.dom.launchRealBtn?.addEventListener('click', () => this.onLaunchReal());
  }

  setGuiConfig(gui: ModGuiConfig | null): void {
    this.gui = gui;
    this.applyGuiTheme();
  }

  private applyGuiTheme(): void {
    const ov = this.dom.overlay;
    if (!this.gui) {
      if (this.dom.hudHealthEl) this.dom.hudHealthEl.hidden = true;
      if (this.dom.hudSuitEl) this.dom.hudSuitEl.hidden = true;
      if (this.dom.hudAmmoEl) this.dom.hudAmmoEl.hidden = true;
      if (this.dom.hudPowerEl) this.dom.hudPowerEl.hidden = true;
      this.dom.hudStats.hidden = false;
      this.dom.crossEl?.classList.remove('cross-dot', 'cross-cross', 'cross-brackets');
      return;
    }
    const th = this.gui.theme;
    ov.style.setProperty('--pt-accent', th.accent);
    ov.style.setProperty('--pt-fg', th.fg);
    ov.style.setProperty('--pt-panel', `${th.panelBg}cc`);
    ov.style.setProperty('--pt-btn-bg', th.buttonBg);
    ov.style.setProperty('--pt-btn-hover', th.buttonHoverBg);
    ov.style.setProperty('--pt-danger', th.danger);
    ov.style.setProperty('--pt-font', `${th.fontFamily}, sans-serif`);
    ov.style.setProperty('--pt-hud-size', `${th.hudFontSize}px`);
    ov.style.setProperty('--pt-cross-color', th.crosshairColor);
    if (this.dom.crossEl) {
      this.dom.crossEl.classList.remove('cross-dot', 'cross-cross', 'cross-brackets');
      this.dom.crossEl.classList.add(`cross-${th.crosshairStyle}`);
    }
    const placeBox = (el: HTMLElement | undefined, id: string): void => {
      if (!el) return;
      const p = this.gui!.hud.find((h) => h.id === id);
      if (!p || !p.visible) {
        el.hidden = true;
        return;
      }
      el.hidden = false;
      el.style.left = `${(parseSourceCoord(p.xpos, 640) / 640) * 100}%`;
      el.style.top = `${(parseSourceCoord(p.ypos, 480) / 480) * 100}%`;
      el.style.width = `${(p.wide / 640) * 100}%`;
      el.style.height = `${(p.tall / 480) * 100}%`;
    };
    const hasCustomBoxes = !!(this.dom.hudHealthEl && this.dom.hudSuitEl);
    if (hasCustomBoxes) {
      placeBox(this.dom.hudHealthEl, 'HudHealth');
      placeBox(this.dom.hudSuitEl, 'HudSuit');
      placeBox(this.dom.hudAmmoEl, 'HudAmmo');
      placeBox(this.dom.hudPowerEl, 'HudSuitPower');
      this.dom.hudStats.hidden = true;
    }
  }

  showDialog(card: GuiDialogCard): void {
    const el = this.dom.dialogEl;
    if (!el) {
      this.showBanner(`${card.speaker}: ${card.text}`, card.holdTime);
      return;
    }
    this.activeDialog = card;
    this.dlgElapsed = 0;
    if (document.pointerLockElement === this.dom.canvas) document.exitPointerLock?.();
    el.className = `pos-${card.position}`;
    el.style.borderColor = card.accentColor ?? this.gui?.theme.accent ?? '#ffcc33';
    el.replaceChildren();
    if (card.portraitDataUrl) {
      const img = document.createElement('img');
      img.src = card.portraitDataUrl;
      img.className = 'pt-dlg-portrait';
      img.style.borderColor = card.accentColor ?? this.gui?.theme.accent ?? '#ffcc33';
      el.append(img);
    }
    const body = document.createElement('div');
    body.className = 'pt-dlg-body';
    const spk = document.createElement('div');
    spk.className = 'pt-dlg-speaker';
    spk.textContent = card.speaker || 'NPC';
    spk.style.color = card.accentColor ?? this.gui?.theme.accent ?? '#ffcc33';
    const txt = document.createElement('div');
    txt.className = 'pt-dlg-text';
    txt.textContent = card.typewriter ? '' : card.text;
    this.dlgTextEl = txt;
    body.append(spk, txt);
    const chWrap = document.createElement('div');
    chWrap.className = 'pt-dlg-choices';
    const list = card.choices.length ? card.choices : [{ label: 'Continue [ESC]', target: '' }];
    list.forEach((c, idx) => {
      const b = document.createElement('button');
      b.className = 'pt-dlg-choice';
      b.textContent = card.choices.length ? `${idx + 1}. ${c.label}` : c.label;
      b.addEventListener('click', () => this.pickDialogChoice(idx));
      chWrap.append(b);
    });
    body.append(chWrap);
    el.append(body);
    el.hidden = false;
  }

  private pickDialogChoice(idx: number): void {
    const card = this.activeDialog;
    if (!card) return;
    const ch = card.choices[idx];
    this.closeDialog(true);
    if (ch?.target) {
      this.ioQueue.push({ at: this.simTime, target: ch.target, input: 'Trigger', param: '' });
    }
  }

  private closeDialog(relock = false): void {
    this.activeDialog = null;
    this.dlgTextEl = null;
    if (this.dom.dialogEl) {
      this.dom.dialogEl.hidden = true;
      this.dom.dialogEl.replaceChildren();
    }
    if (relock && this.active) this.dom.canvas.requestPointerLock?.();
  }

  start(data: SceneData, customMatColors?: Map<string, string>, assets?: PlaytestAssets, initialDialog?: GuiDialogCard): void {
    this.stop();
    const token = ++this.runToken;
    this.active = true;
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AC && assets?.loadSound) this.audioCtx = new AC();
    } catch {
      this.audioCtx = null;
    }
    this.dom.overlay.hidden = false;
    this.dom.canvas.style.filter = colorCorrectionToCssFilter(data.meta?.colorCorrection);
    this.weaponSlot = 2;
    this.heldPhys = null;
    this.physVels.clear();
    this.remoteAvatars.clear();
    this.navNodes = data.entities.filter((e) => e.classname === 'info_node').map((e) => e.pos);
    this.navAdj = this.navNodes.map(() => []);
    for (const [a, b] of computeInfoNodeLinks(data)) {
      const ia = this.navNodes.findIndex((p) => p[0] === a[0] && p[1] === a[1] && p[2] === a[2]);
      const ib = this.navNodes.findIndex((p) => p[0] === b[0] && p[1] === b[1] && p[2] === b[2]);
      if (ia >= 0 && ib >= 0) {
        this.navAdj[ia].push(ib);
        this.navAdj[ib].push(ia);
      }
    }
    this.applyGuiTheme();
    this.closeDialog(false);
    this.dom.hudBanner.textContent = '';
    this.dom.hudPrompt.textContent = '';
    this.dom.fadeEl.style.opacity = '0';
    this.dom.dmgEl.style.opacity = '0';

    this.scene = new THREE.Scene();
    this.skyScene = null;
    this.skyCam = null;
    this.skyCube = null;
    this.envRT = null;
    this.hasSkyCube = false;
    const hasSky = data.brushes.some((b) => effectiveMaterial(b) === SKY_MAT);
    this.scene.background = new THREE.Color(hasSky ? 0x6c8ea8 : 0x16181c);

    this.renderer = new THREE.WebGLRenderer({ canvas: this.dom.canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.resize();
    const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy() || 1);
    const configureTex = (t: THREE.Texture, flipY: boolean, repeat = true): void => {
      t.flipY = flipY;
      t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      t.colorSpace = THREE.SRGBColorSpace;
      t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.anisotropy = maxAniso;
      t.needsUpdate = true;
    };

    // Detect player spawn & optional 3D skybox camera before placing brushes into scene vs skyScene.
    const spawnEnt = data.entities.find(
      (e) => e.classname === 'info_player_start' || e.classname === 'info_player_coop' || e.classname === 'info_player_deathmatch'
    );
    const spawnApprox = new THREE.Vector3(...(spawnEnt?.pos ?? [0, 32, 0]));
    const skyCamEnt = data.entities.find((e) => e.classname === 'sky_camera');
    let hasSkyCam = false;
    let skyFogEnable = true;
    if (skyCamEnt) {
      const origin = new THREE.Vector3(...skyCamEnt.pos);
      if (origin.distanceTo(spawnApprox) > 1024) {
        hasSkyCam = true;
        this.skyScale = Math.max(1, Number(skyCamEnt.props.scale ?? '16') || 16);
        this.skyCamOrigin.copy(origin);
        skyFogEnable = skyCamEnt.props.fogenable !== '0';
        this.skyScene = new THREE.Scene();
        this.skyCam = new THREE.PerspectiveCamera(this.cam.fov, this.cam.aspect, 1, 16000);
      }
    }
    const isInSky = (p: V3): boolean =>
      hasSkyCam && Math.hypot(p[0] - this.skyCamOrigin.x, p[1] - this.skyCamOrigin.y, p[2] - this.skyCamOrigin.z) < 1024;

    if ((hasSky || hasSkyCam) && assets?.loadSkybox) {
      const skyName = (data.meta?.skyname || DEFAULT_SKY).trim();
      assets
        .loadSkybox(skyName)
        .then((faces) => {
          if (!faces || token !== this.runToken || !this.active || !this.renderer) return;
          // Source (+X=rt, -X=lf, +Z=up, -Z=dn, -Y=bk, +Y=ft) -> Three (+X, -X, +Y, -Y, +Z, -Z)
          const canvases = [
            rgbaToCanvas(faces.rt),
            rgbaToCanvas(faces.lf),
            rgbaToCanvas(faces.up),
            rgbaToCanvas(faces.dn),
            rgbaToCanvas(faces.bk),
            rgbaToCanvas(faces.ft)
          ];
          const cube = new THREE.CubeTexture(canvases);
          cube.colorSpace = THREE.SRGBColorSpace;
          cube.needsUpdate = true;
          const pmrem = new THREE.PMREMGenerator(this.renderer);
          pmrem.compileCubemapShader();
          const env = pmrem.fromCubemap(cube);
          pmrem.dispose();
          this.skyCube = cube;
          this.envRT = env;
          this.hasSkyCube = true;
          this.scene.background = cube;
          this.scene.environment = env.texture;
          if (this.skyScene) {
            this.skyScene.background = cube;
            this.skyScene.environment = env.texture;
          }
        })
        .catch(() => {});
    }

    this.brushes = [];
    this.entities = [];
    this.ioQueue = [];
    this.tracers = [];
    this.sparks = [];
    this.blasts = [];
    this.shakeAmp = 0;
    this.shakeDur = 0;
    this.shakeTime = 0;
    this.keys.clear();
    this.simTime = 0;
    this.health = 100;
    this.suit = 0;
    this.kills = 0;
    this.noclip = false;
    this.onLadderNow = false;
    this.ladderJumpLock = 0;
    this.flashOn = false;
    this.gravityScale = 1;
    this.bannerTimer = 0;
    this.hurtFlash = 0;

    const hasLights = data.entities.some((e) => e.classname.startsWith('light'));
    const hasLightEnv = data.entities.some((e) => e.classname === 'light_environment');
    this.fullbright = !hasLights;
    if (this.fullbright) {
      this.scene.add(new THREE.AmbientLight(0xffffff, 0.9));
      this.scene.add(new THREE.HemisphereLight(0xdce8f5, 0x5c5852, 1.25));
      const dir = new THREE.DirectionalLight(0xfff8eb, 1.25);
      dir.position.set(1, 2, 1);
      this.scene.add(dir);
      if (this.skyScene) this.skyScene.add(new THREE.AmbientLight(0xffffff, 1.2));
    } else if (!hasLightEnv) {
      this.scene.add(new THREE.HemisphereLight(0x9ab0c8, 0x3b3d42, 0.65));
      if (this.skyScene) this.skyScene.add(new THREE.HemisphereLight(0x9ab0c8, 0x3b3d42, 0.65));
    }

    this.flashlight.visible = false;
    this.flashlight.castShadow = true;
    this.flashlight.shadow.mapSize.set(512, 512);
    this.flashlight.shadow.bias = -0.0008;
    this.scene.add(this.flashlight);
    this.scene.add(this.flashTarget);
    this.flashlight.target = this.flashTarget;

    const matCache = new Map<string, THREE.Material>();
    const invisibleMat = new THREE.MeshBasicMaterial({ visible: false });
    this.mats.push(invisibleMat);
    const getMat = (name: string): THREE.Material => {
      const key = name.toUpperCase();
      if (INVISIBLE_PLAY_MATS.has(key)) return invisibleMat;
      let m = matCache.get(key);
      if (m) return m;
      const customHex = customMatColors?.get(key);
      let hex = 0x808080;
      let alpha = 1;
      if (customHex) {
        hex = parseInt(customHex.replace('#', ''), 16) || 0x808080;
      } else if (MAT_COLOR[key]) {
        [hex, alpha] = MAT_COLOR[key];
      } else {
        let hash = 0;
        for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
        hex = new THREE.Color(`hsl(${hash % 360}, 28%, 48%)`).getHex();
      }
      const tex = makeGridTexture(hex, key);
      tex.anisotropy = maxAniso;
      this.textures.push(tex);
      const isUnlit = key === 'LIGHTS/WHITE001';
      if (isUnlit) {
        m = new THREE.MeshBasicMaterial({ color: hex });
      } else {
        const pbr = matPbrProps(key);
        m = new THREE.MeshStandardMaterial({
          map: tex,
          roughness: pbr.roughness,
          metalness: pbr.metalness,
          envMapIntensity: pbr.envMapIntensity,
          transparent: alpha < 1,
          opacity: alpha
        });
      }
      matCache.set(key, m);
      this.mats.push(m);
      if (assets?.loadThumb && !isUnlit && m instanceof THREE.MeshStandardMaterial) {
        const std = m;
        assets
          .loadThumb(key.toLowerCase(), 256)
          .then((th) => {
            if (token !== this.runToken || !this.active || !th || !th.w || !th.h || !th.data?.length) return;
            const realTex = new THREE.DataTexture(new Uint8Array(th.data), th.w, th.h, THREE.RGBAFormat);
            configureTex(realTex, true, true);
            this.textures.push(realTex);
            std.map = realTex;
            std.color.setHex(0xffffff);
            std.needsUpdate = true;
          })
          .catch(() => {});
      }
      return m;
    };

    const mapMin = new THREE.Vector3(Infinity, Infinity, Infinity);
    const mapMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);

    for (const b of data.brushes) {
      const matName = effectiveMaterial(b).toUpperCase();
      const cls = b.ent?.classname ?? '';
      const inSky = isInSky(b.pos);
      const isTrigger = !inSky && cls.startsWith('trigger_');
      const isLadder = !inSky && cls === 'func_ladder';
      const hasVisibleFaceMat = !!b.faceMats && Object.values(b.faceMats).some((fm) => !INVISIBLE_PLAY_MATS.has(fm.toUpperCase()));
      const isHiddenTool = INVISIBLE_PLAY_MATS.has(matName) && !hasVisibleFaceMat && !b.disp;
      const solid = inSky
        ? false
        : !isTrigger && !isLadder && cls !== 'func_illusionary' && (!NON_SEALING.has(matName) || hasVisibleFaceMat)
          ? true
          : matName === CLIP_MAT || matName === 'TOOLS/TOOLSCLIP' || matName === 'GLASS/GLASSWINDOW001A';

      let geo: THREE.BufferGeometry;
      let meshMat: THREE.Material | THREE.Material[];
      if (b.disp && b.shape === 'box' && !b.polys) {
        geo = buildDispPlayGeo(b);
        this.geos.push(geo);
        const topMat = (b.faceMats?.[3] ?? effectiveMaterial(b)).toUpperCase();
        const baseM = getMat(INVISIBLE_PLAY_MATS.has(topMat) ? 'NATURE/GRASSFLOOR002A' : topMat);
        if (b.disp.alphas?.some((a) => a > 0) && baseM instanceof THREE.MeshStandardMaterial) {
          const vc = baseM.clone();
          vc.vertexColors = true;
          this.mats.push(vc);
          meshMat = vc;
        } else {
          meshMat = baseM;
        }
      } else if (b.polys && b.polys.length >= 4) {
        const s = solidForBrush(b);
        geo = buildSolidGeo(s, b);
        this.geos.push(geo);
        meshMat = b.faceMats
          ? s.faces.map((_, fi) => getMat(b.faceMats?.[fi] ?? matName))
          : getMat(matName);
      } else {
        const s = solidFor(b.shape);
        geo = buildSolidGeo(s, b);
        this.geos.push(geo);
        meshMat = b.faceMats
          ? s.faces.map((_, fi) => getMat(b.faceMats?.[fi] ?? matName))
          : getMat(matName);
      }

      const mesh = new THREE.Mesh(geo, meshMat);
      mesh.rotation.order = 'YXZ';
      if (b.rot) {
        mesh.rotation.set(
          THREE.MathUtils.degToRad(b.rot[0]),
          THREE.MathUtils.degToRad(b.rot[1]),
          THREE.MathUtils.degToRad(b.rot[2])
        );
      }
      mesh.position.set(...b.pos);
      mesh.scale.set(...b.size);
      mesh.visible = !isHiddenTool;
      const isTranslucentMat = matName === 'GLASS/GLASSWINDOW001A' || matName === 'LIGHTS/WHITE001';
      mesh.castShadow = !inSky && !isHiddenTool && !isTranslucentMat && !isTrigger;
      mesh.receiveShadow = !inSky && !isHiddenTool && matName !== 'LIGHTS/WHITE001';
      if (!isHiddenTool) {
        if (inSky && this.skyScene) this.skyScene.add(mesh);
        else {
          this.scene.add(mesh);
          mapMin.min(new THREE.Vector3(b.pos[0] - b.size[0] / 2, b.pos[1] - b.size[1] / 2, b.pos[2] - b.size[2] / 2));
          mapMax.max(new THREE.Vector3(b.pos[0] + b.size[0] / 2, b.pos[1] + b.size[1] / 2, b.pos[2] + b.size[2] / 2));
        }
      }

      const props = b.ent?.props ?? {};
      const flags = Number(props.spawnflags ?? '0') || 0;
      const moveDirVec = sourceAnglesToThreeDir(props.movedir ?? '0 0 0');
      let moveDist = Number(props.movedistance);
      if (!Number.isFinite(moveDist) || moveDist <= 0) {
        const lip = Number(props.lip ?? '4') || 0;
        const proj = Math.abs(moveDirVec[0]) * b.size[0] + Math.abs(moveDirVec[1]) * b.size[1] + Math.abs(moveDirVec[2]) * b.size[2];
        moveDist = Math.max(8, proj - lip);
      }
      const moveOffset: V3 = [moveDirVec[0] * moveDist, moveDirVec[1] * moveDist, moveDirVec[2] * moveDist];
      const rotDist = cls === 'func_door_rotating' ? Number(props.distance ?? '90') || 90 : 0;
      const startsOpen = (cls === 'func_door' || cls === 'func_door_rotating') && (flags & 1) !== 0;
      const initRotDeg = cls === 'func_door_rotating' && startsOpen ? rotDist : 0;
      const needsConvex =
        !b.disp &&
        ((!!b.polys && b.polys.length >= 4) ||
          (!!b.rot && b.rot.some((x) => Math.abs(x) > 1e-3)) ||
          (b.shape !== 'box' && (!b.shape.startsWith('wedge') || b.shape.startsWith('wedge_top'))) ||
          cls === 'func_door_rotating');

      const sb: SimBrush = {
        id: b.id,
        data: b,
        mesh,
        basePos: [...b.pos] as V3,
        curPos:
          cls === 'func_door_rotating'
            ? ([...b.pos] as V3)
            : startsOpen
              ? [b.pos[0] + moveOffset[0], b.pos[1] + moveOffset[1], b.pos[2] + moveOffset[2]]
              : ([...b.pos] as V3),
        size: [...b.size] as V3,
        shape: b.shape,
        classname: cls,
        targetname: (props.targetname ?? '').trim(),
        solid,
        isTrigger,
        isLadder,
        enabled: props.StartDisabled !== '1',
        killed: false,
        locked: (flags & 2048) !== 0,
        moveOffset,
        moveProgress: startsOpen ? 1 : 0,
        moveDir: 0,
        moveSpeed: Math.max(16, Number(props.speed ?? '110') || 110),
        rotDeg: initRotDeg,
        rotDist,
        waitTime: Number(props.wait ?? '3'),
        waitTimer: 0,
        inside: false,
        cooldown: 0,
        health: Math.max(1, Number(props.health ?? '35') || 35),
        outputs: b.ent?.outputs ?? '',
        props,
        solidDirty: !inSky && needsConvex,
        inSkyScene: inSky
      };
      if (cls === 'func_door_rotating') {
        mesh.rotation.y = THREE.MathUtils.degToRad((b.rot?.[1] ?? 0) + initRotDeg);
      }
      mesh.position.set(...sb.curPos);
      mesh.userData.simBrush = sb;
      if (!inSky) this.brushes.push(sb);
    }

    const mapCenter = Number.isFinite(mapMin.x)
      ? mapMin.clone().add(mapMax).multiplyScalar(0.5)
      : new THREE.Vector3(0, 0, 0);
    const mapRadius = Number.isFinite(mapMin.x)
      ? Math.max(256, Math.min(4096, mapMax.clone().sub(mapMin).length() * 0.55))
      : 1024;
    let shadowSpotsUsed = 0;

    let foundSpawn = false;
    for (const e of data.entities) {
      const cls = e.classname;
      const inSkyEnt = cls !== 'sky_camera' && cls !== 'light_environment' && cls !== 'env_fog_controller' && isInSky(e.pos);
      const targetScene = inSkyEnt && this.skyScene ? this.skyScene : this.scene;
      const se: SimEntity = {
        id: e.id,
        data: e,
        classname: cls,
        targetname: (e.props.targetname ?? '').trim(),
        pos: [...e.pos] as V3,
        enabled: e.props.StartDisabled !== '1',
        killed: false,
        value: Number(e.props.startvalue ?? e.props.InitialValue ?? '0') || 0,
        minVal: Number(e.props.min ?? '0') || 0,
        maxVal: Number(e.props.max ?? '3') || 3,
        timerAcc: 0,
        hp: 60,
        isNpc: cls.startsWith('npc_') && cls !== 'npc_maker',
        isPickup: cls.startsWith('item_') || cls.startsWith('weapon_'),
        props: { ...e.props },
        outputs: e.outputs
      };

      if (!foundSpawn && (cls === 'info_player_start' || cls === 'info_player_coop' || cls === 'info_player_deathmatch')) {
        foundSpawn = true;
        this.spawnPos = [e.pos[0], e.pos[1] + 2, e.pos[2]];
        const ang = (e.props.angles ?? '0 0 0').trim().split(/\s+/).map(Number);
        const yawDeg = Number.isFinite(ang[1]) ? ang[1] : 0;
        this.spawnYaw = ((yawDeg - 90) * Math.PI) / 180;
      }

      if (cls === 'light' || cls === 'light_spot') {
        const [r, g, b, br] = parseRgb(e.props._light, [255, 255, 255, 300]);
        const col = new THREE.Color(r / 255, g / 255, b / 255);
        const startDark = ((Number(e.props.spawnflags ?? '0') || 0) & 1) !== 0;
        if (cls === 'light_spot') {
          const outerDeg = Math.max(4, Math.min(178, Number(e.props._cone ?? '45') || 45));
          const innerDeg = Math.max(0, Math.min(outerDeg, Number(e.props._inner_cone ?? '30') || 30));
          const angle = THREE.MathUtils.degToRad(Math.min(89, outerDeg / 2));
          const penumbra = Math.max(0.05, Math.min(1, 1 - innerDeg / Math.max(1, outerDeg)));
          const intensity = Math.max(60, Math.min(3600, br * 1.45));
          const dist = Math.max(420, br * 4.2);
          const sl = new THREE.SpotLight(col, intensity, dist, angle, penumbra, 1.15);
          sl.position.set(...e.pos);
          const dir = sourceLightDir(e.props.angles, e.props.pitch);
          const tgt = new THREE.Object3D();
          tgt.position.set(e.pos[0] + dir[0] * 100, e.pos[1] + dir[1] * 100, e.pos[2] + dir[2] * 100);
          sl.target = tgt;
          sl.visible = !startDark;
          if (!startDark && !inSkyEnt && shadowSpotsUsed < 4) {
            sl.castShadow = true;
            sl.shadow.mapSize.set(512, 512);
            sl.shadow.bias = -0.0005;
            shadowSpotsUsed++;
          }
          targetScene.add(sl, tgt);
          se.light = sl;
        } else {
          const intensity = Math.max(40, Math.min(2400, br * 0.85));
          const dist = Math.max(384, br * 4);
          const pl = new THREE.PointLight(col, intensity, dist, 1.15);
          pl.position.set(...e.pos);
          pl.visible = !startDark;
          targetScene.add(pl);
          se.light = pl;
        }
      } else if (cls === 'light_environment') {
        const [r, g, b, br] = parseRgb(e.props._light, [255, 245, 225, 250]);
        const [ar, ag, ab, abr] = parseRgb(e.props._ambient, [175, 200, 235, 90]);
        const sunCol = new THREE.Color(r / 255, g / 255, b / 255);
        const ambCol = new THREE.Color(ar / 255, ag / 255, ab / 255);
        const sunInt = Math.max(0.8, Math.min(3.8, br / 115));
        const dir = sourceLightDir(e.props.angles, e.props.pitch ?? '-45');
        const sun = new THREE.DirectionalLight(sunCol, sunInt);
        sun.position.set(
          mapCenter.x - dir[0] * mapRadius * 1.4,
          mapCenter.y + Math.max(128, -dir[1] * mapRadius * 1.4),
          mapCenter.z - dir[2] * mapRadius * 1.4
        );
        sun.target.position.copy(mapCenter);
        sun.castShadow = true;
        sun.shadow.mapSize.set(2048, 2048);
        sun.shadow.camera.near = 16;
        sun.shadow.camera.far = mapRadius * 4.5;
        sun.shadow.camera.left = -mapRadius;
        sun.shadow.camera.right = mapRadius;
        sun.shadow.camera.top = mapRadius;
        sun.shadow.camera.bottom = -mapRadius;
        sun.shadow.bias = -0.0005;
        sun.shadow.normalBias = 0.75;
        this.scene.add(sun, sun.target);
        const ambInt = Math.max(0.35, Math.min(1.4, abr / 120));
        this.scene.add(new THREE.HemisphereLight(ambCol, 0x3a3834, ambInt));
        if (this.skyScene) {
          const skySun = new THREE.DirectionalLight(sunCol, sunInt);
          skySun.position.set(-dir[0] * 1000, Math.max(100, -dir[1] * 1000), -dir[2] * 1000);
          this.skyScene.add(skySun);
          this.skyScene.add(new THREE.HemisphereLight(ambCol, 0x3a3834, ambInt));
        }
      } else if (cls === 'env_fog_controller' && e.props.fogenable !== '0') {
        const [r, g, b] = parseRgb(e.props.fogcolor, [160, 175, 190, 255]);
        const maxDens = e.props.fogmaxdensity !== undefined && e.props.fogmaxdensity !== '' ? Number(e.props.fogmaxdensity) : 1;
        const dens = Number.isFinite(maxDens) ? Math.max(0, Math.min(1, maxDens)) : 1;
        if (dens > 0.01) {
          const near = Math.max(16, Number(e.props.fogstart ?? '256') || 256);
          const rawFar = Math.max(near + 64, Number(e.props.fogend ?? '2400') || 2400);
          const far = dens < 0.99 ? near + (rawFar - near) / Math.max(0.15, dens) : rawFar;
          const col = new THREE.Color(r / 255, g / 255, b / 255);
          this.scene.fog = new THREE.Fog(col, near, far);
          if (this.skyScene && skyFogEnable) {
            this.skyScene.fog = new THREE.Fog(col, near / this.skyScale, far / this.skyScale);
          }
          if (!this.hasSkyCube) this.scene.background = col;
        }
      } else if (cls === 'point_spotlight') {
        const [r, g, b] = parseRgb(e.props.rendercolor, [255, 255, 255, 255]);
        const len = Math.max(32, Math.min(2048, Number(e.props.spotlightlength ?? '500') || 500));
        const wid = Math.max(8, Math.min(256, Number(e.props.spotlightwidth ?? '50') || 50));
        const flags = Number(e.props.spawnflags ?? '3') || 0;
        const startOn = (flags & 1) !== 0;
        const dir = sourceAnglesToThreeDir(e.props.angles ?? '0 0 0');
        const dirVec = new THREE.Vector3(dir[0], dir[1], dir[2]).normalize();
        const coneGeo = new THREE.ConeGeometry(wid * 0.85, len, 14, 1, true);
        // Move cone apex to local origin pointing along -Y, then orient -Y to dirVec.
        coneGeo.translate(0, -len / 2, 0);
        const coneMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(r / 255, g / 255, b / 255),
          transparent: true,
          opacity: 0.14,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide
        });
        this.geos.push(coneGeo);
        this.mats.push(coneMat);
        const beam = new THREE.Mesh(coneGeo, coneMat);
        beam.position.set(e.pos[0], e.pos[1], e.pos[2]);
        beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dirVec);
        beam.visible = startOn;
        this.scene.add(beam);
        se.mesh = beam;
        se.enabled = startOn;
      } else if (cls === 'env_spark') {
        const flags = Number(e.props.spawnflags ?? '64') || 0;
        se.enabled = (flags & 64) !== 0;
        se.sparkAcc = Math.random() * Math.max(0.2, Number(e.props.MaxDelay ?? '2') || 2);
      } else if (cls === 'logic_branch') {
        se.value = e.props.InitialValue === '1' ? 1 : 0;
      } else if (cls === 'func_useableladder') {
        const p0s = parseSourceVec(e.props.point0);
        const p1s = parseSourceVec(e.props.point1);
        se.ladderA = p0s ? fromSource(p0s) : ([e.pos[0], e.pos[1] - 64, e.pos[2]] as V3);
        se.ladderB = p1s ? fromSource(p1s) : ([e.pos[0], e.pos[1] + 64, e.pos[2]] as V3);
      } else if (se.isNpc) {
        se.mesh = this.makeNpcMesh(cls);
        se.mesh.position.set(e.pos[0], e.pos[1], e.pos[2]);
        se.mesh.userData.simEnt = se;
        se.mesh.traverse((o) => {
          o.userData.simEnt = se;
        });
        this.scene.add(se.mesh);
      } else if (cls === 'ambient_generic') {
        const flags = Number(e.props.spawnflags ?? '0') || 0;
        se.soundGlobal = (flags & 1) !== 0;
        se.soundLoop = (flags & 32) === 0;
        se.soundVol = Math.max(0, Math.min(1, (Number(e.props.health ?? '10') || 10) / 10));
        se.soundRadius = Math.max(64, Number(e.props.radius ?? '1250') || 1250);
        const startSilent = (flags & 16) !== 0;
        const sndPath = (e.props.message ?? '').trim();
        if (this.audioCtx && assets?.loadSound && sndPath) {
          const ctx = this.audioCtx;
          assets
            .loadSound(sndPath.replace(/^sound\//i, '').replace(/\\/g, '/').toLowerCase())
            .then((bytes) => (bytes ? ctx.decodeAudioData(bytes.slice().buffer) : null))
            .then((buf) => {
              if (!buf || token !== this.runToken || !this.active) return;
              se.soundBuf = buf;
              if (!startSilent) this.playAmbient(se);
            })
            .catch(() => {});
        }
      } else if (se.isPickup || cls.startsWith('prop_')) {
        const col = cls.startsWith('weapon_')
          ? 0xd4a22c
          : cls.includes('health')
            ? 0xd94848
            : cls.includes('battery')
              ? 0x4ca8e0
              : cls === 'item_suit'
                ? 0xe88b1e
                : 0x6283a8;
        const size: V3 = cls.startsWith('prop_') ? [26, 44, 26] : [18, 12, 18];
        const geo = new THREE.BoxGeometry(1, 1, 1);
        const mat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.72, metalness: 0.15, envMapIntensity: 0.6 });
        this.geos.push(geo);
        this.mats.push(mat);
        const m = new THREE.Mesh(geo, mat);
        m.scale.set(...size);
        m.position.set(e.pos[0], e.pos[1] + size[1] / 2, e.pos[2]);
        m.castShadow = !inSkyEnt;
        m.receiveShadow = !inSkyEnt;
        m.userData.simEnt = se;
        targetScene.add(m);
        se.mesh = m;
        if (cls.startsWith('prop_') && e.props.model) {
          const mdl = e.props.model.replace(/\\/g, '/').toLowerCase();
          const applyBoundsFallback = (): void => {
            if (!assets?.loadModelBounds) return;
            assets
              .loadModelBounds(mdl)
              .then((bb) => {
                if (!bb || token !== this.runToken || !this.active || !se.mesh) return;
                const sx = Math.max(4, bb.max[0] - bb.min[0]);
                const sz = Math.max(4, bb.max[1] - bb.min[1]);
                const sy = Math.max(4, bb.max[2] - bb.min[2]);
                se.mesh.scale.set(sx, sy, sz);
                se.mesh.position.set(
                  e.pos[0] + (bb.min[0] + bb.max[0]) / 2,
                  e.pos[1] + (bb.min[2] + bb.max[2]) / 2,
                  e.pos[2] - (bb.min[1] + bb.max[1]) / 2
                );
              })
              .catch(() => {});
          };
          if (assets?.loadModelMesh) {
            assets
              .loadModelMesh(mdl)
              .then((mdlData) => {
                if (token !== this.runToken || !this.active || !se.mesh) return;
                if (!mdlData) {
                  applyBoundsFallback();
                  return;
                }
                const built = buildThreeModelGroup(mdlData);
                built.group.traverse((obj) => {
                  obj.userData.simEnt = se;
                  if (!(obj instanceof THREE.Mesh)) return;
                  obj.castShadow = !inSkyEnt;
                  obj.receiveShadow = !inSkyEnt;
                  const groups = mdlData.groups.length ? mdlData.groups : [{ start: 0, count: 0, material: '' }];
                  const stdMats = groups.map((g) => {
                    const pbr = matPbrProps(g.material || '');
                    const sm = new THREE.MeshStandardMaterial({
                      color: 0xb0bac4,
                      roughness: pbr.roughness,
                      metalness: pbr.metalness,
                      envMapIntensity: pbr.envMapIntensity
                    });
                    this.mats.push(sm);
                    if (g.material && assets?.loadThumb) {
                      assets
                        .loadThumb(g.material.replace(/\\/g, '/').toLowerCase(), 256)
                        .then((th) => {
                          if (!th || token !== this.runToken || !this.active || !th.w || !th.h || !th.data?.length) return;
                          const mt = new THREE.DataTexture(new Uint8Array(th.data), th.w, th.h, THREE.RGBAFormat);
                          // mdl.ts already converts V -> (1 - V), so MDL DataTextures MUST keep flipY = false.
                          configureTex(mt, false, true);
                          this.textures.push(mt);
                          sm.map = mt;
                          sm.color.setHex(0xffffff);
                          sm.needsUpdate = true;
                        })
                        .catch(() => {});
                    }
                    return sm;
                  });
                  obj.material = stdMats.length === 1 ? stdMats[0] : stdMats;
                });
                built.group.position.set(...e.pos);
                const a = (e.props.angles ?? '0 0 0').trim().split(/\s+/).map(Number);
                built.group.rotation.order = 'YXZ';
                built.group.rotation.set(
                  THREE.MathUtils.degToRad(Number.isFinite(a[0]) ? a[0] : 0),
                  THREE.MathUtils.degToRad(Number.isFinite(a[1]) ? a[1] : 0),
                  THREE.MathUtils.degToRad(Number.isFinite(a[2]) ? a[2] : 0)
                );
                targetScene.remove(se.mesh);
                targetScene.add(built.group);
                se.mesh = built.group;
                this.mdlDisposers.push(built.dispose);
              })
              .catch(() => applyBoundsFallback());
          } else {
            applyBoundsFallback();
          }
        }
      } else if (cls === 'infodecal' || cls === 'info_overlay') {
        const qg = new THREE.PlaneGeometry(64, 64);
        const qm = new THREE.MeshBasicMaterial({ color: cls === 'infodecal' ? 0xf28482 : 0xf6bd60, side: THREE.DoubleSide, transparent: true, opacity: 0.72, depthWrite: false });
        this.geos.push(qg);
        this.mats.push(qm);
        const q = new THREE.Mesh(qg, qm);
        q.position.set(...e.pos);
        const d = sourceAnglesToThreeDir(e.props.angles ?? '0 0 0');
        q.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(d[0], d[1], d[2]).normalize());
        targetScene.add(q);
        se.mesh = q;
        const texName = (e.props.texture ?? e.props.material ?? '').trim().toLowerCase();
        if (assets?.loadThumb && texName) {
          assets
            .loadThumb(texName, 256)
            .then((th) => {
              if (!th || token !== this.runToken || !this.active) return;
              const dt = new THREE.DataTexture(new Uint8Array(th.data), th.w, th.h, THREE.RGBAFormat);
              configureTex(dt, true, false);
              this.textures.push(dt);
              qm.map = dt;
              qm.color.setHex(0xffffff);
              qm.opacity = 1;
              qm.needsUpdate = true;
            })
            .catch(() => {});
        }
      }

      if (!inSkyEnt) this.entities.push(se);
    }

    if (!foundSpawn) {
      this.spawnPos = [0, 32, 0];
      this.spawnYaw = 0;
    }
    this.respawn();
    if (data.meta?.title) this.showBanner(data.meta.title, 2.5);

    for (const se of this.entities) {
      if (se.classname === 'logic_auto') this.fireOutput(se.outputs, 'OnMapSpawn');
    }

    this.bindInput();
    this.lastT = performance.now();
    this.raf = requestAnimationFrame(this.loop);
    if (initialDialog) this.showDialog(initialDialog);
    else this.dom.canvas.requestPointerLock?.();
  }

  getLocalPlaytestState(): PeerPlaytestState {
    return {
      active: this.active,
      pos: [this.pos.x, this.pos.y, this.pos.z],
      yaw: this.yaw,
      pitch: this.pitch,
      hp: Math.ceil(this.health),
      flash: this.flashOn,
      weapon: this.weaponSlot === 1 ? 'crowbar' : this.weaponSlot === 3 ? 'physcannon' : 'pistol'
    };
  }

  /** Renders remote teammates inside F6 Playtest with live position, visor color, nameplate & flashlight! */
  applyRemotePeers(peers: Peer[]): void {
    if (!this.active) return;
    const seen = new Set<string>();
    for (const p of peers) {
      if (!p.playtest?.active) continue;
      seen.add(p.id);
      let av = this.remoteAvatars.get(p.id);
      if (!av) {
        const g = new THREE.Group();
        const col = new THREE.Color(p.color || '#4cc9f0');
        const body = new THREE.Mesh(
          new THREE.BoxGeometry(26, 62, 26),
          new THREE.MeshStandardMaterial({ color: col, roughness: 0.6 })
        );
        body.position.y = 31;
        const visor = new THREE.Mesh(
          new THREE.BoxGeometry(18, 8, 6),
          new THREE.MeshBasicMaterial({ color: 0xffffff })
        );
        visor.position.set(0, 52, -13);
        const cv = document.createElement('canvas');
        cv.width = 256;
        cv.height = 48;
        const ctx = cv.getContext('2d');
        if (ctx) {
          ctx.fillStyle = 'rgba(0,0,0,0.65)';
          ctx.fillRect(0, 0, 256, 48);
          ctx.fillStyle = '#fff';
          ctx.font = 'bold 26px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(p.name, 128, 33);
        }
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), depthTest: false }));
        sp.position.y = 82;
        sp.scale.set(44, 8, 1);
        g.add(body, visor, sp);
        const target = new THREE.Object3D();
        const light = new THREE.SpotLight(0xfff6e0, 220, 700, Math.PI / 6, 0.4, 1.2);
        light.target = target;
        g.add(light, target);
        this.scene.add(g);
        av = { group: g, light, target };
        this.remoteAvatars.set(p.id, av);
      }
      av.group.position.set(...p.playtest.pos);
      av.group.rotation.y = p.playtest.yaw;
      av.light.visible = p.playtest.flash;
      av.light.position.set(0, 56, -8);
      av.target.position.set(0, 56 + Math.sin(p.playtest.pitch) * 120, -120);
    }
    for (const [id, av] of this.remoteAvatars) {
      if (!seen.has(id)) {
        this.scene.remove(av.group);
        this.remoteAvatars.delete(id);
      }
    }
  }

  /** Computes the next waypoint toward `goal` over the `info_node` graph using A*. */
  nextNavWaypoint(from: V3, goal: V3): V3 | null {
    if (this.navNodes.length < 2) return null;
    const nearest = (p: V3): number => {
      let best = 0;
      let bd = Infinity;
      for (let i = 0; i < this.navNodes.length; i++) {
        const n = this.navNodes[i];
        const d = (n[0] - p[0]) ** 2 + (n[1] - p[1]) ** 2 + (n[2] - p[2]) ** 2;
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      return best;
    };
    const start = nearest(from);
    const target = nearest(goal);
    if (start === target) return this.navNodes[target];
    const open = new Set<number>([start]);
    const came = new Map<number, number>();
    const gScore = new Map<number, number>([[start, 0]]);
    const h = (i: number): number => {
      const a = this.navNodes[i];
      const b = this.navNodes[target];
      return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    };
    const fScore = new Map<number, number>([[start, h(start)]]);
    for (let iter = 0; iter < 64 && open.size; iter++) {
      let cur = -1;
      let bestF = Infinity;
      for (const n of open) {
        const f = fScore.get(n) ?? Infinity;
        if (f < bestF) {
          bestF = f;
          cur = n;
        }
      }
      if (cur === target) {
        let step = cur;
        while (came.has(step) && came.get(step) !== start) step = came.get(step)!;
        return this.navNodes[step];
      }
      open.delete(cur);
      for (const nb of this.navAdj[cur] ?? []) {
        const a = this.navNodes[cur];
        const b = this.navNodes[nb];
        const tg = (gScore.get(cur) ?? Infinity) + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (tg < (gScore.get(nb) ?? Infinity)) {
          came.set(nb, cur);
          gScore.set(nb, tg);
          fScore.set(nb, tg + h(nb));
          open.add(nb);
        }
      }
    }
    return null;
  }

  /** Applies a synchronized Co-op F6 event (door toggle, button press, breakable shatter, shot tracer). */
  applyRemoteEvent(ev: PlaytestEventWire): void {
    if (!this.active) return;
    if (ev.kind === 'shoot' && ev.pos && ev.endPos) {
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...ev.pos), new THREE.Vector3(...ev.endPos)]);
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: new THREE.Color(ev.color || '#ffd275'), transparent: true, opacity: 0.9 }));
      this.scene.add(line);
      this.tracers.push({ line, born: performance.now() });
    } else if (ev.kind === 'door' && ev.targetId) {
      const b = this.brushes.find((x) => x.id === ev.targetId);
      if (b) b.moveDir = b.moveProgress > 0.5 ? -1 : 1;
    } else if (ev.kind === 'break' && ev.targetId) {
      const b = this.brushes.find((x) => x.id === ev.targetId);
      if (b) {
        b.killed = true;
        b.solid = false;
        b.mesh.visible = false;
      }
    } else if (ev.kind === 'use' && ev.targetId) {
      const b = this.brushes.find((x) => x.id === ev.targetId);
      if (b) this.fireOutput(b.outputs, 'OnPressed');
    }
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.runToken++;
    cancelAnimationFrame(this.raf);
    if (this.audioCtx) {
      for (const se of this.entities) this.stopAmbient(se);
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (document.pointerLockElement === this.dom.canvas) document.exitPointerLock?.();
    for (const [t, ev, fn] of this.boundHandlers) t.removeEventListener(ev, fn);
    this.boundHandlers = [];
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    for (const t of this.textures) t.dispose();
    for (const d of this.mdlDisposers) d();
    this.mdlDisposers = [];
    this.skyCube?.dispose();
    this.skyCube = null;
    this.envRT?.dispose();
    this.envRT = null;
    this.skyScene = null;
    this.skyCam = null;
    this.hasSkyCube = false;
    for (const s of this.sparks) {
      s.mesh.geometry.dispose();
      (s.mesh.material as THREE.Material).dispose();
    }
    for (const b of this.blasts) {
      b.mesh.geometry.dispose();
      (b.mesh.material as THREE.Material).dispose();
    }
    this.sparks = [];
    this.blasts = [];
    this.shakeAmp = 0;
    this.geos = [];
    this.mats = [];
    this.textures = [];
    if (this.renderer) {
      this.renderer.autoClear = true;
      this.renderer.dispose();
      this.renderer = null;
    }
    this.closeDialog(false);
    this.dom.overlay.hidden = true;
    this.onExit();
  }

  private makeNpcMesh(cls: string): THREE.Group {
    const grp = new THREE.Group();
    const col = cls.includes('combine') ? 0x456b96 : cls.includes('citizen') ? 0x4ca68a : 0xb84646;
    const bodyGeo = new THREE.BoxGeometry(26, 48, 20);
    const headGeo = new THREE.BoxGeometry(14, 14, 14);
    const mat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.72, metalness: 0.1, envMapIntensity: 0.55 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xd8b496, roughness: 0.85, metalness: 0, envMapIntensity: 0.45 });
    this.geos.push(bodyGeo, headGeo);
    this.mats.push(mat, headMat);
    const body = new THREE.Mesh(bodyGeo, mat);
    body.position.y = 24;
    body.castShadow = true;
    body.receiveShadow = true;
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.y = 56;
    head.castShadow = true;
    head.receiveShadow = true;
    grp.add(body, head);
    return grp;
  }

  private respawn(): void {
    this.pos.set(...this.spawnPos);
    this.vel.set(0, 0, 0);
    this.yaw = this.spawnYaw;
    this.pitch = 0;
    this.health = 100;
    this.crouched = false;
    this.grounded = false;
    this.onLadderNow = false;
    this.ladderJumpLock = 0;
  }

  private showBanner(text: string, seconds = 3): void {
    this.dom.hudBanner.textContent = text;
    this.bannerTimer = seconds;
  }

  private resize(): void {
    if (!this.renderer) return;
    const w = Math.max(2, this.dom.overlay.clientWidth);
    const h = Math.max(2, this.dom.overlay.clientHeight);
    this.renderer.setSize(w, h, false);
    this.cam.aspect = w / h;
    this.cam.updateProjectionMatrix();
  }

  private on(t: EventTarget, ev: string, fn: EventListener): void {
    t.addEventListener(ev, fn);
    this.boundHandlers.push([t, ev, fn]);
  }

  private bindInput(): void {
    this.on(window, 'resize', () => this.resize());
    this.on(this.dom.canvas, 'pointerdown', ((e: PointerEvent) => {
      if (this.audioCtx?.state === 'suspended') void this.audioCtx.resume().catch(() => {});
      if (this.activeDialog) return;
      if (document.pointerLockElement !== this.dom.canvas) {
        this.dom.canvas.requestPointerLock?.();
        return;
      }
      if (e.button === 0) {
        if (this.weaponSlot === 3) this.gravityGunPunt();
        else this.fireWeapon();
      } else if (e.button === 2 && this.weaponSlot === 3) {
        this.gravityGunGrabOrDrop();
      }
    }) as EventListener);
    this.on(window, 'mousemove', ((e: MouseEvent) => {
      if (document.pointerLockElement !== this.dom.canvas) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch = Math.max(-1.52, Math.min(1.52, this.pitch - e.movementY * 0.0022));
    }) as EventListener);
    this.on(window, 'keydown', ((e: KeyboardEvent) => {
      if (!this.active) return;
      if (this.activeDialog) {
        if (e.code === 'Escape') {
          e.preventDefault();
          this.closeDialog(true);
          return;
        }
        const m = /^Digit([1-4])$/.exec(e.code);
        if (m) {
          const idx = Number(m[1]) - 1;
          if (idx < Math.max(1, this.activeDialog.choices.length)) {
            e.preventDefault();
            this.pickDialogChoice(idx);
          }
        }
        return;
      }
      this.keys.add(e.code);
      if (e.code === 'Escape') {
        e.preventDefault();
        this.stop();
        return;
      }
      if (e.code === 'KeyE') this.useAction();
      else if (e.code === 'Digit1') {
        this.weaponSlot = 1;
        this.heldPhys = null;
        this.showBanner('CROWBAR', 0.9);
      } else if (e.code === 'Digit2') {
        this.weaponSlot = 2;
        this.heldPhys = null;
        this.showBanner('PISTOL / SMG', 0.9);
      } else if (e.code === 'Digit3') {
        this.weaponSlot = 3;
        this.showBanner('GRAVITY GUN (RMB Grab / LMB Punt)', 1.5);
      } else if (e.code === 'F9') {
        e.preventDefault();
        this.quickSave = { pos: [this.pos.x, this.pos.y, this.pos.z], yaw: this.yaw, pitch: this.pitch, health: this.health, suit: this.suit, weapon: this.weaponSlot };
        this.showBanner('QUICKSAVED (F9)', 1.2);
      } else if (e.code === 'F10' && this.quickSave) {
        e.preventDefault();
        this.pos.set(...this.quickSave.pos);
        this.yaw = this.quickSave.yaw;
        this.pitch = this.quickSave.pitch;
        this.health = this.quickSave.health;
        this.suit = this.quickSave.suit;
        this.weaponSlot = this.quickSave.weapon;
        this.vel.set(0, 0, 0);
        this.showBanner('QUICKLOADED (F10)', 1.2);
      } else if (e.code === 'KeyF') {
        this.flashOn = !this.flashOn;
        this.flashlight.visible = this.flashOn;
      } else if (e.code === 'KeyN') {
        this.noclip = !this.noclip;
        this.vel.set(0, 0, 0);
        this.showBanner(this.noclip ? 'NOCLIP ON' : 'NOCLIP OFF', 1.2);
      } else if (e.code === 'KeyR') {
        this.respawn();
        this.showBanner('RESPAWNED', 1);
      } else if (e.code === 'Space' && (this.grounded || this.onLadderNow) && !this.noclip) {
        this.vel.y = 242;
        this.grounded = false;
        if (this.onLadderNow) {
          this.onLadderNow = false;
          this.ladderJumpLock = 0.22;
        }
      }
    }) as EventListener);
    this.on(window, 'keyup', ((e: KeyboardEvent) => {
      this.keys.delete(e.code);
    }) as EventListener);
  }

  // ---------- I/O Simulation Engine ----------

  private fireOutput(outputs: string, outputName: string): void {
    const low = outputName.toLowerCase();
    for (const r of parseConnections(outputs).rows) {
      if (r.output.toLowerCase() !== low) continue;
      const delay = Math.max(0, Number(r.delay) || 0);
      this.ioQueue.push({ at: this.simTime + delay, target: r.target, input: r.input, param: r.param });
    }
  }

  private matchTarget(pattern: string, name: string): boolean {
    if (!name) return false;
    if (pattern.toLowerCase() === name.toLowerCase()) return true;
    if (pattern.includes('*')) {
      const re = new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
      return re.test(name);
    }
    return false;
  }

  private processIO(): void {
    const ready: PendingIO[] = [];
    this.ioQueue = this.ioQueue.filter((item) => {
      if (item.at <= this.simTime) {
        ready.push(item);
        return false;
      }
      return true;
    });
    for (const ev of ready) {
      const inp = ev.input.toLowerCase();
      for (const sb of this.brushes) {
        if (sb.killed || !this.matchTarget(ev.target, sb.targetname)) continue;
        if (inp === 'open') {
          if (!sb.locked) sb.moveDir = 1;
        } else if (inp === 'close') {
          sb.moveDir = -1;
        } else if (inp === 'toggle') {
          if (sb.classname.startsWith('func_door') || sb.classname === 'func_movelinear') {
            if (!sb.locked) sb.moveDir = sb.moveProgress > 0.5 ? -1 : 1;
          } else {
            sb.enabled = !sb.enabled;
            sb.mesh.visible = sb.enabled;
          }
        } else if (inp === 'lock') sb.locked = true;
        else if (inp === 'unlock') sb.locked = false;
        else if (inp === 'press' && sb.classname === 'func_button' && !sb.locked) {
          this.fireOutput(sb.outputs, 'OnPressed');
        } else if (inp === 'enable') {
          sb.enabled = true;
          sb.mesh.visible = true;
        } else if (inp === 'disable') {
          sb.enabled = false;
          sb.mesh.visible = false;
        } else if (inp === 'break' || inp === 'kill') {
          sb.killed = true;
          sb.solid = false;
          sb.mesh.visible = false;
          if (inp === 'break') this.fireOutput(sb.outputs, 'OnBreak');
        }
      }
      for (const se of this.entities) {
        if (se.killed || !this.matchTarget(ev.target, se.targetname)) continue;
        if (inp === 'trigger' && se.classname === 'logic_relay' && se.enabled) {
          this.fireOutput(se.outputs, 'OnTrigger');
        } else if (inp === 'enable') {
          se.enabled = true;
          if (se.classname === 'npc_maker') this.spawnFromMaker(se);
        } else if (inp === 'disable') {
          se.enabled = false;
        } else if (inp === 'spawn' && se.classname === 'npc_maker') {
          this.spawnFromMaker(se);
        } else if (inp === 'add' && se.classname === 'math_counter') {
          se.value += Number(ev.param) || 1;
          if (se.value >= se.maxVal) this.fireOutput(se.outputs, 'OnHitMax');
        } else if (inp === 'subtract' && se.classname === 'math_counter') {
          se.value -= Number(ev.param) || 1;
          if (se.value <= se.minVal) this.fireOutput(se.outputs, 'OnHitMin');
        } else if (inp === 'setvalue' && se.classname === 'math_counter') {
          se.value = Number(ev.param) || 0;
          if (se.value >= se.maxVal) this.fireOutput(se.outputs, 'OnHitMax');
          else if (se.value <= se.minVal) this.fireOutput(se.outputs, 'OnHitMin');
        } else if (inp === 'multiply' && se.classname === 'math_counter') {
          se.value *= Number(ev.param) || 1;
          if (se.value >= se.maxVal) this.fireOutput(se.outputs, 'OnHitMax');
        } else if (inp === 'divide' && se.classname === 'math_counter') {
          const d = Number(ev.param);
          if (Number.isFinite(d) && d !== 0) se.value /= d;
          if (se.value <= se.minVal) this.fireOutput(se.outputs, 'OnHitMin');
        } else if (se.classname === 'logic_branch' && ['setvalue', 'setvaluetest', 'toggle', 'toggletest', 'test'].includes(inp)) {
          if (inp === 'setvalue' || inp === 'setvaluetest') se.value = Number(ev.param) ? 1 : 0;
          else if (inp === 'toggle' || inp === 'toggletest') se.value = se.value ? 0 : 1;
          if (inp !== 'setvalue' && inp !== 'toggle') {
            this.fireOutput(se.outputs, se.value ? 'OnTrue' : 'OnFalse');
          }
        } else if (se.classname === 'logic_case' && ['invalue', 'pickrandom', 'pickrandomshuffle'].includes(inp)) {
          this.fireLogicCase(se, inp, ev.param);
        } else if (inp === 'startshake' && se.classname === 'env_shake') {
          const global = ((Number(se.props.spawnflags ?? '0') || 0) & 1) !== 0;
          const radius = Number(se.props.radius ?? '800') || 800;
          const dist = Math.hypot(this.pos.x - se.pos[0], this.pos.y - se.pos[1], this.pos.z - se.pos[2]);
          if (global || dist <= radius) {
            const falloff = global ? 1 : Math.max(0.2, 1 - dist / radius);
            this.shakeAmp = Math.max(this.shakeAmp, (Number(se.props.amplitude ?? '8') || 8) * falloff);
            this.shakeDur = Math.max(0.2, Number(se.props.duration ?? '2') || 2);
            this.shakeTime = this.shakeDur;
          }
        } else if (inp === 'stopshake' && se.classname === 'env_shake') {
          this.shakeTime = 0;
          this.shakeAmp = 0;
        } else if (se.classname === 'env_spark' && ['startspark', 'stopspark', 'togglespark', 'sparkonce'].includes(inp)) {
          if (inp === 'startspark') se.enabled = true;
          else if (inp === 'stopspark') se.enabled = false;
          else if (inp === 'togglespark') se.enabled = !se.enabled;
          else this.spawnSparks(se.pos, Number(se.props.Magnitude ?? '2') || 2);
        } else if (inp === 'explode' && se.classname === 'env_explosion') {
          this.spawnExplosion(se);
        } else if (se.classname === 'point_spotlight' && (inp === 'lighton' || inp === 'lightoff')) {
          se.enabled = inp === 'lighton';
          if (se.mesh) se.mesh.visible = se.enabled;
        } else if ((inp === 'display' || inp === 'showhudhint') && (se.classname === 'game_text' || se.classname === 'env_hudhint')) {
          const matchDlg = this.gui?.dialogs.find(
            (d) =>
              (se.targetname && (se.targetname.toLowerCase() === `dlg_${d.id}` || se.targetname.toLowerCase() === d.id)) ||
              (se.props.message && se.props.message.trim().toLowerCase() === `dlg_${d.id}`)
          );
          if (matchDlg) this.showDialog(matchDlg);
          else this.showBanner(se.props.message || se.targetname || 'OBJECTIVE', Math.max(2, Number(se.props.holdtime ?? '3.5') || 3.5));
        } else if (inp === 'fade' && se.classname === 'env_fade') {
          const fadeIn = ((Number(se.props.spawnflags ?? '0') || 0) & 1) !== 0;
          const dur = Math.max(0.3, Number(se.props.duration ?? '1.4') || 1.4);
          this.dom.fadeEl.style.transition = 'none';
          this.dom.fadeEl.style.opacity = fadeIn ? '1' : '0';
          requestAnimationFrame(() => {
            this.dom.fadeEl.style.transition = `opacity ${dur}s linear`;
            this.dom.fadeEl.style.opacity = fadeIn ? '0' : '1';
          });
        } else if (inp === 'turnon' && se.light) se.light.visible = true;
        else if (inp === 'turnoff' && se.light) se.light.visible = false;
        else if (inp === 'toggle' && se.light) se.light.visible = !se.light.visible;
        else if (se.classname === 'ambient_generic') {
          if (inp === 'playsound') this.playAmbient(se);
          else if (inp === 'stopsound' || inp === 'fadeout') this.stopAmbient(se);
          else if (inp === 'togglesound') {
            if (se.soundPlaying) this.stopAmbient(se);
            else this.playAmbient(se);
          } else if (inp === 'volume') {
            const v = Number(ev.param);
            if (Number.isFinite(v)) se.soundVol = Math.max(0, Math.min(1, v / 10));
          }
        } else if (inp === 'endgame' && se.classname === 'game_end') this.showBanner('LEVEL COMPLETE (ESC to return)', 6);
        else if (inp === 'kill') {
          se.killed = true;
          if (se.mesh) se.mesh.visible = false;
          if (se.light) se.light.visible = false;
        }
      }
    }
  }

  private spawnFromMaker(maker: SimEntity): void {
    const npcCls = maker.props.NPCType || 'npc_zombie';
    const mesh = this.makeNpcMesh(npcCls);
    mesh.position.set(maker.pos[0], maker.pos[1], maker.pos[2]);
    const npc: SimEntity = {
      id: `${maker.id}_${Math.random().toString(36).slice(2, 6)}`,
      data: maker.data,
      classname: npcCls,
      targetname: '',
      pos: [...maker.pos] as V3,
      mesh,
      enabled: true,
      killed: false,
      value: 0,
      minVal: 0,
      maxVal: 1,
      timerAcc: 0,
      hp: 60,
      isNpc: true,
      isPickup: false,
      props: {},
      outputs: ''
    };
    mesh.traverse((o) => {
      o.userData.simEnt = npc;
    });
    this.scene.add(mesh);
    this.entities.push(npc);
    this.fireOutput(maker.outputs, 'OnSpawnNPC');
  }

  private fireLogicCase(se: SimEntity, inp: string, param: string): void {
    const outRows = parseConnections(se.outputs).rows;
    const nums = new Set<number>();
    for (const k of Object.keys(se.props)) {
      const m = /^case(\d+)$/i.exec(k);
      if (m && se.props[k] !== '') nums.add(Number(m[1]));
    }
    for (const r of outRows) {
      const m = /^oncase(\d+)$/i.exec(r.output);
      if (m) nums.add(Number(m[1]));
    }
    const list = [...nums].filter((n) => n >= 1 && n <= 16).sort((a, b) => a - b);
    const pad = (n: number): string => `OnCase${String(n).padStart(2, '0')}`;
    if (inp === 'invalue') {
      const hit = list.find((n) => (se.props[`Case${String(n).padStart(2, '0')}`] ?? se.props[`case${String(n).padStart(2, '0')}`] ?? '') === param);
      this.fireOutput(se.outputs, hit !== undefined ? pad(hit) : 'OnDefault');
      return;
    }
    if (!list.length) {
      this.fireOutput(se.outputs, 'OnDefault');
      return;
    }
    if (inp === 'pickrandom') {
      const n = list[Math.floor(Math.random() * list.length)];
      this.fireOutput(se.outputs, pad(n));
      return;
    }
    if (!se.shuffled?.length) se.shuffled = [...list];
    const idx = Math.floor(Math.random() * se.shuffled.length);
    const picked = se.shuffled.splice(idx, 1)[0];
    this.fireOutput(se.outputs, pad(picked));
  }

  private spawnSparks(origin: V3, magnitude = 2): void {
    const count = Math.max(8, Math.min(28, Math.round(magnitude * 8)));
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = origin[0];
      pos[i * 3 + 1] = origin[1];
      pos[i * 3 + 2] = origin[2];
      const ang = Math.random() * Math.PI * 2;
      const spd = (40 + Math.random() * 140) * Math.max(0.6, Math.min(2, magnitude / 2));
      vel[i * 3] = Math.cos(ang) * spd;
      vel[i * 3 + 1] = 60 + Math.random() * 150;
      vel[i * 3 + 2] = Math.sin(ang) * spd;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ color: 0xffd166, size: 6, transparent: true, opacity: 1, depthWrite: false });
    const mesh = new THREE.Points(geo, mat);
    this.scene.add(mesh);
    this.sparks.push({ mesh, vel, age: 0, life: 0.45 + Math.random() * 0.25 });
  }

  private spawnExplosion(se: SimEntity): void {
    const mag = Math.max(10, Number(se.props.iMagnitude ?? '100') || 100);
    const noDmg = ((Number(se.props.spawnflags ?? '0') || 0) & 1) !== 0;
    const radius = Math.max(128, mag * 2.4);
    const geo = new THREE.SphereGeometry(1, 14, 10);
    const mat = new THREE.MeshBasicMaterial({ color: 0xff8c2a, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(se.pos[0], se.pos[1], se.pos[2]);
    const light = new THREE.PointLight(0xff9933, 6, radius * 2.2, 1.2);
    light.position.set(se.pos[0], se.pos[1] + 8, se.pos[2]);
    this.scene.add(mesh, light);
    this.blasts.push({ mesh, light, age: 0, life: 0.55, maxR: radius * 0.45 });
    this.spawnSparks(se.pos, 4);
    const pd = Math.hypot(this.pos.x - se.pos[0], this.pos.y - se.pos[1], this.pos.z - se.pos[2]);
    if (pd < radius * 2.5) {
      const f = Math.max(0.25, 1 - pd / (radius * 2.5));
      this.shakeAmp = Math.max(this.shakeAmp, 14 * f);
      this.shakeDur = Math.max(0.35, 0.7 * f);
      this.shakeTime = Math.max(this.shakeTime, this.shakeDur);
    }
    if (!noDmg) {
      if (pd < radius) this.takeDamage(mag * (1 - pd / radius));
      for (const npc of this.entities) {
        if (!npc.isNpc || npc.killed) continue;
        const nd = Math.hypot(npc.pos[0] - se.pos[0], npc.pos[1] - se.pos[1], npc.pos[2] - se.pos[2]);
        if (nd < radius) {
          npc.hp -= mag * (1 - nd / radius);
          this.fireOutput(npc.outputs, 'OnDamaged');
          if (npc.hp <= 0) {
            npc.killed = true;
            if (npc.mesh) npc.mesh.visible = false;
            this.kills++;
            this.fireOutput(npc.outputs, 'OnDeath');
          }
        }
      }
    }
  }

  private findLookTarget(maxDist: number): { brush?: SimBrush; ent?: SimEntity; point?: THREE.Vector3 } {
    this.ray.setFromCamera(new THREE.Vector2(0, 0), this.cam);
    this.ray.far = maxDist;
    const targets: THREE.Object3D[] = [];
    for (const b of this.brushes) if (!b.killed && b.mesh.visible) targets.push(b.mesh);
    for (const e of this.entities)
      if (!e.killed && (e.isNpc || e.classname === 'prop_physics' || e.classname === 'prop_door_rotating') && e.mesh && e.mesh.visible) {
        targets.push(e.mesh);
      }
    const hit = this.ray.intersectObjects(targets, true)[0];
    if (!hit) return {};
    return {
      brush: hit.object.userData.simBrush as SimBrush | undefined,
      ent: hit.object.userData.simEnt as SimEntity | undefined,
      point: hit.point
    };
  }

  private useAction(): void {
    const hit = this.findLookTarget(108);
    if (hit.ent && hit.ent.classname === 'prop_door_rotating' && hit.ent.mesh) {
      const open = Math.abs(hit.ent.mesh.rotation.y) > 0.2;
      hit.ent.mesh.rotation.y = open ? 0 : Math.PI / 2;
      this.fireOutput(hit.ent.outputs, open ? 'OnClose' : 'OnOpen');
      return;
    }
    const b = hit.brush;
    if (!b) return;
    if (b.classname === 'func_button') {
      this.fireOutput(b.outputs, 'OnPressed');
      this.onPlaytestEvent({ kind: 'use', targetId: b.id });
      this.showBanner(b.targetname ? `Pressed ${b.targetname}` : 'Button pressed', 1);
    } else if (b.classname === 'func_door' || b.classname === 'func_door_rotating') {
      if (b.locked) {
        this.fireOutput(b.outputs, 'OnLockedUse');
        this.showBanner('LOCKED', 1.2);
      } else {
        b.moveDir = b.moveProgress > 0.5 ? -1 : 1;
        this.onPlaytestEvent({ kind: 'door', targetId: b.id });
        this.fireOutput(b.outputs, b.moveDir > 0 ? 'OnOpen' : 'OnClose');
      }
    }
  }

  private gravityGunGrabOrDrop(): void {
    if (this.heldPhys) {
      this.heldPhys = null;
      return;
    }
    const hit = this.findLookTarget(240);
    if (hit.brush && hit.brush.classname === 'func_physbox' && !hit.brush.killed) {
      this.heldPhys = { target: hit.brush, vel: new THREE.Vector3() };
    } else if (hit.ent && hit.ent.classname === 'prop_physics' && !hit.ent.killed && hit.ent.mesh) {
      this.heldPhys = { target: hit.ent, vel: new THREE.Vector3() };
    }
  }

  private gravityGunPunt(): void {
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.cam.quaternion).normalize();
    if (this.heldPhys) {
      const id = this.heldPhys.target.id;
      this.physVels.set(id, fwd.clone().multiplyScalar(860).add(new THREE.Vector3(0, 120, 0)));
      this.heldPhys = null;
      return;
    }
    const hit = this.findLookTarget(260);
    if (hit.brush && hit.brush.classname === 'func_physbox' && !hit.brush.killed) {
      this.physVels.set(hit.brush.id, fwd.clone().multiplyScalar(860).add(new THREE.Vector3(0, 120, 0)));
    } else if (hit.ent && hit.ent.classname === 'prop_physics' && !hit.ent.killed && hit.ent.mesh) {
      this.physVels.set(hit.ent.id, fwd.clone().multiplyScalar(860).add(new THREE.Vector3(0, 120, 0)));
    }
  }

  private fireWeapon(): void {
    const range = this.weaponSlot === 1 ? 82 : 2500;
    const hit = this.findLookTarget(range);
    const end = hit.point
      ? hit.point.clone()
      : this.cam.position.clone().addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(this.cam.quaternion), Math.min(range, 800));
    const start = this.cam.position
      .clone()
      .add(new THREE.Vector3(6, -6, -12).applyQuaternion(this.cam.quaternion));
    if (this.weaponSlot !== 1) {
      const geo = new THREE.BufferGeometry().setFromPoints([start, end]);
      const mat = new THREE.LineBasicMaterial({ color: 0xffd275, transparent: true, opacity: 0.9 });
      const line = new THREE.Line(geo, mat);
      this.scene.add(line);
      this.tracers.push({ line, born: performance.now() });
      this.onPlaytestEvent({ kind: 'shoot', pos: [start.x, start.y, start.z], endPos: [end.x, end.y, end.z] });
    }

    if (hit.brush && hit.brush.classname === 'func_breakable') {
      hit.brush.health -= this.weaponSlot === 1 ? 35 : 20;
      if (hit.brush.health <= 0) {
        hit.brush.killed = true;
        hit.brush.solid = false;
        hit.brush.mesh.visible = false;
        this.onPlaytestEvent({ kind: 'break', targetId: hit.brush.id });
        this.fireOutput(hit.brush.outputs, 'OnBreak');
      }
    } else if (hit.ent && hit.ent.isNpc) {
      hit.ent.hp -= this.weaponSlot === 1 ? 35 : 25;
      if (hit.ent.hp <= 0) {
        hit.ent.killed = true;
        if (hit.ent.mesh) hit.ent.mesh.visible = false;
        this.kills++;
        this.fireOutput(hit.ent.outputs, 'OnDeath');
      }
    }
  }

  // ---------- Source Player Physics (32x32x72 Hull + 18u Step + Ramps + Displacements + Ladders) ----------

  private playerHeight(): number {
    return this.crouched ? 48 : 72;
  }

  private eyeHeight(): number {
    return this.crouched ? 36 : 64;
  }

  private playAmbient(se: SimEntity): void {
    if (!this.audioCtx || !se.soundBuf) return;
    this.stopAmbient(se);
    const src = this.audioCtx.createBufferSource();
    src.buffer = se.soundBuf;
    src.loop = !!se.soundLoop;
    const gain = this.audioCtx.createGain();
    gain.gain.value = this.ambientGainFor(se);
    src.connect(gain);
    gain.connect(this.audioCtx.destination);
    src.onended = () => {
      if (se.soundSource === src) se.soundPlaying = false;
    };
    src.start(0);
    se.soundSource = src;
    se.soundGain = gain;
    se.soundPlaying = true;
  }

  private stopAmbient(se: SimEntity): void {
    if (se.soundSource) {
      try {
        se.soundSource.stop();
        se.soundSource.disconnect();
      } catch {
        /* already stopped */
      }
      se.soundSource = undefined;
    }
    if (se.soundGain) {
      try {
        se.soundGain.disconnect();
      } catch {
        /* ignore */
      }
      se.soundGain = undefined;
    }
    se.soundPlaying = false;
  }

  private ambientGainFor(se: SimEntity): number {
    const base = se.soundVol ?? 0.5;
    if (se.soundGlobal) return base * 0.65;
    const r = se.soundRadius ?? 1250;
    const d = Math.hypot(this.pos.x - se.pos[0], this.pos.y - se.pos[1], this.pos.z - se.pos[2]);
    if (d >= r) return 0;
    const falloff = 1 - d / r;
    return base * falloff * falloff;
  }

  private getBrushWorldSolid(b: SimBrush): Solid {
    if (!b.worldSolid || b.solidDirty) {
      const rot: V3 =
        b.classname === 'func_door_rotating'
          ? [b.data.rot?.[0] ?? 0, (b.data.rot?.[1] ?? 0) + b.rotDeg, b.data.rot?.[2] ?? 0]
          : b.data.rot ?? [0, 0, 0];
      b.worldSolid = worldSolidForBrush({
        ...b.data,
        pos: b.curPos,
        size: b.size,
        rot
      });
      b.solidDirty = false;
    }
    return b.worldSolid;
  }

  private usesConvexTest(b: SimBrush): boolean {
    if (b.data.disp && b.shape === 'box' && !b.data.polys) return false;
    if (b.data.polys && b.data.polys.length >= 4) return true;
    if (b.classname === 'func_door_rotating') return true;
    if (b.data.rot && b.data.rot.some((x) => Math.abs(x) > 1e-3)) return true;
    if (b.shape !== 'box' && (!b.shape.startsWith('wedge') || b.shape.startsWith('wedge_top'))) return true;
    return false;
  }

  private brushSurfaceY(px: number, pz: number, b: SimBrush): number {
    const bx0 = b.curPos[0] - b.size[0] / 2;
    const bx1 = b.curPos[0] + b.size[0] / 2;
    const by0 = b.curPos[1] - b.size[1] / 2;
    const by1 = b.curPos[1] + b.size[1] / 2;
    const bz0 = b.curPos[2] - b.size[2] / 2;
    const bz1 = b.curPos[2] + b.size[2] / 2;
    if (b.data.disp && b.shape === 'box' && !b.data.polys) {
      const u = (px - bx0) / Math.max(1, bx1 - bx0);
      const v = (bz1 - pz) / Math.max(1, bz1 - bz0);
      return by1 + sampleDisplacement(b.data.disp, u, v);
    }
    if (this.usesConvexTest(b)) {
      return convexSurfaceY(px, pz, 16, this.getBrushWorldSolid(b), by1);
    }
    if (b.shape.startsWith('wedge') && !b.shape.startsWith('wedge_top')) {
      return this.wedgeSurfaceY(px, pz, bx0, bx1, by0, by1, bz0, bz1, b.shape);
    }
    return by1;
  }

  private overlapsBrush(px: number, py: number, pz: number, h: number, b: SimBrush): boolean {
    const r = 16;
    if (this.usesConvexTest(b)) {
      return aabbIntersectsConvex([px - r, py, pz - r], [px + r, py + h, pz + r], this.getBrushWorldSolid(b));
    }
    const bx0 = b.curPos[0] - b.size[0] / 2;
    const bx1 = b.curPos[0] + b.size[0] / 2;
    const by0 = b.curPos[1] - b.size[1] / 2;
    const by1 = b.curPos[1] + b.size[1] / 2;
    const bz0 = b.curPos[2] - b.size[2] / 2;
    const bz1 = b.curPos[2] + b.size[2] / 2;
    if (px + r <= bx0 || px - r >= bx1 || pz + r <= bz0 || pz - r >= bz1) return false;
    if (b.data.disp && b.shape === 'box' && !b.data.polys) {
      const surfY = this.brushSurfaceY(px, pz, b);
      return py + h > by0 && py < surfY - 0.1;
    }
    if (py + h <= by0 || py >= by1) return false;
    if (b.shape.startsWith('wedge') && !b.shape.startsWith('wedge_top')) {
      const rampY = this.wedgeSurfaceY(px, pz, bx0, bx1, by0, by1, bz0, bz1, b.shape);
      return py < rampY - 0.1;
    }
    return true;
  }

  private wedgeSurfaceY(
    px: number,
    pz: number,
    bx0: number,
    bx1: number,
    by0: number,
    by1: number,
    bz0: number,
    bz1: number,
    shape: Shape
  ): number {
    let t = 0;
    if (shape === 'wedge0') t = (px + 16 - bx0) / Math.max(1, bx1 - bx0);
    else if (shape === 'wedge2') t = (bx1 - (px - 16)) / Math.max(1, bx1 - bx0);
    else if (shape === 'wedge1') t = (bz1 - (pz - 16)) / Math.max(1, bz1 - bz0);
    else t = (pz + 16 - bz0) / Math.max(1, bz1 - bz0);
    t = Math.max(0, Math.min(1, t));
    return by0 + t * (by1 - by0);
  }

  private overlapsUseableLadder(px: number, py: number, pz: number, h: number, se: SimEntity): boolean {
    if (!se.ladderA || !se.ladderB) return false;
    const [ax, ay, az] = se.ladderA;
    const [bx, by, bz] = se.ladderB;
    const loY = Math.min(ay, by);
    const hiY = Math.max(ay, by);
    if (py + h <= loY || py >= hiY) return false;
    const abx = bx - ax;
    const abz = bz - az;
    const lenSq = abx * abx + abz * abz;
    const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq)) : 0;
    const dx = px - (ax + abx * t);
    const dz = pz - (az + abz * t);
    return dx * dx + dz * dz <= 26 * 26;
  }

  private collidesAt(px: number, py: number, pz: number, h: number): SimBrush | null {
    for (const b of this.brushes) {
      if (b.killed || !b.solid || !b.enabled) continue;
      if (this.overlapsBrush(px, py, pz, h, b)) return b;
    }
    return null;
  }

  private stepSimulation(dt: number): void {
    this.simTime += dt;
    this.processIO();

    const h = this.playerHeight();
    for (const b of this.brushes) {
      if (b.killed) continue;
      if (b.cooldown > 0) b.cooldown = Math.max(0, b.cooldown - dt);
      if (b.classname === 'func_door_rotating') {
        if (b.moveDir !== 0) {
          const distDeg = Math.max(1, Math.abs(b.rotDist || 90));
          b.moveProgress = Math.max(0, Math.min(1, b.moveProgress + (b.moveDir * b.moveSpeed * dt) / distDeg));
          b.rotDeg = b.rotDist * b.moveProgress;
          b.mesh.rotation.y = THREE.MathUtils.degToRad((b.data.rot?.[1] ?? 0) + b.rotDeg);
          b.solidDirty = true;
          if (b.moveProgress >= 1 && b.moveDir > 0) {
            b.moveDir = 0;
            this.fireOutput(b.outputs, 'OnFullyOpen');
            if (b.waitTime > 0) b.waitTimer = b.waitTime;
          } else if (b.moveProgress <= 0 && b.moveDir < 0) {
            b.moveDir = 0;
            this.fireOutput(b.outputs, 'OnFullyClosed');
          }
        } else if (b.waitTimer > 0) {
          b.waitTimer -= dt;
          if (b.waitTimer <= 0) b.moveDir = -1;
        }
      } else if (b.classname === 'func_door' || b.classname === 'func_movelinear') {
        if (b.moveDir !== 0) {
          const dist = Math.max(1, Math.hypot(...b.moveOffset));
          const prev: V3 = [...b.curPos] as V3;
          b.moveProgress = Math.max(0, Math.min(1, b.moveProgress + (b.moveDir * b.moveSpeed * dt) / dist));
          b.curPos = [
            b.basePos[0] + b.moveOffset[0] * b.moveProgress,
            b.basePos[1] + b.moveOffset[1] * b.moveProgress,
            b.basePos[2] + b.moveOffset[2] * b.moveProgress
          ];
          b.mesh.position.set(...b.curPos);
          b.solidDirty = true;
          const dy = b.curPos[1] - prev[1];
          const topPrev = prev[1] + b.size[1] / 2;
          if (
            !this.noclip &&
            Math.abs(this.pos.y - topPrev) < 6 &&
            Math.abs(this.pos.x - prev[0]) < b.size[0] / 2 + 16 &&
            Math.abs(this.pos.z - prev[2]) < b.size[2] / 2 + 16
          ) {
            this.pos.x += b.curPos[0] - prev[0];
            this.pos.y += dy;
            this.pos.z += b.curPos[2] - prev[2];
          }
          if (b.moveProgress >= 1 && b.moveDir > 0) {
            b.moveDir = 0;
            this.fireOutput(b.outputs, 'OnFullyOpen');
            if (b.classname === 'func_door' && b.waitTime > 0) b.waitTimer = b.waitTime;
          } else if (b.moveProgress <= 0 && b.moveDir < 0) {
            b.moveDir = 0;
            this.fireOutput(b.outputs, 'OnFullyClosed');
          }
        } else if (b.waitTimer > 0) {
          b.waitTimer -= dt;
          if (b.waitTimer <= 0) b.moveDir = -1;
        }
      }
    }

    const wantCrouch = this.keys.has('ControlLeft') || this.keys.has('KeyC');
    if (wantCrouch) this.crouched = true;
    else if (this.crouched && !this.collidesAt(this.pos.x, this.pos.y, this.pos.z, 72)) this.crouched = false;

    const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const wish = new THREE.Vector3();
    if (this.keys.has('KeyW')) wish.add(fwd);
    if (this.keys.has('KeyS')) wish.sub(fwd);
    if (this.keys.has('KeyD')) wish.add(right);
    if (this.keys.has('KeyA')) wish.sub(right);
    if (wish.lengthSq() > 0) wish.normalize();

    if (this.noclip) {
      const lookDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.cam.quaternion);
      const fly = new THREE.Vector3();
      if (this.keys.has('KeyW')) fly.add(lookDir);
      if (this.keys.has('KeyS')) fly.sub(lookDir);
      if (this.keys.has('KeyD')) fly.add(right);
      if (this.keys.has('KeyA')) fly.sub(right);
      if (this.keys.has('Space')) fly.y += 1;
      if (this.keys.has('ControlLeft')) fly.y -= 1;
      if (fly.lengthSq() > 0) this.pos.addScaledVector(fly.normalize(), (this.keys.has('ShiftLeft') ? 750 : 380) * dt);
    } else {
      if (this.ladderJumpLock > 0) this.ladderJumpLock = Math.max(0, this.ladderJumpLock - dt);
      const wasOnLadder = this.onLadderNow;
      const onLadder =
        this.ladderJumpLock <= 0 &&
        (this.brushes.some((b) => !b.killed && b.enabled && b.isLadder && this.overlapsBrush(this.pos.x, this.pos.y, this.pos.z, h, b)) ||
          this.entities.some((se) => !se.killed && se.enabled && se.classname === 'func_useableladder' && this.overlapsUseableLadder(this.pos.x, this.pos.y, this.pos.z, h, se)));
      this.onLadderNow = onLadder;
      const maxSpeed = this.crouched ? 72 : this.keys.has('ShiftLeft') ? 320 : 190;

      if (onLadder) {
        this.vel.x = wish.x * 130;
        this.vel.z = wish.z * 130;
        this.vel.y = this.keys.has('KeyW') ? 170 : this.keys.has('KeyS') ? -170 : 0;
        this.grounded = true;
      } else {
        if (wasOnLadder && this.keys.has('KeyW') && this.vel.y > 0) this.vel.y = Math.max(this.vel.y, 120);
        const accel = this.grounded ? 12 : 3.2;
        this.vel.x += (wish.x * maxSpeed - this.vel.x) * Math.min(1, accel * dt);
        this.vel.z += (wish.z * maxSpeed - this.vel.z) * Math.min(1, accel * dt);
        this.vel.y -= 600 * this.gravityScale * dt;
      }

      const moveAxis = (axis: 'x' | 'z', delta: number): void => {
        if (!delta) return;
        const nx = axis === 'x' ? this.pos.x + delta : this.pos.x;
        const nz = axis === 'z' ? this.pos.z + delta : this.pos.z;
        if (!this.collidesAt(nx, this.pos.y, nz, h)) {
          this.pos.x = nx;
          this.pos.z = nz;
          return;
        }
        for (let step = 4; step <= 18; step += 2) {
          if (!this.collidesAt(nx, this.pos.y + step, nz, h)) {
            this.pos.x = nx;
            this.pos.z = nz;
            this.pos.y += step;
            return;
          }
        }
        this.vel[axis] = 0;
      };
      moveAxis('x', this.vel.x * dt);
      moveAxis('z', this.vel.z * dt);

      const ny = this.pos.y + this.vel.y * dt;
      const hitY = this.collidesAt(this.pos.x, ny, this.pos.z, h);
      if (!hitY) {
        this.pos.y = ny;
        this.grounded = false;
      } else if (this.vel.y <= 0) {
        const surfY = this.brushSurfaceY(this.pos.x, this.pos.z, hitY);
        this.pos.y = surfY + 0.05;
        this.vel.y = 0;
        this.grounded = true;
      } else {
        this.vel.y = 0;
      }

      if (this.pos.y < -4096) this.respawn();
    }

    this.gravityScale = 1;
    for (const b of this.brushes) {
      if (b.killed || !b.isTrigger || !b.enabled) continue;
      const touch = this.overlapsBrush(this.pos.x, this.pos.y, this.pos.z, h, b);
      if (touch && !b.inside) {
        b.inside = true;
        this.fireOutput(b.outputs, 'OnStartTouch');
        this.fireOutput(b.outputs, 'OnStartTouchAll');
        if (b.cooldown <= 0) {
          this.fireOutput(b.outputs, 'OnTrigger');
          if (b.classname === 'trigger_once') b.killed = true;
          else b.cooldown = Math.max(0.1, Number(b.props.wait ?? '1') || 1);
        }
        if (b.classname === 'trigger_teleport' && b.props.target) {
          const dest = this.entities.find((e) => this.matchTarget(b.props.target, e.targetname));
          if (dest) {
            this.pos.set(dest.pos[0], dest.pos[1] + 2, dest.pos[2]);
            this.vel.set(0, 0, 0);
            const ang = (dest.props.angles ?? '0 0 0').trim().split(/\s+/).map(Number);
            if (Number.isFinite(ang[1])) this.yaw = ((ang[1] - 90) * Math.PI) / 180;
          }
        } else if (b.classname === 'trigger_changelevel' && b.props.map) {
          this.showBanner(`CHANGELEVEL -> ${b.props.map}`, 3);
          this.onChangeLevel(b.props.map);
        } else if (b.classname === 'trigger_autosave') {
          this.showBanner('SAVED...', 1.5);
        }
      } else if (!touch && b.inside) {
        b.inside = false;
        this.fireOutput(b.outputs, 'OnEndTouch');
        this.fireOutput(b.outputs, 'OnEndTouchAll');
      }

      if (touch) {
        if (b.classname === 'trigger_hurt') {
          const dmg = Math.max(1, Number(b.props.damage ?? '20') || 20) * dt;
          this.takeDamage(dmg);
        } else if (b.classname === 'trigger_push') {
          const d = sourceAnglesToThreeDir(b.props.pushdir ?? '0 0 0');
          const spd = Number(b.props.speed ?? '300') || 300;
          this.vel.x += d[0] * spd * dt * 4;
          this.vel.y += d[1] * spd * dt * 4;
          this.vel.z += d[2] * spd * dt * 4;
        } else if (b.classname === 'trigger_gravity') {
          this.gravityScale = Math.max(0.05, Number(b.props.gravity ?? '0.35') || 0.35);
        }
      }
    }

    for (const se of this.entities) {
      if (se.killed || !se.enabled) continue;
      if (se.classname === 'logic_timer') {
        se.timerAcc += dt;
        const refire = Math.max(0.1, Number(se.props.RefireTime ?? '3') || 3);
        if (se.timerAcc >= refire) {
          se.timerAcc = 0;
          this.fireOutput(se.outputs, 'OnTimer');
        }
      } else if (se.classname === 'ambient_generic' && se.soundPlaying && se.soundGain) {
        se.soundGain.gain.value = this.ambientGainFor(se);
      } else if (se.classname === 'env_spark') {
        se.sparkAcc = (se.sparkAcc ?? 1) - dt;
        if (se.sparkAcc <= 0) {
          this.spawnSparks(se.pos, Number(se.props.Magnitude ?? '2') || 2);
          const maxDelay = Math.max(0.2, Number(se.props.MaxDelay ?? '2') || 2);
          se.sparkAcc = 0.25 + Math.random() * maxDelay;
        }
      } else if (se.isPickup && se.mesh && se.mesh.visible) {
        se.mesh.rotation.y += dt * 1.4;
        const dist = Math.hypot(this.pos.x - se.pos[0], this.pos.z - se.pos[2]);
        if (dist < 36 && Math.abs(this.pos.y - se.pos[1]) < 64) {
          se.killed = true;
          se.mesh.visible = false;
          if (se.classname.includes('health')) this.health = Math.min(100, this.health + 25);
          else if (se.classname.includes('battery') || se.classname === 'item_suit') this.suit = Math.min(100, this.suit + 25);
          this.showBanner(`Picked up ${se.classname}`, 1.4);
          this.fireOutput(se.outputs, se.classname.startsWith('weapon_') ? 'OnPlayerPickup' : 'OnPlayerTouch');
        }
      } else if (se.isNpc && se.mesh && se.mesh.visible && !se.classname.includes('citizen')) {
        const dx = this.pos.x - se.pos[0];
        const dz = this.pos.z - se.pos[2];
        const d = Math.hypot(dx, dz);
        if (d > 42 && d < 520) {
          const wp = d > 72 ? this.nextNavWaypoint(se.pos, [this.pos.x, this.pos.y, this.pos.z]) : null;
          const tx = wp ? wp[0] : this.pos.x;
          const tz = wp ? wp[2] : this.pos.z;
          const wx = tx - se.pos[0];
          const wz = tz - se.pos[2];
          const wd = Math.hypot(wx, wz);
          const dirX = wd > 12 ? wx / wd : dx / d;
          const dirZ = wd > 12 ? wz / wd : dz / d;
          const spd = se.classname.includes('fast') ? 130 : 65;
          const nx = se.pos[0] + dirX * spd * dt;
          const nz = se.pos[2] + dirZ * spd * dt;
          if (!this.collidesAt(nx, se.pos[1] + 4, nz, 64)) {
            se.pos[0] = nx;
            se.pos[2] = nz;
            se.mesh.position.set(nx, se.pos[1], nz);
            se.mesh.rotation.y = Math.atan2(dirX, dirZ);
          }
        } else if (d <= 44 && Math.abs(this.pos.y - se.pos[1]) < 64) {
          this.takeDamage(16 * dt);
        }
      }
    }

    this.cam.position.set(this.pos.x, this.pos.y + this.eyeHeight(), this.pos.z);
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
      const decay = this.shakeDur > 0 ? this.shakeTime / this.shakeDur : 0;
      const amp = Math.min(18, this.shakeAmp) * decay;
      this.cam.position.x += (Math.random() * 2 - 1) * amp;
      this.cam.position.y += (Math.random() * 2 - 1) * amp;
      this.cam.position.z += (Math.random() * 2 - 1) * amp * 0.5;
    }
    this.cam.rotation.set(this.pitch, this.yaw, 0);
    if (this.flashOn) {
      this.flashlight.position.copy(this.cam.position);
      const look = new THREE.Vector3(0, 0, -1).applyQuaternion(this.cam.quaternion);
      this.flashTarget.position.copy(this.cam.position).addScaledVector(look, 200);
    }

    const lookHit = this.findLookTarget(108);
    if (lookHit.brush?.classname === 'func_button') this.dom.hudPrompt.textContent = '[E] Press button';
    else if (lookHit.brush?.classname.startsWith('func_door'))
      this.dom.hudPrompt.textContent = lookHit.brush.locked ? 'Locked' : '[E] Use door';
    else if (lookHit.ent?.classname === 'prop_door_rotating')
      this.dom.hudPrompt.textContent = '[E] Use door';
    else this.dom.hudPrompt.textContent = '';

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.dom.hudBanner.textContent = '';
    }
    if (this.hurtFlash > 0) {
      this.hurtFlash = Math.max(0, this.hurtFlash - dt * 2.5);
      this.dom.dmgEl.style.opacity = String(this.hurtFlash * 0.45);
    }

    if (this.activeDialog && this.dlgTextEl) {
      this.dlgElapsed += dt;
      if (this.activeDialog.typewriter) {
        const shown = Math.min(this.activeDialog.text.length, Math.floor(this.dlgElapsed * 42));
        this.dlgTextEl.textContent = this.activeDialog.text.slice(0, shown);
      }
    }
    // v1.0.0: Water buoyancy & underwater tint detection
    this.inWater = this.brushes.some((b) => {
      if (b.killed) return false;
      if (b.classname !== 'func_water_analog' && !/water/i.test(b.data.material ?? '')) return false;
      return (
        Math.abs(this.pos.x - b.basePos[0]) < b.data.size[0] / 2 &&
        this.pos.y + 32 > b.basePos[1] - b.data.size[1] / 2 &&
        this.pos.y + 10 < b.basePos[1] + b.data.size[1] / 2 &&
        Math.abs(this.pos.z - b.basePos[2]) < b.data.size[2] / 2
      );
    });
    if (this.inWater && !this.noclip) {
      if (this.keys.has('Space')) this.vel.y = 140;
      else if (this.keys.has('ControlLeft')) this.vel.y = -110;
      else this.vel.y *= 0.9;
      this.dom.fadeEl.style.background = 'rgba(0, 120, 160, 0.32)';
      this.dom.fadeEl.style.opacity = '1';
    } else if (this.dom.fadeEl.style.background.includes('120, 160')) {
      this.dom.fadeEl.style.opacity = '0';
      this.dom.fadeEl.style.background = '#000';
    }

    // v1.0.0: Gravity Gun held object & lightweight physics props
    if (this.heldPhys) {
      const holdPos = this.cam.position.clone().addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(this.cam.quaternion), 76);
      const t = this.heldPhys.target;
      if ('mesh' in t && t.mesh) t.mesh.position.copy(holdPos);
    }
    for (const [id, pv] of this.physVels) {
      const br = this.brushes.find((x) => x.id === id);
      const en = !br ? this.entities.find((x) => x.id === id) : undefined;
      const obj = br ?? en;
      if (!obj || obj.killed || !obj.mesh) {
        this.physVels.delete(id);
        continue;
      }
      pv.y -= 600 * dt;
      const nx = obj.mesh.position.x + pv.x * dt;
      const ny = obj.mesh.position.y + pv.y * dt;
      const nz = obj.mesh.position.z + pv.z * dt;
      const speed = pv.length();
      // Deal physics impact damage to nearby hostile NPCs and breakables
      if (speed > 180) {
        for (const npc of this.entities) {
          if (!npc.isNpc || npc.killed || !npc.mesh) continue;
          if (Math.hypot(npc.pos[0] - nx, npc.pos[1] + 28 - ny, npc.pos[2] - nz) < 44) {
            npc.hp -= 50;
            if (npc.hp <= 0) {
              npc.killed = true;
              npc.mesh.visible = false;
              this.kills++;
              this.fireOutput(npc.outputs, 'OnDeath');
            }
            pv.multiplyScalar(0.35);
          }
        }
        for (const brk of this.brushes) {
          if (brk.killed || brk.classname !== 'func_breakable') continue;
          if (
            Math.abs(nx - brk.basePos[0]) < brk.data.size[0] / 2 + 16 &&
            Math.abs(ny - brk.basePos[1]) < brk.data.size[1] / 2 + 16 &&
            Math.abs(nz - brk.basePos[2]) < brk.data.size[2] / 2 + 16
          ) {
            brk.health -= 50;
            if (brk.health <= 0) {
              brk.killed = true;
              brk.solid = false;
              brk.mesh.visible = false;
              this.onPlaytestEvent({ kind: 'break', targetId: brk.id });
              this.fireOutput(brk.outputs, 'OnBreak');
            }
          }
        }
      }
      // Land on actual solid brush surface under (nx, nz)
      let floorY = -Infinity;
      for (const b of this.brushes) {
        if (b.killed || !b.solid || b.id === id) continue;
        const surf = this.brushSurfaceY(nx, nz, b);
        if (surf <= obj.mesh.position.y + 8 && surf > floorY) floorY = surf;
      }
      const restY = Number.isFinite(floorY) ? floorY + 8 : 8;
      if (ny < restY) {
        obj.mesh.position.set(nx, restY, nz);
        pv.y = Math.abs(pv.y) * 0.25;
        pv.x *= 0.72;
        pv.z *= 0.72;
        if (pv.length() < 8) this.physVels.delete(id);
      } else {
        obj.mesh.position.set(nx, ny, nz);
      }
    }

    const horizSpeed = Math.round(Math.hypot(this.vel.x, this.vel.z));
    if (this.gui && this.dom.hudHealthEl && this.dom.hudSuitEl) {
      this.dom.hudHealthEl.textContent = `HP ${Math.ceil(this.health)}`;
      this.dom.hudHealthEl.classList.toggle('low', this.health <= 25);
      this.dom.hudSuitEl.textContent = `SUIT ${Math.ceil(this.suit)}`;
      if (this.dom.hudAmmoEl) this.dom.hudAmmoEl.textContent = this.weaponSlot === 1 ? 'CROWBAR' : this.weaponSlot === 3 ? 'GRAVGUN' : `${horizSpeed} u/s`;
      if (this.dom.hudPowerEl) this.dom.hudPowerEl.textContent = this.noclip ? 'NOCLIP' : this.kills ? `KILLS ${this.kills}` : 'AUX 100';
    } else {
      const wLabel = this.weaponSlot === 1 ? 'CROWBAR' : this.weaponSlot === 3 ? 'GRAVGUN' : 'PISTOL';
      this.dom.hudStats.textContent =
        `HP ${Math.ceil(this.health)}   SUIT ${Math.ceil(this.suit)}   [${wLabel}]   VEL ${horizSpeed} u/s   POS ${Math.round(this.pos.x)} ${Math.round(-this.pos.z)} ${Math.round(this.pos.y)}` +
        (this.kills ? `   KILLS ${this.kills}` : '') +
        (this.inWater ? '   [WATER]' : '') +
        (this.noclip ? '   [NOCLIP]' : '') +
        (this.fullbright ? '   [FULLBRIGHT]' : '');
    }
  }

  private takeDamage(amount: number): void {
    if (this.noclip) return;
    this.hurtFlash = 1;
    if (this.suit > 0) {
      const absorb = Math.min(this.suit, amount * 0.6);
      this.suit -= absorb;
      this.health -= amount - absorb;
    } else {
      this.health -= amount;
    }
    if (this.health <= 0) {
      this.respawn();
      this.showBanner('YOU DIED — RESPAWNED', 2);
    }
  }

  private loop = (t: number): void => {
    if (!this.active) return;
    const dt = Math.min((t - this.lastT) / 1000, 0.05);
    this.lastT = t;
    this.stepSimulation(dt);
    const now = performance.now();
    this.tracers = this.tracers.filter((tr) => {
      if (now - tr.born > 90) {
        this.scene.remove(tr.line);
        tr.line.geometry.dispose();
        (tr.line.material as THREE.Material).dispose();
        return false;
      }
      return true;
    });
    this.sparks = this.sparks.filter((s) => {
      s.age += dt;
      if (s.age >= s.life) {
        this.scene.remove(s.mesh);
        s.mesh.geometry.dispose();
        (s.mesh.material as THREE.Material).dispose();
        return false;
      }
      const attr = s.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < attr.count; i++) {
        s.vel[i * 3 + 1] -= 520 * dt;
        attr.setXYZ(i, attr.getX(i) + s.vel[i * 3] * dt, attr.getY(i) + s.vel[i * 3 + 1] * dt, attr.getZ(i) + s.vel[i * 3 + 2] * dt);
      }
      attr.needsUpdate = true;
      (s.mesh.material as THREE.PointsMaterial).opacity = 1 - s.age / s.life;
      return true;
    });
    this.blasts = this.blasts.filter((b) => {
      b.age += dt;
      if (b.age >= b.life) {
        this.scene.remove(b.mesh);
        if (b.light) this.scene.remove(b.light);
        b.mesh.geometry.dispose();
        (b.mesh.material as THREE.Material).dispose();
        return false;
      }
      const k = b.age / b.life;
      b.mesh.scale.setScalar(Math.max(4, b.maxR * Math.pow(k, 0.45)));
      (b.mesh.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - k);
      if (b.light) b.light.intensity = 6 * (1 - k);
      return true;
    });
    if (this.renderer) {
      if (this.skyScene && this.skyCam) {
        this.renderer.autoClear = false;
        this.renderer.clear(true, true, true);
        this.skyCam.fov = this.cam.fov;
        this.skyCam.aspect = this.cam.aspect;
        this.skyCam.quaternion.copy(this.cam.quaternion);
        this.skyCam.position.set(
          this.skyCamOrigin.x + this.cam.position.x / this.skyScale,
          this.skyCamOrigin.y + this.cam.position.y / this.skyScale,
          this.skyCamOrigin.z + this.cam.position.z / this.skyScale
        );
        this.skyCam.updateProjectionMatrix();
        this.renderer.render(this.skyScene, this.skyCam);
        this.renderer.clearDepth();
        this.renderer.render(this.scene, this.cam);
      } else {
        this.renderer.autoClear = true;
        this.renderer.render(this.scene, this.cam);
      }
    }
    this.raf = requestAnimationFrame(this.loop);
  };
}
