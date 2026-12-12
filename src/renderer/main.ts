import * as Y from 'yjs';
import { checkScene, ConnectionRow, formatConnections, Issue, parseConnections } from '../shared/check';
import { getLang, setLang, tr } from '../shared/i18n';
import { HollowMode } from '../shared/ops';
import { PREFABS, StarterMapKind } from '../shared/prefabs';
import { normalizeScene } from '../shared/scene';
import {
  BRUSH_CLASSES,
  Brush,
  CompilerSettings,
  CustomMatInfo,
  CustomMatRequest,
  DEFAULT_SKY,
  defOf,
  ENTITY_DEFS,
  Entity,
  EntityCategory,
  fromSource,
  GameTemplate,
  GRID_SIZES,
  MATERIAL_GROUPS,
  MATERIALS,
  POINT_CLASSES,
  Preset,
  SceneData,
  SHAPE_LABEL,
  SHAPES,
  Shape,
  SteamGame,
  swapYZ,
  TRIGGER_MAT,
  V3
} from '../shared/types';
import { exportVmf } from '../shared/vmfExporter';
import { importVmf } from '../shared/vmfImporter';
import { Collab } from './collab';
import { Viewport, ViewKind, VIS_CATEGORIES } from './viewport';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

const api = window.api;
const initialDoc = new Y.Doc();
const vp = new Viewport(
  { canvas: $<HTMLCanvasElement>('viewport'), hud: $('hud'), marquee: $('marquee'), quadOverlay: $('quad-overlay') },
  initialDoc
);
const collab = new Collab(initialDoc, () => ({ ...vp.getView(), sel: vp.selectedId }));

const SCENE_FILTER = [{ name: 'SrcCoop map', extensions: ['json'] }];
const VMF_FILTER = [{ name: 'Valve Map', extensions: ['vmf'] }];

let filePath: string | null = null;
let nameHint = '';
let dirty = false;
let compiling = false;
let netStatus = 'offline';
let hosting = false;
let issues: Issue[] = [];
let forceInspector = false;
let inspKey = '';
let filter = '';
let gameReady = false;
let setupDone: (() => void) | null = null;
let selectedGameTpl: GameTemplate = 'story';
let customMats: CustomMatInfo[] = [];

const ui = {
  hollow: 16,
  hollowMode: 'closed' as HollowMode,
  stepH: 8,
  stairDir: 0,
  stairClip: true,
  archPillar: 32,
  archBevel: 32,
  arrCount: 3,
  arrOffset: [128, 0, 0] as V3
};

interface SnapshotEntry {
  id: string;
  label: string;
  time: number;
  brushes: number;
  entities: number;
  json: string;
}
let snapshots: SnapshotEntry[] = [];

// ---------- small helpers ----------

const srcPos = (p: V3): V3 => [p[0], 0 - p[2], p[1]];
const fromSrcPos = (p: V3): V3 => [p[0], p[2], 0 - p[1]];
const mapName = (): string =>
  (filePath ? (filePath.split(/[\\/]/).pop() ?? '').replace(/\.srcoop\.json$|\.json$/i, '') : nameHint) || 'srcoop_map';

function log(text: string): void {
  const box = $('log');
  for (const part of text.split(/(?<=\n)/)) {
    if (!part) continue;
    const s = h('span');
    s.textContent = part;
    if (/^=== Done|^Wrote|^Created standalone/.test(part)) s.className = 'done';
    else if (/^===/.test(part)) s.className = /LEAK|failed|Cancel|not produced/i.test(part) ? 'err' : 'step';
    else if (/error|failed|leaked|can't|cannot/i.test(part)) s.className = 'err';
    else if (/warning/i.test(part)) s.className = 'warn';
    box.appendChild(s);
  }
  while (box.childElementCount > 5000) box.firstElementChild?.remove();
  box.scrollTop = box.scrollHeight;
}

function showConsole(): void {
  $('console').classList.remove('collapsed');
}

function chat(from: string, text: string, color = '#ddd'): void {
  const line = h('div');
  const b = h('b', '', from + ':');
  b.style.color = color;
  line.append(b, document.createTextNode(' ' + text));
  const box = $('chat-log');
  box.appendChild(line);
  box.scrollTop = box.scrollHeight;
  $('chat').hidden = false;
}

function setTitle(): void {
  document.title = `${dirty ? '* ' : ''}${mapName()} - SrcCoop Blockout Studio`;
}

function download(name: string, content: string): void {
  const a = h('a');
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- Snapshots / Safety Backups ----------

function loadStoredSnapshots(): void {
  try {
    const raw = localStorage.getItem('srcoop.snapshots');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) snapshots = parsed.slice(0, 12);
    }
  } catch {
    snapshots = [];
  }
}

function persistSnapshots(): void {
  try {
    // Cap persisted snapshots to top 8 under 1.5MB total
    const slim = snapshots.slice(0, 8).filter((s) => s.json.length < 250000);
    localStorage.setItem('srcoop.snapshots', JSON.stringify(slim));
  } catch {
    /* ignore storage quota */
  }
}

function takeSnapshot(label: string): void {
  const sc = vp.getScene();
  if (sc.brushes.length + sc.entities.length === 0) return;
  const json = JSON.stringify(sc);
  if (snapshots[0]?.json === json) return;
  snapshots.unshift({
    id: Math.random().toString(36).slice(2, 9),
    label,
    time: Date.now(),
    brushes: sc.brushes.length,
    entities: sc.entities.length,
    json
  });
  if (snapshots.length > 15) snapshots.length = 15;
  persistSnapshots();
}

function renderSnapshots(): void {
  const box = $('snap-list');
  box.textContent = '';
  if (!snapshots.length) {
    box.appendChild(h('div', 'hint', 'Пока нет сохранённых точек восстановления / No snapshots yet.'));
    return;
  }
  for (const s of snapshots) {
    const row = h('div', 'map-row');
    const when = new Date(s.time).toLocaleTimeString();
    const info = h('div');
    info.style.flex = '1';
    const title = h('b', '', s.label);
    const sub = h('div', '', `${when} — ${s.brushes} brushes, ${s.entities} entities`);
    sub.style.color = 'var(--dim)';
    sub.style.fontSize = '11px';
    info.append(title, sub);
    const btn = h('button', 'accent small', 'Restore / Восстановить');
    btn.addEventListener('click', () => {
      if (collab.connected && !confirm('Replace the shared Co-op map for everyone with this backup?')) return;
      try {
        const sc = normalizeScene(JSON.parse(s.json));
        replaceLocalOrSharedScene(sc);
        dirty = true;
        setTitle();
        $('snapshots-modal').hidden = true;
      } catch (e) {
        alert((e as Error).message);
      }
    });
    row.append(info, btn);
    box.appendChild(row);
  }
}

/**
 * Safely replaces the scene:
 * - If offline, swaps to a brand-new Y.Doc first so old Yjs history never bloats or collides with future Co-op sessions.
 * - If online in Co-op, applies cleanly as one shared transaction.
 */
function replaceLocalOrSharedScene(sc: SceneData): void {
  if (!collab.connected) {
    const fresh = new Y.Doc();
    vp.replaceDoc(fresh);
    collab.setDoc(fresh);
  }
  vp.loadScene(sc);
}

// ---------- i18n ----------

function applyI18n(): void {
  const lang = getLang();
  document.documentElement.lang = lang;
  $('lang-btn').textContent = lang.toUpperCase();
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const k = el.dataset.i18n!;
    if (el.id === 'btn-compile' && compiling) el.textContent = tr('tb.compiling');
    else el.textContent = tr(k, el.textContent ?? '');
  });
  $<HTMLInputElement>('filter').placeholder = tr('ol.filter');
  populateEntityDropdown();
  populatePrefabDropdown();
  renderVisgroups();
  refresh(true);
}

$('lang-btn').addEventListener('click', () => {
  setLang(getLang() === 'ru' ? 'en' : 'ru');
  applyI18n();
});

// ---------- files ----------

async function saveScene(saveAs: boolean): Promise<void> {
  const content = JSON.stringify(vp.getScene(), null, 2);
  if (!api) {
    download(`${mapName()}.srcoop.json`, content);
    return;
  }
  const path = await api.saveFile({
    defaultName: `${mapName()}.srcoop.json`,
    filters: SCENE_FILTER,
    content,
    path: saveAs ? undefined : (filePath ?? undefined)
  });
  if (!path) return;
  filePath = path;
  dirty = false;
  setTitle();
  void api.autosaveClear();
}

function loadText(text: string, path: string | null, hint = ''): void {
  try {
    if (dirty) takeSnapshot(`Before opening ${hint || path || 'map'}`);
    const sc = normalizeScene(JSON.parse(text));
    replaceLocalOrSharedScene(sc);
    filePath = path;
    nameHint = hint;
    dirty = false;
    issues = [];
    vp.setLeak(null);
    vp.frameSelected();
    setTitle();
    refresh(true);
  } catch (e) {
    alert(`Cannot open map: ${(e as Error).message}`);
  }
}

async function openScene(): Promise<void> {
  if (api) {
    const r = await api.openFile({ filters: SCENE_FILTER });
    if (r) loadText(r.content, r.path);
    return;
  }
  const inp = h('input');
  inp.type = 'file';
  inp.accept = '.json';
  inp.onchange = async () => {
    const f = inp.files?.[0];
    if (f) loadText(await f.text(), null, f.name.replace(/\.srcoop\.json$|\.json$/i, ''));
  };
  inp.click();
}

async function readTextFile(filters: { name: string; extensions: string[] }[], accept: string): Promise<{ text: string; name: string } | null> {
  if (api) {
    const r = await api.openFile({ filters });
    return r ? { text: r.content, name: (r.path.split(/[\\/]/).pop() ?? '').replace(/\.[^.]*$/, '') } : null;
  }
  return new Promise((resolve) => {
    const inp = h('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.onchange = async () => {
      const f = inp.files?.[0];
      resolve(f ? { text: await f.text(), name: f.name.replace(/\.[^.]*$/, '') } : null);
    };
    inp.click();
  });
}

async function importVmfFile(): Promise<void> {
  if (dirty && !confirm('Discard unsaved changes? (A local backup snapshot will still be kept)')) return;
  if (collab.connected && !confirm('You are in a co-op session: this replaces the shared map for everyone. Continue?')) return;
  const f = await readTextFile(VMF_FILTER, '.vmf');
  if (!f) return;
  try {
    if (dirty) takeSnapshot(`Before VMF import (${mapName()})`);
    const res = importVmf(f.text);
    replaceLocalOrSharedScene(res.scene);
    filePath = null;
    nameHint = f.name;
    issues = [];
    vp.setLeak(null);
    vp.undoManager.clear();
    vp.select(null);
    vp.frameSelected();
    if (res.flagged.length) vp.select(res.flagged, 'set', false);
    showConsole();
    log(`\n=== Import: ${f.name}.vmf ===\n${res.notes.join('\n')}\n`);
    setTitle();
    refresh(true);
  } catch (e) {
    alert(`Cannot import: ${(e as Error).message}`);
  }
}

