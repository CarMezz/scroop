import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import * as Y from 'yjs';
import { solidFor, rotateShape } from '../shared/geometry';
import { boundsOf, hollowParts, Part, rotateBox90, snapTo, stairsParts } from '../shared/ops';
import {
  Brush, BrushEnt, DEFAULT_SKY, defOf, effectiveMaterial, Entity, LADDER_MAT, MATERIALS, Peer, SceneData,
  Shape, swapYZ, TRIGGER_MAT, V3
} from '../shared/types';
import { normalizeScene } from '../shared/scene';

export type Mode = 'translate' | 'scale';
export type Tool = 'select' | 'draw';
export type ViewKind = 'persp' | 'top' | 'front' | 'side';

export interface ViewportDom {
  canvas: HTMLCanvasElement;
  hud: HTMLElement;
  marquee: HTMLElement;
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

const AX = ['x', 'y', 'z'] as const;
const EDGE = 0x0e0e0e;
const SEL = 0xffa726;

const TEX: Record<string, [string, number]> = {
  'DEV/DEV_MEASUREGENERIC01': ['#8c8c8c', 1],
  'DEV/DEV_MEASUREGENERIC01B': ['#4d7396', 1],
  'DEV/DEV_MEASUREWALL01A': ['#c0773a', 1],
  'DEV/GRAYGRID': ['#6a6a6a', 1],
  'DEV/REFLECTIVITY_30': ['#4a4a4a', 1],
  'DEV/REFLECTIVITY_50': ['#7a7a7a', 1],
  'DEV/REFLECTIVITY_70': ['#a8a8a8', 1],
  'TOOLS/TOOLSNODRAW': ['#2b2b2b', 0.6],
  'TOOLS/TOOLSPLAYERCLIP': ['#9b59b6', 0.45],
  'TOOLS/TOOLSSKYBOX': ['#3fb6e8', 1],
  [TRIGGER_MAT]: ['#d8892b', 0.45],
  [LADDER_MAT]: ['#bf9b6f', 0.45]
};

/** Per-view basis in Three space: screen-right and screen-up, plus the axis perpendicular to the screen. */
const BASIS: Record<Exclude<ViewKind, 'persp'>, { right: V3; up: V3; depth: 0 | 1 | 2; planeAxes: [number, number] }> = {
  top: { right: [1, 0, 0], up: [0, 0, -1], depth: 1, planeAxes: [0, 2] },
  front: { right: [1, 0, 0], up: [0, 1, 0], depth: 2, planeAxes: [0, 1] },
  side: { right: [0, 0, -1], up: [0, 1, 0], depth: 0, planeAxes: [2, 1] }
};

const boxGeo = new THREE.BoxGeometry(1, 1, 1);
const sphereGeo = new THREE.SphereGeometry(0.5, 16, 12);
const boxEdges = new THREE.EdgesGeometry(boxGeo);
const coneGeo = new THREE.ConeGeometry(10, 32, 4).rotateX(-Math.PI / 2);
const fillMat = new THREE.MeshBasicMaterial({
  color: SEL, transparent: true, opacity: 0.16, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
});
const uid = (): string => crypto.randomUUID().slice(0, 8);
const typing = (t: EventTarget | null): boolean => t instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName);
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
  g.fillStyle = 'rgba(20,20,20,0.8)';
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

