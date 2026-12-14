import * as THREE from 'three';
import { parseConnections } from '../shared/check';
import { dispSide, sampleDisplacement, Solid, solidFor, solidForBrush } from '../shared/geometry';
import {
  Brush,
  CLIP_MAT,
  effectiveMaterial,
  Entity,
  LADDER_MAT,
  NODRAW_MAT,
  NON_SEALING,
  SceneData,
  Shape,
  SKY_MAT,
  TRIGGER_MAT,
  V3
} from '../shared/types';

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
  waitTime: number;
  waitTimer: number;
  inside: boolean;
  cooldown: number;
  health: number;
  outputs: string;
  props: Record<string, string>;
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
  hp: number;
  isNpc: boolean;
  isPickup: boolean;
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

function buildSolidGeo(s: Solid): THREE.BufferGeometry {
  const pos: number[] = [];
  const geo = new THREE.BufferGeometry();
  let cursor = 0;
  s.faces.forEach((f, fi) => {
    const start = cursor;
    for (let i = 1; i < f.length - 1; i++) {
      for (const k of [0, i, i + 1]) {
        pos.push(...s.verts[f[k]]);
        cursor++;
      }
    }
    geo.addGroup(start, cursor - start, fi);
  });
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

function buildDispPlayGeo(b: Brush): THREE.BufferGeometry {
  const disp = b.disp!;
  const n = dispSide(disp.power);
  const sy = Math.max(1, b.size[1]);
  const pos: number[] = [];
  const uvs: number[] = [];
  const pt = (r: number, c: number): V3 => {
    const u = c / (n - 1);
    const v = r / (n - 1);
    const h = disp.heights[r * n + c] ?? 0;
    return [-0.5 + u, 0.5 + h / sy, 0.5 - v];
  };
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const p00 = pt(r, c);
      const p10 = pt(r, c + 1);
      const p11 = pt(r + 1, c + 1);
      const p01 = pt(r + 1, c);
      pos.push(...p00, ...p10, ...p11, ...p00, ...p11, ...p01);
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
}

export class PlaytestSession {
  onExit: () => void = () => {};
  onChangeLevel: (nextMap: string) => void = () => {};
  active = false;

  private dom: PlaytestDom;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private cam = new THREE.PerspectiveCamera(78, 1, 2, 16000);
  private flashlight = new THREE.SpotLight(0xfff6e0, 2.5, 950, Math.PI / 5.5, 0.35, 1.2);
  private flashTarget = new THREE.Object3D();
  private tracers: { line: THREE.Line; born: number }[] = [];
  private ray = new THREE.Raycaster();

  private brushes: SimBrush[] = [];
  private entities: SimEntity[] = [];
  private ioQueue: PendingIO[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];
  private textures: THREE.Texture[] = [];

  private spawnPos: V3 = [0, 8, 0];
  private spawnYaw = 0;
  private pos = new THREE.Vector3(0, 8, 0);
  private vel = new THREE.Vector3(0, 0, 0);
  private yaw = 0;
  private pitch = 0;
  private grounded = false;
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
  }

  start(data: SceneData, customMatColors?: Map<string, string>): void {
    this.stop();
    this.active = true;
    this.dom.overlay.hidden = false;
    this.dom.hudBanner.textContent = '';
    this.dom.hudPrompt.textContent = '';
    this.dom.fadeEl.style.opacity = '0';
    this.dom.dmgEl.style.opacity = '0';

    this.scene = new THREE.Scene();
    const hasSky = data.brushes.some((b) => effectiveMaterial(b) === SKY_MAT);
    this.scene.background = new THREE.Color(hasSky ? 0x6c8ea8 : 0x16181c);

    this.renderer = new THREE.WebGLRenderer({ canvas: this.dom.canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.resize();

    this.brushes = [];
    this.entities = [];
    this.ioQueue = [];
    this.tracers = [];
    this.keys.clear();
    this.simTime = 0;
    this.health = 100;
    this.suit = 0;
    this.kills = 0;
    this.noclip = false;
    this.flashOn = false;
    this.gravityScale = 1;
    this.bannerTimer = 0;
    this.hurtFlash = 0;

    const hasLights = data.entities.some((e) => e.classname.startsWith('light'));
    this.fullbright = !hasLights;
    if (this.fullbright) {
      this.scene.add(new THREE.AmbientLight(0xffffff, 1.35));
      const dir = new THREE.DirectionalLight(0xffffff, 0.45);
      dir.position.set(1, 2, 1);
      this.scene.add(dir);
    } else {
      this.scene.add(new THREE.HemisphereLight(0x8899aa, 0x33353a, 0.35));
    }

    this.flashlight.visible = false;
    this.scene.add(this.flashlight);
    this.scene.add(this.flashTarget);
    this.flashlight.target = this.flashTarget;

    const matCache = new Map<string, THREE.Material>();
    const invisibleMat = new THREE.MeshBasicMaterial({ visible: false });
    this.mats.push(invisibleMat);
    const geoCache = new Map<Shape, THREE.BufferGeometry>();
    const getGeo = (sh: Shape): THREE.BufferGeometry => {
      let g = geoCache.get(sh);
      if (!g) {
        g = buildSolidGeo(solidFor(sh));
        geoCache.set(sh, g);
        this.geos.push(g);
      }
      return g;
    };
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
      this.textures.push(tex);
      const isUnlit = key === 'LIGHTS/WHITE001';
      m = isUnlit
        ? new THREE.MeshBasicMaterial({ color: hex })
        : new THREE.MeshLambertMaterial({
            map: tex,
            transparent: alpha < 1,
            opacity: alpha
          });
      matCache.set(key, m);
      this.mats.push(m);
      return m;
    };

    for (const b of data.brushes) {
      const matName = effectiveMaterial(b).toUpperCase();
      const cls = b.ent?.classname ?? '';
      const isTrigger = cls.startsWith('trigger_');
      const isLadder = cls === 'func_ladder';
      const hasVisibleFaceMat = !!b.faceMats && Object.values(b.faceMats).some((fm) => !INVISIBLE_PLAY_MATS.has(fm.toUpperCase()));
      const isHiddenTool = INVISIBLE_PLAY_MATS.has(matName) && !hasVisibleFaceMat && !b.disp;
      const solid =
        !isTrigger && !isLadder && cls !== 'func_illusionary' && (!NON_SEALING.has(matName) || hasVisibleFaceMat)
          ? true
          : matName === CLIP_MAT || matName === 'TOOLS/TOOLSCLIP' || matName === 'GLASS/GLASSWINDOW001A';

      let geo: THREE.BufferGeometry;
      let meshMat: THREE.Material | THREE.Material[];
      if (b.disp && b.shape === 'box' && !b.polys) {
        geo = buildDispPlayGeo(b);
        this.geos.push(geo);
        const topMat = (b.faceMats?.[3] ?? effectiveMaterial(b)).toUpperCase();
        meshMat = getMat(INVISIBLE_PLAY_MATS.has(topMat) ? 'NATURE/GRASSFLOOR002A' : topMat);
      } else if (b.polys && b.polys.length >= 4) {
        const s = solidForBrush(b);
        geo = buildSolidGeo(s);
        this.geos.push(geo);
        meshMat = b.faceMats
          ? s.faces.map((_, fi) => getMat(b.faceMats?.[fi] ?? matName))
          : getMat(matName);
      } else {
        const s = solidFor(b.shape);
        geo = getGeo(b.shape);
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
      if (!isHiddenTool) this.scene.add(mesh);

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
      const startsOpen = (cls === 'func_door' || cls === 'func_door_rotating') && (flags & 1) !== 0;

      const sb: SimBrush = {
        id: b.id,
        data: b,
        mesh,
        basePos: [...b.pos] as V3,
        curPos: startsOpen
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
        waitTime: Number(props.wait ?? '3'),
        waitTimer: 0,
        inside: false,
        cooldown: 0,
        health: Math.max(1, Number(props.health ?? '35') || 35),
        outputs: b.ent?.outputs ?? '',
        props
      };
      mesh.position.set(...sb.curPos);
      mesh.userData.simBrush = sb;
      this.brushes.push(sb);
    }

    let foundSpawn = false;
    for (const e of data.entities) {
      const cls = e.classname;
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
        const intensity = Math.max(0.4, Math.min(8, br / 140));
        const dist = Math.max(320, br * 3.5);
        const startDark = ((Number(e.props.spawnflags ?? '0') || 0) & 1) !== 0;
        if (cls === 'light_spot') {
          const sl = new THREE.SpotLight(col, intensity * 1.5, dist, Math.PI / 3.2, 0.4, 1.1);
          sl.position.set(...e.pos);
          const dir = sourceAnglesToThreeDir(e.props.angles ?? '-90 0 0');
          const tgt = new THREE.Object3D();
          tgt.position.set(e.pos[0] + dir[0] * 100, e.pos[1] + dir[1] * 100, e.pos[2] + dir[2] * 100);
          sl.target = tgt;
          sl.visible = !startDark;
          this.scene.add(sl, tgt);
          se.light = sl;
        } else {
          const pl = new THREE.PointLight(col, intensity, dist, 1.1);
          pl.position.set(...e.pos);
          pl.visible = !startDark;
          this.scene.add(pl);
          se.light = pl;
        }
      } else if (cls === 'light_environment') {
        const [r, g, b, br] = parseRgb(e.props._light, [255, 245, 225, 250]);
        const [ar, ag, ab] = parseRgb(e.props._ambient, [175, 200, 235, 60]);
        const sun = new THREE.DirectionalLight(new THREE.Color(r / 255, g / 255, b / 255), Math.max(0.6, Math.min(2.4, br / 160)));
        const dir = sourceAnglesToThreeDir(`${e.props.pitch ?? '-45'} ${(e.props.angles ?? '0 30 0').split(/\s+/)[1] ?? '30'} 0`);
        sun.position.set(-dir[0] * 500, Math.max(100, -dir[1] * 500), -dir[2] * 500);
        this.scene.add(sun);
        this.scene.add(new THREE.HemisphereLight(new THREE.Color(ar / 255, ag / 255, ab / 255), 0x333333, 0.6));
      } else if (cls === 'env_fog_controller' && e.props.fogenable !== '0') {
        const [r, g, b] = parseRgb(e.props.fogcolor, [160, 175, 190, 255]);
        const near = Math.max(16, Number(e.props.fogstart ?? '256') || 256);
        const far = Math.max(near + 64, Number(e.props.fogend ?? '2400') || 2400);
        const col = new THREE.Color(r / 255, g / 255, b / 255);
        this.scene.fog = new THREE.Fog(col, near, far);
        this.scene.background = col;
      } else if (se.isNpc) {
        se.mesh = this.makeNpcMesh(cls);
        se.mesh.position.set(e.pos[0], e.pos[1], e.pos[2]);
        se.mesh.userData.simEnt = se;
        se.mesh.traverse((o) => {
          o.userData.simEnt = se;
        });
        this.scene.add(se.mesh);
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
        const geo = new THREE.BoxGeometry(...size);
        const mat = new THREE.MeshLambertMaterial({ color: col });
        this.geos.push(geo);
        this.mats.push(mat);
        const m = new THREE.Mesh(geo, mat);
        m.position.set(e.pos[0], e.pos[1] + size[1] / 2, e.pos[2]);
        this.scene.add(m);
        se.mesh = m;
      }

      this.entities.push(se);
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
    this.dom.canvas.requestPointerLock?.();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    cancelAnimationFrame(this.raf);
    if (document.pointerLockElement === this.dom.canvas) document.exitPointerLock?.();
    for (const [t, ev, fn] of this.boundHandlers) t.removeEventListener(ev, fn);
    this.boundHandlers = [];
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    for (const t of this.textures) t.dispose();
    this.geos = [];
    this.mats = [];
    this.textures = [];
    this.renderer?.dispose();
    this.renderer = null;
    this.dom.overlay.hidden = true;
    this.onExit();
  }

  private makeNpcMesh(cls: string): THREE.Group {
    const grp = new THREE.Group();
    const col = cls.includes('combine') ? 0x456b96 : cls.includes('citizen') ? 0x4ca68a : 0xb84646;
    const bodyGeo = new THREE.BoxGeometry(26, 48, 20);
    const headGeo = new THREE.BoxGeometry(14, 14, 14);
    const mat = new THREE.MeshLambertMaterial({ color: col });
    const headMat = new THREE.MeshLambertMaterial({ color: 0xd8b496 });
    this.geos.push(bodyGeo, headGeo);
    this.mats.push(mat, headMat);
    const body = new THREE.Mesh(bodyGeo, mat);
    body.position.y = 24;
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.y = 56;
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
      if (document.pointerLockElement !== this.dom.canvas) {
        this.dom.canvas.requestPointerLock?.();
        return;
      }
      if (e.button === 0) this.fireWeapon();
    }) as EventListener);
    this.on(window, 'mousemove', ((e: MouseEvent) => {
      if (document.pointerLockElement !== this.dom.canvas) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch = Math.max(-1.52, Math.min(1.52, this.pitch - e.movementY * 0.0022));
    }) as EventListener);
    this.on(window, 'keydown', ((e: KeyboardEvent) => {
      if (!this.active) return;
      this.keys.add(e.code);
      if (e.code === 'Escape') {
        e.preventDefault();
        this.stop();
        return;
      }
      if (e.code === 'KeyE') this.useAction();
      else if (e.code === 'KeyF') {
        this.flashOn = !this.flashOn;
        this.flashlight.visible = this.flashOn;
      } else if (e.code === 'KeyN') {
        this.noclip = !this.noclip;
        this.vel.set(0, 0, 0);
        this.showBanner(this.noclip ? 'NOCLIP ON' : 'NOCLIP OFF', 1.2);
      } else if (e.code === 'KeyR') {
        this.respawn();
        this.showBanner('RESPAWNED', 1);
      } else if (e.code === 'Space' && this.grounded && !this.noclip) {
        this.vel.y = 242;
        this.grounded = false;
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
        else if (inp === 'enable') {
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
        } else if ((inp === 'display' || inp === 'showhudhint') && (se.classname === 'game_text' || se.classname === 'env_hudhint')) {
          this.showBanner(se.props.message || se.targetname || 'OBJECTIVE', Math.max(2, Number(se.props.holdtime ?? '3.5') || 3.5));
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
        else if (inp === 'endgame' && se.classname === 'game_end') this.showBanner('LEVEL COMPLETE (ESC to return)', 6);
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

  private findLookTarget(maxDist: number): { brush?: SimBrush; ent?: SimEntity; point?: THREE.Vector3 } {
    this.ray.setFromCamera(new THREE.Vector2(0, 0), this.cam);
    this.ray.far = maxDist;
    const targets: THREE.Object3D[] = [];
    for (const b of this.brushes) if (!b.killed && b.mesh.visible) targets.push(b.mesh);
    for (const e of this.entities) if (!e.killed && e.isNpc && e.mesh && e.mesh.visible) targets.push(e.mesh);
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
    const b = hit.brush;
    if (!b) return;
    if (b.classname === 'func_button') {
      this.fireOutput(b.outputs, 'OnPressed');
      this.showBanner(b.targetname ? `Pressed ${b.targetname}` : 'Button pressed', 1);
    } else if (b.classname === 'func_door' || b.classname === 'func_door_rotating') {
      if (b.locked) {
        this.fireOutput(b.outputs, 'OnLockedUse');
        this.showBanner('LOCKED', 1.2);
      } else {
        b.moveDir = b.moveProgress > 0.5 ? -1 : 1;
        this.fireOutput(b.outputs, b.moveDir > 0 ? 'OnOpen' : 'OnClose');
      }
    }
  }

  private fireWeapon(): void {
    const hit = this.findLookTarget(2500);
    const end = hit.point
      ? hit.point.clone()
      : this.cam.position.clone().addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(this.cam.quaternion), 800);
    const start = this.cam.position
      .clone()
      .add(new THREE.Vector3(6, -6, -12).applyQuaternion(this.cam.quaternion));
    const geo = new THREE.BufferGeometry().setFromPoints([start, end]);
    const mat = new THREE.LineBasicMaterial({ color: 0xffd275, transparent: true, opacity: 0.9 });
    const line = new THREE.Line(geo, mat);
    this.scene.add(line);
    this.tracers.push({ line, born: performance.now() });

    if (hit.brush && hit.brush.classname === 'func_breakable') {
      hit.brush.health -= 20;
      if (hit.brush.health <= 0) {
        hit.brush.killed = true;
        hit.brush.solid = false;
        hit.brush.mesh.visible = false;
        this.fireOutput(hit.brush.outputs, 'OnBreak');
      }
    } else if (hit.ent && hit.ent.isNpc) {
      hit.ent.hp -= 25;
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
    if (b.shape.startsWith('wedge') && !b.shape.startsWith('wedge_top')) {
      return this.wedgeSurfaceY(px, pz, bx0, bx1, by0, by1, bz0, bz1, b.shape);
    }
    return by1;
  }

  private overlapsBrush(px: number, py: number, pz: number, h: number, b: SimBrush): boolean {
    const r = 16;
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
      if (b.classname === 'func_door' || b.classname === 'func_movelinear' || b.classname === 'func_door_rotating') {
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
      const onLadder = this.brushes.some((b) => !b.killed && b.isLadder && this.overlapsBrush(this.pos.x, this.pos.y, this.pos.z, h, b));
      const maxSpeed = this.crouched ? 72 : this.keys.has('ShiftLeft') ? 320 : 190;

      if (onLadder) {
        this.vel.x = wish.x * 130;
        this.vel.z = wish.z * 130;
        this.vel.y = this.keys.has('KeyW') ? 170 : this.keys.has('KeyS') ? -170 : 0;
        this.grounded = true;
      } else {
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
          const spd = se.classname.includes('fast') ? 130 : 65;
          const nx = se.pos[0] + (dx / d) * spd * dt;
          const nz = se.pos[2] + (dz / d) * spd * dt;
          if (!this.collidesAt(nx, se.pos[1] + 4, nz, 64)) {
            se.pos[0] = nx;
            se.pos[2] = nz;
            se.mesh.position.set(nx, se.pos[1], nz);
            se.mesh.rotation.y = Math.atan2(dx, dz);
          }
        } else if (d <= 44 && Math.abs(this.pos.y - se.pos[1]) < 64) {
          this.takeDamage(16 * dt);
        }
      }
    }

    this.cam.position.set(this.pos.x, this.pos.y + this.eyeHeight(), this.pos.z);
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
    else this.dom.hudPrompt.textContent = '';

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.dom.hudBanner.textContent = '';
    }
    if (this.hurtFlash > 0) {
      this.hurtFlash = Math.max(0, this.hurtFlash - dt * 2.5);
      this.dom.dmgEl.style.opacity = String(this.hurtFlash * 0.45);
    }

    const horizSpeed = Math.round(Math.hypot(this.vel.x, this.vel.z));
    this.dom.hudStats.textContent =
      `HP ${Math.ceil(this.health)}   SUIT ${Math.ceil(this.suit)}   VEL ${horizSpeed} u/s   POS ${Math.round(this.pos.x)} ${Math.round(-this.pos.z)} ${Math.round(this.pos.y)}` +
      (this.kills ? `   KILLS ${this.kills}` : '') +
      (this.noclip ? '   [NOCLIP]' : '') +
      (this.fullbright ? '   [FULLBRIGHT]' : '');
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
    this.renderer?.render(this.scene, this.cam);
    this.raf = requestAnimationFrame(this.loop);
  };
}