async function exportFile(): Promise<void> {
  const vmf = exportVmf(vp.getScene(), { grid: vp.snap });
  if (api) await api.saveFile({ defaultName: `${mapName()}.vmf`, filters: VMF_FILTER, content: vmf });
  else download(`${mapName()}.vmf`, vmf);
}

let autosaveTimer = 0;
let autoSnapCounter = 0;
function scheduleAutosave(): void {
  window.clearTimeout(autosaveTimer);
  autosaveTimer = window.setTimeout(() => {
    if (api) void api.autosaveWrite(JSON.stringify(vp.getScene()));
    if (++autoSnapCounter % 15 === 0) takeSnapshot(`Auto-backup (${mapName()})`);
  }, 4000);
}

vp.onDocChange = () => {
  if (!dirty) {
    dirty = true;
    setTitle();
  }
  scheduleAutosave();
};

// ---------- compile ----------

async function compile(runOnly = false): Promise<void> {
  if (!api) return alert('Compiling only works in the desktop app.');
  if (compiling) return;
  if (!(await ensureGame(() => void compile(runOnly)))) return;
  compiling = true;
  const btn = $<HTMLButtonElement>('btn-compile');
  const cancelBtn = $<HTMLButtonElement>('btn-cancel-compile');
  btn.disabled = true;
  btn.textContent = tr('tb.compiling');
  cancelBtn.hidden = false;
  showConsole();
  vp.setLeak(null);
  try {
    const scene = vp.getScene();
    if (!runOnly) {
      for (const i of checkScene(scene).filter((x) => x.level !== 'info'))
        log(`${i.level === 'error' ? 'error' : 'warning'}: [pre-check] ${i.text}\n`);
    }
    const res = await api.compile({
      mapName: mapName(),
      vmf: runOnly ? '' : exportVmf(scene, { grid: vp.snap }),
      run: $<HTMLInputElement>('run-game').checked,
      runOnly
    });
    if (res.leak) {
      vp.setLeak(res.leak.map(fromSource));
      chat('compiler', 'Leak found: the red line shows where the map is open.', '#ff6b6b');
    }
  } finally {
    compiling = false;
    btn.disabled = false;
    btn.textContent = tr('tb.compile');
    cancelBtn.hidden = true;
    refresh();
  }
}

// ---------- actions ----------

const actions: Record<string, () => void> = {
  studio: () => void openStudio(),
  new: () => ($('new-modal').hidden = false),
  open: () => void openScene(),
  importvmf: () => void importVmfFile(),
  save: () => void saveScene(false),
  saveas: () => void saveScene(true),
  export: () => void exportFile(),
  snapshots: () => {
    renderSnapshots();
    $('snapshots-modal').hidden = false;
  },
  undo: () => vp.undo(),
  redo: () => vp.redo(),
  'tool-select': () => vp.setTool('select'),
  'tool-draw': () => vp.setTool('draw'),
  'tool-measure': () => vp.setTool(vp.tool === 'measure' ? 'select' : 'measure'),
  brush: () => vp.addBrush(),
  dup: () => vp.duplicateSelected(),
  del: () => vp.deleteSelected(),
  rotl: () => vp.rotateSelected(-1),
  rotr: () => vp.rotateSelected(1),
  punch: () => {
    const n = vp.carveWithSelection();
    if (!n) alert(getLang() === 'ru'
      ? 'Выделите браш-«резак», пересекающий стену, и нажмите «Вырез (CSG)», чтобы прорубить аккуратный дверной или оконный проём.'
      : 'Select a cutter box overlapping a wall brush, then click Punch Hole to carve an opening.');
  },
  translate: () => vp.setMode('translate'),
  scale: () => vp.setMode('scale'),
  wire: () => vp.setWire(!vp.wire),
  links: () => vp.setShowLinks(!vp.showLinks),
  player: () => vp.setShowPlayer(!vp.showPlayer),
  roofs: () => vp.setHideRoofs(!vp.hideRoofs),
  frame: () => vp.frameSelected(),
  check: () => {
    issues = checkScene(vp.getScene());
    vp.select(null);
    forceInspector = true;
    refresh();
  },
  compile: () => void compile(false),
  cancelcompile: () => void api?.cancelCompile(),
  runonly: () => void compile(true),
  palette: () => openPalette(),
  net: () => void openNet(),
  settings: () => void openSettings(),
  help: () => ($('help-modal').hidden = false)
};

document.querySelectorAll<HTMLButtonElement>('button[data-act]').forEach((b) =>
  b.addEventListener('click', () => {
    actions[b.dataset.act ?? '']?.();
    refresh();
  })
);

document.querySelectorAll<HTMLElement>('[data-qview]').forEach((el) =>
  el.addEventListener('click', () => vp.setView(el.dataset.qview as ViewKind))
);

for (const g of GRID_SIZES) $<HTMLSelectElement>('snap').add(new Option(String(g), String(g)));
$<HTMLSelectElement>('snap').value = '16';
$('snap').addEventListener('change', (e) => vp.setSnap(Number((e.target as HTMLSelectElement).value)));
$('view-sel').addEventListener('change', (e) => vp.setView((e.target as HTMLSelectElement).value as ViewKind));

const shapeSel = $<HTMLSelectElement>('shape-sel');
for (const s of SHAPES) shapeSel.add(new Option(SHAPE_LABEL[s], s));
shapeSel.addEventListener('change', () => (vp.drawShape = shapeSel.value as Shape));