function makeMaterial(base: string, alpha: number): THREE.ShaderMaterial {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = base;
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#ffffff';
  g.globalAlpha = 0.3;
  g.lineWidth = 1;
  for (let i = 32; i < 256; i += 32) {
    g.beginPath();
    g.moveTo(i + 0.5, 0);
    g.lineTo(i + 0.5, 256);
    g.moveTo(0, i + 0.5);
    g.lineTo(256, i + 0.5);
    g.stroke();
  }
  g.globalAlpha = 0.8;
  g.lineWidth = 4;
  g.strokeRect(2, 2, 252, 252);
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
  /** Fired when the user Alt+clicks the world: share a ping with other players. */
  onPing: (pos: V3) => void = () => {};
  readonly brushes: Y.Map<Brush>;
  readonly entities: Y.Map<Entity>;
  readonly meta: Y.Map<string>;
  readonly undoManager: Y.UndoManager;
  snap = 16;
  mode: Mode = 'translate';
  tool: Tool = 'select';
  view: ViewKind = 'persp';
  wire = false;
  speed = 400;
  selected = new Set<string>();
  hidden = new Set<string>();
  /** What the Draw tool creates. */
  drawShape: Shape = 'box';
  drawMaterial: string = MATERIALS[0];
  drawLevel = 0;

  private canvas: HTMLCanvasElement;
  private hud: HTMLElement;
  private marqueeEl: HTMLElement;
  private doc: Y.Doc;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private persp: THREE.PerspectiveCamera;
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 40000);
  private cam: THREE.Camera;
  private orthoSize = 512;
  private orthoCenter = new THREE.Vector3(0, 0, 0);
  private aspect = 1;
  private tc: TransformControls;
  private pivot = new THREE.Object3D();
  private group = false;
  private groupStart = new Map<string, V3>();
  private pivotStart = new THREE.Vector3();
  private grids: Record<'xz' | 'xy' | 'zy', THREE.GridHelper | null> = { xz: null, xy: null, zy: null };
  private mats = new Map<string, THREE.ShaderMaterial>();
  private items = new Map<string, Item>();
  private ray = new THREE.Raycaster();
  private keys = new Set<string>();
  private look = false;
  private panning = false;
  private yaw = Math.PI / 4;
  private pitch = -0.45;
  private down: { x: number; y: number; gizmo: boolean; alt: boolean } | null = null;
  private marquee: { x: number; y: number; add: boolean } | null = null;
  private drawing: { axis: number; level: number; a: THREE.Vector3; b: THREE.Vector3; box: THREE.LineSegments } | null = null;
  private last = 0;
  private peerSel = new Map<string, number>();
  private peers = new Map<string, { group: THREE.Group; cone: THREE.Mesh; tag: THREE.Sprite; key: string }>();
  private pings: { group: THREE.Group; born: number }[] = [];
  private leakLine: THREE.Line | null = null;
  private hudText = '';
  private gizmoDirty = false;
  private clip = '';

  constructor(dom: ViewportDom, doc: Y.Doc) {
    this.canvas = dom.canvas;
    this.hud = dom.hud;
    this.marqueeEl = dom.marquee;
    this.doc = doc;
    this.brushes = doc.getMap<Brush>('brushes');
    this.entities = doc.getMap<Entity>('entities');
    this.meta = doc.getMap<string>('meta');
    this.undoManager = new Y.UndoManager([this.brushes, this.entities, this.meta], { captureTimeout: 300 });

    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.scene.background = new THREE.Color(0x1b1b1b);
    this.persp = new THREE.PerspectiveCamera(75, 1, 1, 20000);
    this.persp.rotation.order = 'YXZ';
    this.persp.position.set(480, 360, 480);
    this.cam = this.persp;
    this.applyLook();

    for (const name of Object.keys(TEX)) this.mats.set(name, makeMaterial(...TEX[name]));
    this.scene.add(new THREE.AxesHelper(64));
    this.scene.add(this.pivot);
    this.buildGrids();

    this.tc = new TransformControls(this.persp, this.canvas);
    this.tc.setSize(0.8);
    this.scene.add(this.tc.getHelper());
    this.tc.addEventListener('objectChange', () => this.onGizmoChange());
    this.tc.addEventListener('dragging-changed', (e) => {
      if (e.value) this.beginGizmoDrag();
      else this.commit();
    });

    this.brushes.observe((e) => {
      for (const k of e.keysChanged) {
        const b = this.brushes.get(k);
        if (b) this.applyBrush(b);
        else this.removeItem(k);
      }
      this.flushGizmo();
      this.onEvent();
    });
    this.entities.observe((e) => {
      for (const k of e.keysChanged) {
        const en = this.entities.get(k);
        if (en) this.applyEntity(en);
        else this.removeItem(k);
      }
      this.flushGizmo();
      this.onEvent();
    });
    this.meta.observe(() => this.onEvent());
    this.brushes.forEach((b) => this.applyBrush(b));
    this.entities.forEach((en) => this.applyEntity(en));

    this.bindInput();
    new ResizeObserver(() => this.resize()).observe(this.canvas);
    this.resize();
    requestAnimationFrame(this.loop);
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

  setSky(s: string): void {
    if (/^[\w-]{1,64}$/.test(s)) this.doc.transact(() => this.meta.set('skyname', s));
  }

  select(ids: string | string[] | null, how: 'set' | 'add' | 'toggle' = 'set'): void {
    const list = ids === null ? [] : Array.isArray(ids) ? ids : [ids];
    const valid = list.filter((id) => this.items.has(id) && !this.hidden.has(id));
    if (how === 'set') this.selected.clear();
    for (const id of valid) {
      if (how === 'toggle' && this.selected.has(id)) this.selected.delete(id);
      else this.selected.add(id);
    }
    this.paintAll();
    this.refreshGizmo();
    this.onEvent();
  }

  selectAll(): void {
    this.select([...this.items.keys()]);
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
    this.canvas.style.cursor = t === 'draw' ? 'crosshair' : '';
    this.onEvent();
  }

  setWire(on: boolean): void {
    this.wire = on;
    for (const m of this.mats.values()) m.visible = !on;
    this.onEvent();
  }

  setView(v: ViewKind): void {
    if (v === this.view) return;
    this.cancelDraw();
    if (v !== 'persp') {
      const b = this.selectionBounds();
      if (b) this.orthoCenter.set((b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2, (b.lo[2] + b.hi[2]) / 2);
      else if (this.view === 'persp') {
        const d = new THREE.Vector3();
        this.persp.getWorldDirection(d);
        this.orthoCenter.copy(this.persp.position).addScaledVector(d, 512);
      }
    }
    this.view = v;
    this.cam = v === 'persp' ? this.persp : this.ortho;
    this.tc.camera = this.cam;
    this.updateOrtho();
    this.grids.xz!.visible = v === 'persp' || v === 'top';
    this.grids.xy!.visible = v === 'front';
    this.grids.zy!.visible = v === 'side';
    this.onEvent();
  }

  undo(): void {
    this.undoManager.undo();
  }

  redo(): void {
    this.undoManager.redo();
  }

  // ---------- public API: creation ----------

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

  addEntity(classname: string): void {
    const def = defOf(classname);
    const size: V3 = [16, 16, 16];
    const id = uid();
    this.doc.transact(() =>
      this.entities.set(id, { id, classname, size, pos: this.spawnPos(size, true), props: { ...def.props }, outputs: '' })
    );
    this.select(id);
  }

  /** Turns the selected brushes into brush entities (null = back to plain world geometry). */
  setBrushEntity(classname: string | null): void {
    const list = this.selectedBrushes;
    if (!list.length) return;
    this.doc.transact(() => {
      for (const b of list) {
        const { ent: _old, ...rest } = b;
        const ent: BrushEnt | undefined = classname ? { classname, props: { ...defOf(classname, true).props }, outputs: '' } : undefined;
        this.brushes.set(b.id, ent ? { ...rest, ent } : rest);
      }
    });
  }

  /** Closed 512x512x256 room with floor/ceiling/4 walls, player start and a light. */
  sealedRoom(): void {
    const wall = 'DEV/DEV_MEASUREWALL01A';
    const parts: [V3, V3, string][] = [
      [[0, -8, 0], [544, 16, 544], MATERIALS[0]],
      [[0, 264, 0], [544, 16, 544], MATERIALS[1]],
      [[0, 128, -264], [544, 256, 16], wall],
      [[0, 128, 264], [544, 256, 16], wall],
      [[-264, 128, 0], [16, 256, 512], wall],
      [[264, 128, 0], [16, 256, 512], wall]
    ];
    const ents: string[] = ['info_player_start', 'light'];
    const at: V3[] = [[0, 8, 0], [0, 192, 0]];
    this.doc.transact(() => {
      for (const [pos, size, material] of parts) {
        const id = uid();
        this.brushes.set(id, { id, pos, size, material, shape: 'box' });
      }
      ents.forEach((classname, i) => {
        const id = uid();
        this.entities.set(id, { id, classname, pos: at[i], size: [16, 16, 16], props: { ...defOf(classname).props }, outputs: '' });
      });
    });
    this.select(null);
  }

  duplicateSelected(): void {
    if (!this.selected.size) return;
    const off = Math.max(this.snap, 16);
    const made: string[] = [];
    this.doc.transact(() => {
      for (const id of this.selected) {
        const nid = uid();
        const b = this.brushes.get(id);
        const e = this.entities.get(id);
        if (b) this.brushes.set(nid, { ...b, id: nid, pos: [b.pos[0] + off, b.pos[1], b.pos[2] + off], ...(b.ent ? { ent: { ...b.ent, props: { ...b.ent.props } } } : {}) });
        else if (e) this.entities.set(nid, { ...e, id: nid, pos: [e.pos[0] + off, e.pos[1], e.pos[2] + off], props: { ...e.props } });
        else continue;
        made.push(nid);
      }
    });
    this.select(made);
  }

  deleteSelected(): void {
    if (!this.selected.size) return;
    const ids = [...this.selected];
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
    this.doc.transact(() => {
      for (const b of sc.brushes) {
        const id = uid();
        this.brushes.set(id, { ...b, id, pos: [b.pos[0] + dx, b.pos[1], b.pos[2] + dz] });
        made.push(id);
      }
      for (const e of sc.entities) {
        const id = uid();
        this.entities.set(id, { ...e, id, pos: [e.pos[0] + dx, e.pos[1], e.pos[2] + dz] });
        made.push(id);
      }
    });
    this.select(made);
    return true;
  }

  /** Replaces every selected box with hollow walls of the given thickness. Returns how many were hollowed. */
  hollowSelected(thickness: number): number {
    let n = 0;
    const made: string[] = [];
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.shape !== 'box' || b.ent) continue;
        const parts = hollowParts(b.pos, b.size, thickness);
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
    if (n) this.select(made);
    return n;
  }

  /** Replaces every selected box with a staircase. dir: 0 = +X, 1 = +Y(Source), 2 = -X, 3 = -Y. Returns how many were converted. */
  stairsSelected(dir: number, stepHeight: number): number {
    let n = 0;
    const made: string[] = [];
    // Source +Y is Three -Z, so Source dir 1 (+Y) is Three dir 3 and vice versa.
    const three = dir === 1 ? 3 : dir === 3 ? 1 : dir;
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.shape !== 'box' || b.ent) continue;
        this.brushes.delete(b.id);
        for (const p of stairsParts(b.pos, b.size, three, stepHeight)) {
          const id = uid();
          this.brushes.set(id, { id, pos: p.pos, size: p.size, material: b.material, shape: 'box' });
          made.push(id);
        }
        n++;
      }
    });
    if (n) this.select(made);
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
        const r = rotateBox90(b.pos, b.size, pivot, steps);
        this.brushes.set(b.id, { ...b, pos: r.pos, size: r.size, shape: rotateShape(b.shape, steps) });
      }
      for (const e of this.selectedEntities) {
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

  getScene(): SceneData {
    return { version: 2, meta: { skyname: this.skyname }, brushes: [...this.brushes.values()], entities: [...this.entities.values()] };
  }

  /** Empties the scene without touching meta defaults (used when joining a host, whose scene replaces ours). */
  clearScene(): void {
    this.doc.transact(() => {
      this.brushes.clear();
      this.entities.clear();
      this.meta.clear();
    });
    this.undoManager.clear();
    this.hidden.clear();
    this.select(null);
  }

  loadScene(d: SceneData): void {
    this.doc.transact(() => {
      this.brushes.clear();
      this.entities.clear();
      for (const b of d.brushes) this.brushes.set(b.id, b);
      for (const e of d.entities) this.entities.set(e.id, e);
      this.meta.set('skyname', d.meta?.skyname ?? DEFAULT_SKY);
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
    this.setView('persp');
    this.persp.position.set(...pos);
    this.yaw = yaw;
    this.pitch = pitch;
    this.applyLook();
  }

  resetCamera(): void {
    this.setView('persp');
    this.persp.position.set(480, 360, 480);
    this.yaw = Math.PI / 4;
    this.pitch = -0.45;
    this.applyLook();
  }

  /** Frames the selection, or everything when nothing is selected. */
  frameSelected(): void {
    const bb = this.selectionBounds() ?? this.allBounds();
    if (!bb) return;
    const c = new THREE.Vector3((bb.lo[0] + bb.hi[0]) / 2, (bb.lo[1] + bb.hi[1]) / 2, (bb.lo[2] + bb.hi[2]) / 2);
    const ext = new THREE.Vector3(bb.hi[0] - bb.lo[0], bb.hi[1] - bb.lo[1], bb.hi[2] - bb.lo[2]);
    if (this.view === 'persp') {
      const d = new THREE.Vector3();
      this.persp.getWorldDirection(d);
      this.persp.position.copy(c).addScaledVector(d, -Math.max(ext.length() * 1.1, 160));
    } else {
      this.orthoCenter.copy(c);
      const bs = BASIS[this.view];
      const w = Math.abs(ext.x * bs.right[0] + ext.y * bs.right[1] + ext.z * bs.right[2]);
      const h = Math.abs(ext.x * bs.up[0] + ext.y * bs.up[1] + ext.z * bs.up[2]);
      this.orthoSize = Math.max(h, w / this.aspect, 64) * 0.65 + 32;
      this.updateOrtho();
    }
  }

  setHidden(ids: string[], hide: boolean): void {
    for (const id of ids) {
      const it = this.items.get(id);
      if (!it) continue;
      if (hide) this.hidden.add(id);
      else this.hidden.delete(id);
      it.mesh.visible = !hide;
      if (hide) this.selected.delete(id);
    }
    this.refreshGizmo();
    this.onEvent();
  }

  showAll(): void {
    this.setHidden([...this.hidden], false);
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
    mesh.visible = !this.hidden.has(id);
    this.scene.add(mesh);
    const it: Item = { kind, point, classname, shape, mesh, edges, fill };
    this.items.set(id, it);
    this.paintItem(id, it);
    return it;
  }

  private applyBrush(b: Brush): void {
    const mat = this.mats.get(effectiveMaterial(b)) ?? this.mats.get(MATERIALS[0])!;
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
      // Source forward (cos p cos y, cos p sin y, -sin p) -> Three (x, z, -y), 3 local units = 48 world units.
      const d: V3 = [Math.cos(p) * Math.cos(y), -Math.sin(p), -Math.cos(p) * Math.sin(y)];
      const attr = it.arrow.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(1, d[0] * 3, d[1] * 3, d[2] * 3);
      attr.needsUpdate = true;
    }
    it.mesh.position.set(...e.pos);
    it.mesh.scale.set(16, 16, 16);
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

  /** Re-attaches the gizmo after items were replaced or removed by a document change. */
  private flushGizmo(): void {
    if (!this.gizmoDirty) return;
    this.gizmoDirty = false;
    this.refreshGizmo();
    this.paintAll();
  }

  private edgeColor(id: string, it: Item): number {
    if (this.selected.has(id)) return SEL;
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

  // ---------- gizmo ----------

  private visibleSelection(): string[] {
    return [...this.selected].filter((id) => this.items.has(id) && !this.hidden.has(id));
  }

  private refreshGizmo(): void {
    this.tc.detach();
    const ids = this.visibleSelection();
    this.group = ids.length > 1;
    if (!ids.length) return;
    if (!this.group) {
      const it = this.items.get(ids[0])!;
      this.tc.attach(it.mesh);
      this.tc.setMode(it.point ? 'translate' : this.mode);
      return;
    }
    const bb = this.selectionBounds()!;
    this.pivot.position.set((bb.lo[0] + bb.hi[0]) / 2, (bb.lo[1] + bb.hi[1]) / 2, (bb.lo[2] + bb.hi[2]) / 2);
    this.tc.attach(this.pivot);
    this.tc.setMode('translate');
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
      if (this.tc.mode === 'translate') {
        m.position[a] = lo + half;
      } else {
        let hi = Math.round((m.position[a] + half) / g) * g;
        if (hi - lo < g) hi = lo + g;
        m.position[a] = (lo + hi) / 2;
        m.scale[a] = hi - lo;
      }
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
    return this.boundsOfIds(this.visibleSelection());
  }

  private allBounds(): { lo: V3; hi: V3 } | null {
    return this.boundsOfIds([...this.items.keys()].filter((id) => !this.hidden.has(id)));
  }

  // ---------- spawning / planes ----------

  private spawnPos(size: V3, point: boolean): V3 {
    const g = this.snap;
    let c: V3;
    if (this.view === 'persp') {
      const d = new THREE.Vector3();
      this.persp.getWorldDirection(d);
      const p = this.persp.position.clone().addScaledVector(d, 256);
      c = [p.x, p.y, p.z];
    } else {
      c = [this.orthoCenter.x, this.orthoCenter.y, this.orthoCenter.z];
      c[BASIS[this.view].depth] = this.view === 'top' ? this.drawLevel : 0;
    }
    return c.map((v, i) => (point ? Math.round(v / g) * g : Math.round((v - size[i] / 2) / g) * g + size[i] / 2)) as V3;
  }

  private planeAxis(): number {
    return this.view === 'persp' ? 1 : BASIS[this.view].depth;
  }

  private ndcOf(e: { clientX: number; clientY: number }): THREE.Vector2 {
    const r = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  private pickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const [id, it] of this.items) if (!this.hidden.has(id)) out.push(it.mesh);
    return out;
  }

  /** Point under the cursor: first surface hit, else the ground plane (y = 0). */
  private worldPoint(e: PointerEvent): V3 | null {
    this.ray.setFromCamera(this.ndcOf(e), this.cam);
    const hit = this.ray.intersectObjects(this.pickables(), false)[0];
    if (hit) return [hit.point.x, hit.point.y, hit.point.z];
    const p = new THREE.Vector3();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    return this.ray.ray.intersectPlane(plane, p) ? [p.x, p.y, p.z] : null;
  }

  // ---------- draw tool ----------

  private beginDraw(e: PointerEvent): void {
    const axis = this.planeAxis();
    this.ray.setFromCamera(this.ndcOf(e), this.cam);
    let level = axis === 1 ? this.drawLevel : 0;
    if (this.view === 'persp') {
      const hit = this.ray.intersectObjects(this.pickables(), false)[0];
      if (hit && hit.face && hit.face.normal.y > 0.7 && hit.object.userData.id) level = snapTo(hit.point.y, this.snap);
    }
    const p = this.planePoint(axis, level);
    if (!p) return;
    this.drawLevel = axis === 1 ? level : this.drawLevel;
    const box = new THREE.LineSegments(boxEdges, new THREE.LineBasicMaterial({ color: SEL, depthTest: false }));
    box.renderOrder = 15;
    this.scene.add(box);
    this.drawing = { axis, level, a: p, b: p.clone(), box };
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

  // ---------- grid / camera / input ----------

  private buildGrids(): void {
    const size = 4096;
    const div = size / Math.max(this.snap, 8);
    const make = (): THREE.GridHelper => new THREE.GridHelper(size, div, 0x707070, 0x2e2e2e);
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
      g.visible = k === 'xz' ? this.view === 'persp' || this.view === 'top' : k === 'xy' ? this.view === 'front' : this.view === 'side';
      this.scene.add(g);
      this.grids[k] = g;
    }
  }

  private applyLook(): void {
    this.persp.rotation.set(this.pitch, this.yaw, 0);
  }

  private updateOrtho(): void {
    const o = this.ortho;
    const s = this.orthoSize;
    o.left = -s * this.aspect;
    o.right = s * this.aspect;
    o.top = s;
    o.bottom = -s;
    const c = this.orthoCenter;
    const D = 20000;
    if (this.view === 'top') {
      o.up.set(0, 0, -1);
      o.position.set(c.x, D, c.z);
      o.lookAt(c.x, 0, c.z);
    } else if (this.view === 'front') {
      o.up.set(0, 1, 0);
      o.position.set(c.x, c.y, D);
      o.lookAt(c.x, c.y, 0);
    } else if (this.view === 'side') {
      o.up.set(0, 1, 0);
      o.position.set(D, c.y, c.z);
      o.lookAt(0, c.y, c.z);
    }
    o.updateProjectionMatrix();
    o.updateMatrixWorld();
  }

  private resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.aspect = w / h;
    this.persp.aspect = this.aspect;
    this.persp.updateProjectionMatrix();
    this.updateOrtho();
  }

  private bindInput(): void {
    const c = this.canvas;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      if (e.button === 2 || e.button === 1) {
        if (this.view === 'persp') {
          this.look = true;
          void c.requestPointerLock();
        } else this.panning = true;
      } else if (e.button === 0) {
        const gizmo = this.tc.axis !== null;
        this.down = { x: e.clientX, y: e.clientY, gizmo, alt: e.altKey };
        if (!gizmo && this.tool === 'draw' && !e.altKey) this.beginDraw(e);
      }
    });
    window.addEventListener('pointerup', (e) => {
      if ((e.button === 2 || e.button === 1) && (this.look || this.panning)) {
        if (this.look) document.exitPointerLock();
        this.look = false;
        this.panning = false;
      } else if (e.button === 0 && this.down) {
        const d = this.down;
        this.down = null;
        if (this.drawing) {
          this.endDraw();
          return;
        }
        if (this.marquee) {
          const m = this.marquee;
          this.marquee = null;
          this.marqueeEl.hidden = true;
          this.selectRect(m.x, m.y, e.clientX, e.clientY, m.add);
          return;
        }
        const click = Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4;
        if (!d.gizmo && e.target === c && click) this.click(e, d.alt);
      }
    });
    window.addEventListener('pointermove', (e) => {
      if (this.look) {
        this.yaw -= e.movementX * 0.0022;
        this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch - e.movementY * 0.0022));
        this.applyLook();
      } else if (this.panning && this.view !== 'persp') {
        const upp = (2 * this.orthoSize) / Math.max(1, this.canvas.clientHeight);
        const b = BASIS[this.view];
        for (let i = 0; i < 3; i++) this.orthoCenter.setComponent(i, this.orthoCenter.getComponent(i) - b.right[i] * e.movementX * upp + b.up[i] * e.movementY * upp);
        this.updateOrtho();
      } else if (this.drawing) {
        this.ray.setFromCamera(this.ndcOf(e), this.cam);
        const p = this.planePoint(this.drawing.axis, this.drawing.level);
        if (p) {
          this.drawing.b = p;
          this.updateDrawPreview();
        }
      } else if (this.down && !this.down.gizmo && this.tool === 'select' && !this.down.alt) {
        const d = this.down;
        if (!this.marquee && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) {
          this.marquee = { x: d.x, y: d.y, add: e.shiftKey || e.ctrlKey };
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
      }
    });
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (this.view === 'persp') {
          this.speed = Math.max(25, Math.min(6400, this.speed * (e.deltaY < 0 ? 1.25 : 0.8)));
        } else {
          const ndc = this.ndcOf(e);
          const at = (): THREE.Vector3 => new THREE.Vector3(ndc.x, ndc.y, 0).unproject(this.ortho);
          const before = at();
          this.orthoSize = Math.max(16, Math.min(16000, this.orthoSize * (e.deltaY < 0 ? 0.85 : 1.18)));
          this.updateOrtho();
          this.orthoCenter.add(before.sub(at()));
          this.updateOrtho();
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
    if (typing(e.target)) return;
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
      else if (c === 'KeyC') this.consume(e, () => void navigator.clipboard?.writeText(this.copySelected()).catch(() => {}));
      else if (c === 'KeyX') this.consume(e, () => {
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
    else if (c === 'KeyT') this.rotateSelected(e.shiftKey ? -1 : 1);
    else if (c === 'KeyF') this.frameSelected();
    else if (c === 'KeyH') {
      if (e.shiftKey) this.showAll();
      else this.setHidden(this.visibleSelection(), true);
    } else if (c === 'KeyZ') this.setWire(!this.wire);
    else if (c === 'Home') this.resetCamera();
    else if (c === 'Escape') {
      if (this.drawing) this.cancelDraw();
      else this.select(null);
    } else if (c === 'BracketLeft' || c === 'BracketRight') {
      const sizes = [1, 2, 4, 8, 16, 32, 64, 128];
      const i = sizes.indexOf(this.snap) + (c === 'BracketRight' ? 1 : -1);
      if (i >= 0 && i < sizes.length) this.setSnap(sizes[i]);
    } else if (c === 'Digit1') this.setView('persp');
    else if (c === 'Digit2') this.setView('top');
    else if (c === 'Digit3') this.setView('front');
    else if (c === 'Digit4') this.setView('side');
    else if (c.startsWith('Arrow') || c === 'PageUp' || c === 'PageDown') {
      e.preventDefault();
      const dx = c === 'ArrowRight' ? 1 : c === 'ArrowLeft' ? -1 : 0;
      const dy = c === 'ArrowUp' ? 1 : c === 'ArrowDown' ? -1 : 0;
      if (c === 'PageUp' || c === 'PageDown') this.nudge([0, c === 'PageUp' ? 1 : -1, 0]);
      else {
        const b = BASIS[this.view === 'persp' ? 'top' : this.view];
        this.nudge([0, 1, 2].map((i) => b.right[i] * dx + b.up[i] * dy) as V3);
      }
    }
  }

  private consume(e: KeyboardEvent, f: () => void): void {
    e.preventDefault();
    f();
  }

  private click(e: PointerEvent, alt: boolean): void {
    if (alt) {
      const p = this.worldPoint(e);
      if (p) this.onPing(p);
      return;
    }
    if (this.tool === 'draw') return;
    this.ray.setFromCamera(this.ndcOf(e), this.cam);
    const hit = this.ray.intersectObjects(this.pickables(), false)[0];
    const id = hit ? (hit.object.userData.id as string) : null;
    if (e.shiftKey || e.ctrlKey) {
      if (id) this.select(id, 'toggle');
    } else this.select(id);
  }

  /** Selects everything whose projected bounding box overlaps the screen rectangle. */
  private selectRect(x0: number, y0: number, x1: number, y1: number, add: boolean): void {
    const r = this.canvas.getBoundingClientRect();
    const [ax, bx] = [Math.min(x0, x1) - r.left, Math.max(x0, x1) - r.left];
    const [ay, by] = [Math.min(y0, y1) - r.top, Math.max(y0, y1) - r.top];
    const hits: string[] = [];
    const v = new THREE.Vector3();
    for (const [id, it] of this.items) {
      if (this.hidden.has(id)) continue;
      const m = it.mesh;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let front = false;
      for (let k = 0; k < 8; k++) {
        v.set(m.position.x + ((k & 1 ? 1 : -1) * m.scale.x) / 2, m.position.y + ((k & 2 ? 1 : -1) * m.scale.y) / 2, m.position.z + ((k & 4 ? 1 : -1) * m.scale.z) / 2);
        v.project(this.cam);
        if (v.z < 1) front = true;
        const sx = ((v.x + 1) / 2) * r.width;
        const sy = ((1 - v.y) / 2) * r.height;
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
    const d = this.drawing ? this.drawBox() : null;
    const bb = d ?? this.selectionBounds();
    const single = this.selected.size === 1 && this.items.get(this.selectedId!)?.point;
    if (bb && !single) {
      text = dimText([bb.hi[0] - bb.lo[0], bb.hi[1] - bb.lo[1], bb.hi[2] - bb.lo[2]]);
      at = [(bb.lo[0] + bb.hi[0]) / 2, bb.hi[1], (bb.lo[2] + bb.hi[2]) / 2];
    }
    if (!at) {
      if (this.hudText) {
        this.hud.hidden = true;
        this.hudText = '';
      }
      return;
    }
    const v = new THREE.Vector3(...at).project(this.cam);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (v.z > 1) {
      this.hud.hidden = true;
      return;
    }
    if (text !== this.hudText) {
      this.hud.textContent = text;
      this.hudText = text;
    }
    this.hud.hidden = false;
    this.hud.style.transform = `translate(${Math.round(((v.x + 1) / 2) * w)}px, ${Math.round(((1 - v.y) / 2) * h) - 22}px) translateX(-50%)`;
  }

  private loop = (t: number): void => {
    const dt = Math.min((t - this.last) / 1000, 0.1);
    this.last = t;
    if (this.look && this.view === 'persp') this.fly(dt);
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
    this.renderer.render(this.scene, this.cam);
    requestAnimationFrame(this.loop);
  };
}

