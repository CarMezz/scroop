import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import * as Y from 'yjs';
import { uniqueVertices } from '../shared/collision';
import { autoNodrawOccluded, build3DSkyboxShell, computeInfoNodeLinks, generateInfoNodes, makeHintSkipBrush } from '../shared/optimize';
import { parseConnections } from '../shared/check';
import type { ModelMeshData } from '../shared/assettypes';
import { buildThreeModelGroup, computeBrushFaceUv, hasCustomUv, TEX, TexStyle } from './viewport/textures';
import {
  clipWorldSolid,
  DispPreset,
  dispSide,
  flipShape,
  makeDisplacement,
  orient,
  rotateShape,
  Solid,
  solidFor,
  solidForBrush,
  solidToNormalizedPolys,
  worldSolidForBrush
} from '../shared/geometry';
import {
  archParts,
  boundsOf,
  fromRange,
  HollowMode,
  hollowParts,
  Part,
  parseSourceVec,
  formatSourceVec,
  rotateBox90,
  shiftEntPoints,
  snapPartToGrid,
  snapTo,
  splitBox,
  stairsParts,
  stairsRampShape,
  subtractBox,
  toRange,
  transformEntPoints
} from '../shared/ops';
import { buildStarterScene, PREFABS, StarterMapKind } from '../shared/prefabs';
import { normalizeScene } from '../shared/scene';
import { looksLikeTextMap, parseTextMap } from '../shared/textmap';
import { dropPointToSurface, radialArray } from '../shared/generators';
import { colorCorrectionToCssFilter } from '../shared/modstudio';
import {
  Brush,
  BrushEnt,
  CLIP_MAT,
  ColorCorrectionCfg,
  CordonBox,
  DEFAULT_SKY,
  defOf,
  Displacement,
  effectiveMaterial,
  Entity,
  FaceUv,
  fromSource,
  LADDER_MAT,
  MATERIALS,
  NODRAW_MAT,
  Peer,
  SceneData,
  Shape,
  SKY_MAT,
  StickyNote,
  swapYZ,
  TRIGGER_MAT,
  V3
} from '../shared/types';

export type Mode = 'translate' | 'scale' | 'rotate';
export type Tool = 'select' | 'draw' | 'clip' | 'face' | 'sculpt' | 'vertex' | 'measure';
export type ClipMode = 'both' | 'back' | 'front';
export type ViewKind = 'persp' | 'top' | 'front' | 'side' | 'quad';
export type PaneKind = Exclude<ViewKind, 'quad'>;
export type VisCategory = 'world' | 'detail' | 'movers' | 'triggers' | 'clips' | 'sky' | 'lights' | 'entities';

export interface UserPrefab {
  id: string;
  name: string;
  brushes: Brush[];
  entities: Entity[];
}

const USER_PREFABS_KEY = 'srcoop.userPrefabs';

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
  geoKey: string;
  ownsGeo: boolean;
  faceCount: number;
  mesh: THREE.Mesh;
  edges: THREE.LineSegments;
  fill: THREE.Mesh;
  arrow?: THREE.LineSegments;
  ladderLine?: THREE.LineSegments;
  mdlGroup?: THREE.Group;
  mdlDispose?: () => void;
  mdlKey?: string;
  decalMesh?: THREE.Mesh;
  decalKey?: string;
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
  extrude?: boolean;
}

interface SolidGeoEntry {
  geo: THREE.BufferGeometry;
  edges: THREE.EdgesGeometry;
  faceCount: number;
}

const AX = ['x', 'y', 'z'] as const;
const EDGE = 0x0e0e0e;
const SEL = 0xffa726;
const LOCK_COL = 0xef476f;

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

const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
const sphereGeo = new THREE.SphereGeometry(0.5, 16, 12);
const handleGeo = new THREE.OctahedronGeometry(1, 0);
const boxEdges = new THREE.EdgesGeometry(unitBoxGeo);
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
const qDeg = (deg: number): number => {
  const r = Math.round(deg * 10) / 10;
  return Math.abs(r) < 0.05 ? 0 : Object.is(r, -0) ? 0 : r;
};
const same = (a: V3, b: V3): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const hasNonZeroRot = (r?: V3): boolean => !!r && (Math.abs(r[0]) > 1e-3 || Math.abs(r[1]) > 1e-3 || Math.abs(r[2]) > 1e-3);
const dimText = (size: V3): string => swapYZ(size).map((n) => Math.round(n)).join(' x ');

function buildGeoFromSolid(s: Solid, edgeThreshold = 3, uvBrush?: Brush): SolidGeoEntry {
  const pos: number[] = [];
  const uvs: number[] = [];
  const cols: number[] = [];
  const triToFace: number[] = [];
  const geo = new THREE.BufferGeometry();
  let cursor = 0;
  s.faces.forEach((f, fi) => {
    const start = cursor;
    // Compute face normal for UV projection (Three space)
    const a0 = s.verts[f[0]];
    const b0 = s.verts[f[1]];
    const c0 = s.verts[f[2]];
    const ex1 = b0[0] - a0[0], ey1 = b0[1] - a0[1], ez1 = b0[2] - a0[2];
    const ex2 = c0[0] - a0[0], ey2 = c0[1] - a0[1], ez2 = c0[2] - a0[2];
    const fn: [number, number, number] = [ey1 * ez2 - ez1 * ey2, ez1 * ex2 - ex1 * ez2, ex1 * ey2 - ey1 * ex2];
    for (let i = 1; i < f.length - 1; i++) {
      for (const k of [0, i, i + 1]) {
        const v = s.verts[f[k]];
        pos.push(...v);
        if (uvBrush) {
          const wv: [number, number, number] = [uvBrush.pos[0] + v[0] * uvBrush.size[0], uvBrush.pos[1] + v[1] * uvBrush.size[1], uvBrush.pos[2] + v[2] * uvBrush.size[2]];
          const [uu, vv] = computeBrushFaceUv(wv, fn, uvBrush, fi, [ex1, ey1, ez1]);
          uvs.push(uu, vv);
        } else {
          uvs.push(0, 0);
        }
        cols.push(1, 1, 1);
        cursor++;
      }
      triToFace.push(fi);
    }
    geo.addGroup(start, cursor - start, fi);
  });
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  geo.computeVertexNormals();
  geo.userData.triToFace = triToFace;
  return { geo, edges: new THREE.EdgesGeometry(geo, edgeThreshold), faceCount: s.faces.length };
}

function buildDispGeo(b: Brush): SolidGeoEntry {
  const disp = b.disp!;
  const n = dispSide(disp.power);
  const sy = Math.max(1, b.size[1]);
  const pos: number[] = [];
  const uvs: number[] = [];
  const cols: number[] = [];
  const triToFace: number[] = [];
  const geo = new THREE.BufferGeometry();
  let cursor = 0;

  const pushTri = (a: V3, p2: V3, c: V3, fi: number, ca: V3 = [1, 1, 1], cp: V3 = [1, 1, 1], cc: V3 = [1, 1, 1]): void => {
    pos.push(...a, ...p2, ...c);
    uvs.push(0, 0, 1, 0, 1, 1);
    cols.push(...ca, ...cp, ...cc);
    cursor += 3;
    triToFace.push(fi);
  };
  const pushQuad = (a: V3, p2: V3, c: V3, d: V3, fi: number): void => {
    pushTri(a, p2, c, fi);
    pushTri(a, c, d, fi);
  };

  const alphaColor = (r: number, c: number): V3 => {
    const a = disp.alphas ? Math.max(0, Math.min(255, disp.alphas[r * n + c] ?? 0)) / 255 : 0;
    // Blend base texture color (white) smoothly toward warm dirt/earth tint as alpha increases
    return [1 - 0.36 * a, 1 - 0.54 * a, 1 - 0.72 * a];
  };

  const gridPt = (r: number, c: number): V3 => {
    const u = c / (n - 1);
    const v = r / (n - 1);
    const h = disp.heights[r * n + c] ?? 0;
    return [-0.5 + u, 0.5 + h / sy, 0.5 - v];
  };

  // Group 0..2, 4..5: bottom & 4 side skirts (face indices matching box() where 3 is top +Y)
  const g0Start = cursor;
  // Bottom (-Y, face 2)
  pushQuad([-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5], 2);
  // Front skirt (+Z, row = 0)
  for (let c = 0; c < n - 1; c++) {
    const t0 = gridPt(0, c);
    const t1 = gridPt(0, c + 1);
    pushQuad([t0[0], -0.5, 0.5], [t1[0], -0.5, 0.5], t1, t0, 1);
  }
  // Back skirt (-Z, row = n-1)
  for (let c = 0; c < n - 1; c++) {
    const t0 = gridPt(n - 1, c + 1);
    const t1 = gridPt(n - 1, c);
    pushQuad([t0[0], -0.5, -0.5], [t1[0], -0.5, -0.5], t1, t0, 0);
  }
  // Right skirt (+X, col = n-1)
  for (let r = 0; r < n - 1; r++) {
    const t0 = gridPt(r, n - 1);
    const t1 = gridPt(r + 1, n - 1);
    pushQuad([0.5, -0.5, t0[2]], [0.5, -0.5, t1[2]], t1, t0, 4);
  }
  // Left skirt (-X, col = 0)
  for (let r = 0; r < n - 1; r++) {
    const t0 = gridPt(r + 1, 0);
    const t1 = gridPt(r, 0);
    pushQuad([-0.5, -0.5, t0[2]], [-0.5, -0.5, t1[2]], t1, t0, 5);
  }
  geo.addGroup(g0Start, cursor - g0Start, 0);

  // Group 1 (material index 3 = top surface)
  const topStart = cursor;
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const p00 = gridPt(r, c);
      const p10 = gridPt(r, c + 1);
      const p11 = gridPt(r + 1, c + 1);
      const p01 = gridPt(r + 1, c);
      const c00 = alphaColor(r, c);
      const c10 = alphaColor(r, c + 1);
      const c11 = alphaColor(r + 1, c + 1);
      const c01 = alphaColor(r + 1, c);
      pushTri(p00, p10, p11, 3, c00, c10, c11);
      pushTri(p00, p11, p01, 3, c00, c11, c01);
    }
  }
  geo.addGroup(topStart, cursor - topStart, 3);

  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  geo.computeVertexNormals();
  geo.userData.triToFace = triToFace;
  return { geo, edges: new THREE.EdgesGeometry(geo, 8), faceCount: 6 };
}

const shapeGeos = new Map<string, SolidGeoEntry>();
function shapeGeo(shape: Shape): SolidGeoEntry {
  let r = shapeGeos.get(shape);
  if (!r) {
    r = buildGeoFromSolid(solidFor(shape), 5);
    shapeGeos.set(shape, r);
  }
  return r;
}