const matSel = $<HTMLSelectElement>('mat-sel');
function populateMaterialSelect(): void {
  const prev = vp.drawMaterial;
  matSel.textContent = '';
  const dlMats = $('dl-mats');
  dlMats.textContent = '';

  if (customMats.length) {
    const grp = document.createElement('optgroup');
    grp.label = getLang() === 'ru' ? 'Материалы вашей игры' : 'Custom Game Materials';
    for (const cm of customMats) {
      grp.appendChild(new Option(cm.material.replace(/^SRCOOP\//, '★ ').toLowerCase(), cm.material));
      dlMats.appendChild(new Option(cm.material));
    }
    matSel.appendChild(grp);
  }

  for (const cat of MATERIAL_GROUPS) {
    const grp = document.createElement('optgroup');
    grp.label = getLang() === 'ru' ? cat.labelRu : cat.label;
    for (const m of cat.items) {
      grp.appendChild(new Option(m.replace(/^(DEV|TOOLS)\//, '').toLowerCase(), m));
      dlMats.appendChild(new Option(m));
    }
    matSel.appendChild(grp);
  }
  if ([...matSel.options].some((o) => o.value === prev)) matSel.value = prev;
}
populateMaterialSelect();
matSel.addEventListener('change', () => (vp.drawMaterial = matSel.value));

vp.onPickMaterial = (mat) => {
  if (![...matSel.options].some((o) => o.value === mat)) {
    matSel.add(new Option(mat, mat));
  }
  matSel.value = mat;
};

const entAdd = $<HTMLSelectElement>('ent-add');
function populateEntityDropdown(): void {
  entAdd.textContent = '';
  entAdd.add(new Option(tr('tb.ent'), ''));
  const byCat = new Map<string, string[]>();
  for (const c of POINT_CLASSES) {
    const cat: EntityCategory = ENTITY_DEFS[c].category ?? 'Logic & Game Flow';
    const arr = byCat.get(cat) ?? [];
    arr.push(c);
    byCat.set(cat, arr);
  }
  for (const [cat, list] of byCat) {
    const grp = document.createElement('optgroup');
    grp.label = cat;
    for (const c of list) grp.appendChild(new Option(c, c));
    entAdd.appendChild(grp);
  }
}
populateEntityDropdown();
entAdd.addEventListener('change', () => {
  if (entAdd.value) vp.addEntity(entAdd.value);
  entAdd.value = '';
});

const prefabAdd = $<HTMLSelectElement>('prefab-add');
function populatePrefabDropdown(): void {
  prefabAdd.textContent = '';
  prefabAdd.add(new Option(tr('tb.prefab'), ''));
  const ru = getLang() === 'ru';
  for (const p of PREFABS) prefabAdd.add(new Option(ru ? p.labelRu : p.label, p.id));
}
populatePrefabDropdown();
prefabAdd.addEventListener('change', () => {
  if (prefabAdd.value) vp.insertPrefab(prefabAdd.value);
  prefabAdd.value = '';
});

for (const c of POINT_CLASSES) $('dl-point').appendChild(new Option(c));
for (const c of BRUSH_CLASSES) $('dl-brush').appendChild(new Option(c));

$('preset').addEventListener('change', async () => {
  if (!api) return;
  const s = await api.getSettings();
  await api.setSettings({ ...s, preset: $<HTMLSelectElement>('preset').value as Preset });
});

$('cons-toggle').addEventListener('click', () => $('console').classList.toggle('collapsed'));
$('cons-clear').addEventListener('click', () => ($('log').textContent = ''));
if (api) api.onLog(log);

document.querySelectorAll<HTMLElement>('.modal').forEach((m) => {
  m.addEventListener('mousedown', (e) => {
    if (e.target === m) m.hidden = true;
  });
  m.querySelectorAll<HTMLElement>('[data-close]').forEach((b) => b.addEventListener('click', () => (m.hidden = true)));
});

window.addEventListener('keydown', (e) => {
  const ctrl = e.ctrlKey || e.metaKey;
  const typing = e.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
  if (ctrl && e.code === 'KeyK') {
    e.preventDefault();
    openPalette();
  } else if (ctrl && e.code === 'KeyS') {
    e.preventDefault();
    void saveScene(e.shiftKey);
  } else if (ctrl && e.code === 'KeyN') {
    e.preventDefault();
    $('new-modal').hidden = false;
  } else if (ctrl && e.code === 'KeyO') {
    e.preventDefault();
    void openScene();
  } else if (ctrl && e.code === 'KeyE') {
    e.preventDefault();
    void exportFile();
  } else if (e.code === 'F5') {
    e.preventDefault();
    void compile(false);
  } else if (e.code === 'F1' || (!typing && e.key === '?')) {
    e.preventDefault();
    $('help-modal').hidden = false;
  } else if (e.code === 'Escape') {
    document.querySelectorAll<HTMLElement>('.modal').forEach((m) => (m.hidden = true));
  }
});

// ---------- Command Palette (Ctrl+K) ----------

interface PaletteCmd {
  title: string;
  cat: string;
  run: () => void;
}

function buildPaletteCommands(): PaletteCmd[] {
  const ru = getLang() === 'ru';
  const cmds: PaletteCmd[] = [
    { title: ru ? 'Открыть Студию Игры (Создать игру с нуля)' : 'Open Game Studio (Create New Game)', cat: 'Studio', run: () => void openStudio() },
    { title: ru ? 'Проверить карту на утечки и ошибки (Check)' : 'Check Map for Leaks & Broken I/O', cat: 'Map', run: actions.check },
    { title: ru ? 'Обернуть карту в Skybox + Солнце' : 'Seal Outdoor Map with Skybox + Sunlight', cat: 'Generator', run: () => void vp.sealWithSkybox(256) },
    { title: ru ? 'Вырезать проём в стене (Punch Hole / CSG)' : 'Punch Hole / Carve Doorway (Ctrl+Shift+X)', cat: 'Modeling', run: actions.punch },
    { title: ru ? 'Превратить стену в арку (Make Archway)' : 'Make Vaulted Archway from Box', cat: 'Generator', run: () => void vp.archSelected(ui.archPillar, ui.archBevel) },
    { title: ru ? 'Сделать полую комнату (Hollow Ctrl+H)' : 'Hollow Box into Room (Ctrl+H)', cat: 'Generator', run: () => void vp.hollowSelected(ui.hollow, ui.hollowMode) },
    { title: ru ? 'Сделать лестницу с плавным Playerclip' : 'Generate Stairs with Smooth Playerclip', cat: 'Generator', run: () => void vp.stairsSelected(ui.stairDir, ui.stepH, true) },
    { title: ru ? 'Выровнять выделенное по сетке (Ctrl+B)' : 'Snap Selection to Grid (Ctrl+B)', cat: 'Transform', run: () => vp.snapSelectedToGrid() },
    { title: ru ? 'Заменить материал на всей карте...' : 'Replace Material across Map...', cat: 'Material', run: () => openReplaceMat() },
    { title: ru ? '4-оконный режим Quad View (5 / F2)' : 'Toggle 4-Quad Split View (5 / F2)', cat: 'View', run: () => vp.setView(vp.view === 'quad' ? 'persp' : 'quad') },
    { title: ru ? 'Срез крыш / Скрыть потолки (Alt+C)' : 'Toggle Roof Cutaway (Alt+C)', cat: 'View', run: () => vp.setHideRoofs(!vp.hideRoofs) },
    { title: ru ? 'Силуэт игрока 72 юнита (P)' : 'Toggle 72u Player Scale Mannequin (P)', cat: 'View', run: () => vp.setShowPlayer(!vp.showPlayer) },
    { title: ru ? 'Показать все скрытые объекты (Shift+H)' : 'Show All Hidden Objects (Shift+H)', cat: 'View', run: () => vp.showAll() },
    { title: ru ? 'Точки восстановления и бэкапы' : 'Safety Backups & Restore Snapshots', cat: 'File', run: actions.snapshots }
  ];
  for (const p of PREFABS) {
    cmds.push({ title: `${ru ? 'Префаб' : 'Prefab'}: ${ru ? p.labelRu : p.label}`, cat: 'Prefab', run: () => vp.insertPrefab(p.id) });
  }
  for (const c of POINT_CLASSES) {
    cmds.push({ title: `+ Entity: ${c}`, cat: ENTITY_DEFS[c].category ?? 'Entity', run: () => void vp.addEntity(c) });
  }
  for (const c of BRUSH_CLASSES) {
    cmds.push({ title: `Tie Brush -> ${c}`, cat: 'Brush Entity', run: () => vp.setBrushEntity(c) });
  }
  for (const s of SHAPES) {
    cmds.push({
      title: `Shape: ${SHAPE_LABEL[s]}`,
      cat: 'Shape',
      run: () => {
        vp.drawShape = s;
        shapeSel.value = s;
        if (vp.selectedBrushes.length) vp.updateSelectedBrushes({ shape: s });
      }
    });
  }
  return cmds;
}

let palFiltered: PaletteCmd[] = [];
let palIdx = 0;

function openPalette(): void {
  $('palette-modal').hidden = false;
  const inp = $<HTMLInputElement>('pal-in');
  inp.value = '';
  renderPalette('');
  setTimeout(() => inp.focus(), 10);
}

function renderPalette(query: string): void {
  const q = query.trim().toLowerCase();
  const all = buildPaletteCommands();
  palFiltered = (q ? all.filter((c) => c.title.toLowerCase().includes(q) || c.cat.toLowerCase().includes(q)) : all).slice(0, 30);
  palIdx = 0;
  const box = $('palette-list');
  box.textContent = '';
  palFiltered.forEach((cmd, idx) => {
    const b = h('button', `pal-item${idx === palIdx ? ' on' : ''}`);
    b.append(h('span', '', cmd.title), h('small', '', cmd.cat));
    b.addEventListener('click', () => {
      $('palette-modal').hidden = true;
      cmd.run();
      refresh(true);
    });
    box.appendChild(b);
  });
}

$('pal-in').addEventListener('input', (e) => renderPalette((e.target as HTMLInputElement).value));
$('pal-in').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!palFiltered.length) return;
    palIdx = (palIdx + (e.key === 'ArrowDown' ? 1 : -1) + palFiltered.length) % palFiltered.length;
    document.querySelectorAll('#palette-list .pal-item').forEach((el, i) => el.classList.toggle('on', i === palIdx));
  } else if (e.key === 'Enter' && palFiltered[palIdx]) {
    e.preventDefault();
    $('palette-modal').hidden = true;
    palFiltered[palIdx].run();
    refresh(true);
  }
});

// ---------- Replace Material Modal & Snapshots Modal ----------

function openReplaceMat(initialFrom?: string): void {
  const selMat = initialFrom ?? vp.selectedBrushes[0]?.material ?? vp.drawMaterial;
  $<HTMLInputElement>('rm-from').value = selMat;
  $<HTMLInputElement>('rm-to').value = vp.drawMaterial;
  $<HTMLInputElement>('rm-sel-only').checked = vp.selectedBrushes.length > 1;
  $('repmat-modal').hidden = false;
}

$('rm-apply').addEventListener('click', () => {
  const n = vp.replaceMaterial(
    $<HTMLInputElement>('rm-from').value,
    $<HTMLInputElement>('rm-to').value,
    $<HTMLInputElement>('rm-sel-only').checked
  );
  $('repmat-modal').hidden = true;
  log(`Replaced material on ${n} brush(es).\n`);
  refresh(true);
});

$('snap-take').addEventListener('click', () => {
  takeSnapshot(`Manual backup (${mapName()})`);
  renderSnapshots();
});

// ---------- Settings & Game Setup ----------

async function openSettings(): Promise<void> {
  if (!api) return alert('Settings are only available in the desktop app.');
  const s = await api.getSettings();
  $<HTMLInputElement>('s-current').value = s.gameDir ? `${s.gameDir.split(/[\\/]/).pop()}   (${s.gameDir})` : 'Not set yet';
  $<HTMLInputElement>('s-bin').value = s.binDir;
  $<HTMLInputElement>('s-game').value = s.gameDir;
  $<HTMLInputElement>('s-exe').value = s.gameExe;
  $<HTMLInputElement>('s-args').value = s.launchArgs;
  $<HTMLInputElement>('s-threads').value = String(s.threads);
  $<HTMLInputElement>('s-vbsp').value = s.vbspArgs;
  $<HTMLInputElement>('s-vvis').value = s.vvisArgs;
  $<HTMLInputElement>('s-vrad').value = s.vradArgs;
  $('settings-modal').hidden = false;
}

document.querySelectorAll<HTMLButtonElement>('button[data-pick]').forEach((b) =>
  b.addEventListener('click', async () => {
    const p = await api?.pickPath(b.dataset.kind === 'file' ? 'file' : 'dir');
    if (p) $<HTMLInputElement>(b.dataset.pick!).value = p;
  })
);
$('s-save').addEventListener('click', async () => {
  if (!api) return;
  const cur = await api.getSettings();
  const s: CompilerSettings = {
    ...cur,
    binDir: $<HTMLInputElement>('s-bin').value.trim(),
    gameDir: $<HTMLInputElement>('s-game').value.trim(),
    gameExe: $<HTMLInputElement>('s-exe').value.trim(),
    launchArgs: $<HTMLInputElement>('s-args').value.trim(),
    threads: Math.max(0, Math.floor(Number($<HTMLInputElement>('s-threads').value) || 0)),
    vbspArgs: $<HTMLInputElement>('s-vbsp').value.trim(),
    vvisArgs: $<HTMLInputElement>('s-vvis').value.trim(),
    vradArgs: $<HTMLInputElement>('s-vrad').value.trim()
  };
  await api.setSettings(s);
  gameReady = !!(s.binDir && s.gameDir);
  await syncProjectMaterials();
  $('settings-modal').hidden = true;
  refresh();
});

async function syncProjectMaterials(): Promise<void> {
  if (!api) return;
  const info = await api.getProjectInfo();
  customMats = info?.customMaterials ?? [];
  for (const cm of customMats) vp.registerCustomMaterial(cm.material, cm.color, cm.pattern);
  populateMaterialSelect();
}

async function applyGame(g: SteamGame): Promise<void> {
  if (!api) return;
  const s = await api.getSettings();
  await api.setSettings({ ...s, binDir: g.binDir, gameDir: g.gameDir, gameExe: g.gameExe });
  gameReady = true;
  await syncProjectMaterials();
  refresh();
}

async function chooseGame(g: SteamGame, notes: string[] = []): Promise<void> {
  await applyGame(g);
  $('setup-modal').hidden = true;
  log(`Using game: ${g.label}\n${notes.length ? notes.join('\n') + '\n' : ''}`);
  if (notes.some((n) => /not found|Several|Created standalone/.test(n))) showConsole();
  const next = setupDone;
  setupDone = null;
  next?.();
}

function renderSetupList(list: SteamGame[]): void {
  const box = $('setup-list');
  box.textContent = '';
  if (!list.length)
    box.appendChild(
      h(
        'div',
        'hint tight',
        'No Steam games with Source tools found. Install "Source SDK Base 2013 Singleplayer" from Steam (Library -> Tools), or pick a folder below.'
      )
    );
  for (const g of list) {
    const b = h('button', 'big');
    b.appendChild(document.createTextNode(g.label));
    const small = h('small', '', g.gameDir);
    b.append(h('br'), small);
    b.addEventListener('click', () => void chooseGame(g));
    box.appendChild(b);
  }
}

async function openSetup(done?: () => void): Promise<void> {
  if (!api) return void alert('Game setup is only available in the desktop app.');
  setupDone = done ?? null;
  $('setup-msg').textContent = '';
  $('settings-modal').hidden = true;
  $('setup-modal').hidden = false;
  renderSetupList(await api.detectSteam());
}

async function ensureGame(next: () => void): Promise<boolean> {
  if (!api) return false;
  const s = await api.getSettings();
  if (s.binDir && s.gameDir) {
    gameReady = true;
    return true;
  }
  const list = await api.detectSteam();
  if (list.length === 1) {
    await applyGame(list[0]);
    log(`Using ${list[0].label} (found automatically). Change it any time in Settings.\n`);
    return true;
  }
  await openSetup(next);
  return false;
}

$('s-change').addEventListener('click', () => void openSetup());
$('setup-adv').addEventListener('click', () => {
  $('setup-modal').hidden = true;
  void openSettings();
});
$('setup-open-studio').addEventListener('click', () => {
  $('setup-modal').hidden = true;
  void openStudio('st-create');
});
$('setup-pick').addEventListener('click', async () => {
  const r = await api?.pickGameFolder();
  if (!r) return;
  if (r.game) await chooseGame(r.game, r.notes);
  else $('setup-msg').textContent = r.notes.join('\n');
});
$('setup-create').addEventListener('click', async () => {
  const name = $<HTMLInputElement>('setup-name').value;
  if (!name.trim()) return void ($('setup-msg').textContent = 'Type a name for your new game first.');
  const r = await api?.createGame({ name, template: 'story' });
  if (!r) return;
  if (r.game) {
    await chooseGame(r.game, r.notes);
    if (r.starterMap && (!dirty || confirm('Open the new game\'s starter Chapter 1 map?'))) {
      loadText(r.starterMap, r.starterMapPath ?? null, 'ch1_start');
    }
  } else $('setup-msg').textContent = r.notes.join('\n');
});

// ---------- GAME STUDIO (Create & Manage Standalone Source Games From Scratch) ----------

function switchStudioTab(tabId: string): void {
  document.querySelectorAll<HTMLElement>('[data-st-tab]').forEach((b) => b.classList.toggle('on', b.dataset.stTab === tabId));
  for (const id of ['st-create', 'st-maps', 'st-mats']) $(id).hidden = id !== tabId;
}

document.querySelectorAll<HTMLElement>('[data-st-tab]').forEach((b) =>
  b.addEventListener('click', () => {
    switchStudioTab(b.dataset.stTab!);
    void refreshStudioInfo();
  })
);

document.querySelectorAll<HTMLElement>('#st-templates [data-tpl]').forEach((card) =>
  card.addEventListener('click', () => {
    selectedGameTpl = card.dataset.tpl as GameTemplate;
    document.querySelectorAll<HTMLElement>('#st-templates [data-tpl]').forEach((c) => c.classList.toggle('on', c === card));
  })
);

async function openStudio(defaultTab?: string): Promise<void> {
  $('studio-modal').hidden = false;
  $('studio-msg').textContent = '';
  if (api) {
    const info = await api.getProjectInfo();
    switchStudioTab(defaultTab ?? (info ? 'st-maps' : 'st-create'));
    await refreshStudioInfo();
  } else {
    switchStudioTab('st-create');
    $('studio-msg').textContent = 'Note: Desktop app (Electron) is required to write mod folders to Steam sourcemods. You can still preview starter levels via New!';
  }
}

async function refreshStudioInfo(): Promise<void> {
  if (!api) return;
  const info = await api.getProjectInfo();
  const banner = $('st-game-banner');
  const mapList = $('st-map-list');
  const cmList = $('cm-list');
  mapList.textContent = '';
  cmList.textContent = '';

  if (!info) {
    banner.textContent = 'Игра ещё не выбрана. Создайте новую игру во вкладке «1. Новая игра с нуля» или выберите существующую папку.';
    return;
  }
  banner.textContent = `Активная игра: ${info.title}  (${info.gameDir})  |  Стартовая карта: ${info.startMap || '(не задана)'}`;

  if (!info.maps.length) {
    mapList.appendChild(h('div', 'hint tight', 'В проекте пока нет сохранённых карт. Нажмите «Сохранить текущую карту в игру» или создайте новую главу выше.'));
  }
  for (const m of info.maps) {
    const row = h('div', 'map-row');
    const title = h('b', '', m.name);
    row.appendChild(title);
    if (m.isStart) row.appendChild(h('span', 'pill acc', 'Chapter 1 Start'));
    if (m.hasJson) row.appendChild(h('span', 'pill ok', '.srcoop.json'));
    if (m.hasBsp) row.appendChild(h('span', 'pill ok', '.bsp ready'));

    if (m.hasJson) {
      const openBtn = h('button', 'small', 'Открыть');
      openBtn.addEventListener('click', async () => {
        if (dirty && !confirm('Discard unsaved changes?')) return;
        const f = await api.openProjectMap(m.name);
        if (f) {
          loadText(f.content, f.path, m.name);
          $('studio-modal').hidden = true;
        }
      });
      row.appendChild(openBtn);
    }

    if (!m.isStart) {
      const startBtn = h('button', 'small', 'Сделать стартовой');
      startBtn.title = 'Записывает эту карту в cfg/chapter1.cfg и фон главного меню';
      startBtn.addEventListener('click', async () => {
        await api.setProjectStartMap(m.name, true);
        await refreshStudioInfo();
      });
      row.appendChild(startBtn);
    }

    if (m.name !== mapName()) {
      const linkBtn = h('button', 'small', '+ Переход сюда');
      linkBtn.title = 'Поставить на текущую карту триггер перехода (trigger_changelevel + info_landmark) на эту карту';
      linkBtn.addEventListener('click', () => {
        const lm = `lm_to_${m.name}`;
        vp.insertPrefab('level_exit');
        for (const b of vp.selectedBrushes) {
          if (b.ent?.classname === 'trigger_changelevel') {
            vp.updateBrush(b.id, { ent: { ...b.ent, props: { ...b.ent.props, map: m.name, landmark: lm } } });
          }
        }
        for (const e of vp.selectedEntities) {
          if (e.classname === 'info_landmark') {
            vp.updateEntity(e.id, { props: { ...e.props, targetname: lm } });
          }
        }
        $('studio-modal').hidden = true;
        refresh(true);
      });
      row.appendChild(linkBtn);
    }

    mapList.appendChild(row);
  }

  customMats = info.customMaterials;
  populateMaterialSelect();
  if (!customMats.length) {
    cmList.appendChild(h('div', 'hint tight', 'Пока нет кастомных материалов. Создайте первый материал выше!'));
  } else {
    for (const cm of customMats) {
      const row = h('div', 'map-row');
      const sw = h('span');
      Object.assign(sw.style, {
        width: '16px',
        height: '16px',
        borderRadius: '3px',
        background: cm.color,
        border: '1px solid #000',
        display: 'inline-block'
      });
      row.append(sw, h('b', '', cm.material), h('span', 'pill', cm.pattern), h('span', 'pill', cm.surfaceprop));
      const useBtn = h('button', 'small accent', 'Выбрать / Применить');
      useBtn.addEventListener('click', () => {
        vp.drawMaterial = cm.material;
        matSel.value = cm.material;
        if (vp.selectedBrushes.length) vp.updateSelectedBrushes({ material: cm.material });
        $('studio-modal').hidden = true;
        refresh(true);
      });
      row.appendChild(useBtn);
      cmList.appendChild(row);
    }
  }
}

$('st-create-btn').addEventListener('click', async () => {
  if (!api) return alert('Creating a standalone Source mod folder requires the desktop app.');
  const name = $<HTMLInputElement>('st-name').value.trim();
  const author = $<HTMLInputElement>('st-author').value.trim();
  if (!name) {
    $('studio-msg').textContent = 'Введите название вашей новой игры!';
    return;
  }
  $('studio-msg').textContent = 'Создание структуры игры и стартового уровня...';
  const r = await api.createGame({ name, author, template: selectedGameTpl });
  if (!r.game) {
    $('studio-msg').textContent = r.notes.join('\n');
    return;
  }
  await applyGame(r.game);
  showConsole();
  log(`\n=== Game Studio: ${name} ===\n${r.notes.join('\n')}\n`);
  if (r.starterMap) {
    loadText(r.starterMap, r.starterMapPath ?? null, 'ch1_start');
  }
  $('studio-modal').hidden = true;
});

$('st-save-proj').addEventListener('click', async () => {
  if (!api) return;
  const name = prompt('Имя карты в проекте (латиницей, например ch1_start или ch2_lab):', mapName());
  if (!name) return;
  const savedPath = await api.saveProjectMap(name, JSON.stringify(vp.getScene(), null, 2));
  if (savedPath) {
    filePath = savedPath;
    dirty = false;
    setTitle();
    await refreshStudioInfo();
  }
});

$('st-launch-menu').addEventListener('click', async () => {
  if (!api) return;
  showConsole();
  const ok = await api.launchModMenu();
  if (!ok) alert('Не удалось запустить exe игры. Проверьте настройки игры.');
});

$('st-pick-other').addEventListener('click', () => {
  $('studio-modal').hidden = true;
  void openSetup();
});

$('st-new-map-btn').addEventListener('click', async () => {
  if (!api) return;
  const rawName = $<HTMLInputElement>('st-new-map-name').value.trim();
  if (!rawName) return alert('Введите имя новой карты (например ch2_sewers).');
  if (dirty && !confirm('Текущая карта не сохранена. Продолжить?')) return;
  const tpl = $<HTMLSelectElement>('st-new-map-tpl').value as StarterMapKind;
  vp.loadStarterTemplate(tpl, rawName.toUpperCase());
  const savedPath = await api.saveProjectMap(rawName, JSON.stringify(vp.getScene(), null, 2));
  filePath = savedPath;
  nameHint = rawName;
  dirty = false;
  setTitle();
  $<HTMLInputElement>('st-new-map-name').value = '';
  await refreshStudioInfo();
  $('studio-modal').hidden = true;
  vp.frameSelected();
});

$('cm-create-btn').addEventListener('click', async () => {
  if (!api) return alert('Custom .VMT writing requires the desktop app.');
  const name = $<HTMLInputElement>('cm-name').value.trim();
  if (!name) return alert('Введите название материала (латиницей, например neon_blue).');
  try {
    const req: CustomMatRequest = {
      name,
      color: $<HTMLInputElement>('cm-color').value,
      pattern: $<HTMLSelectElement>('cm-pattern').value as CustomMatRequest['pattern'],
      surfaceprop: $<HTMLSelectElement>('cm-surf').value
    };
    const cm = await api.createCustomMaterial(req);
    vp.registerCustomMaterial(cm.material, cm.color, cm.pattern);
    vp.drawMaterial = cm.material;
    if (vp.selectedBrushes.length) vp.updateSelectedBrushes({ material: cm.material });
    $<HTMLInputElement>('cm-name').value = '';
    await refreshStudioInfo();
    log(`Created custom Source material: ${cm.material}\n`);
  } catch (e) {
    alert((e as Error).message);
  }
});

// ---------- New Map, Welcome, Manual ----------

function newMap(kind: StarterMapKind): void {
  if (dirty && !confirm('Discard unsaved changes? (A backup snapshot will be saved automatically)')) return;
  if (collab.connected && !confirm('You are in a co-op session: this replaces the shared map for everyone. Continue?')) return;
  if (dirty) takeSnapshot(`Before new map (${mapName()})`);
  if (!collab.connected) {
    const fresh = new Y.Doc();
    vp.replaceDoc(fresh);
    collab.setDoc(fresh);
  }
  vp.loadStarterTemplate(kind);
  filePath = null;
  nameHint = '';
  issues = [];
  vp.setLeak(null);
  vp.resetCamera();
  if (kind !== 'empty' && kind !== 'room') vp.frameSelected();
  vp.undoManager.clear();
  window.clearTimeout(autosaveTimer);
  dirty = false;
  setTitle();
  void api?.autosaveClear();
  $('new-modal').hidden = true;
  refresh(true);
}
document.querySelectorAll<HTMLElement>('[data-new]').forEach((b) =>
  b.addEventListener('click', () => newMap(b.dataset.new as StarterMapKind))
);

document.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll<HTMLElement>('[data-tab]').forEach((x) => x.classList.toggle('on', x === b));
    for (const id of ['m-ru', 'm-en', 'm-keys']) $(id).hidden = id !== b.dataset.tab;
  })
);

