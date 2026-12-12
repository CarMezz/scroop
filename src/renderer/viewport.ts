import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import * as Y from 'yjs';
import { parseConnections } from '../shared/check';
import { flipShape, rotateShape, solidFor } from '../shared/geometry';
import {
  archParts,
  boundsOf,
  fromRange,
  HollowMode,
  hollowParts,
  Part,
  rotateBox90,
  snapPartToGrid,
  snapTo,
  splitBox,
  stairsParts,
  stairsRampShape,
  subtractBox,
  toRange
} from '../shared/ops';
import { buildStarterScene, PREFABS, StarterMapKind } from '../shared/prefabs';
import { normalizeScene } from '../shared/scene';
import {
  Brush,
  BrushEnt,
  CLIP_MAT,
  DEFAULT_SKY,
  defOf,
  effectiveMaterial,
  Entity,
  LADDER_MAT,
  MATERIALS,
  NODRAW_MAT,
  Peer,
  SceneData,
  Shape,
  SKY_MAT,
  swapYZ,
  TRIGGER_MAT,
  V3
} from '../shared/types';

export type Mode = 'translate' | 'scale';
export type Tool = 'select' | 'draw' | 'measure';
export type ViewKind = 'persp' | 'top' | 'front' | 'side' | 'quad';
export type PaneKind = Exclude<ViewKind, 'quad'>;
export type VisCategory = 'world' | 'detail' | 'movers' | 'triggers' | 'clips' | 'sky' | 'lights' | 'entities';

export const VIS_CATEGORIES: { id: VisCategory; label: string; labelRu: string; color: string }[] = [
  { id: 'world', label: 'World', labelRu: 'Стены/Мир', color: '#9e9e9e' },
  { id: 'detail', label: 'Detail', labelRu: 'Декор', color: '#58c4dd' },
  { id: 'movers', label: 'Doors/Movers', labelRu: 'Двери/Лифты', color: '#d08770' },
  { id: 'triggers', label: 'Triggers', labelRu: 'Триггеры', color: '#e0a030' },
  { id: 'clips', label: 'Clips', labelRu: 'Клипы', color: '#9b59b6' },
  { id: 'sky', label: 'Skybox', labelRu: 'Скайбокс', color: '#3fb6e8' },
  { id: 'lights', label: 'Lights', labelRu: 'Свет', color: '#ffe14d' },
  { id: 'entities', label: 'Entities', labelRu: 'Энтити', color: '#43d17a' }
];

export interface ViewportDom {
  canvas: HTMLCanvasElement;
  hud: HTMLElement;
  marquee: HTMLElement;
  quadOverlay?: HTMLElement | null;
}

interface Item {
  kind: 'brush' | 'entity';
  point: boolean;
  classname: string;
  shape: string;
  mesh: THREE.Mesh;
  edges: THREE.LineSegments;
  fill: THREE.Mesh;
  arrow?: THREE.LineSegments;
}

interface PaneRect {
  kind: PaneKind;
  left: number;
  top: number;
  width: number;
  height: number;
}

interface FaceDragState {
  axis: 0 | 1 | 2;
  side: 'lo' | 'hi';
  origLo: V3;
  origHi: V3;
  curLo: V3;
  curHi: V3;
  plane: THREE.Plane;
  brushes: Map<string, { lo: V3; hi: V3 }>;
}

const AX = ['x', 'y', 'z'] as const;
const EDGE = 0x0e0e0e;
const SEL = 0xffa726;
const LOCK_COL = 0xef476f;

type TexStyle = 'grid' | 'brick' | 'metal' | 'wood' | 'stripe' | 'flat';

const TEX: Record<string, [string, number, TexStyle?]> = {
  'DEV/DEV_MEASUREGENERIC01': ['#8c8c8c', 1, 'grid'],
  'DEV/DEV_MEASUREGENERIC01B': ['#4d7396', 1, 'grid'],
  'DEV/DEV_MEASUREWALL01A': ['#c0773a', 1, 'grid'],
  'DEV/DEV_MEASURECRATE01': ['#a67c46', 1, 'wood'],
  'DEV/GRAYGRID': ['#6a6a6a', 1, 'grid'],
  'DEV/REFLECTIVITY_10': ['#2a2a2a', 1, 'grid'],
  'DEV/REFLECTIVITY_30': ['#4a4a4a', 1, 'grid'],
  'DEV/REFLECTIVITY_50': ['#7a7a7a', 1, 'grid'],
  'DEV/REFLECTIVITY_70': ['#a8a8a8', 1, 'grid'],
  'DEV/REFLECTIVITY_90': ['#d4d4d4', 1, 'grid'],
  [NODRAW_MAT]: ['#2b2b2b', 0.62, 'stripe'],
  [CLIP_MAT]: ['#9b59b6', 0.42, 'stripe'],
  'TOOLS/TOOLSNPCCLIP': ['#7e3f98', 0.42, 'stripe'],
  'TOOLS/TOOLSCLIP': ['#b53471', 0.42, 'stripe'],
  'TOOLS/TOOLSINVISIBLE': ['#7f8c8d', 0.3, 'stripe'],
  'TOOLS/TOOLSSKIP': ['#2980b9', 0.28, 'stripe'],
  'TOOLS/TOOLSHINT': ['#27ae60', 0.35, 'stripe'],
  'TOOLS/TOOLSAREAPORTAL': ['#00cec9', 0.45, 'stripe'],
  'TOOLS/TOOLSBLACK': ['#0a0a0a', 1, 'flat'],
  [SKY_MAT]: ['#3fb6e8', 0.78, 'flat'],
  [TRIGGER_MAT]: ['#d8892b', 0.42, 'stripe'],
  [LADDER_MAT]: ['#bf9b6f', 0.45, 'stripe'],
  'CONCRETE/CONCRETEFLOOR001A': ['#767a7e', 1, 'grid'],
  'CONCRETE/CONCRETEWALL001A': ['#898d91', 1, 'flat'],
  'BRICK/BRICKWALL003A': ['#8f4739', 1, 'brick'],
  'METAL/METALFLOOR001A': ['#55606e', 1, 'metal'],
  'METAL/METALWALL001A': ['#627282', 1, 'metal'],
  'WOOD/WOODFLOOR001A': ['#8a5c36', 1, 'wood'],
  'PLASTER/PLASTERWALL001A': ['#c4bca8', 1, 'flat'],
  'TILE/TILEFLOOR001A': ['#9fb1bc', 1, 'grid'],
  'GLASS/GLASSWINDOW001A': ['#8be9fd', 0.38, 'flat'],
  'NATURE/DIRTFLOOR001A': ['#634b35', 1, 'flat'],
  'NATURE/GRASSFLOOR002A': ['#4b753c', 1, 'flat'],
  'LIGHTS/WHITE001': ['#fff5d6', 1, 'flat']
};

/** Per-view basis in Three space: screen-right and screen-up, plus the axis perpendicular to the screen. */
const BASIS: Record<Exclude<PaneKind, 'persp'>, { right: V3; up: V3; depth: 0 | 1 | 2; planeAxes: [number, number] }> = {
  top: { right: [1, 0, 0], up: [0, 0, -1], depth: 1, planeAxes: [0, 2] },
  front: { right: [1, 0, 0], up: [0, 1, 0], depth: 2, planeAxes: [0, 1] },
  side: { right: [0, 0, -1], up: [0, 1, 0], depth: 0, planeAxes: [2, 1] }
};

const FACE_DEFS: { axis: 0 | 1 | 2; side: 'lo' | 'hi'; dir: V3; color: number }[] = [
  { axis: 0, side: 'hi', dir: [1, 0, 0], color: 0xff595e },
  { axis: 0, side: 'lo', dir: [-1, 0, 0], color: 0xff595e },
  { axis: 1, side: 'hi', dir: [0, 1, 0], color: 0x4ea8de },
  { axis: 1, side: 'lo', dir: [0, -1, 0], color: 0x4ea8de },
  { axis: 2, side: 'hi', dir: [0, 0, 1], color: 0x52b788 },
  { axis: 2, side: 'lo', dir: [0, 0, -1], color: 0x52b788 }
];

const boxGeo = new THREE.BoxGeometry(1, 1, 1);
const sphereGeo = new THREE.SphereGeometry(0.5, 16, 12);
const handleGeo = new THREE.OctahedronGeometry(1, 0);
const boxEdges = new THREE.EdgesGeometry(boxGeo);
const coneGeo = new THREE.ConeGeometry(10, 32, 4).rotateX(-Math.PI / 2);
const fillMat = new THREE.MeshBasicMaterial({
  color: SEL, transparent: true, opacity: 0.16, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
});
const uid = (): string => crypto.randomUUID().slice(0, 8);
const typing = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable);
const anyModalOpen = (): boolean =>
  typeof document !== 'undefined' &&
  (document.querySelector('.modal:not([hidden])') !== null || !document.getElementById('playtest-overlay')?.hidden);
const q = (n: number): number => Math.round(n * 1000) / 1000;
const same = (a: V3, b: V3): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const dimText = (size: V3): string => swapYZ(size).map((n) => Math.round(n)).join(' x ');