function brushGeoKey(b: Brush): string {
  const uvKey = hasCustomUv(b)
    ? `:uv:${b.uvScale ?? 0.25}:${b.uvShift?.[0] ?? 0}:${b.uvShift?.[1] ?? 0}:${b.uvRot ?? 0}:${b.size.join(',')}`
    : '';
  if (b.polys && b.polys.length >= 4) {
    return `poly:${b.polys.length}:${b.polys.map((f) => f.map((v) => v.join(',')).join(';')).join('|')}${uvKey}`;
  }
  if (b.disp && b.shape === 'box') {
    return `disp:${b.disp.power}:${b.size[1]}:${b.disp.heights.join(',')}:${b.disp.alphas?.join(',') ?? ''}`;
  }
  return `shape:${b.shape ?? 'box'}${uvKey}`;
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

function makeMaterial(base: string, alpha: number, style: TexStyle = 'grid', useAttrUv = false): THREE.ShaderMaterial {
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
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: tex }, alpha: { value: alpha }, useAttrUv: { value: useAttrUv ? 1 : 0 } },
    transparent: alpha < 1,
    depthWrite: alpha >= 1,
    vertexShader: `
      attribute vec3 color;
      varying vec3 vP; varying vec3 vN; varying vec2 vUv; varying vec3 vCol;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vP = w.xyz; vN = normalize(transpose(inverse(mat3(modelMatrix))) * normal);
        vUv = uv;
        vCol = (length(color) > 0.001) ? color : vec3(1.0);
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `
      uniform sampler2D map; uniform float alpha; uniform float useAttrUv;
      varying vec3 vP; varying vec3 vN; varying vec2 vUv; varying vec3 vCol;
      void main() {
        vec3 a = abs(vN);
        vec2 triUv = (a.y > a.x && a.y > a.z) ? vP.xz : (a.x > a.z ? vP.zy : vP.xy);
        vec2 uv = (useAttrUv > 0.5) ? vUv : (triUv / 128.0);
        vec3 col = texture2D(map, uv).rgb * vCol;
        float l = 0.55 + 0.45 * max(dot(normalize(vN), normalize(vec3(0.4, 0.8, 0.5))), 0.0);
        gl_FragColor = vec4(col * l, alpha);
        #include <colorspace_fragment>
      }`
  });
  mat.userData.fallbackMap = tex;
  return mat;
}

function sourceAnglesToDir(str: string | undefined): THREE.Vector3 {
  const a = (str ?? '0 0 0').trim().split(/\s+/).map(Number);
  const p = ((Number.isFinite(a[0]) ? a[0] : 0) * Math.PI) / 180;
  const y = ((Number.isFinite(a[1]) ? a[1] : 0) * Math.PI) / 180;
  return new THREE.Vector3(Math.cos(p) * Math.cos(y), -Math.sin(p), -Math.cos(p) * Math.sin(y)).normalize();
}

function dirToSourceAngles(d: THREE.Vector3): string {
  const len = d.length() || 1;
  const nx = d.x / len;
  const ny = d.y / len;
  const nz = d.z / len;
  const pitch = qDeg((-Math.asin(Math.max(-1, Math.min(1, ny))) * 180) / Math.PI);
  let yaw = qDeg((Math.atan2(-nz, nx) * 180) / Math.PI);
  yaw = ((yaw % 360) + 360) % 360;
  return `${pitch} ${yaw} 0`;
}

export class Viewport {
  onEvent: () => void = () => {};
  onDocChange: () => void = () => {};
  /** Called after pasting text in the SrcText format, with what was inserted and what was skipped. */
  onTextPaste: (r: { brushes: number; entities: number; warnings: string[]; errors: string[]; inserted: boolean }) => void = () => {};
  onPing: (pos: V3) => void = () => {};
  onPickMaterial: (mat: string) => void = () => {};
  textureLoader: ((mat: string) => Promise<{ w: number; h: number; data: Uint8Array } | null>) | null = null;
  modelMeshLoader: ((mdl: string, skin?: number, body?: number) => Promise<ModelMeshData | null>) | null = null;
  useRealTextures = true;
  litPreview = false;
  lightmapView = false;
  followPeerId: string | null = null;
  sculptMode: 'height' | 'blend' = 'height';

  doc!: Y.Doc;
  brushes!: Y.Map<Brush>;
  entities!: Y.Map<Entity>;
  meta!: Y.Map<string>;
  undoManager!: Y.UndoManager;

  snap = 16;
  mode: Mode = 'translate';
  tool: Tool = 'select';
  clipMode: ClipMode = 'both';
  sculptRadius = 128;
  sculptStrength = 16;
  lastEditedFace: { brushId: string; faceIdx: number } | null = null;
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
  private groupStart = new Map<string, { pos: V3; quat: THREE.Quaternion; angles?: string }>();
  private pivotStart = new THREE.Vector3();

  // Direct Push/Pull Face Handles
  private faceGroup = new THREE.Group();
  private faceHandles: THREE.Mesh[] = [];
  private faceBox: THREE.LineSegments;
  private faceHover = -1;
  private faceDrag: FaceDragState | null = null;
  private faceHudExtra = '';

  // 3D Logic I/O Wires, Measure Ruler, Clip Line, Cordon Box & Player Reference Mannequin
  private linkGroup = new THREE.Group();
  private linksDirty = true;
  private playerMannequin: THREE.Group;
  private cordonMesh: THREE.LineSegments;
  private rulerLine: THREE.Line | null = null;
  private measuring: { a: V3; b: V3 } | null = null;
  private clipLine: THREE.Line | null = null;
  private clipping: { a: V3; b: V3; viewDir: V3; pane: PaneRect } | null = null;
  private sculpting: Map<string, Displacement> | null = null;
  private lastPointer = { x: 0, y: 0 };

  // Real VTF Texture cache & Lit Preview lights
  private realTexMap = new Map<string, THREE.Texture | null>();
  private texPending = new Set<string>();
  private uvMats = new Map<string, THREE.ShaderMaterial>();
  private litMats = new Map<string, THREE.MeshLambertMaterial>();
  private litGroup = new THREE.Group();
  private litDirty = true;

  // v1.0.0: PRT portals, light/sound radius gizmos, 3D sticky notes & snapshot diff overlay
  private portalGroup = new THREE.Group();
  private lightGizmoGroup = new THREE.Group();
  private noteGroup = new THREE.Group();
  private diffGroup = new THREE.Group();
  private lastPeersList: Peer[] = [];

  // Real MDL cache
  private mdlCache = new Map<string, ModelMeshData | null>();
  private mdlPending = new Set<string>();

  // 3D Ladder Endpoint Handles (func_useableladder point0 / point1)
  private ladderHandleGroup = new THREE.Group();
  private ladderHandles: THREE.Mesh[] = [];
  private ladderDrag: { entId: string; key: 'point0' | 'point1'; plane: THREE.Plane; pane: PaneRect; curPos: V3 } | null = null;

  // Vertex Edit Tool Handles
  private vertexGroup = new THREE.Group();
  private vertexHandles: THREE.Mesh[] = [];
  private vertexDrag: {
    brushId: string;
    solid: Solid;
    indices: number[];
    curVerts: V3[];
    plane: THREE.Plane;
    pane: PaneRect;
    preview: THREE.LineSegments;
  } | null = null;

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
  private peers = new Map<string, { group: THREE.Group; cone: THREE.Mesh; ray: THREE.Line; tag: THREE.Sprite; key: string }>();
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
    this.pivot.rotation.order = 'YXZ';
    this.scene.add(this.pivot);
    this.scene.add(this.linkGroup);
    this.buildGrids();

    // Cordon visualization box
    this.cordonMesh = new THREE.LineSegments(boxEdges, new THREE.LineBasicMaterial({ color: 0xe05a5a, depthTest: false }));
    this.cordonMesh.renderOrder = 16;
    this.cordonMesh.visible = false;
    this.cordonMesh.raycast = () => {};
    this.scene.add(this.cordonMesh);

    // Ladder endpoint handles (point0 = green, point1 = amber)
    this.ladderHandleGroup.visible = false;
    for (const [key, col] of [['point0', 0x43d17a], ['point1', 0xffd166]] as const) {
      const m = new THREE.Mesh(
        handleGeo,
        new THREE.MeshBasicMaterial({ color: col, depthTest: false, transparent: true, opacity: 0.95 })
      );
      m.renderOrder = 22;
      m.userData.ladderKey = key;
      this.ladderHandles.push(m);
      this.ladderHandleGroup.add(m);
    }
    this.scene.add(this.ladderHandleGroup);

    // Vertex Edit handles container
    this.vertexGroup.visible = false;
    this.scene.add(this.vertexGroup);

    // Lit Preview lighting group
    this.litGroup.visible = false;
    this.scene.add(this.litGroup);

    this.scene.add(this.portalGroup);
    this.scene.add(this.lightGizmoGroup);
    this.scene.add(this.noteGroup);
    this.scene.add(this.diffGroup);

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

    // Build 32x72x32 Source Player Scale Mannequin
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

  replaceDoc(next: Y.Doc): void {
    this.cancelDraw();
    this.cancelClip();
    this.sculpting = null;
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
    this.undoManager = new Y.UndoManager([this.brushes, this.entities, this.meta], {
      captureTimeout: 300,
      trackedOrigins: new Set([null, 'local'])
    });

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
    const onMeta = (): void => {
      this.syncCordonVisual();
      this.rebuildStickyNotePins();
      this.applyColorCorrectionCss();
      this.onEvent();
    };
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
    this.syncCordonVisual();
    this.rebuildStickyNotePins();
    this.applyColorCorrectionCss();
    this.linksDirty = true;
  }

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
      if (b.material.toUpperCase() === key || Object.values(b.faceMats ?? {}).some((fm) => fm.toUpperCase() === key)) {
        this.applyBrush(b);
      }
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

  get cordon(): CordonBox | undefined {
    const raw = this.meta.get('cordon');
    if (!raw) return undefined;
    try {
      const p = JSON.parse(raw) as CordonBox;
      if (Array.isArray(p.lo) && Array.isArray(p.hi) && p.lo.length === 3 && p.hi.length === 3) return p;
    } catch {
      /* ignore */
    }
    return undefined;
  }

  setSky(s: string): void {
    if (/^[\w-]{1,64}$/.test(s)) this.doc.transact(() => this.meta.set('skyname', s));
  }

  setMapTitle(title: string): void {
    const clean = title.replace(/["\r\n]/g, '').trim().slice(0, 128);
    this.doc.transact(() => this.meta.set('title', clean));
  }

  get stickyNotes(): StickyNote[] {
    const raw = this.meta.get('notes');
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as StickyNote[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  addStickyNote(pos: V3, text: string, author = 'Mapper', color = '#ffd166'): void {
    const clean = text.trim().slice(0, 500);
    if (!clean) return;
    const notes = [...this.stickyNotes, { id: uid(), pos, author: author.slice(0, 24), color, text: clean, createdAt: Date.now() }];
    this.doc.transact(() => this.meta.set('notes', JSON.stringify(notes)));
  }

  toggleStickyNoteResolved(id: string): void {
    const notes = this.stickyNotes.map((n) => (n.id === id ? { ...n, resolved: !n.resolved } : n));
    this.doc.transact(() => this.meta.set('notes', JSON.stringify(notes)));
  }

  deleteStickyNote(id: string): void {
    const notes = this.stickyNotes.filter((n) => n.id !== id);
    this.doc.transact(() => this.meta.set('notes', JSON.stringify(notes)));
  }

  get colorCorrection(): ColorCorrectionCfg | undefined {
    const raw = this.meta.get('colorCorrection');
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as ColorCorrectionCfg;
    } catch {
      return undefined;
    }
  }

  setColorCorrection(cfg: ColorCorrectionCfg | null): void {
    this.doc.transact(() => {
      if (cfg) this.meta.set('colorCorrection', JSON.stringify(cfg));
      else this.meta.delete('colorCorrection');
    });
  }

  private applyColorCorrectionCss(): void {
    this.canvas.style.filter = colorCorrectionToCssFilter(this.colorCorrection);
  }

  private clearGroup(g: THREE.Group): void {
    while (g.children.length) {
      const ch = g.children.pop()!;
      ch.traverse((o) => {
        const mesh = o as THREE.Mesh;
        mesh.geometry?.dispose?.();
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose?.());
        else mat?.dispose?.();
      });
    }
  }

  private rebuildStickyNotePins(): void {
    this.clearGroup(this.noteGroup);
    for (const n of this.stickyNotes) {
      if (n.resolved) continue;
      const cv = document.createElement('canvas');
      cv.width = 256;
      cv.height = 64;
      const ctx = cv.getContext('2d');
      if (ctx) {
        ctx.fillStyle = n.color || '#ffd166';
        ctx.fillRect(0, 0, 256, 64);
        ctx.strokeStyle = '#111';
        ctx.lineWidth = 4;
        ctx.strokeRect(2, 2, 252, 60);
        ctx.fillStyle = '#111';
        ctx.font = 'bold 20px sans-serif';
        ctx.fillText(n.author, 10, 24);
        ctx.font = '18px sans-serif';
        ctx.fillText(n.text.slice(0, 24), 10, 48);
      }
      const tex = new THREE.CanvasTexture(cv);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
      sp.position.set(n.pos[0], n.pos[1] + 24, n.pos[2]);
      sp.scale.set(96, 24, 1);
      sp.renderOrder = 30;
      this.noteGroup.add(sp);
    }
  }

  /** Draws Source `.prt` visleaf portals in the 3D viewport (null clears). */
  setPortals(portals: V3[][] | null): void {
    this.clearGroup(this.portalGroup);
    if (!portals?.length) return;
    const lineMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.65 });
    for (const poly of portals.slice(0, 4000)) {
      if (poly.length < 3) continue;
      const pts = [...poly.map((p) => new THREE.Vector3(...p)), new THREE.Vector3(...poly[0])];
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const line = new THREE.Line(geo, lineMat.clone());
      line.renderOrder = 5;
      line.raycast = () => {};
      this.portalGroup.add(line);
    }
  }

  /** Visual 3D diff against another SceneData snapshot (green=added, yellow=changed, red=removed). */
  setDiffOverlay(other: SceneData | null): void {
    this.clearGroup(this.diffGroup);
    if (!other) return;
    const otherMap = new Map(other.brushes.map((b) => [b.id, b]));
    const curMap = new Map<string, Brush>();
    this.brushes.forEach((b) => curMap.set(b.id, b));
    const addBox = (pos: V3, size: V3, color: number): void => {
      const wire = new THREE.LineSegments(boxEdges, new THREE.LineBasicMaterial({ color, depthTest: false }));
      wire.position.set(...pos);
      wire.scale.set(size[0] + 2, size[1] + 2, size[2] + 2);
      wire.renderOrder = 26;
      wire.raycast = () => {};
      this.diffGroup.add(wire);
    };
    curMap.forEach((b, id) => {
      const ob = otherMap.get(id);
      if (!ob) addBox(b.pos, b.size, 0x22c55e);
      else if (JSON.stringify(ob.pos) !== JSON.stringify(b.pos) || JSON.stringify(ob.size) !== JSON.stringify(b.size) || ob.material !== b.material) {
        addBox(b.pos, b.size, 0xfacc15);
      }
    });
    otherMap.forEach((ob, id) => {
      if (!curMap.has(id)) addBox(ob.pos, ob.size, 0xef4444);
    });
  }

  toggleLightmapView(): void {
    this.lightmapView = !this.lightmapView;
    this.brushes.forEach((b) => {
      const it = this.items.get(b.id);
      if (!it) return;
      if (this.lightmapView) {
        const lm = b.lightmap ?? 16;
        const col = lm <= 8 ? 0x22c55e : lm <= 16 ? 0xf59e0b : 0xef4444;
        it.mesh.material = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.78 });
      } else {
        this.applyBrush(b);
      }
    });
    this.onEvent();
  }

  /** Drops selected point entities & props straight down onto the nearest floor/ramp/displacement. */
  dropSelectedToFloor(): number {
    const sc = this.getScene();
    const selEnts = this.selectedEntities;
    if (!selEnts.length) return 0;
    let moved = 0;
    this.doc.transact(() => {
      for (const e of selEnts) {
        const np = dropPointToSurface(e.pos, 0, sc);
        if (Math.abs(np[1] - e.pos[1]) > 0.1) {
          this.entities.set(e.id, { ...e, pos: np });
          moved++;
        }
      }
    });
    return moved;
  }

  /** Duplicates the current selection in a radial/helical array around world origin. */
  radialArraySelected(count = 6, totalAngleDeg = 360, stepY = 0): number {
    const brs = this.selectedBrushes;
    const ents = this.selectedEntities;
    if (!brs.length && !ents.length) return 0;
    const res = radialArray(brs, ents, [0, 0, 0], count, totalAngleDeg, stepY);
    this.doc.transact(() => {
      for (const b of res.brushes) this.brushes.set(b.id, b);
      for (const e of res.entities) this.entities.set(e.id, e);
    });
    return res.brushes.length + res.entities.length;
  }

  /** Updates per-face UV / lightmap / alignment override on a single brush face. */
  updateFaceUv(brushId: string, faceIdx: number, patch: Partial<FaceUv>): void {
    const b = this.brushes.get(brushId);
    if (!b) return;
    const next = { ...(b.faceUvs ?? {}) };
    next[faceIdx] = { ...(next[faceIdx] ?? {}), ...patch };
    this.updateBrush(brushId, { faceUvs: next });
  }

  /** Fits texture 1x1 cleanly across the given box face. */
  fitFaceTexture(brushId: string, faceIdx: number): void {
    const b = this.brushes.get(brushId);
    if (!b) return;
    const span = Math.max(b.size[0], b.size[1], b.size[2], 16);
    const scale = Math.max(0.02, Math.round((span / 512) * 1000) / 1000);
    this.updateFaceUv(brushId, faceIdx, { scale, shift: [0, 0], align: 'face' });
  }

  /** Captures the current 3D viewport as a PNG data URL (used by Workshop Preview & MCP). */
  capturePngDataUrl(): string {
    this.renderer.render(this.scene, this.cam);
    return this.canvas.toDataURL('image/png');
  }

  private rebuildLightGizmos(): void {
    this.clearGroup(this.lightGizmoGroup);
    if (this.selected.size !== 1) return;
    const id = this.selectedId;
    if (!id) return;
    const e = this.entities.get(id);
    if (!e) return;
    if (e.classname === 'light' || e.classname === 'ambient_generic' || e.classname === 'env_soundscape') {
      const rawR = e.classname === 'light'
        ? (Number((e.props._light ?? '').trim().split(/\s+/)[3]) || 250) * 1.4
        : Number(e.props.radius ?? '256') || 256;
      const r = Math.max(32, Math.min(2048, rawR));
      const col = e.classname === 'light' ? 0xffe14d : 0x06d6a0;
      const geo = new THREE.WireframeGeometry(new THREE.SphereGeometry(r, 12, 8));
      const m = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.25, depthWrite: false }));
      m.position.set(...e.pos);
      m.raycast = () => {};
      this.lightGizmoGroup.add(m);
    } else if (e.classname === 'light_spot' || e.classname === 'point_spotlight') {
      const coneDeg = Math.max(5, Math.min(85, Number(e.props._cone ?? '45') || 45));
      const len = Number(e.props.spotlightlength ?? '280') || 280;
      const r = Math.tan(THREE.MathUtils.degToRad(coneDeg)) * len;
      const geo = new THREE.WireframeGeometry(new THREE.ConeGeometry(r, len, 12, 1, true));
      geo.translate(0, -len / 2, 0);
      const m = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xffd23c, transparent: true, opacity: 0.35, depthWrite: false }));
      m.position.set(...e.pos);
      const p = Number(e.props.pitch ?? '-90');
      const ang = (e.props.angles ?? '0 0 0').trim().split(/\s+/).map(Number);
      m.rotation.order = 'YXZ';
      m.rotation.set(THREE.MathUtils.degToRad((Number.isFinite(p) ? p : -90) + 90), THREE.MathUtils.degToRad(ang[1] || 0), 0);
      m.raycast = () => {};
      this.lightGizmoGroup.add(m);
    }
  }

  // ---------- Cordon Bounds ----------

  private syncCordonVisual(): void {
    const c = this.cordon;
    if (!c || !c.active) {
      this.cordonMesh.visible = false;
      return;
    }
    this.cordonMesh.visible = true;
    this.cordonMesh.position.set((c.lo[0] + c.hi[0]) / 2, (c.lo[1] + c.hi[1]) / 2, (c.lo[2] + c.hi[2]) / 2);
    this.cordonMesh.scale.set(
      Math.max(16, c.hi[0] - c.lo[0]),
      Math.max(16, c.hi[1] - c.lo[1]),
      Math.max(16, c.hi[2] - c.lo[2])
    );
  }

  setCordonFromSelection(pad = 64): CordonBox | null {
    const bb = this.selectionBounds() ?? this.allBounds();
    const lo: V3 = bb ? [snapTo(bb.lo[0] - pad, 32), snapTo(bb.lo[1] - 32, 32), snapTo(bb.lo[2] - pad, 32)] : [-512, -64, -512];
    const hi: V3 = bb ? [snapTo(bb.hi[0] + pad, 32), snapTo(bb.hi[1] + pad, 32), snapTo(bb.hi[2] + pad, 32)] : [512, 384, 512];
    const next: CordonBox = { lo, hi, active: true };
    this.doc.transact(() => this.meta.set('cordon', JSON.stringify(next)));
    return next;
  }

  toggleCordon(): boolean {
    const cur = this.cordon;
    if (!cur) {
      this.setCordonFromSelection(64);
      return true;
    }
    const next: CordonBox = { ...cur, active: !cur.active };
    this.doc.transact(() => this.meta.set('cordon', JSON.stringify(next)));
    return next.active;
  }

  clearCordon(): void {
    this.doc.transact(() => this.meta.delete('cordon'));
  }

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
    this.tc.setRotationSnap(THREE.MathUtils.degToRad(g <= 4 ? 5 : 15));
    this.buildGrids();
    this.onEvent();
  }

  setMode(m: Mode): void {
    this.mode = m;
    if (this.tool !== 'select') this.setTool('select');
    this.refreshGizmo();
    this.onEvent();
  }

  setTool(t: Tool): void {
    this.tool = t;
    this.cancelDraw();
    this.cancelClip();
    this.clearRuler();
    this.cancelVertexDrag();
    this.ladderDrag = null;
    this.sculpting = null;
    this.canvas.style.cursor = t === 'select' ? '' : 'crosshair';
    this.refreshGizmo();
    this.onEvent();
  }

  setUseRealTextures(on: boolean): void {
    this.useRealTextures = on;
    for (const [name, mat] of this.mats) {
      if (on) {
        const key = name.toUpperCase();
        const cached = this.realTexMap.get(key);
        if (cached) {
          mat.uniforms.map.value = cached;
          mat.needsUpdate = true;
          const uvM = this.uvMats.get(key);
          if (uvM) {
            uvM.uniforms.map.value = cached;
            uvM.needsUpdate = true;
          }
          for (const [lk, litM] of this.litMats) {
            if (lk === key || lk === `${key}::VC`) {
              litM.map = cached;
              litM.needsUpdate = true;
            }
          }
        } else this.requestRealTexture(name);
      } else if (mat.userData.fallbackMap) {
        mat.uniforms.map.value = mat.userData.fallbackMap;
        mat.needsUpdate = true;
        const uvM = this.uvMats.get(name.toUpperCase());
        if (uvM && uvM.userData.fallbackMap) {
          uvM.uniforms.map.value = uvM.userData.fallbackMap;
          uvM.needsUpdate = true;
        }
        const keyUp = name.toUpperCase();
        for (const [lk, litM] of this.litMats) {
          if ((lk === keyUp || lk === `${keyUp}::VC`) && mat.userData.fallbackMap) {
            litM.map = mat.userData.fallbackMap;
            litM.needsUpdate = true;
          }
        }
      }
    }
    this.onEvent();
  }

  setLitPreview(on: boolean): void {
    this.litPreview = on;
    this.litGroup.visible = on;
    this.litDirty = true;
    if (on) this.rebuildLitLights();
    this.brushes.forEach((b) => this.applyBrush(b));
    this.onEvent();
  }

  setSculptMode(mode: 'height' | 'blend'): void {
    this.sculptMode = mode;
    this.onEvent();
  }

  focusPoint(threePos: V3, dist = 256): void {
    const dir = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    this.persp.position.set(threePos[0] - dir.x * dist, threePos[1] - dir.y * dist, threePos[2] - dir.z * dist);
    this.applyLook();
  }

  add3DSkybox(): number {
    const res = build3DSkyboxShell(this.getScene(), 16);
    this.doc.transact(() => {
      for (const b of res.brushes) this.brushes.set(b.id, b);
      for (const e of res.entities) this.entities.set(e.id, e);
    });
    this.select(res.entities.map((e) => e.id), 'set', false);
    this.frameSelected();
    return res.brushes.length + res.entities.length;
  }

  addHintSkipCut(): string {
    const pos = this.spawnPos([16, 128, 128], true);
    const b = makeHintSkipBrush(pos, [16, 128, 128], 0);
    this.doc.transact(() => this.brushes.set(b.id, b));
    this.select(b.id, 'set', false);
    return b.id;
  }

  private rebuildLitLights(): void {
    this.litDirty = false;
    while (this.litGroup.children.length) {
      this.litGroup.remove(this.litGroup.children[0]);
    }
    if (!this.litPreview) return;
    let count = 0;
    this.litGroup.add(new THREE.HemisphereLight(0x8fa6c2, 0x262930, 0.42));
    this.entities.forEach((e) => {
      if (count > 24) return;
      if (e.classname === 'light' || e.classname === 'light_spot') {
        const nums = (e.props._light ?? '255 255 255 300').trim().split(/\s+/).map(Number);
        const r = (Number.isFinite(nums[0]) ? nums[0] : 255) / 255;
        const g = (Number.isFinite(nums[1]) ? nums[1] : 255) / 255;
        const b = (Number.isFinite(nums[2]) ? nums[2] : 255) / 255;
        const br = Number.isFinite(nums[3]) ? nums[3] : 300;
        const intensity = Math.max(0.4, Math.min(8, br / 130));
        const dist = Math.max(360, br * 3.5);
        if (e.classname === 'light_spot') {
          const sl = new THREE.SpotLight(new THREE.Color(r, g, b), intensity * 1.6, dist, Math.PI / 3, 0.38, 1.1);
          sl.position.set(...e.pos);
          const p = ((Number(e.props.pitch ?? '-90') || -90) * Math.PI) / 180;
          const a = (e.props.angles ?? '0 0 0').trim().split(/\s+/).map(Number);
          const y = ((Number.isFinite(a[1]) ? a[1] : 0) * Math.PI) / 180;
          const tgt = new THREE.Object3D();
          tgt.position.set(e.pos[0] + Math.cos(p) * Math.cos(y) * 120, e.pos[1] + Math.sin(p) * 120, e.pos[2] - Math.cos(p) * Math.sin(y) * 120);
          sl.target = tgt;
          this.litGroup.add(sl, tgt);
        } else {
          const pl = new THREE.PointLight(new THREE.Color(r, g, b), intensity, dist, 1.1);
          pl.position.set(...e.pos);
          this.litGroup.add(pl);
        }
        count++;
      } else if (e.classname === 'light_environment') {
        const nums = (e.props._light ?? '255 245 225 250').trim().split(/\s+/).map(Number);
        const sun = new THREE.DirectionalLight(new THREE.Color((nums[0] || 255) / 255, (nums[1] || 245) / 255, (nums[2] || 225) / 255), Math.max(0.6, Math.min(2.2, (nums[3] || 250) / 160)));
        const p = ((Number(e.props.pitch ?? '-45') || -45) * Math.PI) / 180;
        const a = (e.props.angles ?? '0 30 0').trim().split(/\s+/).map(Number);
        const y = ((Number.isFinite(a[1]) ? a[1] : 30) * Math.PI) / 180;
        sun.position.set(-Math.cos(p) * Math.cos(y) * 600, Math.max(120, -Math.sin(p) * 600), Math.cos(p) * Math.sin(y) * 600);
        this.litGroup.add(sun);
        count++;
      }
    });
  }

  refreshRealTextures(): void {
    for (const tex of this.realTexMap.values()) tex?.dispose();
    this.realTexMap.clear();
    this.texPending.clear();
    this.setUseRealTextures(this.useRealTextures);
  }

  private requestRealTexture(name: string): void {
    if (!this.useRealTextures || !this.textureLoader) return;
    const key = name.toUpperCase();
    if (key.startsWith('TOOLS/') || key === 'LIGHTS/WHITE001') return;
    if (this.realTexMap.has(key) || this.texPending.has(key)) return;
    this.texPending.add(key);
    this.textureLoader(key.toLowerCase())
      .then((th) => {
        this.texPending.delete(key);
        if (!th || !th.w || !th.h || !th.data?.length) {
          this.realTexMap.set(key, null);
          return;
        }
        const tex = new THREE.DataTexture(new Uint8Array(th.data), th.w, th.h, THREE.RGBAFormat);
        tex.flipY = true;
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = true;
        tex.anisotropy = 8;
        tex.needsUpdate = true;
        this.realTexMap.set(key, tex);
        if (this.useRealTextures) {
          for (const [mName, m] of this.mats) {
            if (mName.toUpperCase() === key) {
              m.uniforms.map.value = tex;
              m.needsUpdate = true;
            }
          }
          const uvM = this.uvMats.get(key);
          if (uvM) {
            uvM.uniforms.map.value = tex;
            uvM.needsUpdate = true;
          }
          for (const [lk, litM] of this.litMats) {
            if (lk === key || lk === `${key}::VC`) {
              litM.map = tex;
              litM.needsUpdate = true;
            }
          }
        }
      })
      .catch(() => {
        this.texPending.delete(key);
        this.realTexMap.set(key, null);
      });
  }

  autoNodraw(): number {
    const res = autoNodrawOccluded(this.getScene());
    if (!res.patches.length) return 0;
    this.doc.transact(() => {
      for (const p of res.patches) {
        const b = this.brushes.get(p.id);
        if (b && !b.locked) this.brushes.set(p.id, { ...b, faceMats: p.faceMats });
      }
    });
    return res.changedFaces;
  }

  generateNavNodes(spacing = 256): number {
    const nodes = generateInfoNodes(this.getScene(), spacing);
    if (!nodes.length) return 0;
    this.doc.transact(() => {
      for (const n of nodes) this.entities.set(n.id, n);
    });
    this.select(nodes.map((n) => n.id), 'set', false);
    return nodes.length;
  }

  captureFrame(width: number, height: number, mode: 'png' | 'rgba'): string | Uint8Array {
    const w = Math.max(16, Math.min(2048, Math.round(width)));
    const h = Math.max(16, Math.min(2048, Math.round(height)));
    const tcHelper = this.tc.getHelper();
    const prevTc = tcHelper.visible;
    const prevFace = this.faceGroup.visible;
    const prevLad = this.ladderHandleGroup.visible;
    const prevVtx = this.vertexGroup.visible;
    const prevLink = this.linkGroup.visible;
    const prevAspect = this.persp.aspect;
    tcHelper.visible = false;
    this.faceGroup.visible = false;
    this.ladderHandleGroup.visible = false;
    this.vertexGroup.visible = false;
    this.linkGroup.visible = false;
    this.setGridForPane('persp');
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.renderer.render(this.scene, this.persp);

    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d')!;
    ctx.drawImage(this.canvas, 0, 0, w, h);

    this.persp.aspect = prevAspect;
    this.persp.updateProjectionMatrix();
    tcHelper.visible = prevTc;
    this.faceGroup.visible = prevFace;
    this.ladderHandleGroup.visible = prevLad;
    this.vertexGroup.visible = prevVtx;
    this.linkGroup.visible = prevLink;

    if (mode === 'png') return out.toDataURL('image/png');
    const img = ctx.getImageData(0, 0, w, h);
    return new Uint8Array(img.data.buffer.slice(0));
  }

  cycleClipMode(): ClipMode {
    this.clipMode = this.clipMode === 'both' ? 'back' : this.clipMode === 'back' ? 'front' : 'both';
    this.onEvent();
    return this.clipMode;
  }

  setWire(on: boolean): void {
    this.wire = on;
    for (const m of this.mats.values()) m.visible = !on;
    for (const m of this.uvMats.values()) m.visible = !on;
    for (const m of this.litMats.values()) m.visible = !on;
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
    this.cancelClip();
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

  releaseInputLock(): void {
    this.keys.clear();
    this.cancelDraw();
    this.cancelClip();
    this.sculpting = null;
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
    if (!b || b.ent || b.disp) return false;
    if (effectiveMaterial(b) === SKY_MAT && b.pos[1] > 64) return true;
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

  // ---------- Custom User Prefabs ----------

  getUserPrefabs(): UserPrefab[] {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(USER_PREFABS_KEY) : null;
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  saveSelectionAsPrefab(name: string): UserPrefab | null {
    const clean = name.trim().slice(0, 48);
    if (!clean) return null;
    const brushes = this.selectedBrushes;
    const entities = this.selectedEntities;
    if (!brushes.length && !entities.length) return null;
    const list = this.getUserPrefabs();
    const entry: UserPrefab = {
      id: `user_${uid()}`,
      name: clean,
      brushes: JSON.parse(JSON.stringify(brushes)),
      entities: JSON.parse(JSON.stringify(entities))
    };
    list.unshift(entry);
    try {
      localStorage.setItem(USER_PREFABS_KEY, JSON.stringify(list.slice(0, 40)));
    } catch {
      /* ignore quota */
    }
    return entry;
  }

  deleteUserPrefab(id: string): void {
    const list = this.getUserPrefabs().filter((p) => p.id !== id);
    try {
      localStorage.setItem(USER_PREFABS_KEY, JSON.stringify(list));
    } catch {
      /* ignore */
    }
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
    const pos = this.spawnPos(size, true);
    const baseProps = { ...def.props, ...(extraProps ?? {}) };
    const props = classname === 'func_useableladder' && !extraProps?.point0 && !extraProps?.point1
      ? shiftEntPoints(baseProps, pos[0], pos[1], pos[2])
      : baseProps;
    this.doc.transact(() =>
      this.entities.set(id, {
        id,
        classname,
        size,
        pos,
        props,
        outputs: ''
      })
    );
    this.select(id);
    return id;
  }

  insertPrefab(prefabId: string): boolean {
    let built: { brushes: Brush[]; entities: Entity[] } | null = null;
    const def = PREFABS.find((p) => p.id === prefabId);
    if (def) {
      built = def.build();
    } else {
      const user = this.getUserPrefabs().find((p) => p.id === prefabId);
      if (user) built = { brushes: user.brushes, entities: user.entities };
    }
    if (!built) return false;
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
      for (const b of built!.brushes) {
        const id = uid();
        const group = mapGroup(b.group);
        this.brushes.set(id, { ...b, id, pos: [b.pos[0] + dx, b.pos[1] + dy, b.pos[2] + dz], ...(group ? { group } : {}) });
        made.push(id);
      }
      for (const e of built!.entities) {
        const id = uid();
        const group = mapGroup(e.group);
        this.entities.set(id, {
          ...e,
          id,
          pos: [e.pos[0] + dx, e.pos[1] + dy, e.pos[2] + dz],
          props: shiftEntPoints(e.props, dx, dy, dz),
          ...(group ? { group } : {})
        });
        made.push(id);
      }
    });
    this.select(made, 'set', false);
    return true;
  }

  // ---------- Hammer Clipping Tool (Plane Slicer) ----------

  clipSelectedByPlane(planeNormal: V3, planeDist: number, mode: ClipMode = this.clipMode): number {
    const targets = this.selectedBrushes.filter((b) => !b.locked);
    if (!targets.length) return 0;
    const negN: V3 = [-planeNormal[0], -planeNormal[1], -planeNormal[2]];
    const replacements: { removeId: string; add: Brush[] }[] = [];

    for (const b of targets) {
      const ws = worldSolidForBrush(b);
      const sBack = clipWorldSolid(ws, planeNormal, planeDist);
      const sFront = clipWorldSolid(ws, negN, -planeDist);
      // Only slice brushes actually intersected by the cutting plane
      if (!sBack || !sFront) continue;
      const keep = mode === 'both' ? [sBack, sFront] : mode === 'back' ? [sBack] : [sFront];
      const pieces: Brush[] = [];
      for (const s of keep) {
        const norm = solidToNormalizedPolys(s);
        if (!norm) continue;
        const { rot: _r, disp: _d, faceMats: _fm, ...rest } = b;
        pieces.push({
          ...rest,
          id: uid(),
          shape: 'box',
          pos: norm.pos,
          size: norm.size,
          polys: norm.polys
        });
      }
      if (pieces.length) replacements.push({ removeId: b.id, add: pieces });
    }

    if (!replacements.length) return 0;
    const created: string[] = [];
    this.doc.transact(() => {
      for (const r of replacements) {
        this.brushes.delete(r.removeId);
        for (const nb of r.add) {
          this.brushes.set(nb.id, nb);
          created.push(nb.id);
        }
      }
    });
    this.select(created, 'set', false);
    return replacements.length;
  }

  // ---------- Per-Face Texturing & Displacement Terrain ----------

  nodrawOtherFaces(brushId: string, keepFaceIdx: number): void {
    const b = this.brushes.get(brushId);
    if (!b || b.locked) return;
    const fc = solidForBrush(b).faces.length;
    const keepMat = b.faceMats?.[keepFaceIdx] ?? effectiveMaterial(b);
    const faceMats: Record<number, string> = {};
    for (let i = 0; i < fc; i++) faceMats[i] = i === keepFaceIdx ? keepMat : NODRAW_MAT;
    this.updateBrush(brushId, { material: NODRAW_MAT, faceMats });
  }

  clearFaceMaterials(brushIds?: string[]): void {
    const list = brushIds ? brushIds.map((id) => this.brushes.get(id)).filter((b): b is Brush => !!b) : this.selectedBrushes;
    if (!list.length) return;
    this.doc.transact(() => {
      for (const b of list) {
        if (b.locked || !b.faceMats) continue;
        const { faceMats: _fm, ...rest } = b;
        this.brushes.set(b.id, rest);
      }
    });
  }

  applyDisplacementToSelected(power: 2 | 3, preset: DispPreset = 'flat', amp = 48): number {
    const list = this.selectedBrushes.filter((b) => !b.locked && b.shape === 'box' && !b.polys && !b.ent);
    if (!list.length) return 0;
    this.doc.transact(() => {
      for (const b of list) {
        const { rot: _r, ...rest } = b;
        this.brushes.set(b.id, { ...rest, disp: makeDisplacement(power, preset, amp) });
      }
    });
    return list.length;
  }

  removeDisplacementFromSelected(): number {
    const list = this.selectedBrushes.filter((b) => !b.locked && !!b.disp);
    if (!list.length) return 0;
    this.doc.transact(() => {
      for (const b of list) {
        const { disp: _d, ...rest } = b;
        this.brushes.set(b.id, rest);
      }
    });
    return list.length;
  }

  resetRotationSelected(): void {
    const list = this.selectedBrushes.filter((b) => !b.locked && hasNonZeroRot(b.rot));
    if (!list.length) return;
    this.doc.transact(() => {
      for (const b of list) {
        const { rot: _r, ...rest } = b;
        this.brushes.set(b.id, rest);
      }
    });
    this.refreshGizmo();
  }

  setBrushEntity(classname: string | null): void {
    const list = this.selectedBrushes.filter((b) => !b.locked);
    if (!list.length) return;
    const sharedGroup = classname && list.length > 1 ? (list[0].group ?? uid()) : undefined;
    this.doc.transact(() => {
      for (const b of list) {
        const { ent: _old, disp: _disp, ...rest } = b;
        const ent: BrushEnt | undefined = classname
          ? {
              classname,
              props: { ...defOf(classname, true).props, ...(b.ent?.classname === classname ? b.ent.props : {}) },
              outputs: b.ent?.outputs ?? ''
            }
          : undefined;
        const next: Brush = ent ? { ...rest, ent, ...(sharedGroup ? { group: sharedGroup } : {}) } : { ...rest, ...(b.disp ? { disp: b.disp } : {}) };
        this.brushes.set(b.id, next);
      }
    });
  }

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

  loadStarterTemplate(kind: StarterMapKind, title?: string): void {
    const sc = buildStarterScene(kind, title);
    this.loadScene(sc);
  }

  sealedRoom(): void {
    const sc = buildStarterScene('room');
    this.doc.transact(() => {
      for (const b of sc.brushes) this.brushes.set(b.id, b);
      for (const e of sc.entities) this.entities.set(e.id, e);
    });
    this.select(null);
  }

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

  carveWithSelection(): number {
    const cutters = this.selectedBrushes.filter((b) => !b.locked && !b.polys && !hasNonZeroRot(b.rot));
    if (!cutters.length) return 0;
    const cutterIds = new Set(cutters.map((b) => b.id));
    let targets = [...this.brushes.values()].filter(
      (b) => !cutterIds.has(b.id) && b.shape === 'box' && !b.polys && !hasNonZeroRot(b.rot) && !b.disp && !b.ent && !b.locked
    );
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

  splitSelected(sourceAxis: 'x' | 'y' | 'z'): number {
    const axis: 0 | 1 | 2 = sourceAxis === 'x' ? 0 : sourceAxis === 'z' ? 1 : 2;
    let n = 0;
    const made: string[] = [];
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.locked) continue;
        if (b.polys || hasNonZeroRot(b.rot)) {
          // Exact 3D plane split through brush center for custom/rotated solids
          const ws = worldSolidForBrush(b);
          const nrm: V3 = [0, 0, 0];
          nrm[axis] = 1;
          const neg: V3 = [0, 0, 0];
          neg[axis] = -1;
          const d = snapTo(b.pos[axis], this.snap);
          const sA = clipWorldSolid(ws, nrm, d);
          const sB = clipWorldSolid(ws, neg, -d);
          if (!sA || !sB) continue;
          const nA = solidToNormalizedPolys(sA);
          const nB = solidToNormalizedPolys(sB);
          if (!nA || !nB) continue;
          this.brushes.delete(b.id);
          const { rot: _r, disp: _d, faceMats: _fm, ...rest } = b;
          for (const np of [nA, nB]) {
            const id = uid();
            this.brushes.set(id, { ...rest, id, shape: 'box', pos: np.pos, size: np.size, polys: np.polys });
            made.push(id);
          }
          n++;
          continue;
        }
        if (b.shape !== 'box') continue;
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

  archSelected(pillarW = 32, bevel = 32): number {
    let n = 0;
    const made: string[] = [];
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.shape !== 'box' || b.polys || b.ent || b.locked) continue;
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

  flipSelected(sourceAxis: 'x' | 'y' | 'z'): void {
    const bb = this.selectionBounds();
    if (!bb) return;
    const axis: 0 | 1 | 2 = sourceAxis === 'x' ? 0 : sourceAxis === 'z' ? 1 : 2;
    const center = (bb.lo[axis] + bb.hi[axis]) / 2;
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.locked) continue;
        if (b.polys || hasNonZeroRot(b.rot)) {
          const ws = worldSolidForBrush(b);
          const mirVerts: V3[] = ws.verts.map((v) => {
            const c: V3 = [v[0], v[1], v[2]];
            c[axis] = 2 * center - c[axis];
            return c;
          });
          const norm = solidToNormalizedPolys({ verts: mirVerts, faces: orient(mirVerts, ws.faces) });
          if (norm) {
            const { rot: _r, ...rest } = b;
            this.brushes.set(b.id, { ...rest, pos: norm.pos, size: norm.size, polys: norm.polys });
          }
          continue;
        }
        const pos: V3 = [...b.pos];
        pos[axis] = 2 * center - pos[axis];
        this.brushes.set(b.id, { ...b, pos, shape: flipShape(b.shape, axis) });
      }
      for (const e of this.selectedEntities) {
        if (e.locked) continue;
        const pos: V3 = [...e.pos];
        pos[axis] = 2 * center - pos[axis];
        let props = { ...e.props };
        if (props.angles && axis !== 1) {
          const a = props.angles.trim().split(/\s+/).map(Number);
          if (a.length === 3 && a.every(Number.isFinite)) {
            a[1] = (((sourceAxis === 'x' ? 180 - a[1] : -a[1]) % 360) + 360) % 360;
            props.angles = a.join(' ');
          }
        }
        props = transformEntPoints(props, (p) => {
          const np: V3 = [...p];
          np[axis] = 2 * center - np[axis];
          return np;
        });
        this.entities.set(e.id, { ...e, pos, props });
      }
    });
  }

  snapSelectedToGrid(): void {
    if (!this.selected.size) return;
    const g = this.snap;
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.locked) continue;
        if (hasNonZeroRot(b.rot)) {
          this.brushes.set(b.id, { ...b, pos: b.pos.map((v) => snapTo(v, g)) as V3 });
        } else {
          const s = snapPartToGrid(b, g);
          this.brushes.set(b.id, { ...b, pos: s.pos, size: s.size });
        }
      }
      for (const e of this.selectedEntities) {
        if (e.locked) continue;
        const nPos = e.pos.map((v) => snapTo(v, g)) as V3;
        const props = shiftEntPoints(e.props, nPos[0] - e.pos[0], nPos[1] - e.pos[1], nPos[2] - e.pos[2]);
        this.entities.set(e.id, { ...e, pos: nPos, props });
      }
    });
    this.refreshGizmo();
  }

  arraySelected(count: number, offsetSource: V3): number {
    const n = Math.max(1, Math.min(64, Math.floor(count)));
    if (!this.selected.size) return 0;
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
          const dx = step[0] * k;
          const dy = step[1] * k;
          const dz = step[2] * k;
          this.entities.set(nid, {
            ...e,
            id: nid,
            pos: [e.pos[0] + dx, e.pos[1] + dy, e.pos[2] + dz],
            ...(group ? { group } : {}),
            props: shiftEntPoints({ ...e.props }, dx, dy, dz)
          });
          made.push(nid);
        }
      }
    });
    this.select(made, 'set', false);
    return made.length;
  }

  replaceMaterial(fromMat: string, toMat: string, onlySelected = false): number {
    const src = fromMat.trim().toUpperCase();
    const dst = toMat.trim();
    if (!src || !dst) return 0;
    const pool = onlySelected && this.selectedBrushes.length ? this.selectedBrushes : [...this.brushes.values()];
    let count = 0;
    this.doc.transact(() => {
      for (const b of pool) {
        let hit = false;
        let nextMat = b.material;
        if (b.material.toUpperCase() === src) {
          nextMat = dst;
          hit = true;
        }
        let nextFaces = b.faceMats;
        if (b.faceMats) {
          const fm: Record<number, string> = { ...b.faceMats };
          for (const [k, v] of Object.entries(fm)) {
            if (v.toUpperCase() === src) {
              fm[Number(k)] = dst;
              hit = true;
            }
          }
          nextFaces = fm;
        }
        if (hit) {
          this.brushes.set(b.id, { ...b, material: nextMat, ...(nextFaces ? { faceMats: nextFaces } : {}) });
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
            props: shiftEntPoints({ ...e.props }, off, 0, off)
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

  copySelected(): string {
    const brushes = this.selectedBrushes;
    const entities = this.selectedEntities;
    this.clip = brushes.length || entities.length ? JSON.stringify({ srcoop: 2, brushes, entities }) : '';
    return this.clip;
  }

  pasteText(text: string): boolean {
    let data: { srcoop?: number; brushes?: unknown[]; entities?: unknown[] };
    try {
      data = JSON.parse(text || this.clip);
    } catch {
      // not the editor's own clipboard JSON: maybe the text map format (SrcText)
      if (text && looksLikeTextMap(text)) {
        const r = parseTextMap(text);
        const done = this.insertParsed(r.brushes, r.entities, true, false, r.meta);
        this.onTextPaste({ brushes: r.brushes.length, entities: r.entities.length, warnings: r.warnings, errors: r.errors, inserted: done });
        return done;
      }
      return false;
    }
    if (!data || data.srcoop !== 2) return false;
    let sc: SceneData;
    try {
      sc = normalizeScene({ brushes: data.brushes ?? [], entities: data.entities ?? [] });
    } catch {
      return false;
    }
    return this.insertParsed(sc.brushes, sc.entities, true);
  }

  /** Adds already validated parts as new objects (fresh ids/groups). `atView` re-centres them on the camera target. */
  insertParsed(brushes: Brush[], entities: Entity[], atView: boolean, frame = false, meta?: Partial<SceneData['meta']>): boolean {
    const all: Part[] = [...brushes, ...entities];
    const bb = boundsOf(all);
    const hasMeta = !!(meta?.skyname || meta?.title);
    if (!bb && !hasMeta) return false;
    let dx = 0;
    let dz = 0;
    if (atView && bb) {
      const target = this.spawnPos([0, 0, 0], true);
      const g = this.snap;
      dx = snapTo(target[0] - (bb.lo[0] + bb.hi[0]) / 2, g);
      dz = snapTo(target[2] - (bb.lo[2] + bb.hi[2]) / 2, g);
    }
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
      if (meta?.skyname && /^[\w-]{1,64}$/.test(meta.skyname)) this.meta.set('skyname', meta.skyname);
      if (meta?.title) this.meta.set('title', meta.title.replace(/["\r\n]/g, '').trim().slice(0, 128));
      for (const b of brushes) {
        const id = uid();
        const group = mapGroup(b.group);
        this.brushes.set(id, { ...b, id, pos: [b.pos[0] + dx, b.pos[1], b.pos[2] + dz], ...(group ? { group } : {}) });
        made.push(id);
      }
      for (const e of entities) {
        const id = uid();
        const group = mapGroup(e.group);
        this.entities.set(id, {
          ...e,
          id,
          pos: [e.pos[0] + dx, e.pos[1], e.pos[2] + dz],
          props: shiftEntPoints(e.props, dx, 0, dz),
          ...(group ? { group } : {})
        });
        made.push(id);
      }
    });
    if (made.length) {
      this.select(made, 'set', false);
      if (frame) this.frameSelected();
    }
    return true;
  }

  hollowSelected(thickness: number, mode: HollowMode = 'closed'): number {
    let n = 0;
    const made: string[] = [];
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.shape !== 'box' || b.polys || b.ent || b.locked) continue;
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

  stairsSelected(dir: number, stepHeight: number, withPlayerClip = false): number {
    let n = 0;
    const made: string[] = [];
    const three = dir === 1 ? 3 : dir === 3 ? 1 : dir;
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) {
        if (b.shape !== 'box' || b.polys || b.ent || b.locked) continue;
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
        if (b.polys || hasNonZeroRot(b.rot)) {
          const rPos = rotateBox90(b.pos, [0, 0, 0], pivot, steps).pos;
          const qRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (steps * Math.PI) / 2);
          const curE = new THREE.Euler(
            THREE.MathUtils.degToRad(b.rot?.[0] ?? 0),
            THREE.MathUtils.degToRad(b.rot?.[1] ?? 0),
            THREE.MathUtils.degToRad(b.rot?.[2] ?? 0),
            'YXZ'
          );
          const curQ = new THREE.Quaternion().setFromEuler(curE);
          curQ.premultiply(qRot);
          const outE = new THREE.Euler().setFromQuaternion(curQ, 'YXZ');
          const rot: V3 = [
            qDeg(THREE.MathUtils.radToDeg(outE.x)),
            qDeg(THREE.MathUtils.radToDeg(outE.y)),
            qDeg(THREE.MathUtils.radToDeg(outE.z))
          ];
          const { rot: _old, ...rest } = b;
          this.brushes.set(b.id, hasNonZeroRot(rot) ? { ...rest, pos: rPos, rot } : { ...rest, pos: rPos });
          continue;
        }
        const r = rotateBox90(b.pos, b.size, pivot, steps);
        this.brushes.set(b.id, { ...b, pos: r.pos, size: r.size, shape: rotateShape(b.shape, steps) });
      }
      for (const e of this.selectedEntities) {
        if (e.locked) continue;
        const r = rotateBox90(e.pos, e.size, pivot, steps);
        let props = { ...e.props };
        if (props.angles) {
          const a = props.angles.trim().split(/\s+/).map(Number);
          if (a.length === 3 && a.every(Number.isFinite)) {
            a[1] = (((a[1] + 90 * steps) % 360) + 360) % 360;
            props.angles = a.join(' ');
          }
        }
        props = transformEntPoints(props, (p) => rotateBox90(p, [0, 0, 0], pivot, steps).pos);
        this.entities.set(e.id, { ...e, pos: r.pos, props });
      }
    });
  }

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
        else if (e) {
          const props = shiftEntPoints(e.props, d[0] * g, d[1] * g, d[2] * g);
          this.entities.set(id, { ...e, pos: mv(e.pos), props });
        }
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

  updateSelectedBrushes(patch: Partial<Brush>): void {
    this.doc.transact(() => {
      for (const b of this.selectedBrushes) this.brushes.set(b.id, { ...b, ...patch, id: b.id });
    });
  }

  updateSelectedEntities(patch: Partial<Entity>): void {
    this.doc.transact(() => {
      for (const e of this.selectedEntities) this.entities.set(e.id, { ...e, ...patch, id: e.id });
    });
  }

  getScene(): SceneData {
    const title = this.mapTitle;
    const cordon = this.cordon;
    const notes = this.stickyNotes;
    const cc = this.colorCorrection;
    return {
      version: 2,
      meta: {
        skyname: this.skyname,
        ...(title ? { title } : {}),
        ...(cordon ? { cordon } : {}),
        ...(notes.length ? { notes } : {}),
        ...(cc ? { colorCorrection: cc } : {})
      },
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
      if (d.meta?.cordon) this.meta.set('cordon', JSON.stringify(d.meta.cordon));
      else this.meta.delete('cordon');
      if (d.meta?.notes?.length) this.meta.set('notes', JSON.stringify(d.meta.notes));
      else this.meta.delete('notes');
      if (d.meta?.colorCorrection) this.meta.set('colorCorrection', JSON.stringify(d.meta.colorCorrection));
      else this.meta.delete('colorCorrection');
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
    this.lastPeersList = list;
    const alive = new Set(list.map((p) => p.id));
    for (const [id, a] of this.peers) {
      if (alive.has(id)) continue;
      this.scene.remove(a.group);
      (a.cone.material as THREE.Material).dispose();
      a.ray.geometry.dispose();
      (a.ray.material as THREE.Material).dispose();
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
        const rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -280)]);
        const ray = new THREE.Line(rayGeo, new THREE.LineBasicMaterial({ color: p.color, transparent: true, opacity: 0.45 }));
        cone.add(ray);
        const tag = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true }));
        tag.scale.set(96, 24, 1);
        tag.position.y = 26;
        tag.renderOrder = 10;
        group.add(cone, tag);
        this.scene.add(group);
        a = { group, cone, ray, tag, key: '' };
        this.peers.set(p.id, a);
      }
      const key = p.name + p.color;
      if (a.key !== key) {
        a.key = key;
        (a.cone.material as THREE.MeshBasicMaterial).color.set(p.color);
        (a.ray.material as THREE.LineBasicMaterial).color.set(p.color);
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
    const hull = new THREE.LineSegments(boxEdges, new THREE.LineBasicMaterial({ color: 0x43d17a, depthTest: false }));
    hull.scale.set(32, 72, 32);
    hull.position.y = 36;
    hull.renderOrder = 18;
    const bodyMat = new THREE.MeshBasicMaterial({ color: 0x43d17a, transparent: true, opacity: 0.25, depthWrite: false });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(11, 12, 54, 12), bodyMat);
    body.position.y = 27;
    const head = new THREE.Mesh(new THREE.SphereGeometry(8, 12, 10), bodyMat);
    head.position.y = 62;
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
      const col = active ? (this.selected.has(srcId) ? 0xffbe0b : 0x00f5d4) : 0x6b8cae;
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
      if (e.classname === 'path_track' && e.props.target) {
        for (const t of findTargets(e.props.target)) {
          const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...e.pos), new THREE.Vector3(...t.pos)]);
          const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x48bfe3, transparent: true, opacity: 0.85 }));
          line.renderOrder = 8;
          line.raycast = () => {};
          this.linkGroup.add(line);
        }
      }
      if ((e.classname === 'move_rope' || e.classname === 'keyframe_rope') && e.props.NextKey) {
        const slack = Math.max(0, Number(e.props.Slack ?? '25') || 25);
        for (const t of findTargets(e.props.NextKey)) {
          const mid: V3 = [(e.pos[0] + t.pos[0]) / 2, Math.min(e.pos[1], t.pos[1]) - slack, (e.pos[2] + t.pos[2]) / 2];
          const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(...e.pos), new THREE.Vector3(...mid), new THREE.Vector3(...t.pos));
          const geo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(16));
          const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.9 }));
          line.renderOrder = 8;
          line.raycast = () => {};
          this.linkGroup.add(line);
        }
      }
    });
    // AI Navigation info_node connectivity preview
    for (const [na, nb] of computeInfoNodeLinks(this.getScene())) {
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...na), new THREE.Vector3(...nb)]);
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x90be6d, transparent: true, opacity: 0.4 }));
      line.renderOrder = 4;
      line.raycast = () => {};
      this.linkGroup.add(line);
    }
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
    mat: THREE.Material | THREE.Material[],
    point: boolean,
    classname: string,
    geoKey: string,
    ownsGeo: boolean,
    faceCount: number
  ): Item {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.order = 'YXZ';
    mesh.userData.id = id;
    const edges = new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: EDGE }));
    const fill = new THREE.Mesh(geo, fillMat);
    fill.visible = false;
    fill.raycast = () => {};
    mesh.add(edges, fill);
    const it: Item = { kind, point, classname, geoKey, ownsGeo, faceCount, mesh, edges, fill };
    this.items.set(id, it);
    mesh.visible = this.isItemVisible(id);
    this.scene.add(mesh);
    this.paintItem(id, it);
    return it;
  }

  private matFor(name: string, useAttrUv = false, vertexColors = false): THREE.Material {
    const key = name.toUpperCase();
    const base = this.mats.get(name) ?? this.mats.get(key) ?? (() => {
      let hash = 0;
      for (const ch of name.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
      const m = makeMaterial(`hsl(${hash % 360}, 32%, 46%)`, 1, 'grid', false);
      m.visible = !this.wire;
      this.mats.set(name, m);
      return m;
    })();
    this.requestRealTexture(name);
    if (this.litPreview && !key.startsWith('TOOLS/')) {
      const lk = vertexColors ? `${key}::VC` : key;
      let lm = this.litMats.get(lk);
      if (!lm) {
        const tex = (this.useRealTextures ? this.realTexMap.get(key) : null) ?? (base.userData.fallbackMap as THREE.Texture);
        const alpha = Number(base.uniforms.alpha?.value ?? 1);
        lm = new THREE.MeshLambertMaterial({
          map: tex,
          transparent: alpha < 1,
          opacity: alpha,
          vertexColors
        });
        this.litMats.set(lk, lm);
      }
      lm.visible = !this.wire;
      return lm;
    }
    if (useAttrUv) {
      let um = this.uvMats.get(key);
      if (!um) {
        const spec = TEX[key];
        um = makeMaterial(spec?.[0] ?? '#808080', spec?.[1] ?? 1, spec?.[2] ?? 'grid', true);
        const real = this.useRealTextures ? this.realTexMap.get(key) : null;
        if (real) um.uniforms.map.value = real;
        this.uvMats.set(key, um);
      }
      um.visible = !this.wire;
      return um;
    }
    base.visible = !this.wire;
    return base;
  }

  private brushMaterials(b: Brush, faceCount: number): THREE.Material | THREE.Material[] {
    const defMat = effectiveMaterial(b);
    const useAttrUv = hasCustomUv(b);
    const hasFaceMats = !!b.faceMats && Object.keys(b.faceMats).length > 0;
    const hasDisp = !!b.disp && b.shape === 'box' && !b.polys;
    if (!hasFaceMats && !hasDisp) return this.matFor(defMat, useAttrUv, false);
    const arr: THREE.Material[] = [];
    for (let fi = 0; fi < faceCount; fi++) {
      const mName = b.faceMats?.[fi] ?? (hasDisp && fi !== 3 ? NODRAW_MAT : defMat);
      arr.push(this.matFor(mName, useAttrUv, hasDisp && fi === 3));
    }
    return arr;
  }

  private applyBrush(b: Brush): void {
    const gKey = brushGeoKey(b);
    let it = this.items.get(b.id);
    if (it && (it.kind !== 'brush' || it.geoKey !== gKey)) {
      this.removeItem(b.id, true);
      it = undefined;
    }
    if (!it) {
      let sg: SolidGeoEntry;
      let ownsGeo = false;
      const uvArg = hasCustomUv(b) ? b : undefined;
      if (b.polys && b.polys.length >= 4) {
        sg = buildGeoFromSolid(solidForBrush(b), 3, uvArg);
        ownsGeo = true;
      } else if (b.disp && (b.shape ?? 'box') === 'box') {
        sg = buildDispGeo(b);
        ownsGeo = true;
      } else if (uvArg) {
        sg = buildGeoFromSolid(solidFor(b.shape ?? 'box'), 5, uvArg);
        ownsGeo = true;
      } else {
        sg = shapeGeo(b.shape ?? 'box');
      }
      const mat = this.brushMaterials(b, sg.faceCount);
      it = this.createItem(b.id, 'brush', sg.geo, sg.edges, mat, false, 'brush', gKey, ownsGeo, sg.faceCount);
    } else {
      it.mesh.material = this.brushMaterials(b, it.faceCount);
    }
    it.classname = b.ent?.classname ?? 'brush';
    it.mesh.position.set(...b.pos);
    it.mesh.scale.set(...b.size);
    const rot = b.rot ?? [0, 0, 0];
    it.mesh.rotation.order = 'YXZ';
    it.mesh.rotation.set(
      THREE.MathUtils.degToRad(rot[0]),
      THREE.MathUtils.degToRad(rot[1]),
      THREE.MathUtils.degToRad(rot[2])
    );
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
      const geo = def.shape === 'sphere' ? sphereGeo : unitBoxGeo;
      it = this.createItem(
        e.id,
        'entity',
        geo,
        boxEdges,
        new THREE.MeshBasicMaterial({ color: def.color }),
        true,
        e.classname,
        'point',
        false,
        1
      );
      if (def.arrow) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 3, 0, 0], 3));
        it.arrow = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: def.color, depthTest: false }));
        it.arrow.renderOrder = 5;
        it.mesh.add(it.arrow);
      }
      if (e.classname === 'func_useableladder') {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(18), 3));
        it.ladderLine = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffd166, depthTest: false }));
        it.ladderLine.renderOrder = 5;
        it.mesh.add(it.ladderLine);
      }
    }
    if (it.arrow) {
      const d = sourceAnglesToDir(e.props.angles);
      const attr = it.arrow.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(1, d.x * 3, d.y * 3, d.z * 3);
      attr.needsUpdate = true;
    }
    if (it.ladderLine) {
      const p0s = parseSourceVec(e.props.point0);
      const p1s = parseSourceVec(e.props.point1);
      const a = p0s ? fromSource(p0s) : ([e.pos[0], e.pos[1] - 64, e.pos[2]] as V3);
      const b = p1s ? fromSource(p1s) : ([e.pos[0], e.pos[1] + 64, e.pos[2]] as V3);
      const toLocal = (w: V3): V3 => [(w[0] - e.pos[0]) / 16, (w[1] - e.pos[1]) / 16, (w[2] - e.pos[2]) / 16];
      const la = toLocal(a);
      const lb = toLocal(b);
      const attr = it.ladderLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(0, ...la);
      attr.setXYZ(1, ...lb);
      attr.setXYZ(2, la[0] - 0.75, la[1], la[2]);
      attr.setXYZ(3, la[0] + 0.75, la[1], la[2]);
      attr.setXYZ(4, lb[0] - 0.75, lb[1], lb[2]);
      attr.setXYZ(5, lb[0] + 0.75, lb[1], lb[2]);
      attr.needsUpdate = true;
    }
    if (e.classname.startsWith('prop_') && e.props.model && this.modelMeshLoader) {
      const skinVal = Math.max(0, Math.floor(Number(e.props.skin ?? '0') || 0));
      const bodyVal = Math.max(0, Math.floor(Number(e.props.body ?? '0') || 0));
      const rawMdl = e.props.model.trim().replace(/\\/g, '/').toLowerCase();
      const mdlKey = `${rawMdl}::${skinVal}::${bodyVal}`;
      if (it.mdlKey !== mdlKey) {
        if (it.mdlGroup) it.mesh.remove(it.mdlGroup);
        it.mdlDispose?.();
        it.mdlGroup = undefined;
        it.mdlDispose = undefined;
        it.mdlKey = mdlKey;
        const attach = (data: ModelMeshData): void => {
          const cur = this.items.get(e.id);
          if (!cur || cur.mdlKey !== mdlKey) return;
          const built = buildThreeModelGroup(data, (mp) => {
            this.requestRealTexture(mp);
            return this.useRealTextures ? this.realTexMap.get(mp.toUpperCase()) ?? null : null;
          });
          built.group.scale.set(1 / 16, 1 / 16, 1 / 16);
          const a = (e.props.angles ?? '0 0 0').trim().split(/\s+/).map(Number);
          built.group.rotation.order = 'YXZ';
          built.group.rotation.set(
            THREE.MathUtils.degToRad(Number.isFinite(a[0]) ? a[0] : 0),
            THREE.MathUtils.degToRad(Number.isFinite(a[1]) ? a[1] : 0),
            THREE.MathUtils.degToRad(Number.isFinite(a[2]) ? a[2] : 0)
          );
          cur.mdlGroup = built.group;
          cur.mdlDispose = built.dispose;
          cur.mesh.add(built.group);
          (cur.mesh.material as THREE.MeshBasicMaterial).visible = false;
        };
        const cached = this.mdlCache.get(mdlKey);
        if (cached) attach(cached);
        else if (cached === undefined && !this.mdlPending.has(mdlKey)) {
          this.mdlPending.add(mdlKey);
          this.modelMeshLoader(rawMdl, skinVal, bodyVal)
            .then((data) => {
              this.mdlPending.delete(mdlKey);
              this.mdlCache.set(mdlKey, data);
              if (data) {
                this.entities.forEach((ent) => {
                  const sk = Math.max(0, Math.floor(Number(ent.props.skin ?? '0') || 0));
                  const bd = Math.max(0, Math.floor(Number(ent.props.body ?? '0') || 0));
                  if (ent.classname.startsWith('prop_') && `${ent.props.model?.trim().replace(/\\/g, '/').toLowerCase()}::${sk}::${bd}` === mdlKey) {
                    this.applyEntity(ent);
                  }
                });
              }
            })
            .catch(() => {
              this.mdlPending.delete(mdlKey);
              this.mdlCache.set(mdlKey, null);
            });
        }
      } else if (it.mdlGroup) {
        const a = (e.props.angles ?? '0 0 0').trim().split(/\s+/).map(Number);
        it.mdlGroup.rotation.set(
          THREE.MathUtils.degToRad(Number.isFinite(a[0]) ? a[0] : 0),
          THREE.MathUtils.degToRad(Number.isFinite(a[1]) ? a[1] : 0),
          THREE.MathUtils.degToRad(Number.isFinite(a[2]) ? a[2] : 0)
        );
      }
    }
    if (e.classname === 'infodecal' || e.classname === 'info_overlay') {
      const texName = (e.props.texture ?? e.props.material ?? '').trim().toLowerCase();
      if (!it.decalMesh) {
        const qg = new THREE.PlaneGeometry(4, 4);
        const qm = new THREE.MeshBasicMaterial({ color: e.classname === 'infodecal' ? 0xf28482 : 0xf6bd60, side: THREE.DoubleSide, transparent: true, opacity: 0.72, depthWrite: false });
        it.decalMesh = new THREE.Mesh(qg, qm);
        it.decalMesh.renderOrder = 3;
        it.mesh.add(it.decalMesh);
      }
      if (it.decalKey !== texName && texName) {
        it.decalKey = texName;
        this.requestRealTexture(texName);
        const real = this.realTexMap.get(texName.toUpperCase());
        const qm = it.decalMesh.material as THREE.MeshBasicMaterial;
        if (real) {
          qm.map = real;
          qm.color.setHex(0xffffff);
          qm.needsUpdate = true;
        }
      }
      const d = sourceAnglesToDir(e.props.angles ?? '0 0 0');
      it.decalMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d);
    }
    if (this.litPreview && e.classname.startsWith('light')) this.litDirty = true;
    it.mesh.rotation.set(0, 0, 0);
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
    if (it.ownsGeo) {
      it.mesh.geometry.dispose();
      it.edges.geometry.dispose();
    }
    (it.edges.material as THREE.Material).dispose();
    it.arrow?.geometry.dispose();
    (it.arrow?.material as THREE.Material | undefined)?.dispose();
    it.ladderLine?.geometry.dispose();
    (it.ladderLine?.material as THREE.Material | undefined)?.dispose();
    if (it.mdlGroup) it.mesh.remove(it.mdlGroup);
    it.mdlDispose?.();
    if (it.decalMesh) {
      it.decalMesh.geometry.dispose();
      (it.decalMesh.material as THREE.Material).dispose();
    }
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
    this.ladderHandleGroup.visible = false;
    this.clearVertexHandles();
    this.rebuildLightGizmos();
    if (this.tool === 'vertex') {
      this.group = false;
      this.rebuildVertexHandles();
      return;
    }
    if (this.tool !== 'select') {
      this.group = false;
      return;
    }
    const ids = this.visibleSelection();
    if (!ids.length) {
      this.group = false;
      return;
    }
    if (ids.length === 1) {
      const ent = this.entities.get(ids[0]);
      if (ent?.classname === 'func_useableladder') this.updateLadderHandles(ent);
    }

    const hasBrushes = ids.some((id) => this.brushes.has(id));
    if (this.mode === 'scale' && hasBrushes) {
      const singleRotated = ids.length === 1 && hasNonZeroRot(this.brushes.get(ids[0])?.rot);
      if (singleRotated) {
        this.group = false;
        const it = this.items.get(ids[0])!;
        this.tc.setSpace('local');
        this.tc.attach(it.mesh);
        this.tc.setMode('scale');
        return;
      }
      this.group = false;
      this.updateFaceHandlesFromBounds();
      return;
    }

    this.tc.setSpace('world');
    this.tc.setRotationSnap(THREE.MathUtils.degToRad(this.snap <= 4 ? 5 : 15));
    const tcMode: 'translate' | 'rotate' = this.mode === 'rotate' ? 'rotate' : 'translate';

    this.group = ids.length > 1;
    if (!this.group) {
      const it = this.items.get(ids[0])!;
      this.tc.attach(it.mesh);
      this.tc.setMode(tcMode);
      return;
    }
    const bb = this.selectionBounds()!;
    this.pivot.rotation.set(0, 0, 0);
    this.pivot.position.set((bb.lo[0] + bb.hi[0]) / 2, (bb.lo[1] + bb.hi[1]) / 2, (bb.lo[2] + bb.hi[2]) / 2);
    this.tc.attach(this.pivot);
    this.tc.setMode(tcMode);
  }

  private updateLadderHandles(e: Entity): void {
    const p0s = parseSourceVec(e.props.point0);
    const p1s = parseSourceVec(e.props.point1);
    const p0 = p0s ? fromSource(p0s) : ([e.pos[0], e.pos[1] - 64, e.pos[2]] as V3);
    const p1 = p1s ? fromSource(p1s) : ([e.pos[0], e.pos[1] + 64, e.pos[2]] as V3);
    this.ladderHandles[0].position.set(...p0);
    this.ladderHandles[1].position.set(...p1);
    this.ladderHandleGroup.visible = true;
  }

  private scaleAuxHandlesForCamera(cam: THREE.Camera): void {
    if (this.ladderHandleGroup.visible) {
      for (const m of this.ladderHandles) {
        const sc = cam instanceof THREE.OrthographicCamera ? Math.max(4, (cam.top - cam.bottom) * 0.018) : Math.max(4, Math.min(28, cam.position.distanceTo(m.position) * 0.022));
        m.scale.setScalar(sc);
      }
    }
    if (this.vertexGroup.visible) {
      for (const m of this.vertexHandles) {
        const sc = cam instanceof THREE.OrthographicCamera ? Math.max(3, (cam.top - cam.bottom) * 0.015) : Math.max(3, Math.min(22, cam.position.distanceTo(m.position) * 0.018));
        m.scale.setScalar(sc);
      }
    }
  }

  private tryBeginLadderDrag(e: PointerEvent, pane: PaneRect): boolean {
    if (!this.ladderHandleGroup.visible) return false;
    const ids = this.visibleSelection();
    if (ids.length !== 1) return false;
    const ent = this.entities.get(ids[0]);
    if (!ent || ent.classname !== 'func_useableladder') return false;
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.scaleAuxHandlesForCamera(cam);
    this.ray.setFromCamera(this.ndcOf(e, pane), cam);
    const hit = this.ray.intersectObjects(this.ladderHandles, false)[0];
    if (!hit) return false;
    const key = hit.object.userData.ladderKey as 'point0' | 'point1';
    const normal = new THREE.Vector3();
    cam.getWorldDirection(normal);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, hit.object.position);
    this.ladderDrag = { entId: ent.id, key, plane, pane, curPos: [hit.object.position.x, hit.object.position.y, hit.object.position.z] };
    this.tc.enabled = false;
    return true;
  }

  private moveLadderDrag(e: PointerEvent): void {
    const d = this.ladderDrag;
    if (!d) return;
    const cam = this.cameraForPane(d.pane.kind, d.pane.width / Math.max(1, d.pane.height));
    this.ray.setFromCamera(this.ndcOf(e, d.pane), cam);
    const pt = new THREE.Vector3();
    if (!this.ray.ray.intersectPlane(d.plane, pt)) return;
    const g = this.snap;
    d.curPos = [snapTo(pt.x, g), snapTo(pt.y, g), snapTo(pt.z, g)];
    const hMesh = d.key === 'point0' ? this.ladderHandles[0] : this.ladderHandles[1];
    hMesh.position.set(...d.curPos);
  }

  private endLadderDrag(): void {
    const d = this.ladderDrag;
    this.ladderDrag = null;
    this.tc.enabled = true;
    if (!d) return;
    const ent = this.entities.get(d.entId);
    if (!ent) return;
    const srcPt = formatSourceVec([d.curPos[0], -d.curPos[2], d.curPos[1]]);
    const props = { ...ent.props, [d.key]: srcPt };
    const p0s = parseSourceVec(props.point0);
    const p1s = parseSourceVec(props.point1);
    const nextPos: V3 = p0s && p1s
      ? fromSource([(p0s[0] + p1s[0]) / 2, (p0s[1] + p1s[1]) / 2, (p0s[2] + p1s[2]) / 2])
      : ent.pos;
    this.doc.transact(() => this.entities.set(ent.id, { ...ent, pos: nextPos, props }));
  }

  private clearVertexHandles(): void {
    this.cancelVertexDrag();
    for (const m of this.vertexHandles) {
      this.vertexGroup.remove(m);
      (m.material as THREE.Material).dispose();
    }
    this.vertexHandles = [];
    this.vertexGroup.visible = false;
  }

  private rebuildVertexHandles(): void {
    const sel = this.visibleSelection().map((id) => this.brushes.get(id)).filter((b): b is Brush => !!b && !b.disp);
    if (!sel.length) return;
    for (const b of sel) {
      const solid = worldSolidForBrush(b);
      for (const uv of uniqueVertices(solid)) {
        const m = new THREE.Mesh(
          handleGeo,
          new THREE.MeshBasicMaterial({ color: 0x00e5ff, depthTest: false, transparent: true, opacity: 0.92 })
        );
        m.position.set(...uv.pos);
        m.renderOrder = 23;
        m.userData.vtx = { brushId: b.id, solid, indices: uv.indices };
        this.vertexHandles.push(m);
        this.vertexGroup.add(m);
      }
    }
    this.vertexGroup.visible = this.vertexHandles.length > 0;
  }

  private tryBeginVertexDrag(e: PointerEvent, pane: PaneRect): boolean {
    if (!this.vertexGroup.visible || !this.vertexHandles.length) return false;
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.scaleAuxHandlesForCamera(cam);
    this.ray.setFromCamera(this.ndcOf(e, pane), cam);
    const hit = this.ray.intersectObjects(this.vertexHandles, false)[0];
    if (!hit) return false;
    const info = hit.object.userData.vtx as { brushId: string; solid: Solid; indices: number[] };
    const normal = new THREE.Vector3();
    cam.getWorldDirection(normal);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, hit.object.position);
    const curVerts = info.solid.verts.map((v) => [...v] as V3);
    const geo = new THREE.BufferGeometry();
    const preview = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xffd166, depthTest: false }));
    preview.renderOrder = 24;
    this.scene.add(preview);
    this.vertexDrag = { brushId: info.brushId, solid: info.solid, indices: info.indices, curVerts, plane, pane, preview };
    this.updateVertexPreview();
    return true;
  }

  private updateVertexPreview(): void {
    const d = this.vertexDrag;
    if (!d) return;
    const pts: number[] = [];
    for (const f of d.solid.faces) {
      for (let i = 0; i < f.length; i++) {
        pts.push(...d.curVerts[f[i]], ...d.curVerts[f[(i + 1) % f.length]]);
      }
    }
    d.preview.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  }

  private moveVertexDrag(e: PointerEvent): void {
    const d = this.vertexDrag;
    if (!d) return;
    const cam = this.cameraForPane(d.pane.kind, d.pane.width / Math.max(1, d.pane.height));
    this.ray.setFromCamera(this.ndcOf(e, d.pane), cam);
    const pt = new THREE.Vector3();
    if (!this.ray.ray.intersectPlane(d.plane, pt)) return;
    const g = this.snap;
    const snapped: V3 = [snapTo(pt.x, g), snapTo(pt.y, g), snapTo(pt.z, g)];
    for (const idx of d.indices) d.curVerts[idx] = snapped;
    this.updateVertexPreview();
  }

  private cancelVertexDrag(): void {
    if (!this.vertexDrag) return;
    this.scene.remove(this.vertexDrag.preview);
    this.vertexDrag.preview.geometry.dispose();
    (this.vertexDrag.preview.material as THREE.Material).dispose();
    this.vertexDrag = null;
  }

  private endVertexDrag(): void {
    const d = this.vertexDrag;
    if (!d) return;
    this.cancelVertexDrag();
    const b = this.brushes.get(d.brushId);
    if (!b) return;
    const norm = solidToNormalizedPolys({ verts: d.curVerts, faces: d.solid.faces });
    if (!norm) return;
    const { rot: _r, disp: _d, ...rest } = b;
    this.doc.transact(() => {
      this.brushes.set(b.id, { ...rest, pos: norm.pos, size: norm.size, shape: 'box', polys: norm.polys });
    });
    this.refreshGizmo();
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
      const active =
        this.faceHover === idx ||
        (this.faceDrag && FACE_DEFS.findIndex((x) => x.axis === this.faceDrag!.axis && x.side === this.faceDrag!.side) === idx);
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
      brushes,
      extrude: e.shiftKey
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
        if (fd.extrude) {
          for (const [id, p] of updates) {
            const b = this.brushes.get(id);
            const orig = fd.brushes.get(id);
            if (!b || !orig) continue;
            const origPart = fromRange(orig.lo, orig.hi);
            const m = this.items.get(id)?.mesh;
            if (m) {
              m.position.set(...origPart.pos);
              m.scale.set(...origPart.size);
            }
            const extLo: V3 = [...orig.lo] as V3;
            const extHi: V3 = [...orig.hi] as V3;
            const pRange = toRange(p);
            if (fd.side === 'hi') {
              extLo[fd.axis] = orig.hi[fd.axis];
              extHi[fd.axis] = pRange.hi[fd.axis];
            } else {
              extHi[fd.axis] = orig.lo[fd.axis];
              extLo[fd.axis] = pRange.lo[fd.axis];
            }
            if (extHi[fd.axis] - extLo[fd.axis] >= 1) {
              const ep = fromRange(extLo, extHi);
              const newId = uid();
              this.brushes.set(newId, { ...b, id: newId, pos: ep.pos, size: ep.size });
            }
          }
        } else {
          for (const [id, p] of updates) {
            const b = this.brushes.get(id);
            if (b) this.brushes.set(id, { ...b, pos: p.pos, size: p.size });
          }
        }
      });
    }
    this.refreshGizmo();
  }

  private beginGizmoDrag(): void {
    if (!this.group) return;
    this.pivotStart.copy(this.pivot.position);
    this.pivot.rotation.set(0, 0, 0);
    this.groupStart.clear();
    for (const id of this.visibleSelection()) {
      const m = this.items.get(id)!.mesh;
      const e = this.entities.get(id);
      this.groupStart.set(id, {
        pos: [m.position.x, m.position.y, m.position.z],
        quat: m.quaternion.clone(),
        angles: e?.props.angles
      });
    }
  }

  private onGizmoChange(): void {
    if (this.group) {
      if (this.mode === 'rotate') {
        const dq = this.pivot.quaternion;
        const v = new THREE.Vector3();
        for (const [id, st] of this.groupStart) {
          const it = this.items.get(id);
          if (!it) continue;
          v.set(st.pos[0] - this.pivotStart.x, st.pos[1] - this.pivotStart.y, st.pos[2] - this.pivotStart.z).applyQuaternion(dq);
          it.mesh.position.set(this.pivotStart.x + v.x, this.pivotStart.y + v.y, this.pivotStart.z + v.z);
          it.mesh.quaternion.copy(dq).multiply(st.quat);
        }
        return;
      }
      const g = this.snap;
      const d = AX.map((a, i) => snapTo(this.pivot.position[a] - this.pivotStart.getComponent(i), g));
      for (const [id, st] of this.groupStart) {
        this.items.get(id)?.mesh.position.set(st.pos[0] + d[0], st.pos[1] + d[1], st.pos[2] + d[2]);
      }
      this.pivot.position.set(this.pivotStart.x + d[0], this.pivotStart.y + d[1], this.pivotStart.z + d[2]);
      return;
    }
    if (this.mode === 'rotate') return;
    const id = this.selectedId;
    const it = id ? this.items.get(id) : undefined;
    if (it) this.snapMesh(it, id ? this.brushes.get(id) : undefined);
  }

  private snapMesh(it: Item, b?: Brush): void {
    const m = it.mesh;
    const g = this.snap;
    const rotated = hasNonZeroRot(b?.rot);
    for (const a of AX) {
      if (it.point) {
        m.position[a] = Math.round(m.position[a] / g) * g;
        m.scale[a] = 16;
        continue;
      }
      m.scale[a] = Math.max(g, Math.round(m.scale[a] / g) * g);
      if (rotated) {
        m.position[a] = Math.round(m.position[a] / g) * g;
      } else {
        const half = m.scale[a] / 2;
        const lo = Math.round((m.position[a] - half) / g) * g;
        m.position[a] = lo + half;
      }
    }
  }

  private extractEulerDeg(mesh: THREE.Object3D): V3 {
    const eu = new THREE.Euler().setFromQuaternion(mesh.quaternion, 'YXZ');
    return [
      qDeg(THREE.MathUtils.radToDeg(eu.x)),
      qDeg(THREE.MathUtils.radToDeg(eu.y)),
      qDeg(THREE.MathUtils.radToDeg(eu.z))
    ];
  }

  private commit(): void {
    if (this.group) {
      const dq = this.pivot.quaternion.clone();
      const isRot = this.mode === 'rotate';
      this.doc.transact(() => {
        for (const [id, st] of this.groupStart) {
          const m = this.items.get(id)?.mesh;
          if (!m) continue;
          const pos: V3 = [q(m.position.x), q(m.position.y), q(m.position.z)];
          const b = this.brushes.get(id);
          const e = this.entities.get(id);
          if (b) {
            if (isRot) {
              const rot = this.extractEulerDeg(m);
              const { rot: _old, disp: _d, ...rest } = b;
              this.brushes.set(id, hasNonZeroRot(rot) ? { ...rest, pos, rot } : { ...rest, pos, ...(b.disp ? { disp: b.disp } : {}) });
            } else if (!same(pos, st.pos)) {
              this.brushes.set(id, { ...b, pos });
            }
          } else if (e) {
            if (isRot) {
              const dir = sourceAnglesToDir(st.angles).applyQuaternion(dq);
              m.rotation.set(0, 0, 0);
              const rotated = transformEntPoints(e.props, (p) => {
                const v = new THREE.Vector3(p[0] - st.pos[0], p[1] - st.pos[1], p[2] - st.pos[2]).applyQuaternion(dq);
                return [pos[0] + v.x, pos[1] + v.y, pos[2] + v.z];
              });
              this.entities.set(id, { ...e, pos, props: { ...rotated, angles: dirToSourceAngles(dir) } });
            } else if (!same(pos, st.pos)) {
              const props = shiftEntPoints(e.props, pos[0] - st.pos[0], pos[1] - st.pos[1], pos[2] - st.pos[2]);
              this.entities.set(id, { ...e, pos, props });
            }
          }
        }
      });
      this.groupStart.clear();
      this.pivot.rotation.set(0, 0, 0);
      this.refreshGizmo();
      return;
    }

    const id = this.selectedId;
    const it = id ? this.items.get(id) : undefined;
    if (!it || !id) return;

    if (this.mode === 'rotate') {
      if (it.kind === 'brush') {
        const b = this.brushes.get(id);
        if (!b) return;
        const rot = this.extractEulerDeg(it.mesh);
        const { rot: _old, disp: _d, ...rest } = b;
        this.doc.transact(() => {
          this.brushes.set(id, hasNonZeroRot(rot) ? { ...rest, rot } : { ...rest, ...(b.disp ? { disp: b.disp } : {}) });
        });
      } else {
        const e = this.entities.get(id);
        if (!e) return;
        const dq = it.mesh.quaternion.clone();
        const dir = sourceAnglesToDir(e.props.angles).applyQuaternion(dq);
        it.mesh.rotation.set(0, 0, 0);
        const rotated = transformEntPoints(e.props, (p) => {
          const v = new THREE.Vector3(p[0] - e.pos[0], p[1] - e.pos[1], p[2] - e.pos[2]).applyQuaternion(dq);
          return [e.pos[0] + v.x, e.pos[1] + v.y, e.pos[2] + v.z];
        });
        this.updateEntity(id, { props: { ...rotated, angles: dirToSourceAngles(dir) } });
      }
      this.refreshGizmo();
      return;
    }

    const pos: V3 = [q(it.mesh.position.x), q(it.mesh.position.y), q(it.mesh.position.z)];
    const size: V3 = [Math.max(1, Math.round(it.mesh.scale.x)), Math.max(1, Math.round(it.mesh.scale.y)), Math.max(1, Math.round(it.mesh.scale.z))];
    const cur = this.brushes.get(id) ?? this.entities.get(id);
    if (!cur || (same(cur.pos, pos) && same(cur.size, size))) return;
    if (it.kind === 'brush') this.updateBrush(id, { pos, size });
    else {
      const prev = this.entities.get(id);
      const props = prev && !same(prev.pos, pos) ? shiftEntPoints(prev.props, pos[0] - prev.pos[0], pos[1] - prev.pos[1], pos[2] - prev.pos[2]) : undefined;
      this.updateEntity(id, props ? { pos, size, props } : { pos, size });
    }
  }

  // ---------- bounds ----------

  private boundsOfIds(ids: string[]): { lo: V3; hi: V3 } | null {
    const lo: V3 = [Infinity, Infinity, Infinity];
    const hi: V3 = [-Infinity, -Infinity, -Infinity];
    let any = false;
    for (const id of ids) {
      const b = this.brushes.get(id);
      if (b && (hasNonZeroRot(b.rot) || b.polys)) {
        const ws = worldSolidForBrush(b);
        any = true;
        for (const v of ws.verts) {
          for (let i = 0; i < 3; i++) {
            lo[i] = Math.min(lo[i], v[i]);
            hi[i] = Math.max(hi[i], v[i]);
          }
        }
        continue;
      }
      const m = this.items.get(id)?.mesh;
      if (!m) continue;
      any = true;
      for (let i = 0; i < 3; i++) {
        const half = m.scale[AX[i]] / 2;
        lo[i] = Math.min(lo[i], m.position[AX[i]] - half);
        hi[i] = Math.max(hi[i], m.position[AX[i]] + half);
      }
      if (b?.disp) {
        for (const dh of b.disp.heights) {
          hi[1] = Math.max(hi[1], m.position.y + m.scale.y / 2 + dh);
          lo[1] = Math.min(lo[1], m.position.y + m.scale.y / 2 + dh);
        }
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

  // ---------- Interactive Clipping Tool (`X`) ----------

  private clipPointInPane(e: { clientX: number; clientY: number }, pane: PaneRect): { pt: V3; viewDir: V3 } | null {
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.ray.setFromCamera(this.ndcOf(e, pane), cam);
    const vd = new THREE.Vector3();
    cam.getWorldDirection(vd);
    if (pane.kind !== 'persp') {
      const axis = BASIS[pane.kind].depth;
      const p = this.planePoint(axis, 0);
      if (!p) return null;
      return { pt: [snapTo(p.x, this.snap), snapTo(p.y, this.snap), snapTo(p.z, this.snap)], viewDir: [vd.x, vd.y, vd.z] };
    }
    const bb = this.selectionBounds() ?? this.allBounds();
    const anchor = bb
      ? new THREE.Vector3((bb.lo[0] + bb.hi[0]) / 2, (bb.lo[1] + bb.hi[1]) / 2, (bb.lo[2] + bb.hi[2]) / 2)
      : this.persp.position.clone().addScaledVector(vd, 256);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(vd, anchor);
    const hit = new THREE.Vector3();
    if (!this.ray.ray.intersectPlane(plane, hit)) return null;
    return { pt: [snapTo(hit.x, this.snap), snapTo(hit.y, this.snap), snapTo(hit.z, this.snap)], viewDir: [vd.x, vd.y, vd.z] };
  }

  private beginClip(e: PointerEvent, pane: PaneRect): void {
    const r = this.clipPointInPane(e, pane);
    if (!r) return;
    this.clipping = { a: r.pt, b: [...r.pt] as V3, viewDir: r.viewDir, pane };
    this.updateClipVisual();
  }

  private updateClipVisual(): void {
    if (!this.clipping) return;
    const pts = [new THREE.Vector3(...this.clipping.a), new THREE.Vector3(...this.clipping.b)];
    if (!this.clipLine) {
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      this.clipLine = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xff4d6d, depthTest: false }));
      this.clipLine.renderOrder = 29;
      this.scene.add(this.clipLine);
    } else {
      this.clipLine.geometry.setFromPoints(pts);
    }
  }

  private endClip(): void {
    const c = this.clipping;
    this.cancelClip();
    if (!c) return;
    const edge: V3 = [c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]];
    if (Math.hypot(...edge) < 1) return;
    const vd = c.viewDir;
    const n: V3 = [
      edge[1] * vd[2] - edge[2] * vd[1],
      edge[2] * vd[0] - edge[0] * vd[2],
      edge[0] * vd[1] - edge[1] * vd[0]
    ];
    const nl = Math.hypot(...n);
    if (nl < 1e-5) return;
    const unitN: V3 = [n[0] / nl, n[1] / nl, n[2] / nl];
    const dist = unitN[0] * c.a[0] + unitN[1] * c.a[1] + unitN[2] * c.a[2];
    this.clipSelectedByPlane(unitN, dist, this.clipMode);
  }

  private cancelClip(): void {
    this.clipping = null;
    if (this.clipLine) {
      this.scene.remove(this.clipLine);
      this.clipLine.geometry.dispose();
      (this.clipLine.material as THREE.Material).dispose();
      this.clipLine = null;
    }
  }

  // ---------- Interactive Face Texture Tool (`Shift+A` / `Face`) ----------

  private handleFaceClick(e: PointerEvent, pane: PaneRect): void {
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.ray.setFromCamera(this.ndcOf(e, pane), cam);
    const hit = this.ray.intersectObjects(this.pickables(), false)[0];
    if (!hit) return;
    const id = hit.object.userData.id as string | undefined;
    const b = id ? this.brushes.get(id) : undefined;
    if (!b) return;
    const triToFace = (hit.object as THREE.Mesh).geometry.userData.triToFace as number[] | undefined;
    const faceIdx = triToFace && hit.faceIndex != null ? (triToFace[hit.faceIndex] ?? 0) : 0;

    if (e.altKey || e.ctrlKey) {
      const sampled = b.faceMats?.[faceIdx] ?? effectiveMaterial(b);
      this.drawMaterial = sampled;
      this.onPickMaterial(sampled);
      this.lastEditedFace = { brushId: b.id, faceIdx };
      this.onEvent();
      return;
    }
    if (b.locked) return;
    this.lastEditedFace = { brushId: b.id, faceIdx };
    if (e.shiftKey) {
      const { faceMats: _fm, ...rest } = b;
      this.doc.transact(() => this.brushes.set(b.id, { ...rest, material: this.drawMaterial }));
    } else {
      const faceMats: Record<number, string> = { ...(b.faceMats ?? {}), [faceIdx]: this.drawMaterial };
      this.updateBrush(b.id, { faceMats });
    }
    this.select(b.id, 'set', false);
  }

  // ---------- Interactive Displacement Sculpt Tool (`G`) ----------

  private applySculptStep(e: PointerEvent, pane: PaneRect): void {
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.ray.setFromCamera(this.ndcOf(e, pane), cam);
    const hit = this.ray.intersectObjects(this.pickables(), false)[0];
    if (!hit) return;
    const hitId = hit.object.userData.id as string | undefined;
    const hitBrush = hitId ? this.brushes.get(hitId) : undefined;

    if (!this.sculpting) this.sculpting = new Map();

    // Auto-upgrade plain world box into power-3 displacement on first stroke
    if (hitBrush && !hitBrush.locked && !hitBrush.ent && hitBrush.shape === 'box' && !hitBrush.polys && !hitBrush.disp && !this.sculpting.has(hitBrush.id)) {
      this.sculpting.set(hitBrush.id, makeDisplacement(3, 'flat', 0));
    }

    const wx = hit.point.x;
    const wz = hit.point.z;
    const rad = Math.max(16, this.sculptRadius);
    const sign = e.shiftKey ? -1 : 1;
    const smooth = e.ctrlKey || e.metaKey;
    const deltaBase = this.sculptStrength * 0.35 * sign;

    this.brushes.forEach((b) => {
      if (b.locked || b.ent || b.shape !== 'box' || b.polys) return;
      const curDisp = this.sculpting!.get(b.id) ?? b.disp;
      if (!curDisp) return;
      const bx0 = b.pos[0] - b.size[0] / 2;
      const bx1 = b.pos[0] + b.size[0] / 2;
      const bz0 = b.pos[2] - b.size[2] / 2;
      const bz1 = b.pos[2] + b.size[2] / 2;
      if (wx + rad < bx0 || wx - rad > bx1 || wz + rad < bz0 || wz - rad > bz1) return;

      const n = dispSide(curDisp.power);
      const heights = [...curDisp.heights];
      const alphas = curDisp.alphas ? [...curDisp.alphas] : new Array(n * n).fill(0);
      const paintAlpha = e.altKey || this.sculptMode === 'blend';
      let touched = false;

      // Local mean for smooth brush
      let mean = 0;
      let meanCnt = 0;
      if (smooth && !paintAlpha) {
        for (let r = 0; r < n; r++) {
          const vz = bz1 - (r / (n - 1)) * (bz1 - bz0);
          for (let c = 0; c < n; c++) {
            const vx = bx0 + (c / (n - 1)) * (bx1 - bx0);
            if (Math.hypot(vx - wx, vz - wz) <= rad) {
              mean += heights[r * n + c];
              meanCnt++;
            }
          }
        }
        if (meanCnt) mean /= meanCnt;
      }

      for (let r = 0; r < n; r++) {
        const vz = bz1 - (r / (n - 1)) * (bz1 - bz0);
        for (let c = 0; c < n; c++) {
          const vx = bx0 + (c / (n - 1)) * (bx1 - bx0);
          const d = Math.hypot(vx - wx, vz - wz);
          if (d > rad) continue;
          const falloff = Math.cos((d / rad) * (Math.PI / 2)) ** 2;
          const idx = r * n + c;
          if (paintAlpha) {
            alphas[idx] = Math.max(0, Math.min(255, Math.round(alphas[idx] + sign * 48 * falloff)));
          } else if (smooth) {
            heights[idx] = Math.round((heights[idx] + (mean - heights[idx]) * 0.25 * falloff) * 10) / 10;
          } else {
            heights[idx] = Math.round((heights[idx] + deltaBase * falloff) * 10) / 10;
          }
          touched = true;
        }
      }

      if (touched) {
        const hasAlpha = alphas.some((a) => a > 0);
        const nextDisp: Displacement = hasAlpha ? { power: curDisp.power, heights, alphas } : { power: curDisp.power, heights };
        this.sculpting!.set(b.id, nextDisp);
        this.applyBrush({ ...b, disp: nextDisp });
      }
    });
  }

  private endSculpt(): void {
    const draft = this.sculpting;
    this.sculpting = null;
    if (!draft || !draft.size) return;
    this.doc.transact(() => {
      for (const [id, disp] of draft) {
        const b = this.brushes.get(id);
        if (b && !b.locked) {
          const { rot: _r, ...rest } = b;
          this.brushes.set(id, { ...rest, disp });
        }
      }
    });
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
    const triToFace = hit ? ((hit.object as THREE.Mesh).geometry.userData.triToFace as number[] | undefined) : undefined;
    const faceIdx = triToFace && hit?.faceIndex != null ? (triToFace[hit.faceIndex] ?? 0) : 0;
    const picked = b.faceMats?.[faceIdx] ?? b.material;
    this.drawMaterial = picked;
    if (applyToSelection && this.selectedBrushes.length) {
      this.updateSelectedBrushes({ material: picked });
    }
    this.onPickMaterial(picked);
    this.onEvent();
    return picked;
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
        if (!e.altKey && this.tool === 'vertex' && this.tryBeginVertexDrag(e, pane)) {
          return;
        }
        if (!e.altKey && this.tool === 'select' && this.tryBeginLadderDrag(e, pane)) {
          return;
        }
        if (!e.altKey && this.tool === 'select' && this.mode === 'scale' && this.tryBeginFaceDrag(e, pane)) {
          return;
        }
        if (this.tool === 'face') {
          this.handleFaceClick(e, pane);
          return;
        }
        if (!e.altKey && this.tool === 'sculpt') {
          this.down = { x: e.clientX, y: e.clientY, gizmo: false, alt: false, pane };
          this.applySculptStep(e, pane);
          return;
        }
        if (!e.altKey && this.tool === 'clip') {
          this.down = { x: e.clientX, y: e.clientY, gizmo: false, alt: false, pane };
          this.beginClip(e, pane);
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
        if (this.vertexDrag) {
          this.endVertexDrag();
          return;
        }
        if (this.ladderDrag) {
          this.endLadderDrag();
          return;
        }
        if (this.faceDrag) {
          this.endFaceDrag();
          return;
        }
        if (this.sculpting) {
          this.down = null;
          this.endSculpt();
          return;
        }
        if (this.clipping) {
          this.down = null;
          this.endClip();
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
      if (this.vertexDrag) {
        this.moveVertexDrag(e);
        return;
      }
      if (this.ladderDrag) {
        this.moveLadderDrag(e);
        return;
      }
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
      } else if (this.down && this.tool === 'sculpt') {
        this.applySculptStep(e, this.down.pane);
      } else if (this.clipping) {
        const r = this.clipPointInPane(e, this.clipping.pane);
        if (r) {
          this.clipping.b = r.pt;
          this.updateClipVisual();
        }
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
    else if (c === 'KeyE') this.setMode('rotate');
    else if (c === 'KeyR') this.setMode('scale');
    else if (c === 'KeyV' && e.shiftKey) this.consume(e, () => this.setTool(this.tool === 'vertex' ? 'select' : 'vertex'));
    else if (c === 'KeyV') this.setTool('select');
    else if (c === 'KeyB') this.setTool('draw');
    else if (c === 'KeyX') {
      if (this.tool !== 'clip') this.setTool('clip');
      else this.cycleClipMode();
    } else if ((c === 'KeyA' && e.shiftKey) || c === 'KeyU') {
      this.consume(e, () => this.setTool(this.tool === 'face' ? 'select' : 'face'));
    } else if (c === 'KeyG') {
      this.setTool(this.tool === 'sculpt' ? 'select' : 'sculpt');
    } else if (c === 'KeyM') this.setTool(this.tool === 'measure' ? 'select' : 'measure');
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
      else if (this.clipping) this.cancelClip();
      else if (this.tool !== 'select') this.setTool('select');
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
    if (this.tool !== 'select') return;
    const cam = this.cameraForPane(pane.kind, pane.width / Math.max(1, pane.height));
    this.ray.setFromCamera(this.ndcOf(e, pane), cam);
    const hit = this.ray.intersectObjects(this.pickables(), false)[0];
    const id = hit ? (hit.object.userData.id as string) : null;
    if (e.shiftKey || e.ctrlKey) {
      if (id) this.select(id, 'toggle');
    } else this.select(id);
  }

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
          (k & 1 ? 0.5 : -0.5) * m.scale.x,
          (k & 2 ? 0.5 : -0.5) * m.scale.y,
          (k & 4 ? 0.5 : -0.5) * m.scale.z
        )
          .applyQuaternion(m.quaternion)
          .add(m.position);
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
    if (this.clipping) {
      const modeLbl = this.clipMode === 'both' ? 'SPLIT (BOTH)' : this.clipMode === 'back' ? 'KEEP SIDE A' : 'KEEP SIDE B';
      text = `CLIP [${modeLbl}]  (press X to cycle, release to cut)`;
      at = [(this.clipping.a[0] + this.clipping.b[0]) / 2, Math.max(this.clipping.a[1], this.clipping.b[1]) + 12, (this.clipping.a[2] + this.clipping.b[2]) / 2];
    } else if (this.measuring) {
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
    const panes: { kind: PaneKind; x: number; y: number; pw: number; ph: number }[] = [
      { kind: 'persp', x: 0, y: h - hh, pw: hw, ph: hh },
      { kind: 'top', x: hw, y: h - hh, pw: w - hw, ph: hh },
      { kind: 'front', x: 0, y: 0, pw: hw, ph: h - hh },
      { kind: 'side', x: hw, y: 0, pw: w - hw, ph: h - hh }
    ];
    this.renderer.setScissorTest(true);
    const tcHelper = this.tc.getHelper();
    const prevTcVis = tcHelper.visible;
    tcHelper.visible = false;
    for (const p of panes) {
      if (p.pw < 2 || p.ph < 2) continue;
      this.setGridForPane(p.kind);
      const cam = this.cameraForPane(p.kind, p.pw / p.ph);
      this.scaleFaceHandlesForCamera(cam);
      this.scaleAuxHandlesForCamera(cam);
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
    if (this.look) {
      this.followPeerId = null;
      this.fly(dt);
    } else if (this.followPeerId) {
      const target = this.lastPeersList.find((p) => p.id === this.followPeerId);
      if (target) {
        this.persp.position.lerp(new THREE.Vector3(...target.pos), Math.min(1, dt * 8));
        this.yaw = target.yaw;
        this.pitch = target.pitch;
        this.applyLook();
      } else {
        this.followPeerId = null;
      }
    }
    if (this.linksDirty) this.rebuildLogicLinks();
    if (this.litDirty && this.litPreview) this.rebuildLitLights();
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
      this.scaleAuxHandlesForCamera(this.cam);
      this.renderer.render(this.scene, this.cam);
    }
    requestAnimationFrame(this.loop);
  };
}