const closeWelcome = (): void => {
  localStorage.setItem('srcoop.welcome', '2');
  $('welcome-modal').hidden = true;
};
$('w-go').addEventListener('click', closeWelcome);
$('w-manual').addEventListener('click', () => {
  closeWelcome();
  $('help-modal').hidden = false;
});
$('w-studio').addEventListener('click', () => {
  closeWelcome();
  void openStudio('st-create');
});

function tipText(): string {
  if (!vp.brushes.size) return tr('tip.empty');
  const ents = [...vp.entities.values()];
  if (!ents.some((e) => e.classname.startsWith('info_player_'))) return tr('tip.spawn');
  if (!ents.some((e) => e.classname.startsWith('light'))) return tr('tip.light');
  if (api && !gameReady) return tr('tip.ready');
  return '';
}

// ---------- Co-op (With Reconnect Safety & Fresh Y.Doc Isolation) ----------

async function openNet(): Promise<void> {
  $<HTMLButtonElement>('n-reconnect').disabled = !collab.canReconnect;
  $('net-modal').hidden = false;
}

function netInfo(t: string): void {
  $('n-info').textContent = t;
}

collab.onStatus = (s) => {
  netStatus = s;
  netInfo(s);
  $('chat').hidden = !collab.connected;
  $<HTMLButtonElement>('n-reconnect').disabled = !collab.canReconnect;
  refresh();
};
collab.onChat = (from, text) => chat(from, text);
collab.onPeers = (p) => {
  vp.setPeers(p);
  renderPeers();
};
collab.onPing = (p) => {
  vp.ping(p.pos, p.color);
  chat('•', `${p.name} pinged a spot`, p.color);
};