const shapeGeos = new Map<string, { geo: THREE.BufferGeometry; edges: THREE.EdgesGeometry }>();
function shapeGeo(shape: string): { geo: THREE.BufferGeometry; edges: THREE.EdgesGeometry } {
  if (shape === 'box') return { geo: boxGeo, edges: boxEdges };
  let r = shapeGeos.get(shape);
  if (!r) {
    const s = solidFor(shape as Shape);
    const pos: number[] = [];
    for (const f of s.faces)
      for (let i = 1; i < f.length - 1; i++) for (const k of [0, i, i + 1]) pos.push(...s.verts[f[k]]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    r = { geo, edges: new THREE.EdgesGeometry(geo, 5) };
    shapeGeos.set(shape, r);
  }
  return r;
}

function tagTexture(name: string, color: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(20,20,20,0.82)';
  g.fillRect(0, 0, 256, 64);
  g.fillStyle = color;
  g.fillRect(0, 0, 8, 64);
  g.fillStyle = '#ffffff';
  g.font = 'bold 30px sans-serif';
  g.textBaseline = 'middle';
  g.fillText(name.slice(0, 16), 18, 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeMaterial(base: string, alpha: number, style: TexStyle = 'grid'): THREE.ShaderMaterial {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = base;
  g.fillRect(0, 0, 256, 256);

  if (style === 'brick') {
    g.strokeStyle = 'rgba(0,0,0,0.35)';
    g.lineWidth = 3;
    for (let row = 0; row < 8; row++) {
      const y = row * 32;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(256, y);
      g.stroke();
      const off = (row % 2) * 32;
      for (let x = off; x < 256; x += 64) {
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x, y + 32);
        g.stroke();
      }
    }
  } else if (style === 'metal') {
    g.strokeStyle = 'rgba(255,255,255,0.22)';
    g.lineWidth = 2;
    g.strokeRect(6, 6, 244, 244);
    g.strokeRect(128, 6, 122, 244);
    g.fillStyle = 'rgba(0,0,0,0.3)';
    for (const [rx, ry] of [[16, 16], [240, 16], [16, 240], [240, 240], [116, 16], [140, 16], [116, 240], [140, 240]]) {
      g.beginPath();
      g.arc(rx, ry, 3, 0, Math.PI * 2);
      g.fill();
    }
  } else if (style === 'wood') {
    g.strokeStyle = 'rgba(0,0,0,0.28)';
    g.lineWidth = 2;
    for (let y = 0; y < 256; y += 32) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(256, y);
      g.stroke();
    }
  } else if (style === 'stripe') {
    g.strokeStyle = 'rgba(255,255,255,0.28)';
    g.lineWidth = 8;
    for (let i = -256; i < 512; i += 48) {
      g.beginPath();
      g.moveTo(i, 0);
      g.lineTo(i + 256, 256);
      g.stroke();
    }
    g.strokeRect(2, 2, 252, 252);
  } else if (style === 'grid') {
    g.strokeStyle = '#ffffff';
    g.globalAlpha = 0.28;
    g.lineWidth = 1;
    for (let i = 32; i < 256; i += 32) {
      g.beginPath();
      g.moveTo(i + 0.5, 0);
      g.lineTo(i + 0.5, 256);
      g.moveTo(0, i + 0.5);
      g.lineTo(256, i + 0.5);
      g.stroke();
    }
    g.globalAlpha = 0.78;
    g.lineWidth = 4;
    g.strokeRect(2, 2, 252, 252);
  } else {
    g.strokeStyle = 'rgba(255,255,255,0.16)';
    g.lineWidth = 2;
    g.strokeRect(2, 2, 252, 252);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: tex }, alpha: { value: alpha } },
    transparent: alpha < 1,
    depthWrite: alpha >= 1,
    vertexShader: `
      varying vec3 vP; varying vec3 vN;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vP = w.xyz; vN = normalize(transpose(inverse(mat3(modelMatrix))) * normal);
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `
      uniform sampler2D map; uniform float alpha; varying vec3 vP; varying vec3 vN;
      void main() {
        vec3 a = abs(vN);
        vec2 uv = (a.y > a.x && a.y > a.z) ? vP.xz : (a.x > a.z ? vP.zy : vP.xy);
        vec3 col = texture2D(map, uv / 128.0).rgb;
        float l = 0.55 + 0.45 * max(dot(normalize(vN), normalize(vec3(0.4, 0.8, 0.5))), 0.0);
        gl_FragColor = vec4(col * l, alpha);
        #include <colorspace_fragment>
      }`
  });
}

export class Viewport {
  onEvent: () => void = () => {};
  /** Fired whenever the underlying Y.Doc changes (including after replaceDoc). */
  onDocChange: () => void = () => {};
  /** Fired when the user Alt+clicks the world: share a ping with other players. */
  onPing: (pos: V3) => void = () => {};
  /** Fired when Eyedropper (I) picks a brush material. */
  onPickMaterial: (mat: string) => void = () => {};

  doc!: Y.Doc;
  brushes!: Y.Map<Brush>;
  entities!: Y.Map<Entity>;
  meta!: Y.Map<string>;
  undoManager!: Y.UndoManager;

  snap = 16;
  mode: Mode = 'translate';
  tool: Tool = 'select';
  view: ViewKind = 'persp';
  wire = false;
  showLinks = true;
  showPlayer = false;
  hideRoofs = false;
  ignoreGroups = false;
  speed = 400;
  selected = new Set<string>();
  hidden = new Set<string>();
  hiddenCategories = new Set<VisCategory>();
  hiddenLayers = new Set<string>();
  /** What the Draw tool creates. */
  drawShape: Shape = 'box';
  drawMaterial: string = MATERIALS[0];
  drawLevel = 0;

  private canvas: HTMLCanvasElement;
  private hud: HTMLElement;
  private marqueeEl: HTMLElement;
  private quadOverlay: HTMLElement | null;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private persp: THREE.PerspectiveCamera;
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 40000);
  private cam: THREE.Camera;
  private orthoSizes: Record<'top' | 'front' | 'side', number> = { top: 512, front: 512, side: 512 };
  private orthoCenters: Record<'top' | 'front' | 'side', THREE.Vector3> = {
    top: new THREE.Vector3(0, 0, 0),
    front: new THREE.Vector3(0, 96, 0),
    side: new THREE.Vector3(0, 96, 0)
  };
  private activePane: PaneKind = 'persp';
  private aspect = 1;
  private tc: TransformControls;
  private pivot = new THREE.Object3D();
  private group = false;
  private groupStart = new Map<string, V3>();
  private pivotStart = new THREE.Vector3();

  // Direct Push/Pull Face Handles (used in Scale mode 'R' for single AND multi-brush selection!)
  private faceGroup = new THREE.Group();
  private faceHandles: THREE.Mesh[] = [];
  private faceBox: THREE.LineSegments;
  private faceHover = -1;
  private faceDrag: FaceDragState | null = null;
  private faceHudExtra = '';

  // 3D Logic I/O Wires, Measure Ruler & Player Reference Mannequin
  private linkGroup = new THREE.Group();
  private linksDirty = true;
  private playerMannequin: THREE.Group;
  private rulerLine: THREE.Line | null = null;
  private measuring: { a: V3; b: V3 } | null = null;
  private lastPointer = { x: 0, y: 0 };

  private grids: Record<'xz' | 'xy' | 'zy', THREE.GridHelper | null> = { xz: null, xy: null, zy: null };
  private mats = new Map<string, THREE.ShaderMaterial>();
  private items = new Map<string, Item>();
  private ray = new THREE.Raycaster();
  private keys = new Set<string>();
  private look = false;
  private panning: Exclude<PaneKind, 'persp'> | null = null;
  private yaw = Math.PI / 4;
  private pitch = -0.45;
  private down: { x: number; y: number; gizmo: boolean; alt: boolean; pane: PaneRect } | null = null;
  private marquee: { x: number; y: number; add: boolean; pane: PaneRect } | null = null;
  private drawing: { axis: number; level: number; a: THREE.Vector3; b: THREE.Vector3; box: THREE.LineSegments; pane: PaneRect } | null = null;
  private last = 0;
  private peerSel = new Map<string, number>();
  private peers = new Map<string, { group: THREE.Group; cone: THREE.Mesh; tag: THREE.Sprite; key: string }>();
  private pings: { group: THREE.Group; born: number }[] = [];
  private leakLine: THREE.Line | null = null;
  private hudText = '';
  private gizmoDirty = false;
  private clip = '';
  private detachDocListeners: (() => void) | null = null;

  constructor(dom: ViewportDom, doc: Y.Doc) {
    this.canvas = dom.canvas;
    this.hud = dom.hud;
    this.marqueeEl = dom.marquee;
    this.quadOverlay = dom.quadOverlay ?? null;

    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.scene.background = new THREE.Color(0x1b1b1b);
    this.persp = new THREE.PerspectiveCamera(75, 1, 1, 30000);
    this.persp.rotation.order = 'YXZ';
    this.persp.position.set(480, 360, 480);
    this.cam = this.persp;
    this.applyLook();

    for (const name of Object.keys(TEX)) {
      const [col, alpha, style] = TEX[name];
      this.mats.set(name, makeMaterial(col, alpha, style ?? 'grid'));
    }
    this.scene.add(new THREE.AxesHelper(64));
    this.scene.add(this.pivot);
    this.scene.add(this.linkGroup);
    this.buildGrids();

    // Build 6 Face Push/Pull handles
    this.faceBox = new THREE.LineSegments(boxEdges, new THREE.LineBasicMaterial({ color: 0xffd166, depthTest: false }));
    this.faceBox.renderOrder = 14;
    this.faceGroup.add(this.faceBox);
    FACE_DEFS.forEach((fd, idx) => {
      const m = new THREE.Mesh(
        handleGeo,
        new THREE.MeshBasicMaterial({ color: fd.color, depthTest: false, transparent: true, opacity: 0.92 })
      );
      m.userData.faceIdx = idx;
      m.renderOrder = 25;
      this.faceHandles.push(m);
      this.faceGroup.add(m);
    });
    this.faceGroup.visible = false;
    this.scene.add(this.faceGroup);

    // Build 32x72x32 Source Player Scale Mannequin (eye height 64u, step height 18u)
    this.playerMannequin = this.buildPlayerMannequin();
    this.playerMannequin.visible = false;
    this.scene.add(this.playerMannequin);

    this.tc = new TransformControls(this.persp, this.canvas);
    this.tc.setSize(0.8);
    this.scene.add(this.tc.getHelper());
    this.tc.addEventListener('objectChange', () => this.onGizmoChange());
    this.tc.addEventListener('dragging-changed', (e) => {
      if (e.value) this.beginGizmoDrag();
      else this.commit();
    });

    this.bindDoc(doc);
    this.bindInput();
    new ResizeObserver(() => this.resize()).observe(this.canvas);
    this.resize();
    requestAnimationFrame(this.loop);
  }

  /**
   * Swaps to a fresh Y.Doc cleanly without mutating or `.clear()`ing the old Y.Doc.
   * This prevents CRDT tombstones from wiping shared maps when reconnecting to Co-op rooms!
   */
  replaceDoc(next: Y.Doc): void {
    this.cancelDraw();
    this.faceDrag = null;
    this.tc.detach();
    this.detachDocListeners?.();
    this.detachDocListeners = null;
    for (const id of [...this.items.keys()]) this.removeItem(id, false);
    this.selected.clear();
    this.hidden.clear();
    this.bindDoc(next);
    this.refreshGizmo();
    this.linksDirty = true;
    this.onEvent();
  }

  private bindDoc(doc: Y.Doc): void {
    this.doc = doc;
    this.brushes = doc.getMap<Brush>('brushes');
    this.entities = doc.getMap<Entity>('entities');
    this.meta = doc.getMap<string>('meta');
    this.undoManager = new Y.UndoManager([this.brushes, this.entities, this.meta], { captureTimeout: 300 });

    const onBrushes = (e: Y.YMapEvent<Brush>): void => {
      for (const k of e.keysChanged) {
        const b = this.brushes.get(k);
        if (b) this.applyBrush(b);
        else this.removeItem(k);
      }
      this.linksDirty = true;
      this.flushGizmo();
      this.onEvent();
    };
    const onEntities = (e: Y.YMapEvent<Entity>): void => {
      for (const k of e.keysChanged) {
        const en = this.entities.get(k);
        if (en) this.applyEntity(en);
        else this.removeItem(k);
      }
      this.linksDirty = true;
      this.flushGizmo();
      this.onEvent();
    };
    const onMeta = (): void => this.onEvent();
    const onDocUpd = (): void => this.onDocChange();

    this.brushes.observe(onBrushes);
    this.entities.observe(onEntities);
    this.meta.observe(onMeta);
    doc.on('update', onDocUpd);

    this.detachDocListeners = () => {
      this.brushes.unobserve(onBrushes);
      this.entities.unobserve(onEntities);
      this.meta.unobserve(onMeta);
      doc.off('update', onDocUpd);
      this.undoManager.destroy();
    };

    this.brushes.forEach((b) => this.applyBrush(b));
    this.entities.forEach((en) => this.applyEntity(en));
    this.linksDirty = true;
  }

  /** Registers or updates a custom material's live 3D shader appearance (e.g. from Game Studio). */
  registerCustomMaterial(name: string, color: string, pattern: string): void {
    const key = name.toUpperCase();
    const alpha = pattern === 'glass' ? 0.42 : 1;
    const style: TexStyle =
      pattern === 'brick' ? 'brick' : pattern === 'metal' ? 'metal' : pattern === 'grid' ? 'grid' : 'flat';
    const mat = makeMaterial(color, alpha, style);
    mat.visible = !this.wire;
    this.mats.set(key, mat);
    this.mats.set(name, mat);
    this.brushes.forEach((b) => {
      if (b.material.toUpperCase() === key) this.applyBrush(b);
    });
  }

  // ---------- public API: state ----------

  get selectedId(): string | null {
    return this.selected.values().next().value ?? null;
  }

  get selectedBrushes(): Brush[] {
    return [...this.selected].map((id) => this.brushes.get(id)).filter((b): b is Brush => !!b);
  }

  get selectedEntities(): Entity[] {
    return [...this.selected].map((id) => this.entities.get(id)).filter((e): e is Entity => !!e);
  }

  get skyname(): string {
    return this.meta.get('skyname') ?? DEFAULT_SKY;
  }

  get mapTitle(): string {
    return this.meta.get('title') ?? '';
  }

  setSky(s: string): void {
    if (/^[\w-]{1,64}$/.test(s)) this.doc.transact(() => this.meta.set('skyname', s));
  }

  setMapTitle(title: string): void {
    const clean = title.replace(/["\r\n]/g, '').trim().slice(0, 128);
    this.doc.transact(() => this.meta.set('title', clean));
  }

  /** Collects all unique `targetname`s on the map for autocomplete & visual I/O dropdowns. */
  get allTargetnames(): string[] {
    const set = new Set<string>();
    this.brushes.forEach((b) => {
      const t = b.ent?.props.targetname?.trim();
      if (t) set.add(t);
    });
    this.entities.forEach((e) => {
      const t = e.props.targetname?.trim();
      if (t) set.add(t);
    });
    return [...set].sort();
  }

  /** Collects all user-defined `layer` names currently used on brushes or entities. */
  get allLayers(): string[] {
    const set = new Set<string>();
    this.brushes.forEach((b) => {
      if (b.layer) set.add(b.layer);
    });
    this.entities.forEach((e) => {
      if (e.layer) set.add(e.layer);
    });
    return [...set].sort();
  }

  private expandGroups(ids: string[]): string[] {
    if (this.ignoreGroups) return ids;
    const groups = new Set<string>();
    for (const id of ids) {
      const g = this.brushes.get(id)?.group ?? this.entities.get(id)?.group;
      if (g) groups.add(g);
    }
    if (!groups.size) return ids;
    const out = new Set<string>(ids);
    this.brushes.forEach((b) => {
      if (b.group && groups.has(b.group)) out.add(b.id);
    });
    this.entities.forEach((e) => {
      if (e.group && groups.has(e.group)) out.add(e.id);
    });
    return [...out];
  }

  select(ids: string | string[] | null, how: 'set' | 'add' | 'toggle' = 'set', expandGroup = true): void {
    const raw = ids === null ? [] : Array.isArray(ids) ? ids : [ids];
    const list = expandGroup ? this.expandGroups(raw) : raw;
    const valid = list.filter((id) => this.items.has(id) && this.isItemVisible(id));
    if (how === 'set') this.selected.clear();
    for (const id of valid) {
      if (how === 'toggle' && this.selected.has(id)) this.selected.delete(id);
      else this.selected.add(id);
    }
    this.paintAll();
    this.refreshGizmo();
    this.linksDirty = true;
    this.updatePlayerMannequinPos();
    this.onEvent();
  }

  selectAll(): void {
    this.select([...this.items.keys()].filter((id) => this.isItemVisible(id)));
  }

  /** Selects every brush sharing the selected brush's material (or entity classname). */
  selectSimilar(): void {
    const brs = this.selectedBrushes;
    const ents = this.selectedEntities;
    const hits: string[] = [];
    if (brs.length) {
      const mats = new Set(brs.map((b) => effectiveMaterial(b)));
      this.brushes.forEach((b) => {
        if (mats.has(effectiveMaterial(b))) hits.push(b.id);
      });
    } else if (ents.length) {
      const cls = new Set(ents.map((e) => e.classname));
      this.entities.forEach((e) => {
        if (cls.has(e.classname)) hits.push(e.id);
      });
    }
    if (hits.length) this.select(hits, 'set', false);
  }

  setSnap(g: number): void {
    this.snap = g;
    this.buildGrids();
    this.onEvent();
  }

  setMode(m: Mode): void {
    this.mode = m;
    this.refreshGizmo();
    this.onEvent();
  }

  setTool(t: Tool): void {
    this.tool = t;
    this.cancelDraw();
    this.clearRuler();
    this.canvas.style.cursor = t === 'draw' || t === 'measure' ? 'crosshair' : '';
    this.onEvent();
  }

  setWire(on: boolean): void {
    this.wire = on;
    for (const m of this.mats.values()) m.visible = !on;
    this.onEvent();
  }

  setShowLinks(on: boolean): void {
    this.showLinks = on;
    this.linkGroup.visible = on;
    this.linksDirty = true;
    this.onEvent();
  }

  setShowPlayer(on: boolean): void {
    this.showPlayer = on;
    this.playerMannequin.visible = on;
    this.updatePlayerMannequinPos();
    this.onEvent();
  }

  setHideRoofs(on: boolean): void {
    this.hideRoofs = on;
    this.applyAllVisibility();
    this.onEvent();
  }

  toggleCategory(cat: VisCategory): void {
    if (this.hiddenCategories.has(cat)) this.hiddenCategories.delete(cat);
    else this.hiddenCategories.add(cat);
    this.applyAllVisibility();
    this.onEvent();
  }

  toggleLayer(layer: string): void {
    if (this.hiddenLayers.has(layer)) this.hiddenLayers.delete(layer);
    else this.hiddenLayers.add(layer);
    this.applyAllVisibility();
    this.onEvent();
  }

  setView(v: ViewKind): void {
    if (v === this.view) return;
    this.cancelDraw();
    if (v !== 'persp' && v !== 'quad') {
      const b = this.selectionBounds();
      if (b) this.orthoCenters[v].set((b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2, (b.lo[2] + b.hi[2]) / 2);
      else if (this.view === 'persp') {
        const d = new THREE.Vector3();
        this.persp.getWorldDirection(d);
        this.orthoCenters[v].copy(this.persp.position).addScaledVector(d, 512);
      }
      this.activePane = v;
    } else if (v === 'persp') {
      this.activePane = 'persp';
    }
    this.view = v;
    if (this.quadOverlay) this.quadOverlay.hidden = v !== 'quad';
    if (v !== 'quad') {
      this.cam = v === 'persp' ? this.persp : this.ortho;
      this.tc.camera = this.cam;
      if (v !== 'persp') this.configureOrtho(v, this.aspect);
      this.setGridForPane(v);
    }
    this.resize();
    this.refreshGizmo();
    this.onEvent();
  }

  undo(): void {
    this.undoManager.undo();
  }

  redo(): void {
    this.undoManager.redo();
  }

  /** Releases pointer lock, camera fly state, and stuck movement keys when opening UI dialogs. */
  releaseInputLock(): void {
    this.keys.clear();
    this.cancelDraw();
    if (this.look) {
      this.look = false;
      document.exitPointerLock?.();
    }
    this.panning = null;
  }

  // ---------- Visgroups & Visibility ----------

  private categoryOf(id: string): VisCategory {
    const b = this.brushes.get(id);
    if (b) {
      const mat = effectiveMaterial(b);
      if (mat === SKY_MAT) return 'sky';
      if (mat === CLIP_MAT || mat === 'TOOLS/TOOLSNPCCLIP' || mat === 'TOOLS/TOOLSCLIP' || mat === 'TOOLS/TOOLSSKIP' || mat === 'TOOLS/TOOLSHINT')
        return 'clips';
      const cls = b.ent?.classname ?? '';
      if (cls.startsWith('trigger_')) return 'triggers';
      if (cls === 'func_detail' || cls === 'func_illusionary' || cls === 'func_wall' || cls === 'func_areaportal') return 'detail';
      if (cls) return 'movers';
      return 'world';
    }
    const e = this.entities.get(id);
    if (e && (e.classname.startsWith('light') || e.classname === 'point_spotlight')) return 'lights';
    return 'entities';
  }

  private isRoofBrush(id: string): boolean {
    if (!this.hideRoofs) return false;
    const b = this.brushes.get(id);
    if (!b || b.ent) return false;
    if (effectiveMaterial(b) === SKY_MAT && b.pos[1] > 64) return true;
    // Horizontal slab sitting above player head height (Y >= 96 and thin Y <= 48 while wide in X & Z)
    return b.pos[1] - b.size[1] / 2 >= 80 && b.size[1] <= 48 && b.size[0] >= 96 && b.size[2] >= 96;
  }

  isItemVisible(id: string): boolean {
    if (this.hidden.has(id)) return false;
    if (this.hiddenCategories.has(this.categoryOf(id))) return false;
    const layer = this.brushes.get(id)?.layer ?? this.entities.get(id)?.layer;
    if (layer && this.hiddenLayers.has(layer)) return false;
    if (this.isRoofBrush(id)) return false;
    return true;
  }

  private isLocked(id: string): boolean {
    return !!(this.brushes.get(id)?.locked || this.entities.get(id)?.locked);
  }

  private applyAllVisibility(): void {
    for (const [id, it] of this.items) {
      const vis = this.isItemVisible(id);
      it.mesh.visible = vis;
      if (!vis) this.selected.delete(id);
    }
    this.refreshGizmo();
    this.paintAll();
  }

  // ---------- public API: creation & power modeling ----------

  addBrush(): void {
    const size: V3 = [64, 64, 64];
    const id = uid();
    this.doc.transact(() =>
      this.brushes.set(id, { id, material: this.drawMaterial, shape: this.drawShape, size, pos: this.spawnPos(size, false) })
    );
    this.select(id);
  }

  private addBrushBox(lo: V3, hi: V3): string {
    const id = uid();
    const pos = lo.map((v, i) => (v + hi[i]) / 2) as V3;
    const size = lo.map((v, i) => Math.max(1, hi[i] - v)) as V3;
    this.doc.transact(() => this.brushes.set(id, { id, pos, size, material: this.drawMaterial, shape: this.drawShape }));
    return id;
  }

  addEntity(classname: string, extraProps?: Record<string, string>): string {
    const def = defOf(classname);
    const size: V3 = [16, 16, 16];
    const id = uid();
    this.doc.transact(() =>
      this.entities.set(id, {
        id,
        classname,
        size,
        pos: this.spawnPos(size, true),
        props: { ...def.props, ...(extraProps ?? {}) },
        outputs: ''
      })
    );
    this.select(id);
    return id;
  }

  /** Drops a pre-wired gameplay prefab in front of the camera / 2D view center. */
  insertPrefab(prefabId: string): boolean {
    const def = PREFABS.find((p) => p.id === prefabId);
    if (!def) return false;
    const built = def.build();
    const all: Part[] = [...built.brushes, ...built.entities];
    const bb = boundsOf(all);
    if (!bb) return false;
    const target = this.spawnPos([0, 0, 0], true);
    const g = this.snap;
    const cx = (bb.lo[0] + bb.hi[0]) / 2;
    const cz = (bb.lo[2] + bb.hi[2]) / 2;
    const dx = snapTo(target[0] - cx, g);
    const dy = snapTo(this.drawLevel - bb.lo[1], g);
    const dz = snapTo(target[2] - cz, g);
    const made: string[] = [];
    this.doc.transact(() => {
      for (const b of built.brushes) {
        const id = uid();
        this.brushes.set(id, { ...b, id, pos: [b.pos[0] + dx, b.pos[1] + dy, b.pos[2] + dz] });
        made.push(id);
      }
      for (const e of built.entities) {
        const id = uid();
        this.entities.set(id, { ...e, id, pos: [e.pos[0] + dx, e.pos[1] + dy, e.pos[2] + dz] });
        made.push(id);
      }
    });
    this.select(made, 'set', false);
    return true;
  }

  /** Turns the selected brushes into brush entities (null = back to plain world geometry). Multi-brush selections share a group so they export as 1 entity! */
  setBrushEntity(classname: string | null): void {
    const list = this.selectedBrushes.filter((b) => !b.locked);
    if (!list.length) return;
    const sharedGroup = classname && list.length > 1 ? (list[0].group ?? uid()) : undefined;
    this.doc.transact(() => {
      for (const b of list) {
        const { ent: _old, ...rest } = b;
        const ent: BrushEnt | undefined = classname
          ? {
              classname,
              props: { ...defOf(classname, true).props, ...(b.ent?.classname === classname ? b.ent.props : {}) },
              outputs: b.ent?.outputs ?? ''
            }
          : undefined;
        const next: Brush = ent ? { ...rest, ent, ...(sharedGroup ? { group: sharedGroup } : {}) } : rest;
        this.brushes.set(b.id, next);
      }
    });
  }

  /** Groups selected items together (Ctrl+G). Grouped items select together and merge multi-brush entities in VMF. */
  groupSelected(): string | null {
    if (this.selected.size < 2) return null;
    const gid = uid();
    this.doc.transact(() => {
      for (const id of this.selected) {
        const b = this.brushes.get(id);
        const e = this.entities.get(id);
        if (b) this.brushes.set(id, { ...b, group: gid });
        else if (e) this.entities.set(id, { ...e, group: gid });
      }
    });
    return gid;
  }

  /** Ungroups selected items (Ctrl+U). */
  ungroupSelected(): void {
    if (!this.selected.size) return;
    this.doc.transact(() => {
      for (const id of this.selected) {
        const b = this.brushes.get(id);
        const e = this.entities.get(id);
        if (b && b.group) {
          const { group: _g, ...rest } = b;
          this.brushes.set(id, rest);
        } else if (e && e.group) {
          const { group: _g, ...rest } = e;
          this.entities.set(id, rest);
        }
      }
    });
  }

  /** Locks or unlocks selected items to prevent accidental edits. */
  setLockedSelected(locked: boolean): void {
    if (!this.selected.size) return;
    this.doc.transact(() => {
      for (const id of this.selected) {
        const b = this.brushes.get(id);
        const e = this.entities.get(id);
        if (b) {
          const { locked: _l, ...rest } = b;
          this.brushes.set(id, locked ? { ...rest, locked: true } : rest);
        } else if (e) {
          const { locked: _l, ...rest } = e;
          this.entities.set(id, locked ? { ...rest, locked: true } : rest);
        }
      }
    });
    this.refreshGizmo();
    this.paintAll();
  }

  /** Loads any starter scene template ('room', 'intro_level', 'outdoor', 'arena', 'horror_level', 'puzzle_level', 'empty'). */
  loadStarterTemplate(kind: StarterMapKind, title?: string): void {
    const sc = buildStarterScene(kind, title);
    this.loadScene(sc);
  }

  /** Closed 512x512x256 room with floor/ceiling/4 walls, player start and a light. */
  sealedRoom(): void {
    const sc = buildStarterScene('room');
    this.doc.transact(() => {
      for (const b of sc.brushes) this.brushes.set(b.id, b);
      for (const e of sc.entities) this.entities.set(e.id, e);
    });
    this.select(null);
  }

  /** Wraps the entire map (or selection) in a leak-free 6-wall TOOLS/TOOLSSKYBOX dome + adds light_environment if missing! */
  sealWithSkybox(padding = 256): number {
    const bb = this.selectionBounds() ?? this.allBounds();
    const lo: V3 = bb ? [snapTo(bb.lo[0] - padding, 32), snapTo(bb.lo[1] - 32, 32), snapTo(bb.lo[2] - padding, 32)] : [-512, -32, -512];
    const hi: V3 = bb ? [snapTo(bb.hi[0] + padding, 32), snapTo(bb.hi[1] + padding + 128, 32), snapTo(bb.hi[2] + padding, 32)] : [512, 512, 512];
    const box = fromRange(lo, hi);
    const parts = hollowParts(box.pos, box.size, 32, 'closed');
    if (!parts) return 0;
    const grp = uid();
    const made: string[] = [];
    const hasSun = [...this.entities.values()].some((e) => e.classname === 'light_environment');
    this.doc.transact(() => {
      parts.forEach((p, idx) => {
        const id = uid();
        // Bottom slab concrete/nodraw, walls & ceiling TOOLSSKYBOX
        const material = idx === 0 && !bb ? MATERIALS[0] : SKY_MAT;
        this.brushes.set(id, { id, pos: p.pos, size: p.size, material, shape: 'box', group: grp, layer: 'skybox' });
        made.push(id);
      });
      if (!hasSun) {
        const sunId = uid();
        this.entities.set(sunId, {
          id: sunId,
          classname: 'light_environment',
          pos: [(lo[0] + hi[0]) / 2, hi[1] - 96, (lo[2] + hi[2]) / 2],
          size: [16, 16, 16],
          props: { ...defOf('light_environment').props },
          outputs: ''
        });
        made.push(sunId);
      }
    });
    this.select(made, 'set', false);
    return made.length;
  }

  /**
   * Safe CSG Hole Punch / Doorway Cutter (Ctrl+Shift+X):
   * Uses selected box brush(es) as cutters to carve clean doorways/windows through overlapping world boxes,
   * then deletes the cutter brush(es). Produces zero micro-brushes!
   */
  carveWithSelection(): number {
    const cutters = this.selectedBrushes.filter((b) => !b.locked);
    if (!cutters.length) return 0;
    const cutterIds = new Set(cutters.map((b) => b.id));
    let targets = [...this.brushes.values()].filter((b) => !cutterIds.has(b.id) && b.shape === 'box' && !b.ent && !b.locked);
    let carvedCount = 0;
    const touchedTargets = new Set<string>();

    for (const cut of cutters) {
      const nextTargets: Brush[] = [];
      for (const tgt of targets) {
        const pieces = subtractBox(tgt, cut);
        if (pieces.length === 1 && same(pieces[0].pos, tgt.pos) && same(pieces[0].size, tgt.size)) {
          nextTargets.push(tgt);
          continue;
        }
        carvedCount++;
        touchedTargets.add(tgt.id);
        for (const p of pieces) {
          nextTargets.push({ ...tgt, id: uid(), pos: p.pos, size: p.size });
        }
      }
      targets = nextTargets;
    }

    if (!carvedCount) return 0;
    const createdIds: string[] = [];
    this.doc.transact(() => {
      for (const id of touchedTargets) this.brushes.delete(id);
      for (const id of cutterIds) this.brushes.delete(id);
      for (const b of targets) {
        if (!this.brushes.has(b.id)) {
          this.brushes.set(b.id, b);
          createdIds.push(b.id);
        }
      }
    });
    this.select(createdIds, 'set', false);
    return carvedCount;
  }

  /** Splits selected box brushes in half along a Source axis ('x' = Three X, 'y' = Three Z, 'z' = Three Y). */
  splitSelected(sourceAxis: 'x' | 'y' | 'z'): number {
    const axis: 0 | 1 | 2 = sourceAxis === 'x' ? 0 : sourceAxis === 'z' ? 1 : 2;
    let n = 0;
    const made: string[] = [];
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.shape !== 'box' || b.locked) continue;
        const pair = splitBox(b, axis, this.snap);
        if (!pair) continue;
        this.brushes.delete(b.id);
        for (const p of pair) {
          const id = uid();
          this.brushes.set(id, { ...b, id, pos: p.pos, size: p.size });
          made.push(id);
        }
        n++;
      }
    });
    if (n) this.select(made, 'set', false);
    return n;
  }

  /** Converts selected wall boxes into vaulted Source archways! */
  archSelected(pillarW = 32, bevel = 32): number {
    let n = 0;
    const made: string[] = [];
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.shape !== 'box' || b.ent || b.locked) continue;
        const parts = archParts(b.pos, b.size, pillarW, bevel);
        if (!parts) continue;
        const grp = uid();
        this.brushes.delete(b.id);
        for (const p of parts) {
          const id = uid();
          this.brushes.set(id, { id, pos: p.pos, size: p.size, material: b.material, shape: p.shape, group: grp });
          made.push(id);
        }
        n++;
      }
    });
    if (n) this.select(made, 'set', false);
    return n;
  }

  /** Mirrors selection across Source X, Y, or Z axis around the selection center. */
  flipSelected(sourceAxis: 'x' | 'y' | 'z'): void {
    const bb = this.selectionBounds();
    if (!bb) return;
    const axis: 0 | 1 | 2 = sourceAxis === 'x' ? 0 : sourceAxis === 'z' ? 1 : 2;
    const center = (bb.lo[axis] + bb.hi[axis]) / 2;
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.locked) continue;
        const pos: V3 = [...b.pos];
        pos[axis] = 2 * center - pos[axis];
        this.brushes.set(b.id, { ...b, pos, shape: flipShape(b.shape, axis) });
      }
      for (const e of this.selectedEntities) {
        if (e.locked) continue;
        const pos: V3 = [...e.pos];
        pos[axis] = 2 * center - pos[axis];
        const props = { ...e.props };
        if (props.angles && axis !== 1) {
          const a = props.angles.trim().split(/\s+/).map(Number);
          if (a.length === 3 && a.every(Number.isFinite)) {
            // Source yaw: 0=+X, 90=+Y. Mirror X -> 180 - yaw; Mirror Source Y -> -yaw.
            a[1] = (((sourceAxis === 'x' ? 180 - a[1] : -a[1]) % 360) + 360) % 360;
            props.angles = a.join(' ');
          }
        }
        this.entities.set(e.id, { ...e, pos, props });
      }
    });
  }

  /** Snaps all selected brushes and entities cleanly onto the current grid step (`Ctrl+B`). */
  snapSelectedToGrid(): void {
    if (!this.selected.size) return;
    const g = this.snap;
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.locked) continue;
        const s = snapPartToGrid(b, g);
        this.brushes.set(b.id, { ...b, pos: s.pos, size: s.size });
      }
      for (const e of this.selectedEntities) {
        if (e.locked) continue;
        this.entities.set(e.id, { ...e, pos: e.pos.map((v) => snapTo(v, g)) as V3 });
      }
    });
    this.refreshGizmo();
  }

  /** Linear array cloner: duplicates selection `count` times with Source `(dX, dY, dZ)` step offset. */
  arraySelected(count: number, offsetSource: V3): number {
    const n = Math.max(1, Math.min(64, Math.floor(count)));
    if (!this.selected.size) return 0;
    // Source (dx, dy, dz) -> Three (dx, dz, -dy)
    const step: V3 = [offsetSource[0], offsetSource[2], -offsetSource[1]];
    if (step[0] === 0 && step[1] === 0 && step[2] === 0) return 0;
    const made: string[] = [];
    const selBrushes = this.selectedBrushes;
    const selEnts = this.selectedEntities;
    this.doc.transact(() => {
      for (let k = 1; k <= n; k++) {
        const groupMap = new Map<string, string>();
        const mapGroup = (g?: string): string | undefined => {
          if (!g) return undefined;
          let ng = groupMap.get(g);
          if (!ng) {
            ng = uid();
            groupMap.set(g, ng);
          }
          return ng;
        };
        for (const b of selBrushes) {
          const nid = uid();
          const group = mapGroup(b.group);
          this.brushes.set(nid, {
            ...b,
            id: nid,
            pos: [b.pos[0] + step[0] * k, b.pos[1] + step[1] * k, b.pos[2] + step[2] * k],
            ...(group ? { group } : {}),
            ...(b.ent ? { ent: { ...b.ent, props: { ...b.ent.props } } } : {})
          });
          made.push(nid);
        }
        for (const e of selEnts) {
          const nid = uid();
          const group = mapGroup(e.group);
          this.entities.set(nid, {
            ...e,
            id: nid,
            pos: [e.pos[0] + step[0] * k, e.pos[1] + step[1] * k, e.pos[2] + step[2] * k],
            ...(group ? { group } : {}),
            props: { ...e.props }
          });
          made.push(nid);
        }
      }
    });
    this.select(made, 'set', false);
    return made.length;
  }

  /** Replaces `fromMat` with `toMat` across selection (if `onlySelected`) or across the entire map. */
  replaceMaterial(fromMat: string, toMat: string, onlySelected = false): number {
    const src = fromMat.trim().toUpperCase();
    const dst = toMat.trim();
    if (!src || !dst) return 0;
    const pool = onlySelected && this.selectedBrushes.length ? this.selectedBrushes : [...this.brushes.values()];
    let count = 0;
    this.doc.transact(() => {
      for (const b of pool) {
        if (b.material.toUpperCase() === src) {
          this.brushes.set(b.id, { ...b, material: dst });
          count++;
        }
      }
    });
    return count;
  }

  duplicateSelected(): void {
    if (!this.selected.size) return;
    const off = Math.max(this.snap, 16);
    const made: string[] = [];
    const groupMap = new Map<string, string>();
    const mapGroup = (g?: string): string | undefined => {
      if (!g) return undefined;
      let ng = groupMap.get(g);
      if (!ng) {
        ng = uid();
        groupMap.set(g, ng);
      }
      return ng;
    };
    this.doc.transact(() => {
      for (const id of this.selected) {
        const nid = uid();
        const b = this.brushes.get(id);
        const e = this.entities.get(id);
        if (b) {
          const group = mapGroup(b.group);
          this.brushes.set(nid, {
            ...b,
            id: nid,
            pos: [b.pos[0] + off, b.pos[1], b.pos[2] + off],
            ...(group ? { group } : {}),
            ...(b.ent ? { ent: { ...b.ent, props: { ...b.ent.props } } } : {})
          });
        } else if (e) {
          const group = mapGroup(e.group);
          this.entities.set(nid, {
            ...e,
            id: nid,
            pos: [e.pos[0] + off, e.pos[1], e.pos[2] + off],
            ...(group ? { group } : {}),
            props: { ...e.props }
          });
        } else continue;
        made.push(nid);
      }
    });
    this.select(made, 'set', false);
  }

  deleteSelected(): void {
    if (!this.selected.size) return;
    const ids = [...this.selected].filter((id) => !this.isLocked(id));
    if (!ids.length) return;
    this.doc.transact(() => {
      for (const id of ids) {
        this.brushes.delete(id);
        this.entities.delete(id);
      }
    });
    this.select(null);
  }

  /** Copies the selection as JSON text (also usable to share parts with a friend through chat). */
  copySelected(): string {
    const brushes = this.selectedBrushes;
    const entities = this.selectedEntities;
    this.clip = brushes.length || entities.length ? JSON.stringify({ srcoop: 2, brushes, entities }) : '';
    return this.clip;
  }

  /** Pastes JSON produced by copySelected(); the group lands in front of the camera. Returns false if the text is not a clip. */
  pasteText(text: string): boolean {
    let data: { srcoop?: number; brushes?: unknown[]; entities?: unknown[] };
    try {
      data = JSON.parse(text || this.clip);
    } catch {
      return false;
    }
    if (!data || data.srcoop !== 2) return false;
    let sc: SceneData;
    try {
      sc = normalizeScene({ brushes: data.brushes ?? [], entities: data.entities ?? [] });
    } catch {
      return false;
    }
    const all: Part[] = [...sc.brushes, ...sc.entities];
    const bb = boundsOf(all);
    if (!bb) return false;
    const target = this.spawnPos([0, 0, 0], true);
    const g = this.snap;
    const cx = (bb.lo[0] + bb.hi[0]) / 2;
    const cz = (bb.lo[2] + bb.hi[2]) / 2;
    const dx = snapTo(target[0] - cx, g);
    const dz = snapTo(target[2] - cz, g);
    const made: string[] = [];
    const groupMap = new Map<string, string>();
    const mapGroup = (grp?: string): string | undefined => {
      if (!grp) return undefined;
      let ng = groupMap.get(grp);
      if (!ng) {
        ng = uid();
        groupMap.set(grp, ng);
      }
      return ng;
    };
    this.doc.transact(() => {
      for (const b of sc.brushes) {
        const id = uid();
        const group = mapGroup(b.group);
        this.brushes.set(id, { ...b, id, pos: [b.pos[0] + dx, b.pos[1], b.pos[2] + dz], ...(group ? { group } : {}) });
        made.push(id);
      }
      for (const e of sc.entities) {
        const id = uid();
        const group = mapGroup(e.group);
        this.entities.set(id, { ...e, id, pos: [e.pos[0] + dx, e.pos[1], e.pos[2] + dz], ...(group ? { group } : {}) });
        made.push(id);
      }
    });
    this.select(made, 'set', false);
    return true;
  }

  /** Replaces every selected box with hollow walls of the given thickness & mode. Returns how many were hollowed. */
  hollowSelected(thickness: number, mode: HollowMode = 'closed'): number {
    let n = 0;
    const made: string[] = [];
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.shape !== 'box' || b.ent || b.locked) continue;
        const parts = hollowParts(b.pos, b.size, thickness, mode);
        if (!parts) continue;
        this.brushes.delete(b.id);
        for (const p of parts) {
          const id = uid();
          this.brushes.set(id, { id, pos: p.pos, size: p.size, material: b.material, shape: 'box' });
          made.push(id);
        }
        n++;
      }
    });
    if (n) this.select(made, 'set', false);
    return n;
  }

  /** Replaces every selected box with a staircase (+ optional playerclip smooth ramp). dir: 0=+X, 1=+Y(Source), 2=-X, 3=-Y. */
  stairsSelected(dir: number, stepHeight: number, withPlayerClip = false): number {
    let n = 0;
    const made: string[] = [];
    // Source +Y is Three -Z, so Source dir 1 (+Y) is Three dir 3 and vice versa.
    const three = dir === 1 ? 3 : dir === 3 ? 1 : dir;
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.shape !== 'box' || b.ent || b.locked) continue;
        const grp = uid();
        this.brushes.delete(b.id);
        for (const p of stairsParts(b.pos, b.size, three, stepHeight)) {
          const id = uid();
          this.brushes.set(id, { id, pos: p.pos, size: p.size, material: b.material, shape: 'box', group: grp });
          made.push(id);
        }
        if (withPlayerClip) {
          const cid = uid();
          this.brushes.set(cid, {
            id: cid,
            pos: b.pos,
            size: b.size,
            material: CLIP_MAT,
            shape: stairsRampShape(three),
            group: grp
          });
          made.push(cid);
        }
        n++;
      }
    });
    if (n) this.select(made, 'set', false);
    return n;
  }

  /** Quarter turns (positive = counter-clockwise seen from above) about the selection's center. */
  rotateSelected(steps: number): void {
    const bb = this.selectionBounds();
    if (!bb) return;
    const single = this.selected.size === 1;
    const pivot: [number, number] = single
      ? [(bb.lo[0] + bb.hi[0]) / 2, (bb.lo[2] + bb.hi[2]) / 2]
      : [snapTo((bb.lo[0] + bb.hi[0]) / 2, this.snap), snapTo((bb.lo[2] + bb.hi[2]) / 2, this.snap)];
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.locked) continue;
        const r = rotateBox90(b.pos, b.size, pivot, steps);
        this.brushes.set(b.id, { ...b, pos: r.pos, size: r.size, shape: rotateShape(b.shape, steps) });
      }
      for (const e of this.selectedEntities) {
        if (e.locked) continue;
        const r = rotateBox90(e.pos, e.size, pivot, steps);
        const props = { ...e.props };
        if (props.angles) {
          const a = props.angles.trim().split(/\s+/).map(Number);
          if (a.length === 3 && a.every(Number.isFinite)) {
            a[1] = (((a[1] + 90 * steps) % 360) + 360) % 360;
            props.angles = a.join(' ');
          }
        }
        this.entities.set(e.id, { ...e, pos: r.pos, props });
      }
    });
  }

  /** Moves the selection by whole grid steps along Three axes. */
  nudge(d: V3): void {
    if (!this.selected.size) return;
    const g = this.snap;
    this.doc.transact(() => {
      for (const id of this.selected) {
        if (this.isLocked(id)) continue;
        const b = this.brushes.get(id);
        const e = this.entities.get(id);
        const mv = (p: V3): V3 => [p[0] + d[0] * g, p[1] + d[1] * g, p[2] + d[2] * g];
        if (b) this.brushes.set(id, { ...b, pos: mv(b.pos) });
        else if (e) this.entities.set(id, { ...e, pos: mv(e.pos) });
      }
    });
  }

  updateBrush(id: string, patch: Partial<Brush>): void {
    const b = this.brushes.get(id);
    if (b) this.doc.transact(() => this.brushes.set(id, { ...b, ...patch, id }));
  }

  updateEntity(id: string, patch: Partial<Entity>): void {
    const e = this.entities.get(id);
    if (e) this.doc.transact(() => this.entities.set(id, { ...e, ...patch, id }));
  }

  /** Applies a patch to every selected brush in one undo step. */
  updateSelectedBrushes(patch: Partial<Brush>): void {
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) this.brushes.set(b.id, { ...b, ...patch, id: b.id });
    });
  }

  /** Applies a patch to every selected entity in one undo step. */
  updateSelectedEntities(patch: Partial<Entity>): void {
    this.doc.transact(() => {
      for (const e of this.selectedEntities) this.entities.set(e.id, { ...e, ...patch, id: e.id });
    });
  }

  getScene(): SceneData {
    const title = this.mapTitle;
    return {
      version: 2,
      meta: title ? { skyname: this.skyname, title } : { skyname: this.skyname },
      brushes: [...this.brushes.values()],
      entities: [...this.entities.values()]
    };
  }

  loadScene(d: SceneData): void {
    this.doc.transact(() => {
      this.brushes.clear();
      this.entities.clear();
      for (const b of d.brushes) this.brushes.set(b.id, b);
      for (const e of d.entities) this.entities.set(e.id, e);
      this.meta.set('skyname', d.meta?.skyname ?? DEFAULT_SKY);
      this.meta.set('title', d.meta?.title ?? '');
    });
    this.undoManager.clear();
    this.hidden.clear();
    this.select(null);
  }

  // ---------- public API: camera, visibility, effects ----------

  getView(): { pos: V3; yaw: number; pitch: number } {
    const p = this.persp.position;
    return { pos: [q(p.x), q(p.y), q(p.z)], yaw: this.yaw, pitch: this.pitch };
  }

  /** Teleports the perspective camera (used to jump to a co-op player). */
  jumpTo(pos: V3, yaw: number, pitch: number): void {
    if (this.view !== 'quad') this.setView('persp');
    this.persp.position.set(...pos);
    this.yaw = yaw;
    this.pitch = pitch;
    this.applyLook();
  }

  resetCamera(): void {
    if (this.view !== 'quad') this.setView('persp');
    this.persp.position.set(480, 360, 480);
    this.yaw = Math.PI / 4;
    this.pitch = -0.45;
    this.applyLook();
    for (const k of ['top', 'front', 'side'] as const) {
      this.orthoCenters[k].set(0, k === 'top' ? 0 : 96, 0);
      this.orthoSizes[k] = 512;
    }
  }

  /** Frames the selection, or everything when nothing is selected. */
  frameSelected(): void {
    const bb = this.selectionBounds() ?? this.allBounds();
    if (!bb) return;
    const c = new THREE.Vector3((bb.lo[0] + bb.hi[0]) / 2, (bb.lo[1] + bb.hi[1]) / 2, (bb.lo[2] + bb.hi[2]) / 2);
    const ext = new THREE.Vector3(bb.hi[0] - bb.lo[0], bb.hi[1] - bb.lo[1], bb.hi[2] - bb.lo[2]);
    if (this.view === 'persp' || this.view === 'quad') {
      const d = new THREE.Vector3();
      this.persp.getWorldDirection(d);
      this.persp.position.copy(c).addScaledVector(d, -Math.max(ext.length() * 1.1, 160));
    }
    const targets: ('top' | 'front' | 'side')[] =
      this.view === 'quad' ? ['top', 'front', 'side'] : this.view !== 'persp' ? [this.view] : [];
    for (const k of targets) {
      this.orthoCenters[k].copy(c);
      const bs = BASIS[k];
      const w = Math.abs(ext.x * bs.right[0] + ext.y * bs.right[1] + ext.z * bs.right[2]);
      const h = Math.abs(ext.x * bs.up[0] + ext.y * bs.up[1] + ext.z * bs.up[2]);
      this.orthoSizes[k] = Math.max(h, w / Math.max(0.4, this.aspect), 64) * 0.65 + 32;
    }
    if (this.view !== 'persp' && this.view !== 'quad') this.configureOrtho(this.view, this.aspect);
  }

  setHidden(ids: string[], hide: boolean): void {
    for (const id of ids) {
      if (!this.items.has(id)) continue;
      if (hide) this.hidden.add(id);
      else this.hidden.delete(id);
    }
    this.applyAllVisibility();
    this.onEvent();
  }

  /** Isolates selection (hides everything not selected), or shows all if called again (`Shift+I` / button). */
  isolateSelected(): void {
    if (!this.selected.size) {
      this.showAll();
      return;
    }
    const keep = new Set(this.selected);
    for (const id of this.items.keys()) {
      if (!keep.has(id)) this.hidden.add(id);
      else this.hidden.delete(id);
    }
    this.applyAllVisibility();
    this.onEvent();
  }

  showAll(): void {
    this.hidden.clear();
    this.hiddenCategories.clear();
    this.hiddenLayers.clear();
    this.hideRoofs = false;
    this.applyAllVisibility();
    this.onEvent();
  }

  /** Draws a leak path (Three space) as a red line; null clears it. */
  setLeak(points: V3[] | null): void {
    if (this.leakLine) {
      this.scene.remove(this.leakLine);
      this.leakLine.geometry.dispose();
      (this.leakLine.material as THREE.Material).dispose();
      this.leakLine = null;
    }
    if (!points || points.length < 2) return;
    const geo = new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(...p)));
    this.leakLine = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xff2a2a, depthTest: false }));
    this.leakLine.renderOrder = 20;
    this.scene.add(this.leakLine);
    this.onEvent();
  }

  get hasLeak(): boolean {
    return this.leakLine !== null;
  }

  /** Expanding ring + beam at a world position (own pings and other players'). */
  ping(pos: V3, color: string): void {
    const group = new THREE.Group();
    const col = new THREE.Color(color);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(14, 18, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: col, transparent: true, side: THREE.DoubleSide, depthTest: false })
    );
    const beam = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 160, 0)]),
      new THREE.LineBasicMaterial({ color: col, transparent: true, depthTest: false })
    );
    ring.renderOrder = beam.renderOrder = 30;
    group.add(ring, beam);
    group.position.set(...pos);
    this.scene.add(group);
    this.pings.push({ group, born: performance.now() });
  }

  setPeers(list: Peer[]): void {
    const alive = new Set(list.map((p) => p.id));
    for (const [id, a] of this.peers) {
      if (alive.has(id)) continue;
      this.scene.remove(a.group);
      (a.cone.material as THREE.Material).dispose();
      a.tag.material.map?.dispose();
      a.tag.material.dispose();
      this.peers.delete(id);
    }
    this.peerSel.clear();
    for (const p of list) {
      let a = this.peers.get(p.id);
      if (!a) {
        const group = new THREE.Group();
        const cone = new THREE.Mesh(coneGeo, new THREE.MeshBasicMaterial({ color: p.color, transparent: true, opacity: 0.85 }));
        cone.rotation.order = 'YXZ';
        const tag = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true }));
        tag.scale.set(96, 24, 1);
        tag.position.y = 26;
        tag.renderOrder = 10;
        group.add(cone, tag);
        this.scene.add(group);
        a = { group, cone, tag, key: '' };
        this.peers.set(p.id, a);
      }
      const key = p.name + p.color;
      if (a.key !== key) {
        a.key = key;
        (a.cone.material as THREE.MeshBasicMaterial).color.set(p.color);
        a.tag.material.map?.dispose();
        a.tag.material.map = tagTexture(p.name, p.color);
        a.tag.material.needsUpdate = true;
      }
      a.group.position.set(...p.pos);
      a.cone.rotation.set(p.pitch, p.yaw, 0);
      if (p.sel) this.peerSel.set(p.sel, new THREE.Color(p.color).getHex());
    }
    this.paintAll();
  }

  // ---------- 3D Logic Wires & Player Scale Mannequin ----------

  private buildPlayerMannequin(): THREE.Group {
    const g = new THREE.Group();
    // 32x72x32 bounding box (Source standing hull)
    const hull = new THREE.LineSegments(boxEdges, new THREE.LineBasicMaterial({ color: 0x43d17a, depthTest: false }));
    hull.scale.set(32, 72, 32);
    hull.position.y = 36;
    hull.renderOrder = 18;
    // Translucent body cylinder + head sphere
    const bodyMat = new THREE.MeshBasicMaterial({ color: 0x43d17a, transparent: true, opacity: 0.25, depthWrite: false });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(11, 12, 54, 12), bodyMat);
    body.position.y = 27;
    const head = new THREE.Mesh(new THREE.SphereGeometry(8, 12, 10), bodyMat);
    head.position.y = 62;
    // Eye-level cross at 64u & max-step mark at 18u
    const marks = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-18, 64, 0), new THREE.Vector3(18, 64, 0),
      new THREE.Vector3(0, 64, -18), new THREE.Vector3(0, 64, 18),
      new THREE.Vector3(-18, 18, -16), new THREE.Vector3(18, 18, -16)
    ]);
    const markLines = new THREE.LineSegments(marks, new THREE.LineBasicMaterial({ color: 0xffe14d, depthTest: false }));
    markLines.renderOrder = 19;
    g.add(hull, body, head, markLines);
    g.traverse((o) => {
      o.raycast = () => {};
    });
    return g;
  }

  private updatePlayerMannequinPos(): void {
    if (!this.showPlayer) return;
    const bb = this.selectionBounds();
    if (bb) {
      this.playerMannequin.position.set(snapTo(bb.hi[0] + 32, 16), bb.lo[1], snapTo((bb.lo[2] + bb.hi[2]) / 2, 16));
    } else {
      const p = this.spawnPos([32, 72, 32], true);
      this.playerMannequin.position.set(p[0], this.drawLevel, p[2]);
    }
  }

  private rebuildLogicLinks(): void {
    this.linksDirty = false;
    while (this.linkGroup.children.length) {
      const ch = this.linkGroup.children.pop() as THREE.Line;
      ch.geometry.dispose();
      (ch.material as THREE.Material).dispose();
    }
    if (!this.showLinks) return;

    const byName = new Map<string, { id: string; pos: V3 }[]>();
    const addTarget = (name: string | undefined, id: string, pos: V3): void => {
      const t = name?.trim();
      if (!t) return;
      const arr = byName.get(t) ?? [];
      arr.push({ id, pos });
      byName.set(t, arr);
    };
    this.brushes.forEach((b) => addTarget(b.ent?.props.targetname, b.id, b.pos));
    this.entities.forEach((e) => addTarget(e.props.targetname, e.id, e.pos));
    if (!byName.size) return;

    const findTargets = (pat: string): { id: string; pos: V3 }[] => {
      if (byName.has(pat)) return byName.get(pat)!;
      if (!pat.includes('*')) return [];
      const re = new RegExp('^' + pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
      const out: { id: string; pos: V3 }[] = [];
      for (const [k, v] of byName) if (re.test(k)) out.push(...v);
      return out;
    };

    const drawLink = (srcId: string, a: V3, tgtId: string, b: V3): void => {
      if (!this.isItemVisible(srcId) && !this.isItemVisible(tgtId)) return;
      const active = this.selected.has(srcId) || this.selected.has(tgtId);
      const mid: V3 = [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + 28, (a[2] + b[2]) / 2];
      const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(...a), new THREE.Vector3(...mid), new THREE.Vector3(...b));
      const pts = curve.getPoints(12);
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const col = active ? (this.selected.has(srcId) ? 0xffbe0b : 0x00f5d4) : 0x9b5de5;
      const line = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: active ? 0.95 : 0.45, depthTest: !active })
      );
      line.renderOrder = active ? 22 : 6;
      line.raycast = () => {};
      this.linkGroup.add(line);
    };

    this.brushes.forEach((b) => {
      if (!b.ent) return;
      for (const r of parseConnections(b.ent.outputs).rows) {
        for (const t of findTargets(r.target)) drawLink(b.id, b.pos, t.id, t.pos);
      }
      if (b.ent.classname === 'trigger_teleport' && b.ent.props.target) {
        for (const t of findTargets(b.ent.props.target)) drawLink(b.id, b.pos, t.id, t.pos);
      }
    });
    this.entities.forEach((e) => {
      for (const r of parseConnections(e.outputs).rows) {
        for (const t of findTargets(r.target)) drawLink(e.id, e.pos, t.id, t.pos);
      }
    });
  }

  private clearRuler(): void {
    this.measuring = null;
    if (this.rulerLine) {
      this.scene.remove(this.rulerLine);
      this.rulerLine.geometry.dispose();
      (this.rulerLine.material as THREE.Material).dispose();
      this.rulerLine = null;
    }
  }

  private updateRulerVisual(): void {
    if (!this.measuring) return;
    const pts = [new THREE.Vector3(...this.measuring.a), new THREE.Vector3(...this.measuring.b)];
    if (!this.rulerLine) {
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      this.rulerLine = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x00f5d4, depthTest: false }));
      this.rulerLine.renderOrder = 28;
      this.scene.add(this.rulerLine);
    } else {
      this.rulerLine.geometry.setFromPoints(pts);
    }
  }

  // ---------- scene items ----------

  private createItem(
    id: string,
    kind: Item['kind'],
    geo: THREE.BufferGeometry,
    edgeGeo: THREE.BufferGeometry,
    mat: THREE.Material,
    point: boolean,
    classname: string,
    shape: string
  ): Item {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.id = id;
    const edges = new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: EDGE }));
    const fill = new THREE.Mesh(geo, fillMat);
    fill.visible = false;
    fill.raycast = () => {};
    mesh.add(edges, fill);
    const it: Item = { kind, point, classname, shape, mesh, edges, fill };
    this.items.set(id, it);
    mesh.visible = this.isItemVisible(id);
    this.scene.add(mesh);
    this.paintItem(id, it);
    return it;
  }

  /** Known materials get their preset look; imported/unknown ones get a stable placeholder colour from their name. */
  private matFor(name: string): THREE.ShaderMaterial {
    let m = this.mats.get(name) ?? this.mats.get(name.toUpperCase());
    if (!m) {
      let hash = 0;
      for (const ch of name.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
      m = makeMaterial(`hsl(${hash % 360}, 32%, 46%)`, 1, 'grid');
      m.visible = !this.wire;
      this.mats.set(name, m);
    }
    return m;
  }

  private applyBrush(b: Brush): void {
    const mat = this.matFor(effectiveMaterial(b));
    const shape = b.shape ?? 'box';
    let it = this.items.get(b.id);
    if (it && (it.kind !== 'brush' || it.shape !== shape)) {
      this.removeItem(b.id, true);
      it = undefined;
    }
    if (!it) {
      const g = shapeGeo(shape);
      it = this.createItem(b.id, 'brush', g.geo, g.edges, mat, false, 'brush', shape);
    } else it.mesh.material = mat;
    it.classname = b.ent?.classname ?? 'brush';
    it.mesh.position.set(...b.pos);
    it.mesh.scale.set(...b.size);
    it.mesh.visible = this.isItemVisible(b.id);
    this.paintItem(b.id, it);
  }

  private applyEntity(e: Entity): void {
    const def = defOf(e.classname);
    let it = this.items.get(e.id);
    if (it && (it.kind !== 'entity' || it.classname !== e.classname)) {
      this.removeItem(e.id, true);
      it = undefined;
    }
    if (!it) {
      const geo = def.shape === 'sphere' ? sphereGeo : boxGeo;
      it = this.createItem(e.id, 'entity', geo, boxEdges, new THREE.MeshBasicMaterial({ color: def.color }), true, e.classname, 'point');
      if (def.arrow) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 3, 0, 0], 3));
        it.arrow = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: def.color, depthTest: false }));
        it.arrow.renderOrder = 5;
        it.mesh.add(it.arrow);
      }
    }
    if (it.arrow) {
      const a = (e.props.angles ?? '0 0 0').trim().split(/\s+/).map(Number);
      const p = ((Number.isFinite(a[0]) ? a[0] : 0) * Math.PI) / 180;
      const y = ((Number.isFinite(a[1]) ? a[1] : 0) * Math.PI) / 180;
      const d: V3 = [Math.cos(p) * Math.cos(y), -Math.sin(p), -Math.cos(p) * Math.sin(y)];
      const attr = it.arrow.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(1, d[0] * 3, d[1] * 3, d[2] * 3);
      attr.needsUpdate = true;
    }
    it.mesh.position.set(...e.pos);
    it.mesh.scale.set(16, 16, 16);
    it.mesh.visible = this.isItemVisible(e.id);
  }

  private removeItem(id: string, keepSelection = false): void {
    const it = this.items.get(id);
    if (!it) return;
    if (this.selected.has(id)) {
      if (!keepSelection) this.selected.delete(id);
      this.gizmoDirty = true;
    }
    this.scene.remove(it.mesh);
    (it.edges.material as THREE.Material).dispose();
    it.arrow?.geometry.dispose();
    (it.arrow?.material as THREE.Material | undefined)?.dispose();
    if (it.mesh.material instanceof THREE.MeshBasicMaterial) it.mesh.material.dispose();
    this.items.delete(id);
  }

  private flushGizmo(): void {
    if (!this.gizmoDirty) return;
    this.gizmoDirty = false;
    this.refreshGizmo();
    this.paintAll();
  }

  private edgeColor(id: string, it: Item): number {
    if (this.selected.has(id)) return this.isLocked(id) ? LOCK_COL : SEL;
    const peer = this.peerSel.get(id);
    if (peer !== undefined) return peer;
    if (it.kind === 'brush' && it.classname !== 'brush') return defOf(it.classname, true).color;
    return EDGE;
  }

  private paintItem(id: string, it: Item): void {
    const m = it.edges.material as THREE.LineBasicMaterial;
    const on = this.selected.has(id);
    const peer = this.peerSel.get(id);
    m.color.setHex(this.edgeColor(id, it));
    m.depthTest = !(on || peer !== undefined);
    it.fill.visible = on && !it.point;
  }

  private paintAll(): void {
    this.items.forEach((it, id) => this.paintItem(id, it));
  }

  // ---------- Gizmo & Face Push/Pull Handles ----------

  private visibleSelection(): string[] {
    return [...this.selected].filter((id) => this.items.has(id) && this.isItemVisible(id) && !this.isLocked(id));
  }

  private refreshGizmo(): void {
    this.tc.detach();
    this.faceGroup.visible = false;
    const ids = this.visibleSelection();
    if (!ids.length) {
      this.group = false;
      return;
    }

    const hasBrushes = ids.some((id) => this.brushes.has(id));
    // In Scale mode ('R'), use our 6 Face Push/Pull Handles so faces pull one-sided (even on multi-brush groups!)
    if (this.mode === 'scale' && hasBrushes) {
      this.group = false;
      this.updateFaceHandlesFromBounds();
      return;
    }

    this.group = ids.length > 1;
    if (!this.group) {
      const it = this.items.get(ids[0])!;
      this.tc.attach(it.mesh);
      this.tc.setMode('translate');
      return;
    }
    const bb = this.selectionBounds()!;
    this.pivot.position.set((bb.lo[0] + bb.hi[0]) / 2, (bb.lo[1] + bb.hi[1]) / 2, (bb.lo[2] + bb.hi[2]) / 2);
    this.tc.attach(this.pivot);
    this.tc.setMode('translate');
  }

  private updateFaceHandlesFromBounds(customBounds?: { lo: V3; hi: V3 }): void {
    const bb = customBounds ?? this.boundsOfIds(this.visibleSelection().filter((id) => this.brushes.has(id)));
    if (!bb) {
      this.faceGroup.visible = false;
      return;
    }
    this.faceGroup.visible = true;
    const mid: V3 = [(bb.lo[0] + bb.hi[0]) / 2, (bb.lo[1] + bb.hi[1]) / 2, (bb.lo[2] + bb.hi[2]) / 2];
    this.faceBox.position.set(...mid);
    this.faceBox.scale.set(bb.hi[0] - bb.lo[0], bb.hi[1] - bb.lo[1], bb.hi[2] - bb.lo[2]);

    FACE_DEFS.forEach((fd, idx) => {
      const h = this.faceHandles[idx];
      const p: V3 = [...mid];
      p[fd.axis] = fd.side === 'hi' ? bb.hi[fd.axis] : bb.lo[fd.axis];
      h.position.set(...p);
      const active = this.faceHover === idx || (this.faceDrag && FACE_DEFS.indexOf(FACE_DEFS.find((x) => x.axis === this.faceDrag!.axis && x.side === this.faceDrag!.side)!) === idx);
      (h.material as THREE.MeshBasicMaterial).color.setHex(active ? 0xffd166 : fd.color);
    });
    this.scaleFaceHandlesForCamera(this.cam);
  }

  private scaleFaceHandlesForCamera(cam: THREE.Camera): void {
    if (!this.faceGroup.visible) return;
    for (const h of this.faceHandles) {
      let s = 10;
      if (cam instanceof THREE.PerspectiveCamera) {
        s = Math.max(4, Math.min(48, h.position.distanceTo(cam.position) * 0.028));
      } else if (cam instanceof THREE.OrthographicCamera) {
        s = Math.max(4, Math.min(64, (cam.top - cam.bottom) * 0.022));
      }
      h.scale.setScalar(s);
    }
  }

  private tryBeginFaceDrag(e: PointerEvent, pane: PaneRect): boolean {
    if (!this.faceGroup.visible) return false;
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.scaleFaceHandlesForCamera(cam);
    this.ray.setFromCamera(this.ndcOf(e, pane), cam);
    const hit = this.ray.intersectObjects(this.faceHandles, false)[0];
    if (!hit) return false;
    const idx = hit.object.userData.faceIdx as number;
    const fd = FACE_DEFS[idx];
    const brushIds = this.visibleSelection().filter((id) => this.brushes.has(id));
    const bb = this.boundsOfIds(brushIds);
    if (!bb) return false;

    // Plane containing the drag axis and facing the camera as squarely as possible
    const axisVec = new THREE.Vector3(...fd.dir).normalize();
    const camDir = new THREE.Vector3();
    cam.getWorldDirection(camDir);
    const side = new THREE.Vector3().crossVectors(axisVec, camDir);
    let planeNormal = new THREE.Vector3().crossVectors(side, axisVec).normalize();
    if (planeNormal.lengthSq() < 0.01) {
      planeNormal = fd.axis === 1 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    }
    const anchor = hit.object.position.clone();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal, anchor);

    const brushes = new Map<string, { lo: V3; hi: V3 }>();
    for (const id of brushIds) {
      const b = this.brushes.get(id)!;
      brushes.set(id, toRange(b));
    }
    this.faceDrag = {
      axis: fd.axis,
      side: fd.side,
      origLo: [...bb.lo] as V3,
      origHi: [...bb.hi] as V3,
      curLo: [...bb.lo] as V3,
      curHi: [...bb.hi] as V3,
      plane,
      brushes
    };
    this.faceHudExtra = '';
    return true;
  }

  private moveFaceDrag(e: PointerEvent, pane: PaneRect): void {
    const fd = this.faceDrag;
    if (!fd) return;
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.ray.setFromCamera(this.ndcOf(e, pane), cam);
    const pt = new THREE.Vector3();
    if (!this.ray.ray.intersectPlane(fd.plane, pt)) return;

    const g = this.snap;
    const raw = snapTo(pt.getComponent(fd.axis), g);
    const ax = fd.axis;
    let newLo = fd.origLo[ax];
    let newHi = fd.origHi[ax];
    if (fd.side === 'hi') newHi = Math.max(fd.origLo[ax] + g, raw);
    else newLo = Math.min(fd.origHi[ax] - g, raw);

    fd.curLo[ax] = newLo;
    fd.curHi[ax] = newHi;
    const origSpan = Math.max(1, fd.origHi[ax] - fd.origLo[ax]);
    const newSpan = newHi - newLo;
    const delta = newSpan - origSpan;
    this.faceHudExtra = delta ? `  (${delta > 0 ? '+' : ''}${Math.round(delta)})` : '';

    for (const [id, r0] of fd.brushes) {
      const it = this.items.get(id);
      if (!it) continue;
      let bLo = r0.lo[ax];
      let bHi = r0.hi[ax];
      if (fd.brushes.size === 1) {
        bLo = newLo;
        bHi = newHi;
      } else {
        const t0 = (r0.lo[ax] - fd.origLo[ax]) / origSpan;
        const t1 = (r0.hi[ax] - fd.origLo[ax]) / origSpan;
        bLo = Math.round(newLo + t0 * newSpan);
        bHi = Math.max(bLo + 1, Math.round(newLo + t1 * newSpan));
      }
      const lo: V3 = [...r0.lo];
      const hi: V3 = [...r0.hi];
      lo[ax] = bLo;
      hi[ax] = bHi;
      const p = fromRange(lo, hi);
      it.mesh.position.set(...p.pos);
      it.mesh.scale.set(...p.size);
    }
    this.updateFaceHandlesFromBounds({ lo: fd.curLo, hi: fd.curHi });
  }

  private endFaceDrag(): void {
    const fd = this.faceDrag;
    this.faceDrag = null;
    this.faceHudExtra = '';
    if (!fd) return;
    const updates: [string, Part][] = [];
    for (const [id] of fd.brushes) {
      const m = this.items.get(id)?.mesh;
      const b = this.brushes.get(id);
      if (!m || !b) continue;
      const pos: V3 = [q(m.position.x), q(m.position.y), q(m.position.z)];
      const size: V3 = [Math.max(1, Math.round(m.scale.x)), Math.max(1, Math.round(m.scale.y)), Math.max(1, Math.round(m.scale.z))];
      if (!same(pos, b.pos) || !same(size, b.size)) updates.push([id, { pos, size }]);
    }
    if (updates.length) {
      this.doc.transact(() => {
        for (const [id, p] of updates) {
          const b = this.brushes.get(id);
          if (b) this.brushes.set(id, { ...b, pos: p.pos, size: p.size });
        }
      });
    }
    this.refreshGizmo();
  }

  private beginGizmoDrag(): void {
    if (!this.group) return;
    this.pivotStart.copy(this.pivot.position);
    this.groupStart.clear();
    for (const id of this.visibleSelection()) {
      const m = this.items.get(id)!.mesh;
      this.groupStart.set(id, [m.position.x, m.position.y, m.position.z]);
    }
  }

  private onGizmoChange(): void {
    if (this.group) {
      const g = this.snap;
      const d = AX.map((a, i) => snapTo(this.pivot.position[a] - this.pivotStart.getComponent(i), g));
      for (const [id, p0] of this.groupStart) this.items.get(id)?.mesh.position.set(p0[0] + d[0], p0[1] + d[1], p0[2] + d[2]);
      this.pivot.position.set(this.pivotStart.x + d[0], this.pivotStart.y + d[1], this.pivotStart.z + d[2]);
      return;
    }
    const id = this.selectedId;
    const it = id ? this.items.get(id) : undefined;
    if (it) this.snapMesh(it);
  }

  private snapMesh(it: Item): void {
    const m = it.mesh;
    const g = this.snap;
    for (const a of AX) {
      if (it.point) {
        m.position[a] = Math.round(m.position[a] / g) * g;
        m.scale[a] = 16;
        continue;
      }
      const half = m.scale[a] / 2;
      const lo = Math.round((m.position[a] - half) / g) * g;
      m.position[a] = lo + half;
    }
  }

  private commit(): void {
    if (this.group) {
      const upd: [string, V3][] = [];
      for (const [id, p0] of this.groupStart) {
        const m = this.items.get(id)?.mesh;
        if (!m) continue;
        const pos: V3 = [q(m.position.x), q(m.position.y), q(m.position.z)];
        if (!same(pos, p0)) upd.push([id, pos]);
      }
      this.groupStart.clear();
      if (!upd.length) return;
      this.doc.transact(() => {
        for (const [id, pos] of upd) {
          const b = this.brushes.get(id);
          const e = this.entities.get(id);
          if (b) this.brushes.set(id, { ...b, pos });
          else if (e) this.entities.set(id, { ...e, pos });
        }
      });
      this.refreshGizmo();
      return;
    }
    const id = this.selectedId;
    const it = id ? this.items.get(id) : undefined;
    if (!it || !id) return;
    const pos: V3 = [q(it.mesh.position.x), q(it.mesh.position.y), q(it.mesh.position.z)];
    const size: V3 = [Math.round(it.mesh.scale.x), Math.round(it.mesh.scale.y), Math.round(it.mesh.scale.z)];
    const cur = this.brushes.get(id) ?? this.entities.get(id);
    if (!cur || (same(cur.pos, pos) && same(cur.size, size))) return;
    if (it.kind === 'brush') this.updateBrush(id, { pos, size });
    else this.updateEntity(id, { pos, size });
  }

  // ---------- bounds ----------

  private boundsOfIds(ids: string[]): { lo: V3; hi: V3 } | null {
    const lo: V3 = [Infinity, Infinity, Infinity];
    const hi: V3 = [-Infinity, -Infinity, -Infinity];
    let any = false;
    for (const id of ids) {
      const m = this.items.get(id)?.mesh;
      if (!m) continue;
      any = true;
      for (let i = 0; i < 3; i++) {
        const half = m.scale[AX[i]] / 2;
        lo[i] = Math.min(lo[i], m.position[AX[i]] - half);
        hi[i] = Math.max(hi[i], m.position[AX[i]] + half);
      }
    }
    return any ? { lo, hi } : null;
  }

  private selectionBounds(): { lo: V3; hi: V3 } | null {
    return this.boundsOfIds([...this.selected].filter((id) => this.items.has(id) && this.isItemVisible(id)));
  }

  private allBounds(): { lo: V3; hi: V3 } | null {
    return this.boundsOfIds([...this.items.keys()].filter((id) => this.isItemVisible(id)));
  }

  // ---------- Panes (Single View & 4-Quad Hammer View) ----------

  private paneAt(clientX: number, clientY: number): PaneRect {
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(2, r.width);
    const h = Math.max(2, r.height);
    if (this.view !== 'quad') {
      return { kind: this.view, left: r.left, top: r.top, width: w, height: h };
    }
    const hw = Math.floor(w / 2);
    const hh = Math.floor(h / 2);
    const right = clientX - r.left >= hw;
    const bottom = clientY - r.top >= hh;
    const kind: PaneKind = !right && !bottom ? 'persp' : right && !bottom ? 'top' : !right && bottom ? 'front' : 'side';
    return {
      kind,
      left: r.left + (right ? hw : 0),
      top: r.top + (bottom ? hh : 0),
      width: right ? w - hw : hw,
      height: bottom ? h - hh : hh
    };
  }

  private cameraForPane(kind: PaneKind, aspect: number): THREE.Camera {
    if (kind === 'persp') {
      if (Math.abs(this.persp.aspect - aspect) > 1e-4) {
        this.persp.aspect = aspect;
        this.persp.updateProjectionMatrix();
      }
      return this.persp;
    }
    this.configureOrtho(kind, aspect);
    return this.ortho;
  }

  private configureOrtho(kind: Exclude<PaneKind, 'persp'>, aspect: number): void {
    const o = this.ortho;
    const s = this.orthoSizes[kind];
    o.left = -s * aspect;
    o.right = s * aspect;
    o.top = s;
    o.bottom = -s;
    const c = this.orthoCenters[kind];
    const D = 20000;
    if (kind === 'top') {
      o.up.set(0, 0, -1);
      o.position.set(c.x, D, c.z);
      o.lookAt(c.x, 0, c.z);
    } else if (kind === 'front') {
      o.up.set(0, 1, 0);
      o.position.set(c.x, c.y, D);
      o.lookAt(c.x, c.y, 0);
    } else {
      o.up.set(0, 1, 0);
      o.position.set(D, c.y, c.z);
      o.lookAt(0, c.y, c.z);
    }
    o.updateProjectionMatrix();
    o.updateMatrixWorld();
  }

  private setGridForPane(kind: PaneKind): void {
    if (!this.grids.xz || !this.grids.xy || !this.grids.zy) return;
    this.grids.xz.visible = kind === 'persp' || kind === 'top';
    this.grids.xy.visible = kind === 'front';
    this.grids.zy.visible = kind === 'side';
  }

  // ---------- spawning / planes ----------

  private spawnPos(size: V3, point: boolean): V3 {
    const g = this.snap;
    let c: V3;
    const pane = this.view === 'quad' ? this.activePane : this.view;
    if (pane === 'persp') {
      const d = new THREE.Vector3();
      this.persp.getWorldDirection(d);
      const p = this.persp.position.clone().addScaledVector(d, 256);
      c = [p.x, p.y, p.z];
    } else {
      const oc = this.orthoCenters[pane];
      c = [oc.x, oc.y, oc.z];
      c[BASIS[pane].depth] = pane === 'top' ? this.drawLevel : 0;
    }
    return c.map((v, i) => (point ? Math.round(v / g) * g : Math.round((v - size[i] / 2) / g) * g + size[i] / 2)) as V3;
  }

  private planeAxis(kind: PaneKind): number {
    return kind === 'persp' ? 1 : BASIS[kind].depth;
  }

  private ndcOf(e: { clientX: number; clientY: number }, pane?: PaneRect): THREE.Vector2 {
    const p = pane ?? this.paneAt(e.clientX, e.clientY);
    return new THREE.Vector2(((e.clientX - p.left) / p.width) * 2 - 1, -((e.clientY - p.top) / p.height) * 2 + 1);
  }

  private pickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const [id, it] of this.items) if (this.isItemVisible(id)) out.push(it.mesh);
    return out;
  }

  /** Point under the cursor: first surface hit, else the active plane. */
  private worldPoint(e: { clientX: number; clientY: number }, pane?: PaneRect, snap = false): V3 | null {
    const p = pane ?? this.paneAt(e.clientX, e.clientY);
    const cam = this.cameraForPane(p.kind, p.width / Math.max(1, p.height));
    this.ray.setFromCamera(this.ndcOf(e, p), cam);
    if (p.kind === 'persp') {
      const hit = this.ray.intersectObjects(this.pickables(), false)[0];
      if (hit) {
        const res: V3 = [hit.point.x, hit.point.y, hit.point.z];
        return snap ? (res.map((v) => snapTo(v, this.snap)) as V3) : res;
      }
    }
    const axis = this.planeAxis(p.kind);
    const pt = this.planePoint(axis, axis === 1 ? this.drawLevel : 0);
    if (!pt) return null;
    const res: V3 = [pt.x, pt.y, pt.z];
    return snap ? (res.map((v) => snapTo(v, this.snap)) as V3) : res;
  }

  // ---------- draw tool ----------

  private beginDraw(e: PointerEvent, pane: PaneRect): void {
    const axis = this.planeAxis(pane.kind);
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.ray.setFromCamera(this.ndcOf(e, pane), cam);
    let level = axis === 1 ? this.drawLevel : 0;
    if (pane.kind === 'persp') {
      const hit = this.ray.intersectObjects(this.pickables(), false)[0];
      if (hit && hit.face && hit.face.normal.y > 0.7 && hit.object.userData.id) level = snapTo(hit.point.y, this.snap);
    }
    const p = this.planePoint(axis, level);
    if (!p) return;
    this.drawLevel = axis === 1 ? level : this.drawLevel;
    const box = new THREE.LineSegments(boxEdges, new THREE.LineBasicMaterial({ color: SEL, depthTest: false }));
    box.renderOrder = 15;
    this.scene.add(box);
    this.drawing = { axis, level, a: p, b: p.clone(), box, pane };
    this.updateDrawPreview();
  }

  private planePoint(axis: number, level: number): THREE.Vector3 | null {
    const n = new THREE.Vector3();
    n.setComponent(axis, 1);
    const p = new THREE.Vector3();
    return this.ray.ray.intersectPlane(new THREE.Plane(n, -level), p) ? p : null;
  }

  private drawBox(): { lo: V3; hi: V3 } | null {
    const d = this.drawing;
    if (!d) return null;
    const g = this.snap;
    const lo: V3 = [0, 0, 0];
    const hi: V3 = [0, 0, 0];
    const plane = [0, 1, 2].filter((i) => i !== d.axis);
    const click = plane.every((i) => Math.abs(d.b.getComponent(i) - d.a.getComponent(i)) < g * 0.5);
    for (const i of plane) {
      if (click) {
        lo[i] = snapTo(d.a.getComponent(i) - 32, g);
        hi[i] = lo[i] + Math.max(64, g);
        continue;
      }
      const a = snapTo(d.a.getComponent(i), g);
      const b = snapTo(d.b.getComponent(i), g);
      lo[i] = Math.min(a, b);
      hi[i] = Math.max(a, b);
      if (hi[i] === lo[i]) hi[i] = lo[i] + g;
    }
    lo[d.axis] = d.level;
    hi[d.axis] = d.level + Math.max(64, g);
    return { lo, hi };
  }

  private updateDrawPreview(): void {
    const b = this.drawBox();
    const d = this.drawing;
    if (!b || !d) return;
    d.box.position.set((b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2, (b.lo[2] + b.hi[2]) / 2);
    d.box.scale.set(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]);
  }

  private endDraw(): void {
    const b = this.drawBox();
    this.cancelDraw();
    if (!b) return;
    this.select(this.addBrushBox(b.lo, b.hi));
  }

  private cancelDraw(): void {
    if (!this.drawing) return;
    this.scene.remove(this.drawing.box);
    (this.drawing.box.material as THREE.Material).dispose();
    this.drawing = null;
  }

  // ---------- Eyedropper ----------

  pickMaterialAtCursor(applyToSelection = false): string | null {
    const pane = this.paneAt(this.lastPointer.x, this.lastPointer.y);
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.ray.setFromCamera(this.ndcOf({ clientX: this.lastPointer.x, clientY: this.lastPointer.y }, pane), cam);
    const hit = this.ray.intersectObjects(this.pickables(), false)[0];
    const id = hit ? (hit.object.userData.id as string) : null;
    const b = id ? this.brushes.get(id) : undefined;
    if (!b) return null;
    this.drawMaterial = b.material;
    if (applyToSelection && this.selectedBrushes.length) {
      this.updateSelectedBrushes({ material: b.material });
    }
    this.onPickMaterial(b.material);
    this.onEvent();
    return b.material;
  }

  // ---------- grid / camera / input ----------

  private buildGrids(): void {
    const size = 8192;
    const div = size / Math.max(this.snap, 8);
    const make = (): THREE.GridHelper => new THREE.GridHelper(size, div, 0x707070, 0x2c2c2c);
    for (const k of ['xz', 'xy', 'zy'] as const) {
      const old = this.grids[k];
      if (old) {
        this.scene.remove(old);
        old.geometry.dispose();
        (old.material as THREE.Material).dispose();
      }
      const g = make();
      if (k === 'xz') g.position.y = 0.05;
      if (k === 'xy') g.rotation.x = Math.PI / 2;
      if (k === 'zy') g.rotation.z = Math.PI / 2;
      this.scene.add(g);
      this.grids[k] = g;
    }
    if (this.view !== 'quad') this.setGridForPane(this.view);
  }

  private applyLook(): void {
    this.persp.rotation.set(this.pitch, this.yaw, 0);
  }

  private resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.aspect = w / h;
    if (this.view !== 'quad') {
      this.persp.aspect = this.aspect;
      this.persp.updateProjectionMatrix();
      if (this.view !== 'persp') this.configureOrtho(this.view, this.aspect);
    }
  }

  private syncTcCameraToPane(pane: PaneRect): void {
    if (this.view !== 'quad') return;
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.cam = cam;
    this.tc.camera = cam;
  }

  private bindInput(): void {
    const c = this.canvas;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      this.lastPointer = { x: e.clientX, y: e.clientY };
      const pane = this.paneAt(e.clientX, e.clientY);
      this.activePane = pane.kind;
      this.syncTcCameraToPane(pane);

      if (e.button === 2 || e.button === 1) {
        if (pane.kind === 'persp') {
          this.look = true;
          void c.requestPointerLock?.();
        } else this.panning = pane.kind;
      } else if (e.button === 0) {
        if (!e.altKey && this.tool === 'select' && this.mode === 'scale' && this.tryBeginFaceDrag(e, pane)) {
          return;
        }
        if (!e.altKey && this.tool === 'measure') {
          const pt = this.worldPoint(e, pane, true);
          if (pt) {
            this.measuring = { a: pt, b: [...pt] as V3 };
            this.updateRulerVisual();
          }
          this.down = { x: e.clientX, y: e.clientY, gizmo: false, alt: false, pane };
          return;
        }
        const gizmo = this.tc.axis !== null && this.view !== 'quad';
        this.down = { x: e.clientX, y: e.clientY, gizmo, alt: e.altKey, pane };
        if (!gizmo && this.tool === 'draw' && !e.altKey) this.beginDraw(e, pane);
      }
    });
    window.addEventListener('pointerup', (e) => {
      if ((e.button === 2 || e.button === 1) && (this.look || this.panning)) {
        if (this.look) document.exitPointerLock?.();
        this.look = false;
        this.panning = null;
      } else if (e.button === 0) {
        if (this.faceDrag) {
          this.endFaceDrag();
          return;
        }
        if (this.down) {
          const d = this.down;
          this.down = null;
          if (this.tool === 'measure') return;
          if (this.drawing) {
            this.endDraw();
            return;
          }
          if (this.marquee) {
            const m = this.marquee;
            this.marquee = null;
            this.marqueeEl.hidden = true;
            this.selectRect(m.x, m.y, e.clientX, e.clientY, m.add, m.pane);
            return;
          }
          const click = Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4;
          if (!d.gizmo && e.target === c && click) this.click(e, d.alt, d.pane);
        }
      }
    });
    window.addEventListener('pointermove', (e) => {
      this.lastPointer = { x: e.clientX, y: e.clientY };
      if (this.faceDrag) {
        const pane = this.down?.pane ?? this.paneAt(e.clientX, e.clientY);
        this.moveFaceDrag(e, pane);
        return;
      }
      if (this.look) {
        this.yaw -= e.movementX * 0.0022;
        this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch - e.movementY * 0.0022));
        this.applyLook();
      } else if (this.panning) {
        const pane = this.paneAt(e.clientX, e.clientY);
        const h = Math.max(1, this.view === 'quad' ? pane.height : this.canvas.clientHeight);
        const upp = (2 * this.orthoSizes[this.panning]) / h;
        const b = BASIS[this.panning];
        const oc = this.orthoCenters[this.panning];
        for (let i = 0; i < 3; i++) oc.setComponent(i, oc.getComponent(i) - b.right[i] * e.movementX * upp + b.up[i] * e.movementY * upp);
        if (this.view !== 'quad') this.configureOrtho(this.panning, this.aspect);
      } else if (this.down && this.tool === 'measure' && this.measuring) {
        const pt = this.worldPoint(e, this.down.pane, true);
        if (pt) {
          this.measuring.b = pt;
          this.updateRulerVisual();
        }
      } else if (this.drawing) {
        const pane = this.drawing.pane;
        const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
        this.ray.setFromCamera(this.ndcOf(e, pane), cam);
        const p = this.planePoint(this.drawing.axis, this.drawing.level);
        if (p) {
          this.drawing.b = p;
          this.updateDrawPreview();
        }
      } else if (this.down && !this.down.gizmo && this.tool === 'select' && !this.down.alt) {
        const d = this.down;
        if (!this.marquee && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) {
          this.marquee = { x: d.x, y: d.y, add: e.shiftKey || e.ctrlKey, pane: d.pane };
          this.marqueeEl.hidden = false;
        }
        if (this.marquee) {
          const r = this.canvas.getBoundingClientRect();
          const x0 = Math.min(this.marquee.x, e.clientX) - r.left;
          const y0 = Math.min(this.marquee.y, e.clientY) - r.top;
          Object.assign(this.marqueeEl.style, {
            left: `${x0}px`,
            top: `${y0}px`,
            width: `${Math.abs(e.clientX - this.marquee.x)}px`,
            height: `${Math.abs(e.clientY - this.marquee.y)}px`
          });
        }
      } else if (this.faceGroup.visible && e.target === c) {
        const pane = this.paneAt(e.clientX, e.clientY);
        const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
        this.scaleFaceHandlesForCamera(cam);
        this.ray.setFromCamera(this.ndcOf(e, pane), cam);
        const hit = this.ray.intersectObjects(this.faceHandles, false)[0];
        const nextHover = hit ? (hit.object.userData.faceIdx as number) : -1;
        if (nextHover !== this.faceHover) {
          this.faceHover = nextHover;
          this.canvas.style.cursor = nextHover >= 0 ? 'grab' : '';
          this.updateFaceHandlesFromBounds();
        }
      }
    });
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const pane = this.paneAt(e.clientX, e.clientY);
        this.activePane = pane.kind;
        if (pane.kind === 'persp') {
          this.speed = Math.max(25, Math.min(6400, this.speed * (e.deltaY < 0 ? 1.25 : 0.8)));
        } else {
          const asp = pane.width / Math.max(1, pane.height);
          const ndc = this.ndcOf(e, pane);
          this.configureOrtho(pane.kind, asp);
          const at = (): THREE.Vector3 => new THREE.Vector3(ndc.x, ndc.y, 0).unproject(this.ortho);
          const before = at();
          this.orthoSizes[pane.kind] = Math.max(16, Math.min(16000, this.orthoSizes[pane.kind] * (e.deltaY < 0 ? 0.85 : 1.18)));
          this.configureOrtho(pane.kind, asp);
          this.orthoCenters[pane.kind].add(before.sub(at()));
          this.configureOrtho(pane.kind, asp);
        }
        this.onEvent();
      },
      { passive: false }
    );
    window.addEventListener('blur', () => this.keys.clear());
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('keydown', (e) => this.onKey(e));
  }

  private onKey(e: KeyboardEvent): void {
    if (typing(e.target) || typing(document.activeElement) || anyModalOpen()) return;
    this.keys.add(e.code);
    if (this.look) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const c = e.code;
    if (ctrl) {
      if (c === 'KeyD') this.consume(e, () => this.duplicateSelected());
      else if (c === 'KeyZ') this.consume(e, () => (e.shiftKey ? this.redo() : this.undo()));
      else if (c === 'KeyY') this.consume(e, () => this.redo());
      else if (c === 'KeyA') this.consume(e, () => this.selectAll());
      else if (c === 'KeyH') this.consume(e, () => this.hollowSelected(Math.max(this.snap, 16)));
      else if (c === 'KeyG') this.consume(e, () => (e.shiftKey ? this.ungroupSelected() : void this.groupSelected()));
      else if (c === 'KeyU') this.consume(e, () => this.ungroupSelected());
      else if (c === 'KeyI') this.consume(e, () => {
        this.ignoreGroups = !this.ignoreGroups;
        this.onEvent();
      });
      else if (c === 'KeyB') this.consume(e, () => this.snapSelectedToGrid());
      else if (c === 'KeyM') this.consume(e, () => this.flipSelected(e.shiftKey ? 'y' : 'x'));
      else if (c === 'KeyT') this.consume(e, () => this.setBrushEntity('func_detail'));
      else if (c === 'KeyW' && e.shiftKey) this.consume(e, () => this.setBrushEntity(null));
      else if (c === 'KeyX' && e.shiftKey) this.consume(e, () => void this.carveWithSelection());
      else if (c === 'KeyC') this.consume(e, () => void navigator.clipboard?.writeText(this.copySelected()).catch(() => {}));
      else if (c === 'KeyX')
        this.consume(e, () => {
          void navigator.clipboard?.writeText(this.copySelected()).catch(() => {});
          this.deleteSelected();
        });
      else if (c === 'KeyV')
        this.consume(e, () => {
          const fallback = (): void => void this.pasteText('');
          if (!navigator.clipboard?.readText) return fallback();
          navigator.clipboard.readText().then((t) => (this.pasteText(t) ? undefined : fallback()), fallback);
        });
      return;
    }
    if (c === 'Delete' || c === 'Backspace') this.deleteSelected();
    else if (c === 'KeyW') this.setMode('translate');
    else if (c === 'KeyR') this.setMode('scale');
    else if (c === 'KeyV') this.setTool('select');
    else if (c === 'KeyB') this.setTool('draw');
    else if (c === 'KeyM') this.setTool(this.tool === 'measure' ? 'select' : 'measure');
    else if (c === 'KeyI') {
      if (e.shiftKey) this.isolateSelected();
      else this.pickMaterialAtCursor(false);
    } else if (c === 'KeyL') this.setShowLinks(!this.showLinks);
    else if (c === 'KeyP') this.setShowPlayer(!this.showPlayer);
    else if (c === 'KeyC' && e.altKey) this.consume(e, () => this.setHideRoofs(!this.hideRoofs));
    else if (c === 'KeyT') this.rotateSelected(e.shiftKey ? -1 : 1);
    else if (c === 'KeyF') this.frameSelected();
    else if (c === 'KeyH') {
      if (e.shiftKey) this.showAll();
      else this.setHidden([...this.selected], true);
    } else if (c === 'KeyZ') this.setWire(!this.wire);
    else if (c === 'Home') this.resetCamera();
    else if (c === 'Escape') {
      if (this.drawing) this.cancelDraw();
      else if (this.tool === 'measure') this.setTool('select');
      else this.select(null);
    } else if (c === 'BracketLeft' || c === 'BracketRight') {
      const sizes = [1, 2, 4, 8, 16, 32, 64, 128, 256];
      const i = sizes.indexOf(this.snap) + (c === 'BracketRight' ? 1 : -1);
      if (i >= 0 && i < sizes.length) this.setSnap(sizes[i]);
    } else if (c === 'Digit1') this.setView('persp');
    else if (c === 'Digit2') this.setView('top');
    else if (c === 'Digit3') this.setView('front');
    else if (c === 'Digit4') this.setView('side');
    else if (c === 'Digit5' || c === 'F2') this.consume(e, () => this.setView(this.view === 'quad' ? 'persp' : 'quad'));
    else if (c.startsWith('Arrow') || c === 'PageUp' || c === 'PageDown') {
      e.preventDefault();
      const dx = c === 'ArrowRight' ? 1 : c === 'ArrowLeft' ? -1 : 0;
      const dy = c === 'ArrowUp' ? 1 : c === 'ArrowDown' ? -1 : 0;
      if (c === 'PageUp' || c === 'PageDown') this.nudge([0, c === 'PageUp' ? 1 : -1, 0]);
      else {
        const pane = this.view === 'quad' ? this.activePane : this.view;
        const b = BASIS[pane === 'persp' ? 'top' : pane];
        this.nudge([0, 1, 2].map((i) => b.right[i] * dx + b.up[i] * dy) as V3);
      }
    }
  }

  private consume(e: KeyboardEvent, f: () => void): void {
    e.preventDefault();
    f();
  }

  private click(e: PointerEvent, alt: boolean, pane: PaneRect): void {
    if (alt) {
      const p = this.worldPoint(e, pane);
      if (p) this.onPing(p);
      return;
    }
    if (this.tool === 'draw' || this.tool === 'measure') return;
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.ray.setFromCamera(this.ndcOf(e, pane), cam);
    const hit = this.ray.intersectObjects(this.pickables(), false)[0];
    const id = hit ? (hit.object.userData.id as string) : null;
    if (e.shiftKey || e.ctrlKey) {
      if (id) this.select(id, 'toggle');
    } else this.select(id);
  }

  /** Selects everything whose projected bounding box overlaps the screen rectangle inside `pane`. */
  private selectRect(x0: number, y0: number, x1: number, y1: number, add: boolean, pane: PaneRect): void {
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    const [ax, bx] = [Math.min(x0, x1) - pane.left, Math.max(x0, x1) - pane.left];
    const [ay, by] = [Math.min(y0, y1) - pane.top, Math.max(y0, y1) - pane.top];
    const hits: string[] = [];
    const v = new THREE.Vector3();
    for (const [id, it] of this.items) {
      if (!this.isItemVisible(id)) continue;
      const m = it.mesh;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let front = false;
      for (let k = 0; k < 8; k++) {
        v.set(
          m.position.x + ((k & 1 ? 1 : -1) * m.scale.x) / 2,
          m.position.y + ((k & 2 ? 1 : -1) * m.scale.y) / 2,
          m.position.z + ((k & 4 ? 1 : -1) * m.scale.z) / 2
        );
        v.project(cam);
        if (v.z < 1) front = true;
        const sx = ((v.x + 1) / 2) * pane.width;
        const sy = ((1 - v.y) / 2) * pane.height;
        minX = Math.min(minX, sx);
        maxX = Math.max(maxX, sx);
        minY = Math.min(minY, sy);
        maxY = Math.max(maxY, sy);
      }
      if (front && maxX >= ax && minX <= bx && maxY >= ay && minY <= by) hits.push(id);
    }
    this.select(hits, add ? 'add' : 'set');
  }

  private fly(dt: number): void {
    const k = this.keys;
    const f = new THREE.Vector3();
    this.persp.getWorldDirection(f);
    const r = new THREE.Vector3().crossVectors(f, this.persp.up).normalize();
    const v = new THREE.Vector3();
    if (k.has('KeyW')) v.add(f);
    if (k.has('KeyS')) v.sub(f);
    if (k.has('KeyD')) v.add(r);
    if (k.has('KeyA')) v.sub(r);
    if (k.has('KeyE')) v.y += 1;
    if (k.has('KeyQ')) v.y -= 1;
    if (v.lengthSq() > 0) {
      const boost = k.has('ShiftLeft') || k.has('ShiftRight') ? 3 : 1;
      this.persp.position.addScaledVector(v.normalize(), this.speed * boost * dt);
    }
  }

  private updateHud(): void {
    let text = '';
    let at: V3 | null = null;
    if (this.measuring) {
      const [a, b] = [this.measuring.a, this.measuring.b];
      const dx = Math.round(Math.abs(b[0] - a[0]));
      const dy = Math.round(Math.abs(b[2] - a[2]));
      const dz = Math.round(Math.abs(b[1] - a[1]));
      const dist = Math.round(Math.hypot(dx, dy, dz));
      text = `${dist} u  (${dx} x ${dy} x ${dz})  |  Walk ${(dist / 190).toFixed(1)}s · Sprint ${(dist / 320).toFixed(1)}s`;
      at = [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + 12, (a[2] + b[2]) / 2];
    } else {
      const d = this.drawing ? this.drawBox() : this.faceDrag ? { lo: this.faceDrag.curLo, hi: this.faceDrag.curHi } : null;
      const bb = d ?? this.selectionBounds();
      const single = this.selected.size === 1 && this.items.get(this.selectedId!)?.point;
      if (bb && !single) {
        text = dimText([bb.hi[0] - bb.lo[0], bb.hi[1] - bb.lo[1], bb.hi[2] - bb.lo[2]]) + this.faceHudExtra;
        at = [(bb.lo[0] + bb.hi[0]) / 2, bb.hi[1], (bb.lo[2] + bb.hi[2]) / 2];
      }
    }
    if (!at) {
      if (this.hudText) {
        this.hud.hidden = true;
        this.hudText = '';
      }
      return;
    }
    const r = this.canvas.getBoundingClientRect();
    const pane =
      this.view === 'quad'
        ? this.paneAt(this.lastPointer.x || r.left + 10, this.lastPointer.y || r.top + 10)
        : { kind: this.view, left: r.left, top: r.top, width: this.canvas.clientWidth, height: this.canvas.clientHeight };
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    const v = new THREE.Vector3(...at).project(cam);
    if (v.z > 1) {
      this.hud.hidden = true;
      return;
    }
    if (text !== this.hudText) {
      this.hud.textContent = text;
      this.hudText = text;
    }
    this.hud.hidden = false;
    const sx = (pane.left - r.left) + Math.round(((v.x + 1) / 2) * pane.width);
    const sy = (pane.top - r.top) + Math.round(((1 - v.y) / 2) * pane.height) - 22;
    this.hud.style.transform = `translate(${sx}px, ${sy}px) translateX(-50%)`;
  }

  private renderQuad(w: number, h: number): void {
    const hw = Math.floor(w / 2);
    const hh = Math.floor(h / 2);
    // WebGL viewport origin (0,0) is bottom-left!
    const panes: { kind: PaneKind; x: number; y: number; pw: number; ph: number }[] = [
      { kind: 'persp', x: 0, y: h - hh, pw: hw, ph: hh },
      { kind: 'top', x: hw, y: h - hh, pw: w - hw, ph: hh },
      { kind: 'front', x: 0, y: 0, pw: hw, ph: h - hh },
      { kind: 'side', x: hw, y: 0, pw: w - hw, ph: h - hh }
    ];
    this.renderer.setScissorTest(true);
    const tcHelper = this.tc.getHelper();
    const prevTcVis = tcHelper.visible;
    tcHelper.visible = false; // in Quad view, use Face Handles (R) or nudge/drag; keep quad panes uncluttered
    for (const p of panes) {
      if (p.pw < 2 || p.ph < 2) continue;
      this.setGridForPane(p.kind);
      const cam = this.cameraForPane(p.kind, p.pw / p.ph);
      this.scaleFaceHandlesForCamera(cam);
      this.renderer.setViewport(p.x, p.y, p.pw, p.ph);
      this.renderer.setScissor(p.x, p.y, p.pw, p.ph);
      this.renderer.render(this.scene, cam);
    }
    tcHelper.visible = prevTcVis;
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, w, h);
  }

  private loop = (t: number): void => {
    const dt = Math.min((t - this.last) / 1000, 0.1);
    this.last = t;
    if (this.look) this.fly(dt);
    if (this.linksDirty) this.rebuildLogicLinks();
    const now = performance.now();
    this.pings = this.pings.filter((p) => {
      const k = (now - p.born) / 2500;
      if (k >= 1) {
        this.scene.remove(p.group);
        p.group.traverse((o) => {
          const m = o as THREE.Mesh;
          m.geometry?.dispose();
          (m.material as THREE.Material | undefined)?.dispose();
        });
        return false;
      }
      p.group.scale.setScalar(1 + k * 2.5);
      p.group.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | undefined;
        if (m) m.opacity = 1 - k;
      });
      return true;
    });
    this.updateHud();
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (this.view === 'quad' && w > 4 && h > 4) {
      this.renderQuad(w, h);
    } else {
      this.scaleFaceHandlesForCamera(this.cam);
      this.renderer.render(this.scene, this.cam);
    }
    requestAnimationFrame(this.loop);
  };
}