/**
 * CRITICAL FIX FOR CO-OP RECONNECT MAP DELETION:
 * Never `.clear()` an existing Y.Doc! Save a pre-join backup snapshot if needed,
 * then create and attach a brand-new `Y.Doc` right before applying the host's authoritative state.
 */
collab.onPrepareFreshDoc = () => {
  if (dirty && !collab.isJoinSession) {
    takeSnapshot(`Pre-Join local backup (${mapName()})`);
  }
  const fresh = new Y.Doc();
  vp.replaceDoc(fresh);
  return fresh;
};

vp.onPing = (pos) => {
  vp.ping(pos, collab.color);
  if (collab.connected) collab.sendPing(pos);
};

$('n-autorec').addEventListener('change', (e) => {
  collab.autoReconnect = (e.target as HTMLInputElement).checked;
});

$('n-host').addEventListener('click', async () => {
  if (!api) return netInfo('Hosting is only available in the desktop app.');
  const port = Number($<HTMLInputElement>('n-host-port').value) || 12345;
  const pw = $<HTMLInputElement>('n-pass').value;
  try {
    // Seed embedded server immediately with the host's current Yjs state before accepting guests!
    const seed = Y.encodeStateAsUpdate(vp.doc);
    const info = await api.hostStart(port, pw, seed);
    hosting = true;
    collab.connect(`ws://127.0.0.1:${info.port}`, $<HTMLInputElement>('n-name').value, pw, false);
    netInfo(
      `Hosting on port ${info.port}. Friends join with: ${info.ips.map((ip) => `${ip}:${info.port}`).join(' or ') || '(use VPN IP)'}${pw ? '  (password set)' : ''}`
    );
  } catch (e) {
    netInfo(`Cannot host: ${(e as Error).message}`);
  }
});

$('n-join').addEventListener('click', () => {
  let a = $<HTMLInputElement>('n-addr').value.trim();
  if (!a) return netInfo('Enter the host address, e.g. 192.168.0.10:12345');
  if (!/^wss?:\/\//.test(a)) a = `ws://${a}`;
  if (dirty && !collab.isJoinSession) {
    takeSnapshot(`Before joining ${a}`);
  }
  collab.connect(a, $<HTMLInputElement>('n-name').value, $<HTMLInputElement>('n-pass').value, true);
});

$('n-reconnect').addEventListener('click', () => {
  collab.reconnectNow();
});

$('n-leave').addEventListener('click', () => {
  collab.disconnect();
  if (hosting) void api?.hostStop();
  hosting = false;
});

$('chat-in').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const inp = e.target as HTMLInputElement;
  const t = inp.value.trim();
  if (!t) return;
  collab.sendChat(t);
  chat(collab.name, t, collab.color);
  inp.value = '';
});

function renderPeers(): void {
  const box = $('peers');
  box.textContent = '';
  if (!collab.connected) {
    const d = h('div', 'hint', tr('ol.nocoop'));
    if (collab.canReconnect) {
      const rb = h('button', 'small accent', 'Reconnect / Переподключиться');
      rb.style.marginTop = '6px';
      rb.addEventListener('click', () => collab.reconnectNow());
      d.append(h('br'), rb);
    }
    box.appendChild(d);
    return;
  }
  const me = h('div', 'peer');
  const dot = h('i');
  dot.style.background = collab.color;
  me.append(dot, h('span', '', `${collab.name} (you)`));
  box.appendChild(me);
  for (const p of collab.peerList) {
    const row = h('div', 'peer');
    const d = h('i');
    d.style.background = p.color;
    row.append(d, h('span', '', p.name));
    row.title = 'Click to jump to this player';
    row.addEventListener('click', () => vp.jumpTo(p.pos, p.yaw, p.pitch));
    box.appendChild(row);
  }
}

// ---------- Visgroups & Outliner ----------

function renderVisgroups(): void {
  const box = $('visgroups');
  box.textContent = '';
  const ru = getLang() === 'ru';
  for (const cat of VIS_CATEGORIES) {
    const off = vp.hiddenCategories.has(cat.id);
    const chip = h('button', `vis-chip${off ? ' off' : ''}`);
    const dot = h('i');
    dot.style.background = cat.color;
    chip.append(dot, h('span', '', ru ? cat.labelRu : cat.label));
    chip.title = 'Click to show/hide category';
    chip.addEventListener('click', () => {
      vp.toggleCategory(cat.id);
      renderVisgroups();
    });
    box.appendChild(chip);
  }
  for (const layer of vp.allLayers) {
    const off = vp.hiddenLayers.has(layer);
    const chip = h('button', `vis-chip${off ? ' off' : ''}`);
    const dot = h('i');
    dot.style.background = '#e9c46a';
    chip.append(dot, h('span', '', `#${layer}`));
    chip.addEventListener('click', () => {
      vp.toggleLayer(layer);
      renderVisgroups();
    });
    box.appendChild(chip);
  }
}

$('vis-showall').addEventListener('click', () => {
  vp.showAll();
  renderVisgroups();
});

$('filter').addEventListener('input', (e) => {
  filter = (e.target as HTMLInputElement).value.trim().toLowerCase();
  renderOutliner();
});

function itemRow(id: string, cls: string, label: string, group?: string, locked?: boolean): HTMLElement {
  const vis = vp.isItemVisible(id);
  const row = h('div', `item ${cls}${vp.selected.has(id) ? ' sel' : ''}${!vis ? ' off' : ''}`);
  const eye = h('span', 'eye', vp.hidden.has(id) ? '\u25cb' : '\u25cf');
  eye.title = 'Show / hide (H)';
  eye.addEventListener('click', (e) => {
    e.stopPropagation();
    vp.setHidden([id], !vp.hidden.has(id));
  });
  row.appendChild(eye);
  if (locked) row.appendChild(h('span', 'badge', '🔒'));
  if (group) row.appendChild(h('span', 'badge', 'G'));
  row.appendChild(h('span', '', label));
  row.addEventListener('click', (e) => vp.select(id, e.ctrlKey || e.shiftKey ? 'toggle' : 'set', !e.altKey));
  row.addEventListener('dblclick', () => {
    vp.select(id);
    vp.frameSelected();
  });
  return row;
}

function renderOutliner(): void {
  const box = $('outlist');
  box.textContent = '';
  let shown = 0;
  const LIMIT = 1500;
  const add = (id: string, cls: string, label: string, group?: string, locked?: boolean): void => {
    if (filter && !label.toLowerCase().includes(filter)) return;
    if (shown++ < LIMIT) box.appendChild(itemRow(id, cls, label, group, locked));
  };
  vp.brushes.forEach((b) => {
    const dims = swapYZ(b.size).join('x');
    const tn = b.ent?.props.targetname ? ` "${b.ent.props.targetname}"` : '';
    add(b.id, b.ent ? 'bent' : 'brush', `${b.ent ? b.ent.classname + tn : 'brush'}  ${b.shape === 'box' ? '' : b.shape + '  '}${dims}`, b.group, b.locked);
  });
  vp.entities.forEach((e) =>
    add(e.id, 'ent', e.props.targetname ? `${e.classname}  "${e.props.targetname}"` : e.classname, e.group, e.locked)
  );
  if (shown > LIMIT) box.appendChild(h('div', 'hint', `...${shown - LIMIT} more (use the filter)`));
}

// ---------- Rich Inspector (Visual I/O, Spawnflags, Color Picker, CSG, Generators) ----------

function refreshTargetDatalist(): void {
  const dl = $('dl-targets');
  dl.textContent = '';
  for (const name of vp.allTargetnames) dl.appendChild(new Option(name));
  for (const sp of ['!player', '!activator', '!self', '!caller']) dl.appendChild(new Option(sp));
}

function numRow(parent: HTMLElement, label: string, v: V3, apply: (v: V3) => void): void {
  const row = h('div', 'row3');
  row.appendChild(h('label', '', label));
  v.forEach((n, i) => {
    const inp = h('input');
    inp.type = 'number';
    inp.value = String(Math.round(n * 1000) / 1000);
    inp.addEventListener('change', () => {
      const nv = Number(inp.value);
      if (!Number.isFinite(nv)) return refresh(true);
      const out = [...v] as V3;
      out[i] = nv;
      forceInspector = true;
      apply(out);
    });
    row.appendChild(inp);
  });
  parent.appendChild(row);
}

function selectRow(
  parent: HTMLElement,
  label: string,
  options: [string, string][],
  value: string,
  apply: (v: string) => void,
  mixed = false
): void {
  const row = h('div', 'row1');
  row.appendChild(h('label', '', label));
  const sel = h('select');
  if (mixed) sel.add(new Option('(mixed)', ''));
  for (const [v, t] of options) sel.add(new Option(t, v));
  sel.value = mixed ? '' : value;
  sel.addEventListener('change', () => {
    if (!sel.value) return;
    forceInspector = true;
    apply(sel.value);
  });
  row.appendChild(sel);
  parent.appendChild(row);
}

function textRow(
  parent: HTMLElement,
  label: string,
  value: string,
  list: string,
  placeholder: string,
  apply: (v: string) => void,
  extraBtn?: HTMLElement
): void {
  const row = h('div', 'row1');
  row.appendChild(h('label', '', label));
  const inp = h('input');
  inp.type = 'text';
  inp.value = value;
  inp.placeholder = placeholder;
  if (list) inp.setAttribute('list', list);
  inp.addEventListener('change', () => {
    forceInspector = true;
    apply(inp.value.trim());
  });
  row.appendChild(inp);
  if (extraBtn) row.appendChild(extraBtn);
  parent.appendChild(row);
}

const COLOR_KEYS = new Set(['_light', '_ambient', 'color', 'color2', 'rendercolor', 'fogcolor']);
const DIR_KEYS = new Set(['angles', 'movedir', 'pushdir']);

function rgbToHex(r: number, g: number, b: number): string {
  const c = (x: number): string => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function hexToRgbNums(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function flagsEditor(
  parent: HTMLElement,
  classname: string,
  brush: boolean,
  props: Record<string, string>,
  apply: (p: Record<string, string>) => void
): void {
  const def = defOf(classname, brush);
  if (!def.flags?.length) return;
  parent.appendChild(h('div', 'sub', tr('in.flags')));
  const curMask = Math.max(0, Math.floor(Number(props.spawnflags ?? '0') || 0));
  const grid = h('div', 'flags-grid');
  for (const [bit, label] of def.flags) {
    const lab = h('label');
    const cb = h('input');
    cb.type = 'checkbox';
    cb.checked = (curMask & bit) !== 0;
    cb.addEventListener('change', () => {
      const next = cb.checked ? curMask | bit : curMask & ~bit;
      forceInspector = true;
      apply({ ...props, spawnflags: String(next) });
    });
    lab.append(cb, h('span', '', label));
    lab.title = `${label} (bit ${bit})`;
    grid.appendChild(lab);
  }
  parent.appendChild(grid);
}

function kvEditor(parent: HTMLElement, props: Record<string, string>, apply: (p: Record<string, string>) => void): void {
  parent.appendChild(h('div', 'sub', tr('in.props')));
  for (const [k, v] of Object.entries(props)) {
    const row = h('div', 'row1 kv');
    const lab = h('label', '', k);
    lab.title = k;
    lab.style.width = '84px';

    if (COLOR_KEYS.has(k.toLowerCase())) {
      const nums = v.trim().split(/\s+/).map(Number);
      const hasBright = k.startsWith('_') || nums.length >= 4;
      const picker = h('input');
      picker.type = 'color';
      picker.value = rgbToHex(nums[0] ?? 255, nums[1] ?? 255, nums[2] ?? 255);
      const txt = h('input');
      txt.type = 'text';
      txt.value = v;
      picker.addEventListener('input', () => {
        const [r, g, b] = hexToRgbNums(picker.value);
        const br = Number.isFinite(nums[3]) ? nums[3] : 300;
        const nv = hasBright ? `${r} ${g} ${b} ${br}` : `${r} ${g} ${b}`;
        txt.value = nv;
      });
      picker.addEventListener('change', () => {
        forceInspector = true;
        apply({ ...props, [k]: txt.value });
      });
      txt.addEventListener('change', () => {
        forceInspector = true;
        apply({ ...props, [k]: txt.value });
      });
      const del = h('button', 'small', '\u2715');
      del.addEventListener('click', () => {
        const { [k]: _gone, ...rest } = props;
        forceInspector = true;
        apply(rest);
      });
      row.append(lab, picker, txt, del);
      parent.appendChild(row);
      continue;
    }

    const inp = h('input');
    inp.type = 'text';
    inp.value = v;
    if (k === 'target') inp.setAttribute('list', 'dl-targets');
    inp.addEventListener('change', () => {
      forceInspector = true;
      apply({ ...props, [k]: inp.value });
    });
    const del = h('button', 'small', '\u2715');
    del.title = 'Remove property';
    del.addEventListener('click', () => {
      const { [k]: _gone, ...rest } = props;
      forceInspector = true;
      apply(rest);
    });
    row.append(lab, inp, del);
    parent.appendChild(row);

    // Quick compass buttons for angles / movedir / pushdir
    if (DIR_KEYS.has(k.toLowerCase())) {
      const bar = h('div', 'row-wrap');
      bar.style.paddingLeft = '94px';
      const dirs: [string, string][] = [
        ['+X', '0 0 0'],
        ['+Y', '0 90 0'],
        ['-X', '0 180 0'],
        ['-Y', '0 270 0'],
        ['Up', '-90 0 0'],
        ['Down', '90 0 0']
      ];
      for (const [lbl, val] of dirs) {
        const b = h('button', 'small', lbl);
        b.addEventListener('click', () => {
          forceInspector = true;
          apply({ ...props, [k]: val });
        });
        bar.appendChild(b);
      }
      parent.appendChild(bar);
    }
  }

  const row = h('div', 'row1 kv');
  const k = h('input');
  k.type = 'text';
  k.placeholder = 'key';
  k.style.flex = '0 0 84px';
  const v = h('input');
  v.type = 'text';
  v.placeholder = 'value';
  const add = h('button', 'small', '+');
  add.addEventListener('click', () => {
    const key = k.value.trim().replace(/["\s]/g, '');
    if (!key) return;
    forceInspector = true;
    apply({ ...props, [key]: v.value });
  });
  row.append(k, v, add);
  parent.appendChild(row);
}

const COMMON_OUTPUTS = ['OnTrigger', 'OnStartTouch', 'OnEndTouch', 'OnPressed', 'OnOpen', 'OnClose', 'OnFullyOpen', 'OnBreak', 'OnMapSpawn', 'OnDeath', 'OnHitMax', 'OnTimer'];
const COMMON_INPUTS = ['Open', 'Close', 'Toggle', 'Lock', 'Unlock', 'Trigger', 'Enable', 'Disable', 'TurnOn', 'TurnOff', 'Display', 'Fade', 'Spawn', 'PlaySound', 'StopSound', 'Break', 'Kill', 'Add', 'Command'];

function inputsForTarget(targetName: string): string[] {
  let cls = '';
  vp.brushes.forEach((b) => {
    if (b.ent?.props.targetname === targetName) cls = b.ent.classname;
  });
  vp.entities.forEach((e) => {
    if (e.props.targetname === targetName) cls = e.classname;
  });
  const specific = cls ? (ENTITY_DEFS[cls]?.inputs ?? []) : [];
  return [...new Set([...specific, ...COMMON_INPUTS])];
}

function outputsEditor(parent: HTMLElement, classname: string, brush: boolean, outputs: string, apply: (s: string) => void): void {
  parent.appendChild(h('div', 'sub', tr('in.io')));
  refreshTargetDatalist();

  const def = defOf(classname, brush);
  const outOptions = [...new Set([...(def.outputs ?? []), ...COMMON_OUTPUTS])];
  const dlOutId = 'dl-io-out-dyn';
  let dlOut = document.getElementById(dlOutId) as HTMLDataListElement | null;
  if (!dlOut) {
    dlOut = document.createElement('datalist');
    dlOut.id = dlOutId;
    document.body.appendChild(dlOut);
  }
  dlOut.textContent = '';
  for (const o of outOptions) dlOut.appendChild(new Option(o));

  const parsed = parseConnections(outputs);
  const rows: ConnectionRow[] = parsed.rows;

  const commitRows = (): void => {
    forceInspector = true;
    apply(formatConnections(rows));
  };

  rows.forEach((r, idx) => {
    const card = h('div', 'io-card');
    const r1 = h('div', 'io-row');
    const outIn = h('input');
    outIn.type = 'text';
    outIn.placeholder = 'Output (OnTrigger)';
    outIn.value = r.output;
    outIn.setAttribute('list', dlOutId);

    const tgtIn = h('input');
    tgtIn.type = 'text';
    tgtIn.placeholder = 'Target name';
    tgtIn.value = r.target;
    tgtIn.setAttribute('list', 'dl-targets');

    const delBtn = h('button', 'small', '\u2715');
    delBtn.title = 'Delete connection';
    delBtn.addEventListener('click', () => {
      rows.splice(idx, 1);
      commitRows();
    });
    r1.append(outIn, h('span', 'io-arrow', '→'), tgtIn, delBtn);

    const r2 = h('div', 'io-row');
    const dlInId = `dl-io-in-${idx}`;
    const dlIn = h('datalist');
    dlIn.id = dlInId;
    for (const inpName of inputsForTarget(r.target)) dlIn.appendChild(new Option(inpName));

    const actIn = h('input');
    actIn.type = 'text';
    actIn.placeholder = 'Input (Open)';
    actIn.value = r.input;
    actIn.setAttribute('list', dlInId);

    const paramIn = h('input');
    paramIn.type = 'text';
    paramIn.placeholder = 'Param';
    paramIn.value = r.param;
    paramIn.style.maxWidth = '68px';

    const delayIn = h('input');
    delayIn.type = 'number';
    delayIn.step = '0.1';
    delayIn.min = '0';
    delayIn.title = 'Delay (seconds)';
    delayIn.value = r.delay;
    delayIn.style.maxWidth = '50px';

    const onceSel = h('select');
    onceSel.style.maxWidth = '56px';
    onceSel.add(new Option('∞', '-1'));
    onceSel.add(new Option('1x', '1'));
    onceSel.value = r.refires === '1' ? '1' : '-1';

    const onEdit = (): void => {
      r.output = outIn.value.trim();
      r.target = tgtIn.value.trim();
      r.input = actIn.value.trim();
      r.param = paramIn.value.trim();
      r.delay = delayIn.value.trim() || '0';
      r.refires = onceSel.value;
      commitRows();
    };
    for (const el of [outIn, tgtIn, actIn, paramIn, delayIn, onceSel]) el.addEventListener('change', onEdit);

    r2.append(dlIn, actIn, paramIn, delayIn, onceSel);
    card.append(r1, r2);
    parent.appendChild(card);
  });

  const addRow = h('div', 'row1');
  const addBtn = h('button', 'small accent', tr('in.addio'));
  addBtn.addEventListener('click', () => {
    const defOut = def.outputs?.[0] ?? (brush ? 'OnTrigger' : 'OnMapSpawn');
    const firstTarget = vp.allTargetnames[0] ?? 'door1';
    rows.push({ output: defOut, target: firstTarget, input: 'Open', param: '', delay: '0', refires: '-1' });
    commitRows();
  });
  addRow.appendChild(addBtn);
  parent.appendChild(addRow);

  const det = h('details');
  det.style.margin = '4px 10px';
  const sum = h('summary', '', tr('in.rawio'));
  const ta = h('textarea');
  ta.rows = 3;
  ta.style.width = '100%';
  ta.style.marginTop = '4px';
  ta.spellcheck = false;
  ta.placeholder = 'OnTrigger,door1,Open,,0,-1';
  ta.value = outputs;
  ta.addEventListener('change', () => {
    forceInspector = true;
    apply(ta.value);
  });
  det.append(sum, ta);
  parent.appendChild(det);
}

function renderMapPanel(box: HTMLElement): void {
  box.appendChild(h('div', 'panel-title', tr('in.map')));
  textRow(box, tr('in.title'), vp.mapTitle, '', 'Chapter 1: Facility', (v) => vp.setMapTitle(v));
  textRow(box, tr('in.skybox'), vp.skyname, 'dl-sky', DEFAULT_SKY, (v) => vp.setSky(v || DEFAULT_SKY));
  box.appendChild(h('div', 'hint', `${vp.brushes.size} brushes, ${vp.entities.size} entities`));

  const wrap = h('div', 'row-wrap');
  const checkBtn = h('button', 'accent', tr('in.checkmap'));
  checkBtn.addEventListener('click', actions.check);
  const skyBtn = h('button', '', tr('in.sealsky'));
  skyBtn.addEventListener('click', () => vp.sealWithSkybox(256));
  const repBtn = h('button', '', tr('in.repmat'));
  repBtn.addEventListener('click', () => openReplaceMat());
  wrap.append(checkBtn, skyBtn, repBtn);
  box.appendChild(wrap);

  if (issues.length) {
    box.appendChild(h('div', 'sub', tr('in.problems')));
    for (const i of issues) {
      const d = h('div', `issue ${i.level}`, i.text);
      if (i.ids.length) {
        d.title = 'Click to select & frame';
        d.addEventListener('click', () => {
          vp.select(i.ids, 'set', false);
          vp.frameSelected();
        });
      }
      box.appendChild(d);
    }
  }
  if (vp.hasLeak) {
    const r = h('div', 'row1');
    const c = h('button', 'small danger', tr('in.hideleak'));
    c.addEventListener('click', () => {
      vp.setLeak(null);
      refresh(true);
    });
    r.appendChild(c);
    box.appendChild(r);
  }
  box.appendChild(
    h(
      'div',
      'hint',
      getLang() === 'ru'
        ? 'Совет: нажмите B для рисования, R для вытягивания отдельных граней, 5 для 4-оконного режима или Ctrl+K для быстрого поиска всего.'
        : 'Tip: press B to draw, R for one-sided Face Push/Pull, 5 for 4-Quad View, or Ctrl+K for Command Palette.'
    )
  );
}

function renderInspector(): void {
  const box = $('inspector');
  box.textContent = '';
  const brs = vp.selectedBrushes;
  const ents = vp.selectedEntities;
  if (!brs.length && !ents.length) return renderMapPanel(box);

  const n = brs.length + ents.length;
  const anyLocked = brs.some((b) => b.locked) || ents.some((e) => e.locked);
  const titleText = n > 1 ? `${n} objects` : brs[0] ? (brs[0].ent?.classname ?? 'Brush') : ents[0].classname;
  const head = h('div', 'panel-title');
  head.appendChild(h('span', '', titleText));
  const lockBtn = h('button', 'small', anyLocked ? `🔓 ${tr('in.unlock')}` : `🔒 ${tr('in.lock')}`);
  lockBtn.addEventListener('click', () => {
    vp.setLockedSelected(!anyLocked);
    refresh(true);
  });
  head.appendChild(lockBtn);
  box.appendChild(head);

  // Quick Transform, Grouping & Layer bar
  const tfBar = h('div', 'row-wrap');
  if (n > 1) {
    const gb = h('button', 'small', tr('in.group'));
    gb.addEventListener('click', () => {
      vp.groupSelected();
      refresh(true);
    });
    tfBar.appendChild(gb);
  }
  if (brs.some((b) => b.group) || ents.some((e) => e.group)) {
    const ub = h('button', 'small', tr('in.ungroup'));
    ub.addEventListener('click', () => {
      vp.ungroupSelected();
      refresh(true);
    });
    tfBar.appendChild(ub);
  }
  const simB = h('button', 'small', tr('in.similar'));
  simB.addEventListener('click', () => vp.selectSimilar());
  const snapB = h('button', 'small', tr('in.snapgrid'));
  snapB.addEventListener('click', () => vp.snapSelectedToGrid());
  const fxB = h('button', 'small', 'Flip X');
  fxB.addEventListener('click', () => vp.flipSelected('x'));
  const fyB = h('button', 'small', 'Flip Y');
  fyB.addEventListener('click', () => vp.flipSelected('y'));
  const fzB = h('button', 'small', 'Flip Z');
  fzB.addEventListener('click', () => vp.flipSelected('z'));
  tfBar.append(simB, snapB, fxB, fyB, fzB);
  box.appendChild(tfBar);

  // Layer tag
  const curLayer = brs[0]?.layer ?? ents[0]?.layer ?? '';
  textRow(box, tr('in.layer'), curLayer, '', 'e.g. floor2, roof, props', (v) => {
    const layer = v || undefined;
    if (brs.length) vp.updateSelectedBrushes({ layer });
    if (ents.length) vp.updateSelectedEntities({ layer });
    renderVisgroups();
  });

  if (brs.length) {
    const one = (f: (b: Brush) => string): string => (brs.every((b) => f(b) === f(brs[0])) ? f(brs[0]) : '');
    const customNames = customMats.map((c) => c.material);
    const extra = [...new Set(brs.map((b) => b.material))].filter(
      (m) => !(MATERIALS as readonly string[]).includes(m) && !customNames.includes(m)
    );
    const mats = [...customNames, ...MATERIALS, ...extra].map((m): [string, string] => [m, m]);
    selectRow(box, tr('in.material'), mats, one((b) => b.material), (v) => vp.updateSelectedBrushes({ material: v }), !one((b) => b.material));

    const repBtn = h('button', 'small', '⇄');
    repBtn.title = tr('in.repmat');
    repBtn.addEventListener('click', () => openReplaceMat(brs[0].material));
    textRow(box, tr('in.custommat'), one((b) => b.material), 'dl-mats', 'brick/brickwall003a', (v) => {
      if (v) vp.updateSelectedBrushes({ material: v });
    }, repBtn);

    const shapes = SHAPES.map((s): [string, string] => [s, SHAPE_LABEL[s]]);
    selectRow(box, tr('in.shape'), shapes, one((b) => b.shape), (v) => vp.updateSelectedBrushes({ shape: v as Shape }), !one((b) => b.shape));

    const toWorldBtn = brs.some((b) => b.ent)
      ? (() => {
          const wb = h('button', 'small', tr('in.world'));
          wb.addEventListener('click', () => {
            forceInspector = true;
            vp.setBrushEntity(null);
          });
          return wb;
        })()
      : undefined;

    textRow(
      box,
      tr('in.entity'),
      one((b) => b.ent?.classname ?? ''),
      'dl-brush',
      '(world geometry)',
      (v) => {
        if (v && ENTITY_DEFS[v] && !ENTITY_DEFS[v].brush) {
          alert(`${v} is a point entity; pick a brush entity such as func_detail, func_door or trigger_multiple.`);
          return refresh(true);
        }
        vp.setBrushEntity(v || null);
      },
      toWorldBtn
    );

    // Texture UV & Lightmap controls
    const detUv = h('details');
    detUv.style.margin = '4px 10px';
    detUv.appendChild(h('summary', '', tr('in.uv')));
    const b0 = brs[0];
    const uvRow = h('div', 'row3');
    uvRow.style.padding = '4px 0';
    const scIn = h('input');
    scIn.type = 'number';
    scIn.step = '0.05';
    scIn.min = '0.02';
    scIn.title = tr('in.uvscale');
    scIn.value = String(b0.uvScale ?? 0.25);
    scIn.addEventListener('change', () => vp.updateSelectedBrushes({ uvScale: Math.max(0.02, Number(scIn.value) || 0.25) }));

    const rotIn = h('input');
    rotIn.type = 'number';
    rotIn.step = '15';
    rotIn.title = tr('in.uvrot');
    rotIn.value = String(b0.uvRot ?? 0);
    rotIn.addEventListener('change', () => vp.updateSelectedBrushes({ uvRot: Number(rotIn.value) || 0 }));

    const lmIn = h('input');
    lmIn.type = 'number';
    lmIn.step = '4';
    lmIn.min = '2';
    lmIn.title = tr('in.lmap');
    lmIn.value = String(b0.lightmap ?? 16);
    lmIn.addEventListener('change', () => vp.updateSelectedBrushes({ lightmap: Math.max(2, Math.round(Number(lmIn.value) || 16)) }));

    uvRow.append(h('label', '', 'Scale/Rot/LM'), scIn, rotIn, lmIn);
    detUv.appendChild(uvRow);
    box.appendChild(detUv);
  }

  if (n === 1 && brs[0]) {
    const b = brs[0];
    numRow(box, tr('in.origin'), srcPos(b.pos), (v) => vp.updateBrush(b.id, { pos: fromSrcPos(v) }));
    numRow(box, tr('in.size'), swapYZ(b.size), (v) => vp.updateBrush(b.id, { size: swapYZ(v.map((x) => Math.max(1, x)) as V3) }));
    if (b.ent) {
      const ent = b.ent;
      const def = defOf(ent.classname, true);
      if (def.desc) box.appendChild(h('div', 'desc-box', def.desc));
      flagsEditor(box, ent.classname, true, ent.props, (p) => vp.updateBrush(b.id, { ent: { ...ent, props: p } }));
      kvEditor(box, ent.props, (p) => vp.updateBrush(b.id, { ent: { ...ent, props: p } }));
      outputsEditor(box, ent.classname, true, ent.outputs, (s) => vp.updateBrush(b.id, { ent: { ...ent, outputs: s } }));
    }
  } else if (brs.length > 1 && brs.every((b) => b.ent && b.ent.classname === brs[0].ent?.classname)) {
    // Multi-brush entity editing (e.g. grouped multi-brush func_door or trigger_multiple!)
    const ent = brs[0].ent!;
    const def = defOf(ent.classname, true);
    if (def.desc) box.appendChild(h('div', 'desc-box', def.desc));
    const applyGroupEnt = (patch: Partial<typeof ent>): void => {
      vp.doc.transact(() => {
        for (const b of brs) {
          if (b.ent) vp.brushes.set(b.id, { ...b, ent: { ...b.ent, ...patch } });
        }
      });
    };
    flagsEditor(box, ent.classname, true, ent.props, (p) => applyGroupEnt({ props: p }));
    kvEditor(box, ent.props, (p) => applyGroupEnt({ props: p }));
    outputsEditor(box, ent.classname, true, ent.outputs, (s) => applyGroupEnt({ outputs: s }));
  } else if (n === 1 && ents[0]) {
    const e: Entity = ents[0];
    const def = defOf(e.classname, false);
    textRow(box, tr('in.class'), e.classname, 'dl-point', '', (v) => {
      if (!v) return refresh(true);
      if (ENTITY_DEFS[v]?.brush) {
        alert(`${v} is a brush entity: select a brush and set its Brush Entity field instead.`);
        return refresh(true);
      }
      vp.updateEntity(e.id, { classname: v, props: { ...defOf(v).props, ...e.props } });
    });
    if (def.desc) box.appendChild(h('div', 'desc-box', def.desc));
    numRow(box, tr('in.origin'), srcPos(e.pos), (v) => vp.updateEntity(e.id, { pos: fromSrcPos(v) }));
    flagsEditor(box, e.classname, false, e.props, (p) => vp.updateEntity(e.id, { props: p }));
    kvEditor(box, e.props, (p) => vp.updateEntity(e.id, { props: p }));
    outputsEditor(box, e.classname, false, e.outputs, (s) => vp.updateEntity(e.id, { outputs: s }));
  }

  // CSG, Split, Archway, Hollow, Stairs & Array Generators
  if (brs.length) {
    box.appendChild(h('div', 'sub', tr('in.csg')));
    const csgRow = h('div', 'row-wrap');
    const punchBtn = h('button', 'small accent', tr('in.punch_btn'));
    punchBtn.addEventListener('click', actions.punch);
    const spX = h('button', 'small', 'Split X');
    spX.addEventListener('click', () => vp.splitSelected('x'));
    const spY = h('button', 'small', 'Split Y');
    spY.addEventListener('click', () => vp.splitSelected('y'));
    const spZ = h('button', 'small', 'Split Z');
    spZ.addEventListener('click', () => vp.splitSelected('z'));
    csgRow.append(punchBtn, spX, spY, spZ);
    box.appendChild(csgRow);

    if (brs.some((b) => b.shape === 'box' && !b.ent)) {
      // Hollow row (with Closed / Corridor / Open-Top mode!)
      const hr = h('div', 'row1');
      hr.appendChild(h('label', '', tr('in.hollow')));
      const t = h('input');
      t.type = 'number';
      t.min = '1';
      t.style.maxWidth = '48px';
      t.value = String(ui.hollow);
      t.addEventListener('change', () => (ui.hollow = Math.max(1, Number(t.value) || 16)));
      const hMode = h('select');
      hMode.add(new Option('Closed Room', 'closed'));
      hMode.add(new Option('Open Courtyard', 'open_top'));
      hMode.add(new Option('Corridor X', 'corridor_x'));
      hMode.add(new Option('Corridor Y', 'corridor_z'));
      hMode.value = ui.hollowMode;
      hMode.addEventListener('change', () => (ui.hollowMode = hMode.value as HollowMode));
      const hb = h('button', 'small', 'Make');
      hb.addEventListener('click', () => {
        ui.hollow = Math.max(1, Number(t.value) || 16);
        if (!vp.hollowSelected(ui.hollow, ui.hollowMode)) alert('Box is too thin for that wall thickness.');
      });
      hr.append(t, hMode, hb);
      box.appendChild(hr);

      // Stairs row (with Smooth Playerclip option!)
      const sr = h('div', 'row1');
      sr.appendChild(h('label', '', tr('in.stairs')));
      const step = h('input');
      step.type = 'number';
      step.min = '1';
      step.style.maxWidth = '44px';
      step.value = String(ui.stepH);
      step.title = 'Step height';
      step.addEventListener('change', () => (ui.stepH = Math.max(1, Number(step.value) || 8)));
      const dir = h('select');
      ['+X', '+Y', '-X', '-Y'].forEach((d, i) => dir.add(new Option(d, String(i))));
      dir.value = String(ui.stairDir);
      dir.style.maxWidth = '54px';
      dir.addEventListener('change', () => (ui.stairDir = Number(dir.value)));
      const clipLab = h('label', 'chk');
      clipLab.style.width = 'auto';
      const clipCb = h('input');
      clipCb.type = 'checkbox';
      clipCb.checked = ui.stairClip;
      clipCb.addEventListener('change', () => (ui.stairClip = clipCb.checked));
      clipLab.append(clipCb, document.createTextNode(' Clip'));
      clipLab.title = 'Overlay smooth TOOLS/TOOLSPLAYERCLIP ramp';
      const sb = h('button', 'small', 'Make');
      sb.addEventListener('click', () => {
        ui.stepH = Math.max(1, Number(step.value) || 8);
        vp.stairsSelected(ui.stairDir, ui.stepH, ui.stairClip);
      });
      sr.append(step, dir, clipLab, sb);
      box.appendChild(sr);

      // Archway row
      const ar = h('div', 'row1');
      ar.appendChild(h('label', '', 'Archway'));
      const pwIn = h('input');
      pwIn.type = 'number';
      pwIn.min = '8';
      pwIn.value = String(ui.archPillar);
      pwIn.title = 'Pillar width';
      pwIn.addEventListener('change', () => (ui.archPillar = Math.max(8, Number(pwIn.value) || 32)));
      const bvIn = h('input');
      bvIn.type = 'number';
      bvIn.min = '8';
      bvIn.value = String(ui.archBevel);
      bvIn.title = 'Arch bevel size';
      bvIn.addEventListener('change', () => (ui.archBevel = Math.max(8, Number(bvIn.value) || 32)));
      const ab = h('button', 'small', tr('in.arch_btn'));
      ab.addEventListener('click', () => {
        if (!vp.archSelected(ui.archPillar, ui.archBevel)) alert('Wall box is too small for an archway (try at least 128x128).');
      });
      ar.append(pwIn, bvIn, ab);
      box.appendChild(ar);
    }
  }

  // Linear Array Cloner (works for ANY selection of brushes & entities!)
  const arrRow = h('div', 'row3');
  arrRow.appendChild(h('label', '', tr('in.array')));
  const cntIn = h('input');
  cntIn.type = 'number';
  cntIn.min = '1';
  cntIn.max = '32';
  cntIn.title = 'Copy count';
  cntIn.value = String(ui.arrCount);
  cntIn.addEventListener('change', () => (ui.arrCount = Math.max(1, Math.min(32, Number(cntIn.value) || 3))));
  const offIn = h('input');
  offIn.type = 'text';
  offIn.value = ui.arrOffset.join(' ');
  offIn.title = 'Step offset X Y Z (Source units)';
  offIn.style.flex = '2';
  offIn.addEventListener('change', () => {
    const p = offIn.value.trim().split(/[\s,]+/).map(Number);
    if (p.length === 3 && p.every(Number.isFinite)) ui.arrOffset = p as V3;
  });
  const arrBtn = h('button', 'small', 'Clone');
  arrBtn.addEventListener('click', () => {
    const p = offIn.value.trim().split(/[\s,]+/).map(Number);
    if (p.length === 3 && p.every(Number.isFinite)) ui.arrOffset = p as V3;
    vp.arraySelected(ui.arrCount, ui.arrOffset);
  });
  arrRow.append(cntIn, offIn, arrBtn);
  box.appendChild(arrRow);
}

// ---------- refresh ----------

let pending = false;
function refresh(force = false): void {
  if (force) forceInspector = true;
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    sync();
  });
}
vp.onEvent = () => refresh();

function sync(): void {
  const on = (act: string, v: boolean): void => {
    document.querySelector(`[data-act="${act}"]`)?.classList.toggle('on', v);
  };
  on('tool-select', vp.tool === 'select');
  on('tool-draw', vp.tool === 'draw');
  on('tool-measure', vp.tool === 'measure');
  on('translate', vp.mode === 'translate');
  on('scale', vp.mode === 'scale');
  on('wire', vp.wire);
  on('links', vp.showLinks);
  on('player', vp.showPlayer);
  on('roofs', vp.hideRoofs);
  $<HTMLSelectElement>('view-sel').value = vp.view;
  $<HTMLSelectElement>('snap').value = String(vp.snap);
  renderOutliner();

  const key = [...vp.selected].sort().join(',') + '|' + (vp.selected.size ? '' : String(issues.length) + vp.hasLeak);
  const inInspector =
    document.activeElement instanceof HTMLElement &&
    $('inspector').contains(document.activeElement) &&
    /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if (forceInspector || key !== inspKey || !inInspector) {
    renderInspector();
    inspKey = key;
    forceInspector = false;
  }

  const tip = tipText();
  $('tip').hidden = !tip;
  $('tip').textContent = tip;

  const bad = issues.filter((i) => i.level === 'error').length;
  const bits = [
    `Grid ${vp.snap}`,
    vp.tool === 'draw' ? 'Draw' : vp.tool === 'measure' ? 'Ruler' : vp.mode === 'scale' ? 'Push/Pull (R)' : 'Move (W)',
    `View: ${vp.view === 'persp' ? '3D' : vp.view === 'quad' ? '4-Quad' : vp.view}`,
    vp.view === 'persp' || vp.view === 'quad' ? `Speed ${Math.round(vp.speed)}` : '',
    vp.ignoreGroups ? 'Groups Ignored (Ctrl+I)' : '',
    `${vp.brushes.size} brushes, ${vp.entities.size} entities`,
    vp.selected.size ? `${vp.selected.size} sel` : '',
    vp.hidden.size || vp.hiddenCategories.size ? 'filtered' : '',
    `Co-op: ${netStatus}`
  ].filter(Boolean);
  const st = $('status');
  st.textContent = bits.join('  |  ');
  if (vp.hasLeak) {
    st.appendChild(h('span', 'bad', '  |  LEAK shown (red line)'));
  } else if (bad) {
    st.appendChild(h('span', 'bad', `  |  ${bad} error(s): press Check`));
  }
}

// ---------- startup ----------

async function init(): Promise<void> {
  loadStoredSnapshots();
  applyI18n();
  setTitle();
  renderPeers();
  if (api) {
    const s = await api.getSettings();
    gameReady = !!(s.binDir && s.gameDir);
    $<HTMLSelectElement>('preset').value = s.preset;
    await syncProjectMaterials();
    const saved = await api.autosaveRead();
    if (saved) {
      try {
        const sc = normalizeScene(JSON.parse(saved));
        if (sc.brushes.length + sc.entities.length > 0 && confirm('Restore the unsaved map from the last session?')) {
          vp.loadScene(sc);
          dirty = true;
          setTitle();
        } else void api.autosaveClear();
      } catch {
        void api.autosaveClear();
      }
    }
  }
  if (vp.brushes.size + vp.entities.size === 0) {
    vp.sealedRoom();
    window.clearTimeout(autosaveTimer);
    vp.undoManager.clear();
    dirty = false;
    setTitle();
  }
  if (localStorage.getItem('srcoop.welcome') !== '2') {
    $('welcome-modal').hidden = false;
    localStorage.setItem('srcoop.welcome', '2');
  }
  refresh(true);
}
void init();
