import * as Y from 'yjs';
import { checkScene, ConnectionRow, estimateMapBudget, formatConnections, Issue, parseConnections } from '../shared/check';
import { parseCompileLog } from '../shared/compilelog';
import { registerFgdEntities } from '../shared/fgdParser';
import { DispPreset } from '../shared/geometry';
import { getLang, setLang, tr } from '../shared/i18n';
import { getGameProfile } from '../shared/modstudio';
import { HollowMode } from '../shared/ops';
import { collectSceneAssetRefs } from '../shared/optimize';
import { PREFABS, StarterMapKind } from '../shared/prefabs';
import { normalizeScene } from '../shared/scene';
import { parseTextMap, serializeTextMap } from '../shared/textmap';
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
  V3
} from '../shared/types';
import { exportVmf } from '../shared/vmfExporter';
import { importVmf } from '../shared/vmfImporter';
import { Collab } from './collab';
import { initGraphView } from './graphview';
import { initGuiStudio } from './guistudio';
import { initLibrary } from './library';
import { initTextModal } from './textmodal';
import { PlaytestAssets, PlaytestSession } from './playtest';
import { openBspInspectorModal, openEntityReportModal, openGeneratorsModal, openModStudioV1Modal, openNetconModal } from './studios';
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
const playtest = new PlaytestSession({
  overlay: $('playtest-overlay'),
  canvas: $<HTMLCanvasElement>('playtest-canvas'),
  hudStats: $('pt-stats'),
  hudPrompt: $('pt-prompt'),
  hudBanner: $('pt-banner'),
  fadeEl: $('pt-fade'),
  dmgEl: $('pt-dmg'),
  exitBtn: $('pt-exit'),
  launchRealBtn: $('pt-real-hl2'),
  crossEl: $('pt-cross'),
  dialogEl: $('pt-dialog'),
  hudHealthEl: $('pt-hud-hp'),
  hudSuitEl: $('pt-hud-suit'),
  hudAmmoEl: $('pt-hud-ammo'),
  hudPowerEl: $('pt-hud-power')
});
playtest.onLaunchReal = () => {
  playtest.stop();
  actions.compile();
};
let assetsIndexPromise: Promise<unknown> | null = null;
function ensureAssetsIndex(): Promise<unknown> {
  if (!api?.assetsIndex) return Promise.resolve(null);
  if (!assetsIndexPromise) {
    assetsIndexPromise = api.assetsIndex().catch(() => {
      assetsIndexPromise = null;
      return null;
    });
  }
  return assetsIndexPromise;
}
function resetAssetsIndex(): Promise<unknown> {
  assetsIndexPromise = null;
  return ensureAssetsIndex();
}
function makePlaytestAssets(): PlaytestAssets | undefined {
  if (!api) return undefined;
  return {
    loadThumb: async (mat, maxDim) => {
      await ensureAssetsIndex();
      return api.assetThumb(mat, maxDim ?? 256);
    },
    loadSkybox: api.assetSkybox
      ? async (sky) => {
          await ensureAssetsIndex();
          return api.assetSkybox!(sky);
        }
      : undefined,
    loadModelBounds: async (mdl) => {
      await ensureAssetsIndex();
      return api.assetModelBounds(mdl);
    },
    loadModelMesh: api.assetModelMesh
      ? async (mdl) => {
          await ensureAssetsIndex();
          return api.assetModelMesh!(mdl);
        }
      : undefined,
    loadSound: async (snd) => {
      await ensureAssetsIndex();
      return api.assetSound(snd);
    }
  };
}
vp.textureLoader = async (mat) => {
  if (!api?.assetThumb) return null;
  await ensureAssetsIndex();
  return api.assetThumb(mat);
};
vp.modelMeshLoader = async (mdl, skin, body) => {
  if (!api?.assetModelMesh) return null;
  await ensureAssetsIndex();
  return api.assetModelMesh(mdl, skin, body);
};

playtest.onChangeLevel = async (nextMap) => {
  if (!api) return;
  const f = await api.openProjectMap(nextMap);
  if (f) {
    try {
      const sc = normalizeScene(JSON.parse(f.content));
      const cmap = new Map(customMats.map((m) => [m.material.toUpperCase(), m.color]));
      playtest.start(sc, cmap, makePlaytestAssets());
    } catch {
      /* ignore invalid next map */
    }
  }
};
const collab = new Collab(initialDoc, () => ({
  ...vp.getView(),
  sel: vp.selectedId,
  ...(playtest.active ? { playtest: playtest.getLocalPlaytestState() } : {})
}));
playtest.onPlaytestEvent = (ev) => collab.sendPlaytestEvent(ev);
collab.onPlaytestEvent = (ev) => playtest.applyRemoteEvent(ev);
collab.onAssetData = (rel, data) => {
  void api?.writeModFileRaw?.(rel, data);
};
collab.onRoleChange = (role) => {
  chat('*', role === 'spectator' ? 'Host set your role to Spectator (read-only)' : `Role: ${role}`);
};
api?.onNetconLog?.((t) => log(`[HL2] ${t}`));
api?.onMcpRequest?.(async ({ reqId, tool, args }) => {
  try {
    let result: unknown = { ok: false, error: `Unknown tool: ${tool}` };
    if (tool === 'get_map_summary') {
      const sc = vp.getScene();
      result = { skyname: sc.meta.skyname, title: sc.meta.title, budget: estimateMapBudget(sc) };
    } else if (tool === 'get_srctext') {
      result = args.selectedOnly
        ? serializeTextMap(vp.selectedBrushes, vp.selectedEntities, vp.getScene().meta)
        : serializeTextMap([...vp.brushes.values()], [...vp.entities.values()], vp.getScene().meta);
    } else if (tool === 'apply_srctext') {
      const parsed = parseTextMap(String(args.text ?? ''));
      if (parsed.brushes.length || parsed.entities.length) {
        vp.doc.transact(() => {
          for (const b of parsed.brushes) vp.brushes.set(b.id, b);
          for (const e of parsed.entities) vp.entities.set(e.id, e);
          if (parsed.meta?.skyname) vp.meta.set('skyname', parsed.meta.skyname);
          if (parsed.meta?.title) vp.meta.set('title', parsed.meta.title);
          if (parsed.meta?.notes?.length) vp.meta.set('notes', JSON.stringify([...vp.stickyNotes, ...parsed.meta.notes]));
        });
      }
      result = { insertedBrushes: parsed.brushes.length, insertedEntities: parsed.entities.length, warnings: parsed.warnings, errors: parsed.errors };
    } else if (tool === 'check_map') {
      result = checkScene(vp.getScene());
    } else if (tool === 'optimize_map') {
      const nodraw = vp.autoNodraw();
      const nodes = args.autoNodes ? vp.generateNavNodes(256) : 0;
      result = { nodrawFaces: nodraw, addedInfoNodes: nodes };
    } else if (tool === 'compile_map') {
      void compile(false);
      result = { started: true };
    } else if (tool === 'capture_viewport') {
      result = { pngDataUrl: vp.capturePngDataUrl() };
    } else if (tool === 'get_entities') {
      const filt = typeof args.classname === 'string' ? args.classname.toLowerCase() : '';
      result = [...vp.entities.values()].filter((e) => !filt || e.classname.toLowerCase().includes(filt));
    } else if (tool === 'update_entity') {
      const id = String(args.id ?? '');
      const e = vp.entities.get(id);
      if (e) {
        vp.updateEntity(id, {
          ...(args.props && typeof args.props === 'object' ? { props: { ...e.props, ...(args.props as Record<string, string>) } } : {}),
          ...(typeof args.outputs === 'string' ? { outputs: args.outputs } : {})
        });
        result = { ok: true, id };
      } else {
        const b = vp.brushes.get(id);
        if (b && b.ent) {
          vp.updateBrush(id, {
            ent: {
              ...b.ent,
              ...(args.props && typeof args.props === 'object' ? { props: { ...b.ent.props, ...(args.props as Record<string, string>) } } : {}),
              ...(typeof args.outputs === 'string' ? { outputs: args.outputs } : {})
            }
          });
          result = { ok: true, id };
        } else {
          result = { ok: false, error: `Entity ${id} not found` };
        }
      }
    } else if (tool === 'add_sticky_note') {
      const pos = fromSource([Number(args.x) || 0, Number(args.y) || 0, Number(args.z) || 0]);
      vp.addStickyNote(pos, String(args.text ?? ''), String(args.author ?? 'MCP'), String(args.color ?? '#ffd166'));
      result = { ok: true };
    }
    api.sendMcpResponse?.(reqId, result);
  } catch (err) {
    api.sendMcpResponse?.(reqId, null, (err as Error).message);
  }
});

const SCENE_FILTER = [{ name: 'SrcCoop map', extensions: ['json'] }];
const VMF_FILTER = [{ name: 'Valve Map', extensions: ['vmf'] }];
const FGD_FILTER = [{ name: 'Forge Game Data', extensions: ['fgd'] }];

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

// ---------- Non-blocking In-App Dialogs & Focus Management ----------
// Native window.alert/confirm/prompt break Win32 WebContents keyboard focus in Electron.

let dialogResolve: ((res: { ok: boolean; value: string }) => void) | null = null;

function focusElement(el: HTMLElement | null): void {
  const apply = (): void => {
    if (!el || el.hidden) return;
    el.focus();
    if (el instanceof HTMLInputElement && el.type === 'text') {
      try {
        el.setSelectionRange(el.value.length, el.value.length);
      } catch {
        /* ignore */
      }
    }
  };
  if (api?.focusWindow) {
    void api.focusWindow().finally(() => requestAnimationFrame(apply));
  } else {
    requestAnimationFrame(apply);
  }
}

function openModal(id: string, focusInputId?: string): void {
  vp.releaseInputLock();
  const modal = $(id);
  modal.hidden = false;
  const target = focusInputId
    ? document.getElementById(focusInputId)
    : modal.querySelector<HTMLElement>(
        'input[type="text"]:not([readonly]), input:not([type]):not([readonly]), input[type="number"]:not([readonly])'
      );
  focusElement(target);
}

function closeDialog(ok: boolean): void {
  const fn = dialogResolve;
  dialogResolve = null;
  const val = $<HTMLInputElement>('dlg-input').value;
  $('dialog-modal').hidden = true;
  fn?.({ ok, value: val });
}

function showDialog(opts: {
  title?: string;
  message: string;
  mode: 'alert' | 'confirm' | 'prompt';
  initial?: string;
}): Promise<{ ok: boolean; value: string }> {
  if (dialogResolve) closeDialog(false);
  vp.releaseInputLock();
  $('dlg-title').textContent = opts.title ?? 'SrcCoop';
  $('dlg-msg').textContent = opts.message;
  const wrap = $('dlg-input-wrap');
  const inp = $<HTMLInputElement>('dlg-input');
  wrap.hidden = opts.mode !== 'prompt';
  inp.value = opts.initial ?? '';
  $('dlg-yes').textContent = opts.mode === 'confirm' ? tr('m.yes') : tr('m.ok');
  const noBtn = $('dlg-no');
  noBtn.textContent = opts.mode === 'confirm' ? tr('m.no') : tr('m.cancel');
  noBtn.hidden = opts.mode === 'alert';
  $('dialog-modal').hidden = false;
  focusElement(opts.mode === 'prompt' ? inp : $('dlg-yes'));
  return new Promise((resolve) => {
    dialogResolve = resolve;
  });
}

async function uiAlert(message: string, title?: string): Promise<void> {
  await showDialog({ title, message, mode: 'alert' });
}

async function uiConfirm(message: string, title?: string): Promise<boolean> {
  const r = await showDialog({ title, message, mode: 'confirm' });
  return r.ok;
}

async function uiPrompt(message: string, initial = '', title?: string): Promise<string | null> {
  const r = await showDialog({ title, message, mode: 'prompt', initial });
  return r.ok ? r.value.trim() : null;
}

$('dlg-yes').addEventListener('click', () => closeDialog(true));
$('dlg-no').addEventListener('click', () => closeDialog(false));
$('dlg-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    closeDialog(true);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeDialog(false);
  }
});

// Ensure clicking any input inside Electron always restores OS window focus if lost
window.addEventListener(
  'pointerdown',
  (e) => {
    if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) {
      void api?.focusWindow?.();
    }
  },
  true
);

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
  document.title = `${dirty ? '* ' : ''}${mapName()} - SrcCoop Blockout`;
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
    box.appendChild(h('div', 'hint', getLang() === 'ru' ? 'Снимков пока нет.' : 'No snapshots saved yet.'));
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
    const diffBtn = h('button', 'small', getLang() === 'ru' ? 'Diff 3D' : 'Diff 3D');
    diffBtn.addEventListener('click', () => {
      try {
        vp.setDiffOverlay(normalizeScene(JSON.parse(s.json)));
        $('snapshots-modal').hidden = true;
      } catch {
        /* ignore */
      }
    });
    const btn = h('button', 'accent small', getLang() === 'ru' ? 'Восстановить' : 'Restore');
    btn.addEventListener('click', async () => {
      if (collab.connected && !(await uiConfirm('Replace the shared Co-op map for everyone with this snapshot?'))) return;
      try {
        const sc = normalizeScene(JSON.parse(s.json));
        replaceLocalOrSharedScene(sc);
        dirty = true;
        setTitle();
        $('snapshots-modal').hidden = true;
      } catch (e) {
        await uiAlert((e as Error).message);
      }
    });
    row.append(info, diffBtn, btn);
    box.appendChild(row);
  }
}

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
  populateMaterialSelect();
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
    if (dirty) takeSnapshot(`Before open (${mapName()})`);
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
    void uiAlert(`Cannot open map: ${(e as Error).message}`);
  }
}

async function openScene(): Promise<void> {
  if (dirty && !(await uiConfirm(getLang() === 'ru' ? 'Несохранённые изменения будут заменены. Продолжить?' : 'Discard unsaved changes?')))
    return;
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
  if (dirty && !(await uiConfirm(getLang() === 'ru' ? 'Несохранённые изменения будут заменены. Продолжить?' : 'Discard unsaved changes?')))
    return;
  if (collab.connected && !(await uiConfirm('Replace the shared Co-op map for everyone?'))) return;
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
    await uiAlert(`Cannot import: ${(e as Error).message}`);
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
    if (++autoSnapCounter % 15 === 0) takeSnapshot(`Auto (${mapName()})`);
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

let compileLogBuf = '';
let lastConflictKey = '';
function renderCompileSummary(raw: string): void {
  const sum = parseCompileLog(raw);
  const parts: string[] = [];
  if (sum.vbspSec !== undefined) parts.push(`vbsp ${sum.vbspSec.toFixed(1)}s`);
  if (sum.vvisSec !== undefined) parts.push(`vvis ${sum.vvisSec.toFixed(1)}s`);
  if (sum.vradSec !== undefined) parts.push(`vrad ${sum.vradSec.toFixed(1)}s`);
  if (sum.numPortals !== undefined) parts.push(`portals=${sum.numPortals}`);
  if (sum.brushes) parts.push(`brushes=${sum.brushes}`);
  if (sum.displacements !== undefined) parts.push(`disp=${sum.displacements}`);
  if (!parts.length && !sum.issues.length) return;
  const box = $('log');
  const head = h('div', 'step', `\n=== Summary: ${parts.join(' | ') || 'done'} (${sum.issues.length} note(s)) ===\n`);
  box.appendChild(head);
  for (const it of sum.issues.slice(0, 16)) {
    const row = h('div', it.level === 'error' ? 'err' : it.level === 'warn' ? 'warn' : '');
    row.textContent = `  [${it.level}] ${it.text}${it.pos ? '  [jump]' : ''}`;
    if (it.pos) {
      row.style.cursor = 'pointer';
      row.style.textDecoration = 'underline';
      const target = fromSource(it.pos);
      row.addEventListener('click', () => vp.focusPoint(target, 256));
    }
    box.appendChild(row);
  }
  box.scrollTop = box.scrollHeight;
}

async function compile(runOnly = false): Promise<void> {
  if (!api) return uiAlert('Compiling is available in the desktop build.');
  if (compiling) return;
  if (!(await ensureGame(() => void compile(runOnly)))) return;
  compiling = true;
  compileLogBuf = '';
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
    const useCordon = !!scene.meta.cordon?.active;
    if (!runOnly && useCordon) {
      log('[cordon] Active Cordon bounds enabled — compiling auto-sealed sub-region.\n');
    }
    const res = await api.compile({
      mapName: mapName(),
      vmf: runOnly ? '' : exportVmf(scene, { grid: vp.snap, sealCordon: useCordon }),
      run: $<HTMLInputElement>('run-game').checked,
      runOnly,
      assetRefs: runOnly ? undefined : collectSceneAssetRefs(scene),
      packBsp: !runOnly
    });
    if (res.leak) {
      vp.setLeak(res.leak.map(fromSource));
      chat('vbsp', 'Leak detected — red pointfile drawn in viewport.', '#e05a5a');
    }
    if (!runOnly) renderCompileSummary(compileLogBuf);
  } finally {
    compiling = false;
    btn.disabled = false;
    btn.textContent = tr('tb.compile');
    cancelBtn.hidden = true;
    refresh();
  }
}

// ---------- actions ----------

const graphView = initGraphView(vp, openModal, () => refresh(true));
const library = initLibrary(vp, openModal, () => refresh(true));
const guiStudio = initGuiStudio(vp, openModal, {
  onApply: (cfg) => playtest.setGuiConfig(cfg),
  onTestDialog: (card, cfg) => {
    vp.releaseInputLock();
    playtest.setGuiConfig(cfg);
    const cmap = new Map(customMats.map((m) => [m.material.toUpperCase(), m.color]));
    playtest.start(vp.getScene(), cmap, makePlaytestAssets(), card);
  },
  onLog: (msg) => {
    log(msg);
    showConsole();
  }
});
playtest.setGuiConfig(guiStudio.getConfig());
const textModal = initTextModal(vp, (msg) => {
  if (msg) {
    log(msg);
    showConsole();
  }
  refresh(true);
});

let currentGameDir = '';
void api?.getSettings?.().then((s) => {
  if (s?.gameDir) currentGameDir = s.gameDir;
});

const actions: Record<string, () => void> = {
  studio: () => void openStudio(),
  new: () => openModal('new-modal'),
  open: () => void openScene(),
  importvmf: () => void importVmfFile(),
  save: () => void saveScene(false),
  saveas: () => void saveScene(true),
  export: () => void exportFile(),
  snapshots: () => {
    renderSnapshots();
    openModal('snapshots-modal');
  },
  undo: () => vp.undo(),
  redo: () => vp.redo(),
  'tool-select': () => vp.setTool('select'),
  'tool-draw': () => vp.setTool('draw'),
  'tool-clip': () => {
    if (vp.tool === 'clip') vp.cycleClipMode();
    else vp.setTool('clip');
  },
  'tool-face': () => vp.setTool(vp.tool === 'face' ? 'select' : 'face'),
  'tool-sculpt': () => vp.setTool(vp.tool === 'sculpt' ? 'select' : 'sculpt'),
  'tool-vertex': () => vp.setTool(vp.tool === 'vertex' ? 'select' : 'vertex'),
  'tool-measure': () => vp.setTool(vp.tool === 'measure' ? 'select' : 'measure'),
  brush: () => vp.addBrush(),
  dup: () => vp.duplicateSelected(),
  del: () => vp.deleteSelected(),
  rotl: () => vp.rotateSelected(-1),
  rotr: () => vp.rotateSelected(1),
  punch: () => {
    const n = vp.carveWithSelection();
    if (!n) {
      void uiAlert(
        getLang() === 'ru'
          ? 'Выделите неповёрнутый box-браш, пересекающий стену, и нажмите «Вырез». Для косого разреза используйте «Срез» (X).'
          : 'Select an axis-aligned cutter box overlapping a world box, then click Carve. For angled cuts use Clip (X).'
      );
    }
  },
  translate: () => vp.setMode('translate'),
  rotate: () => vp.setMode('rotate'),
  scale: () => vp.setMode('scale'),
  wire: () => vp.setWire(!vp.wire),
  realtex: () => {
    vp.setUseRealTextures(!vp.useRealTextures);
    if (vp.useRealTextures) void ensureAssetsIndex();
  },
  lit: () => vp.setLitPreview(!vp.litPreview),
  skybox3d: () => {
    const n = vp.add3DSkybox();
    log(`[skybox] Created 3D Skybox shell + sky_camera (${n} objects).\n`);
    showConsole();
    refresh(true);
  },
  hintskip: () => {
    vp.addHintSkipCut();
    log('[optimize] Inserted TOOLSHINT/TOOLSSKIP portal cut brush.\n');
    showConsole();
    refresh(true);
  },
  sculptblend: () => {
    vp.setSculptMode(vp.sculptMode === 'blend' ? 'height' : 'blend');
    if (vp.tool !== 'sculpt') vp.setTool('sculpt');
  },
  cubemaps: () => {
    if (!api?.buildCubemaps) return;
    showConsole();
    void api.buildCubemaps(mapName());
  },
  autonodraw: () => {
    const n = vp.autoNodraw();
    log(`[optimize] Marked ${n} occluded face(s) as TOOLS/TOOLSNODRAW.\n`);
    showConsole();
    refresh(true);
  },
  autonav: () => {
    const n = vp.generateNavNodes(256);
    log(`[nav] Placed ${n} info_node entity/entities.\n`);
    showConsole();
    refresh(true);
  },
  links: () => vp.setShowLinks(!vp.showLinks),
  player: () => vp.setShowPlayer(!vp.showPlayer),
  roofs: () => vp.setHideRoofs(!vp.hideRoofs),
  cordon: () => {
    vp.toggleCordon();
  },
  frame: () => vp.frameSelected(),
  check: () => {
    issues = checkScene(vp.getScene(), currentGameDir ? { gameFolder: currentGameDir } : undefined);
    vp.select(null);
    forceInspector = true;
    refresh();
  },
  compile: () => void compile(false),
  playtest: () => {
    vp.releaseInputLock();
    const cmap = new Map(customMats.map((m) => [m.material.toUpperCase(), m.color]));
    playtest.start(vp.getScene(), cmap, makePlaytestAssets());
  },
  cancelcompile: () => void api?.cancelCompile(),
  runonly: () => void compile(true),
  palette: () => openPalette(),
  graph: () => graphView.open(),
  srctext: () => textModal.open(),
  gui: () => guiStudio.open(),
  library: () => library.open(),
  livehl2: () => openNetconModal(api, vp, log),
  bsp: () => openBspInspectorModal(api, vp, mapName()),
  gen: () => openGeneratorsModal(vp),
  modstudio: () => openModStudioV1Modal(api, vp),
  entrep: () => openEntityReportModal(vp),
  lmapview: () => vp.toggleLightmapView(),
  dropfloor: () => {
    const n = vp.dropSelectedToFloor();
    log(`[drop] Dropped ${n} object(s) onto surface.\n`);
  },
  net: () => void openNet(),
  settings: () => void openSettings(),
  help: () => openModal('help-modal')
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
    grp.label = getLang() === 'ru' ? 'Текстуры мода' : 'Mod Textures';
    for (const cm of customMats) {
      grp.appendChild(new Option(cm.material.toLowerCase(), cm.material));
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

vp.onTextPaste = (r) => {
  const ru = getLang() === 'ru';
  log(`[paste] ${r.inserted ? '' : ru ? 'ничего не вставлено: ' : 'nothing inserted: '}${r.brushes} ${ru ? 'браш.' : 'brushes'}, ${r.entities} ${ru ? 'энтити' : 'entities'}\n`);
  for (const e of r.errors) log(`  error: ${e}\n`);
  for (const w of r.warnings.slice(0, 30)) log(`  warning: ${w}\n`);
  if (r.errors.length || r.warnings.length || !r.inserted) showConsole();
};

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
  const userPrefabs = vp.getUserPrefabs();
  if (userPrefabs.length) {
    const uGrp = document.createElement('optgroup');
    uGrp.label = ru ? 'Мои префабы' : 'Saved Prefabs';
    for (const up of userPrefabs) uGrp.appendChild(new Option(up.name, up.id));
    prefabAdd.appendChild(uGrp);
  }
  const bGrp = document.createElement('optgroup');
  bGrp.label = ru ? 'Стандартные' : 'Built-in';
  for (const p of PREFABS) bGrp.appendChild(new Option(ru ? p.labelRu : p.label, p.id));
  prefabAdd.appendChild(bGrp);
  prefabAdd.add(new Option(ru ? '+ Сохранить выделение как префаб...' : '+ Save selection as prefab...', '__save__'));
}
populatePrefabDropdown();

async function promptSavePrefab(): Promise<void> {
  if (!vp.selected.size) {
    await uiAlert(getLang() === 'ru' ? 'Сначала выделите браши или энтити.' : 'Select brushes or entities first.');
    return;
  }
  const name = await uiPrompt(getLang() === 'ru' ? 'Название префаба:' : 'Prefab name:', 'My Prefab', tr('in.saveprefab'));
  if (!name) return;
  const saved = vp.saveSelectionAsPrefab(name);
  if (saved) {
    populatePrefabDropdown();
    log(`Saved user prefab "${saved.name}" (${saved.brushes.length} solids, ${saved.entities.length} entities).\n`);
  }
}

prefabAdd.addEventListener('change', () => {
  const val = prefabAdd.value;
  prefabAdd.value = '';
  if (!val) return;
  if (val === '__save__') {
    void promptSavePrefab();
    return;
  }
  vp.insertPrefab(val);
});

function refreshEntityDatalists(): void {
  const dlP = $('dl-point');
  const dlB = $('dl-brush');
  dlP.textContent = '';
  dlB.textContent = '';
  for (const c of POINT_CLASSES) dlP.appendChild(new Option(c));
  for (const c of BRUSH_CLASSES) dlB.appendChild(new Option(c));
  populateEntityDropdown();
}
refreshEntityDatalists();

let loadedFgdNames: string[] = [];
async function autoLoadGameFgds(): Promise<void> {
  if (!api?.loadGameFgds) return;
  try {
    const res = await api.loadGameFgds();
    if (!res.files.length) return;
    let total = 0;
    const names: string[] = [];
    for (let i = 0; i < res.files.length; i++) {
      total += registerFgdEntities(res.texts[i] ?? '');
      names.push(res.files[i].split(/[\\/]/).pop() ?? res.files[i]);
    }
    loadedFgdNames = names;
    refreshEntityDatalists();
    const st = document.getElementById('fgd-status');
    if (st) st.textContent = `FGD: ${names.join(', ')} (${POINT_CLASSES.length + BRUSH_CLASSES.length} entity classes)`;
    if (total > 0) log(`Loaded FGD definitions (${names.join(', ')}): ${POINT_CLASSES.length + BRUSH_CLASSES.length} total classes.\n`);
  } catch {
    /* ignore optional FGD auto-scan errors */
  }
}

async function importFgdFile(): Promise<void> {
  const f = await readTextFile(FGD_FILTER, '.fgd');
  if (!f) return;
  const count = registerFgdEntities(f.text);
  if (!loadedFgdNames.includes(`${f.name}.fgd`)) loadedFgdNames.push(`${f.name}.fgd`);
  refreshEntityDatalists();
  const st = document.getElementById('fgd-status');
  if (st) st.textContent = `FGD: ${loadedFgdNames.join(', ')} (${POINT_CLASSES.length + BRUSH_CLASSES.length} entity classes)`;
  log(`Imported ${f.name}.fgd: ${count} entity definitions processed.\n`);
  refresh(true);
}

$('preset').addEventListener('change', async () => {
  if (!api) return;
  const s = await api.getSettings();
  await api.setSettings({ ...s, preset: $<HTMLSelectElement>('preset').value as Preset });
});

$('cons-toggle').addEventListener('click', () => $('console').classList.toggle('collapsed'));
$('cons-clear').addEventListener('click', () => ($('log').textContent = ''));
if (api) {
  api.onLog((t) => {
    if (compiling) compileLogBuf = (compileLogBuf + t).slice(-250000);
    log(t);
  });
}

document.querySelectorAll<HTMLElement>('.modal').forEach((m) => {
  m.addEventListener('mousedown', (e) => {
    if (e.target === m && m.id !== 'dialog-modal') m.hidden = true;
  });
  m.querySelectorAll<HTMLElement>('[data-close]').forEach((b) => b.addEventListener('click', () => (m.hidden = true)));
});

window.addEventListener('keydown', (e) => {
  if (!$('dialog-modal').hidden) {
    if (e.code === 'Escape') {
      e.preventDefault();
      closeDialog(false);
    }
    return;
  }
  const ctrl = e.ctrlKey || e.metaKey;
  const typing = e.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
  if (ctrl && e.code === 'KeyK') {
    e.preventDefault();
    openPalette();
  } else if (ctrl && e.code === 'KeyJ') {
    e.preventDefault();
    if (textModal.isOpen()) $('srctext-modal').hidden = true;
    else textModal.open();
  } else if (ctrl && e.code === 'KeyS') {
    e.preventDefault();
    void saveScene(e.shiftKey);
  } else if (ctrl && e.code === 'KeyN') {
    e.preventDefault();
    openModal('new-modal');
  } else if (ctrl && e.code === 'KeyO') {
    e.preventDefault();
    void openScene();
  } else if (ctrl && e.code === 'KeyE') {
    e.preventDefault();
    if (e.shiftKey) actions.entrep();
    else void exportFile();
  } else if (e.altKey && e.code === 'KeyD') {
    e.preventDefault();
    actions.dropfloor();
  } else if (e.code === 'F5') {
    e.preventDefault();
    if (playtest.active) playtest.stop();
    void compile(false);
  } else if (e.code === 'F7') {
    e.preventDefault();
    if (graphView.isOpen()) $('graph-modal').hidden = true;
    else graphView.open();
  } else if (e.code === 'F8') {
    e.preventDefault();
    if (library.isOpen()) $('library-modal').hidden = true;
    else library.open();
  } else if (e.code === 'F6') {
    e.preventDefault();
    if (playtest.active) playtest.stop();
    else actions.playtest();
  } else if (e.code === 'F1' || (!typing && e.key === '?')) {
    e.preventDefault();
    openModal('help-modal');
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
    { title: ru ? 'Мод / Игра (проект)' : 'Mod / Game Setup', cat: 'Project', run: () => void openStudio() },
    { title: ru ? 'Загрузить .FGD файл энтити...' : 'Load .FGD Entity Definitions...', cat: 'Project', run: () => void importFgdFile() },
    { title: ru ? 'Срез плоскостью (Clip Tool X)' : 'Clipping Tool (X)', cat: 'Tool', run: () => vp.setTool('clip') },
    { title: ru ? 'Покраска отдельных граней (Shift+A)' : 'Face Texture Paint (Shift+A)', cat: 'Tool', run: () => vp.setTool('face') },
    { title: ru ? 'Скульптинг рельефа (Displacement G)' : 'Terrain Displacement Sculpt (G)', cat: 'Tool', run: () => vp.setTool('sculpt') },
    { title: ru ? 'Редактор вершин (Vertex Edit Shift+V)' : 'Vertex Edit Tool (Shift+V)', cat: 'Tool', run: () => vp.setTool('vertex') },
    { title: ru ? 'Реальные VTF-текстуры (вкл/выкл)' : 'Toggle Real VTF Textures', cat: 'View', run: actions.realtex },
    { title: ru ? 'Превью света 3D (Lit / Fullbright)' : 'Toggle 3D Lit Preview', cat: 'View', run: actions.lit },
    { title: ru ? 'Покраска слоя земли (Disp Alpha Blend)' : 'Terrain Blend Alpha Paint Mode', cat: 'Tool', run: actions.sculptblend },
    { title: ru ? 'Создать 3D Skybox (sky_camera 1/16)' : 'Add 3D Skybox Shell (sky_camera)', cat: 'Build', run: actions.skybox3d },
    { title: ru ? 'Вставить Hint/Skip срез видимости' : 'Insert Hint/Skip Visibility Cut', cat: 'Optimize', run: actions.hintskip },
    { title: ru ? 'Собрать кубмапы (buildcubemaps)' : 'Bake Cubemaps (buildcubemaps)', cat: 'Build', run: actions.cubemaps },
    { title: ru ? 'Авто-Nodraw скрытых граней' : 'Auto-Nodraw Occluded Faces', cat: 'Optimize', run: actions.autonodraw },
    { title: ru ? 'Авто-сетка info_node (навигация NPC)' : 'Auto-Generate info_node Grid', cat: 'AI / Nav', run: actions.autonav },
    { title: ru ? 'Скриншот превью Workshop (512×512 PNG)' : 'Capture Workshop Preview (512x512 PNG)', cat: 'Project', run: () => void $('st-capture-preview').click() },
    { title: ru ? 'Проверить переходы changelevel между картами' : 'Check Cross-Map Changelevel Links', cat: 'Check', run: () => void $('st-check-links').click() },
    { title: ru ? 'Свободное 3D вращение (E)' : '3D Arbitrary Rotate Gizmo (E)', cat: 'Tool', run: () => vp.setMode('rotate') },
    { title: ru ? 'Вкл/Выкл Кордон (Cordon)' : 'Toggle Cordon Compile Bounds', cat: 'Map', run: () => void vp.toggleCordon() },
    { title: ru ? 'Сохранить выделение как префаб...' : 'Save Selection as Prefab...', cat: 'Prefab', run: () => void promptSavePrefab() },
    { title: ru ? 'Проверить карту (Check)' : 'Check Map', cat: 'Map', run: actions.check },
    { title: ru ? 'Обернуть в Skybox + Солнце' : 'Skybox Shell + light_environment', cat: 'Build', run: () => void vp.sealWithSkybox(256) },
    { title: ru ? 'Вырезать проём (Carve Ctrl+Shift+X)' : 'Carve Opening (Ctrl+Shift+X)', cat: 'CSG', run: actions.punch },
    { title: ru ? 'Арка из коробки (Arch)' : 'Make Arch from Box', cat: 'Build', run: () => void vp.archSelected(ui.archPillar, ui.archBevel) },
    { title: ru ? 'Полость (Hollow Ctrl+H)' : 'Hollow Box (Ctrl+H)', cat: 'Build', run: () => void vp.hollowSelected(ui.hollow, ui.hollowMode) },
    { title: ru ? 'Лестница + Playerclip' : 'Stairs + Playerclip', cat: 'Build', run: () => void vp.stairsSelected(ui.stairDir, ui.stepH, true) },
    { title: ru ? 'Выровнять по сетке (Ctrl+B)' : 'Snap Selection to Grid (Ctrl+B)', cat: 'Edit', run: () => vp.snapSelectedToGrid() },
    { title: ru ? 'Замена текстуры...' : 'Replace Texture...', cat: 'Texture', run: () => openReplaceMat() },
    { title: ru ? '4-View режим (5 / F2)' : 'Toggle 4-View Split (5 / F2)', cat: 'View', run: () => vp.setView(vp.view === 'quad' ? 'persp' : 'quad') },
    { title: ru ? 'Скрыть крыши (Alt+C)' : 'Toggle Hide Roofs (Alt+C)', cat: 'View', run: () => vp.setHideRoofs(!vp.hideRoofs) },
    { title: ru ? 'Габарит игрока 72u (P)' : 'Toggle 32x32x72 Player Hull (P)', cat: 'View', run: () => vp.setShowPlayer(!vp.showPlayer) },
    { title: ru ? 'Показать все скрытые (Shift+H)' : 'Show All Hidden (Shift+H)', cat: 'View', run: () => vp.showAll() },
    { title: ru ? 'Локальные снимки (История)' : 'Local History Snapshots', cat: 'File', run: actions.snapshots },
    { title: ru ? 'Граф логики (F7)' : 'Logic Graph (F7)', cat: 'View', run: () => graphView.open() },
    { title: ru ? 'SrcText: импорт / экспорт (Ctrl+J)' : 'SrcText: Import / Export (Ctrl+J)', cat: 'Map', run: () => textModal.open() },
    { title: ru ? 'Студия GUI для Source (Меню / Тема / HUD / Диалоги)' : 'Source GUI Studio (Menu / Theme / HUD / Dialogs)', cat: 'Mod', run: () => guiStudio.open() },
    { title: ru ? 'Live-мост с HL2 (-netconport)' : 'Live HL2 Bridge (-netconport)', cat: 'v1.0 Live', run: () => openNetconModal(api, vp, log) },
    { title: ru ? 'Инспектор BSP / Порталы (.prt) / EntSpy' : 'BSP / .prt Portals / EntSpy Inspector', cat: 'v1.0 Debug', run: () => openBspInspectorModal(api, vp, mapName()) },
    { title: ru ? 'Генераторы уровней / Heightmap / Архитектура' : 'Procedural / Heightmap / Arch Generators', cat: 'v1.0 Build', run: () => openGeneratorsModal(vp) },
    { title: ru ? 'Инди-студия ассетов (VTF / MDL / WAV / LUT / Кампания)' : 'Asset & Mod Studio (VTF / MDL / WAV / LUT / Campaign)', cat: 'v1.0 Studio', run: () => openModStudioV1Modal(api, vp) },
    { title: ru ? 'Таблица сущностей и массовое редактирование' : 'Entity Report & Bulk Editor', cat: 'v1.0 Edit', run: () => openEntityReportModal(vp) },
    { title: ru ? 'Плотность лайтмапов (Luxel View)' : 'Toggle Lightmap Density View', cat: 'View', run: () => vp.toggleLightmapView() },
    { title: ru ? 'Уронить выделенные пропы на пол (Alt+D)' : 'Drop Selected Props to Floor', cat: 'Edit', run: actions.dropfloor },
    { title: ru ? 'Радиальный массив (×6)' : 'Radial Array (×6)', cat: 'Edit', run: () => void vp.radialArraySelected(6, 360, 0) },
    { title: ru ? 'Сбросить Diff 3D оверлей' : 'Clear 3D Snapshot Diff Overlay', cat: 'View', run: () => vp.setDiffOverlay(null) },
    { title: ru ? 'Включить локальный MCP сервер (127.0.0.1:3456)' : 'Start Local MCP Server (127.0.0.1:3456)', cat: 'MCP', run: () => void api?.mcpStart?.(3456).then((r) => log(`[mcp] ${r.ok ? `Listening http://127.0.0.1:${r.port}/mcp` : r.error}\n`)) },
    { title: ru ? 'Остановить локальный MCP сервер' : 'Stop Local MCP Server', cat: 'MCP', run: () => void api?.mcpStop?.().then(() => log('[mcp] Stopped.\n')) },
    { title: ru ? 'Копировать выделение как SrcText' : 'Copy Selection as SrcText', cat: 'Edit', run: () => void textModal.copySelection() },
    { title: ru ? 'Копировать карту как SrcText' : 'Copy Map as SrcText', cat: 'Edit', run: () => void textModal.copyMap() },
    { title: ru ? 'Библиотека ассетов (F8)' : 'Asset Library (F8)', cat: 'View', run: () => library.open() },
    { title: ru ? 'Библиотека: отсутствующие ассеты карты' : 'Library: assets the map uses but cannot find', cat: 'Check', run: () => library.open('materials') }
  ];
  for (const up of vp.getUserPrefabs()) {
    cmds.push({ title: up.name, cat: 'Saved Prefab', run: () => vp.insertPrefab(up.id) });
  }
  for (const p of PREFABS) {
    cmds.push({ title: `${ru ? p.labelRu : p.label}`, cat: 'Prefab', run: () => vp.insertPrefab(p.id) });
  }
  for (const c of POINT_CLASSES) {
    cmds.push({ title: c, cat: 'Point Entity', run: () => void vp.addEntity(c) });
  }
  for (const c of BRUSH_CLASSES) {
    cmds.push({ title: `Tie -> ${c}`, cat: 'Brush Entity', run: () => vp.setBrushEntity(c) });
  }
  for (const s of SHAPES) {
    cmds.push({
      title: SHAPE_LABEL[s],
      cat: 'Primitive',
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
  const inp = $<HTMLInputElement>('pal-in');
  inp.value = '';
  renderPalette('');
  openModal('palette-modal', 'pal-in');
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

// ---------- Replace Material & Snapshots ----------

function openReplaceMat(initialFrom?: string): void {
  const selMat = initialFrom ?? vp.selectedBrushes[0]?.material ?? vp.drawMaterial;
  $<HTMLInputElement>('rm-from').value = selMat;
  $<HTMLInputElement>('rm-to').value = vp.drawMaterial;
  $<HTMLInputElement>('rm-sel-only').checked = vp.selectedBrushes.length > 1;
  openModal('repmat-modal', 'rm-to');
}

$('rm-apply').addEventListener('click', () => {
  const n = vp.replaceMaterial(
    $<HTMLInputElement>('rm-from').value,
    $<HTMLInputElement>('rm-to').value,
    $<HTMLInputElement>('rm-sel-only').checked
  );
  $('repmat-modal').hidden = true;
  log(`Replaced texture on ${n} brush(es).\n`);
  refresh(true);
});

$('snap-take').addEventListener('click', () => {
  takeSnapshot(`Manual (${mapName()})`);
  renderSnapshots();
});

// ---------- Settings & Game Picker ----------

async function openSettings(): Promise<void> {
  if (!api) return uiAlert('Settings are only available in the desktop build.');
  const s = await api.getSettings();
  $<HTMLInputElement>('s-current').value = s.gameDir ? `${s.gameDir.split(/[\\/]/).pop()}   (${s.gameDir})` : 'Not configured';
  $<HTMLInputElement>('s-bin').value = s.binDir;
  $<HTMLInputElement>('s-game').value = s.gameDir;
  $<HTMLInputElement>('s-exe').value = s.gameExe;
  $<HTMLInputElement>('s-args').value = s.launchArgs;
  $<HTMLInputElement>('s-threads').value = String(s.threads);
  $<HTMLInputElement>('s-vbsp').value = s.vbspArgs;
  $<HTMLInputElement>('s-vvis').value = s.vvisArgs;
  $<HTMLInputElement>('s-vrad').value = s.vradArgs;
  $('fgd-status').textContent = loadedFgdNames.length
    ? `FGD: ${loadedFgdNames.join(', ')} (${POINT_CLASSES.length + BRUSH_CLASSES.length} entity classes)`
    : `${POINT_CLASSES.length + BRUSH_CLASSES.length} built-in entity classes loaded.`;
  openModal('settings-modal', 's-bin');
}

$('s-load-fgd').addEventListener('click', () => void importFgdFile());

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
  await autoLoadGameFgds();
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
  await autoLoadGameFgds();
  await resetAssetsIndex();
  vp.refreshRealTextures();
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
        'No Steam games with Source tools detected. Install "Source SDK Base 2013 Singleplayer" in Steam (Library -> Tools) or browse manually.'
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
  if (!api) return uiAlert('Game configuration is only available in the desktop build.');
  setupDone = done ?? null;
  $('setup-msg').textContent = '';
  $('settings-modal').hidden = true;
  openModal('setup-modal', 'setup-name');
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
    log(`Using ${list[0].label} (auto-detected).\n`);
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
  if (!name.trim()) return void ($('setup-msg').textContent = 'Enter a mod name.');
  const r = await api?.createGame({ name, template: 'story' });
  if (!r) return;
  if (r.game) {
    await chooseGame(r.game, r.notes);
    if (r.starterMap && (!dirty || (await uiConfirm('Load the new mod starter map?')))) {
      loadText(r.starterMap, r.starterMapPath ?? null, 'ch1_start');
    }
  } else $('setup-msg').textContent = r.notes.join('\n');
});

// ---------- Mod / Project Setup ----------

function switchStudioTab(tabId: string): void {
  document.querySelectorAll<HTMLElement>('[data-st-tab]').forEach((b) => b.classList.toggle('on', b.dataset.stTab === tabId));
  for (const id of ['st-create', 'st-maps', 'st-mats']) $(id).hidden = id !== tabId;
  if (tabId === 'st-create') focusElement($('st-name'));
  else if (tabId === 'st-maps') focusElement($('st-new-map-name'));
  else if (tabId === 'st-mats') focusElement($('cm-name'));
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
  $('studio-msg').textContent = '';
  let tab = defaultTab ?? 'st-create';
  if (api && !defaultTab) {
    const info = await api.getProjectInfo();
    if (info) tab = 'st-maps';
  }
  openModal('studio-modal');
  switchStudioTab(tab);
  if (api) await refreshStudioInfo();
  else $('studio-msg').textContent = 'Desktop build is required to write sourcemod directories.';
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
    banner.textContent = getLang() === 'ru' ? 'Мод не выбран. Создайте новый или укажите папку игры.' : 'No active game configured.';
    return;
  }
  banner.textContent = `${info.title}  |  ${info.gameDir}  |  start: ${info.startMap || '-'}`;

  if (!info.maps.length) {
    mapList.appendChild(h('div', 'hint tight', getLang() === 'ru' ? 'Нет карт в проекте.' : 'No maps in project directory.'));
  }
  for (const m of info.maps) {
    const row = h('div', 'map-row');
    row.appendChild(h('b', '', m.name));
    if (m.isStart) row.appendChild(h('span', 'tag acc', 'start'));
    if (m.chapter && m.chapter > 1) row.appendChild(h('span', 'tag acc', `ch${m.chapter}`));
    if (m.hasJson) row.appendChild(h('span', 'tag ok', 'src'));
    if (m.hasBsp) row.appendChild(h('span', 'tag ok', 'bsp'));

    if (m.hasJson) {
      const openBtn = h('button', 'small', getLang() === 'ru' ? 'Открыть' : 'Open');
      openBtn.addEventListener('click', async () => {
        if (dirty && !(await uiConfirm(getLang() === 'ru' ? 'Сбросить несохранённые правки?' : 'Discard unsaved changes?'))) return;
        const f = await api.openProjectMap(m.name);
        if (f) {
          loadText(f.content, f.path, m.name);
          $('studio-modal').hidden = true;
        }
      });
      row.appendChild(openBtn);
    }

    if (api.setProjectChapter) {
      const chBtn = h('button', 'small', m.chapter ? `Ch ${m.chapter}` : getLang() === 'ru' ? 'Глава...' : 'Chapter...');
      chBtn.title = getLang() === 'ru' ? 'Назначить номер главы (chapterN.cfg + titles.txt + resource/*.txt)' : 'Assign chapter slot (chapterN.cfg + titles.txt + resource/*.txt)';
      chBtn.addEventListener('click', async () => {
        const raw = await uiPrompt(
          getLang() === 'ru' ? 'Номер главы (1..15, или 0 чтобы убрать):' : 'Chapter number (1..15, or 0 to remove):',
          String(m.chapter ?? (info.chapters.length + 1)),
          m.name
        );
        if (raw === null) return;
        const num = Math.floor(Number(raw));
        if (!Number.isInteger(num) || num < 0 || num > 15) return;
        let chTitle = '';
        if (num > 0) {
          const tRes = await uiPrompt(
            getLang() === 'ru' ? `Название главы ${num}:` : `Chapter ${num} title:`,
            m.chapterTitle ?? (num === 1 ? info.title : `Chapter ${num}`),
            `chapter${num}.cfg`
          );
          if (tRes === null) return;
          chTitle = tRes.trim();
        }
        await api.setProjectChapter!(m.name, num, chTitle, num === 1);
        await refreshStudioInfo();
      });
      row.appendChild(chBtn);
      if (m.chapter && api.saveChapterThumb) {
        const thBtn = h('button', 'small', getLang() === 'ru' ? 'Обложка' : 'Thumb');
        thBtn.title = getLang() === 'ru'
          ? `Снять текущий 3D-вид в materials/vgui/chapters/chapter${m.chapter}.vtf`
          : `Capture current 3D view as materials/vgui/chapters/chapter${m.chapter}.vtf`;
        thBtn.addEventListener('click', async () => {
          $('studio-modal').hidden = true;
          const rgba = vp.captureFrame(256, 128, 'rgba') as Uint8Array;
          const out = await api.saveChapterThumb!(m.chapter!, 256, 128, rgba);
          if (out) {
            showConsole();
            log(`[chapter] Saved thumbnail: ${out}\n`);
            await uiAlert(getLang() === 'ru' ? `Сохранена миниатюра главы:\n${out}` : `Saved chapter thumbnail:\n${out}`);
          }
        });
        row.appendChild(thBtn);
      }
    } else if (!m.isStart) {
      const startBtn = h('button', 'small', 'chapter1');
      startBtn.title = 'Set as chapter1.cfg & menu background map';
      startBtn.addEventListener('click', async () => {
        await api.setProjectStartMap(m.name, true);
        await refreshStudioInfo();
      });
      row.appendChild(startBtn);
    }

    if (m.name !== mapName()) {
      const linkBtn = h('button', 'small', '+ changelevel');
      linkBtn.title = 'Insert trigger_changelevel + info_landmark pointing to this map';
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
    cmList.appendChild(h('div', 'hint tight', getLang() === 'ru' ? 'Пользовательских .vmt пока нет.' : 'No custom .vmt files yet.'));
  } else {
    for (const cm of customMats) {
      const row = h('div', 'map-row');
      const sw = h('span');
      Object.assign(sw.style, {
        width: '12px',
        height: '12px',
        background: cm.color,
        border: '1px solid #000',
        display: 'inline-block'
      });
      row.append(sw, h('b', '', cm.material), h('span', 'tag', cm.pattern), h('span', 'tag', cm.surfaceprop));
      const useBtn = h('button', 'small', getLang() === 'ru' ? 'Применить' : 'Use');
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
  if (!api) return uiAlert('Desktop build is required to create sourcemod folders.');
  const name = $<HTMLInputElement>('st-name').value.trim();
  const author = $<HTMLInputElement>('st-author').value.trim();
  if (!name) {
    $('studio-msg').textContent = getLang() === 'ru' ? 'Укажите название мода.' : 'Enter a mod title.';
    focusElement($('st-name'));
    return;
  }
  $('studio-msg').textContent = getLang() === 'ru' ? 'Создание файлов мода...' : 'Writing mod directory...';
  const r = await api.createGame({ name, author, template: selectedGameTpl });
  if (!r.game) {
    $('studio-msg').textContent = r.notes.join('\n');
    return;
  }
  await applyGame(r.game);
  showConsole();
  log(`\n=== Mod Created: ${name} ===\n${r.notes.join('\n')}\n`);
  if (r.starterMap) {
    loadText(r.starterMap, r.starterMapPath ?? null, 'ch1_start');
  }
  $('studio-modal').hidden = true;
});

$('st-save-proj').addEventListener('click', async () => {
  if (!api) return;
  const name = await uiPrompt(getLang() === 'ru' ? 'Имя файла карты (латиницей):' : 'Map filename:', mapName(), 'Save to Mod');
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
  if (!ok) await uiAlert(getLang() === 'ru' ? 'Исполняемый файл игры не найден. Проверьте «Пути».' : 'Game executable not found.');
});

$('st-workshop-pack').addEventListener('click', async () => {
  if (!api?.prepareWorkshopPackage) return;
  const r = await api.prepareWorkshopPackage();
  if (!r.ok) {
    if (r.notes[0] !== 'Cancelled.') await uiAlert(r.notes.join('\n'));
    return;
  }
  showConsole();
  log(`\n=== Workshop / Release Package ===\n${r.notes.join('\n')}\n`);
  await uiAlert(r.notes.join('\n'));
});

$('st-capture-preview').addEventListener('click', async () => {
  if (!api?.saveWorkshopPreview) return;
  const wasOpen = !$('studio-modal').hidden;
  $('studio-modal').hidden = true;
  const png = vp.captureFrame(512, 512, 'png') as string;
  const saved = await api.saveWorkshopPreview(png);
  if (wasOpen) $('studio-modal').hidden = false;
  if (saved) {
    showConsole();
    log(`[workshop] Saved preview: ${saved}\n`);
    await uiAlert(getLang() === 'ru' ? `Превью сохранено:\n${saved}` : `Preview saved:\n${saved}`);
  }
});

$('st-cubemaps').addEventListener('click', () => {
  if (!api?.buildCubemaps) return;
  showConsole();
  void api.buildCubemaps(mapName());
});

$('st-check-links').addEventListener('click', async () => {
  if (!api?.checkChangelevels) return;
  const list = await api.checkChangelevels();
  if (!list.length) {
    await uiAlert(getLang() === 'ru' ? 'Все переходы trigger_changelevel и info_landmark совпадают.' : 'All trigger_changelevel / info_landmark pairs match.');
    return;
  }
  showConsole();
  log(`\n=== Changelevel Check (${list.length} issue(s)) ===\n`);
  for (const it of list) log(`warning: ${it.message}\n`);
  const fixable = list.find((x) => x.problem === 'missing_target_landmark');
  if (fixable && api.addReturnLandmark) {
    const ok = await uiConfirm(
      getLang() === 'ru'
        ? `Найдено проблем: ${list.length}.\n${list.map((x) => '• ' + x.message).join('\n')}\n\nАвтоматически создать info_landmark "${fixable.landmark}" в карте "${fixable.targetMap}"?`
        : `Found ${list.length} issue(s).\n${list.map((x) => '• ' + x.message).join('\n')}\n\nAuto-create info_landmark "${fixable.landmark}" in "${fixable.targetMap}"?`
    );
    if (ok) {
      const r = await api.addReturnLandmark(fixable.targetMap, fixable.landmark, fixable.pos);
      log(`[changelevel] ${r.msg}\n`);
      await uiAlert(r.msg);
    }
  } else {
    await uiAlert(list.map((x) => '• ' + x.message).join('\n'));
  }
});

$('st-pick-other').addEventListener('click', () => {
  $('studio-modal').hidden = true;
  void openSetup();
});

$('st-new-map-btn').addEventListener('click', async () => {
  if (!api) return;
  const rawName = $<HTMLInputElement>('st-new-map-name').value.trim();
  if (!rawName) {
    focusElement($('st-new-map-name'));
    return;
  }
  if (dirty && !(await uiConfirm(getLang() === 'ru' ? 'Текущая карта не сохранена. Продолжить?' : 'Discard unsaved changes?'))) return;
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
  if (!api) return uiAlert('Desktop build is required to write .vmt files.');
  const name = $<HTMLInputElement>('cm-name').value.trim();
  if (!name) {
    focusElement($('cm-name'));
    return;
  }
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
    log(`Wrote material: ${cm.material}\n`);
  } catch (e) {
    await uiAlert((e as Error).message);
  }
});

// ---------- New Map & Reference ----------

async function createNewMap(kind: StarterMapKind): Promise<void> {
  if (dirty && !(await uiConfirm(getLang() === 'ru' ? 'Сбросить несохранённые изменения?' : 'Discard unsaved changes?'))) return;
  if (collab.connected && !(await uiConfirm('Replace the shared Co-op map for everyone?'))) return;
  if (dirty) takeSnapshot(`Before new (${mapName()})`);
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
  b.addEventListener('click', () => void createNewMap(b.dataset.new as StarterMapKind))
);

document.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll<HTMLElement>('[data-tab]').forEach((x) => x.classList.toggle('on', x === b));
    for (const id of ['m-ru', 'm-en', 'm-keys']) $(id).hidden = id !== b.dataset.tab;
  })
);

function tipText(): string {
  if (!vp.brushes.size) return tr('tip.empty');
  const ents = [...vp.entities.values()];
  if (!ents.some((e) => e.classname.startsWith('info_player_'))) return tr('tip.spawn');
  if (!ents.some((e) => e.classname.startsWith('light'))) return tr('tip.light');
  return '';
}

// ---------- Co-op Network ----------

async function openNet(): Promise<void> {
  $<HTMLButtonElement>('n-reconnect').disabled = !collab.canReconnect;
  openModal('net-modal', 'n-addr');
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
collab.onPresence = (kind, peer) => {
  chat('*', kind === 'join' ? `${peer.name} joined` : `${peer.name} left`, peer.color);
};
collab.onPeers = (p) => {
  vp.setPeers(p);
  if (playtest.active) playtest.applyRemotePeers(p);
  renderPeers();
  const mine = vp.selectedId;
  if (mine) {
    const clash = p.find((peer) => peer.sel === mine);
    if (clash) {
      const ck = `${clash.id}:${mine}`;
      if (lastConflictKey !== ck) {
        lastConflictKey = ck;
        chat('*', `${clash.name} is also editing ${mine}`, clash.color);
      }
    } else lastConflictKey = '';
  }
};
collab.onPing = (p) => {
  vp.ping(p.pos, p.color);
  chat('*', `${p.name} pinged`, p.color);
};

collab.onPrepareFreshDoc = () => {
  if (dirty && !collab.isJoinSession) {
    takeSnapshot(`Pre-connect (${mapName()})`);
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
  if (!api) return netInfo('Hosting requires the desktop build.');
  const port = Number($<HTMLInputElement>('n-host-port').value) || 12345;
  const pw = $<HTMLInputElement>('n-pass').value;
  try {
    const seed = Y.encodeStateAsUpdate(vp.doc);
    const info = await api.hostStart(port, pw, seed);
    hosting = true;
    collab.connect(`ws://127.0.0.1:${info.port}`, $<HTMLInputElement>('n-name').value, pw, false);
    netInfo(
      `Listening on ${info.port}. Address: ${info.ips.map((ip) => `${ip}:${info.port}`).join(' / ') || '127.0.0.1:' + info.port}${pw ? ' (password active)' : ''}`
    );
  } catch (e) {
    netInfo(`Host error: ${(e as Error).message}`);
  }
});

$('n-join').addEventListener('click', () => {
  let a = $<HTMLInputElement>('n-addr').value.trim();
  if (!a) return netInfo('Specify host ip:port');
  if (!/^wss?:\/\//.test(a)) a = `ws://${a}`;
  if (dirty && !collab.isJoinSession) {
    takeSnapshot(`Pre-connect (${mapName()})`);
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
      const rb = h('button', 'small', 'Reconnect');
      rb.style.marginTop = '4px';
      rb.addEventListener('click', () => collab.reconnectNow());
      d.append(h('br'), rb);
    }
    box.appendChild(d);
    return;
  }
  const me = h('div', 'peer');
  const dot = h('i');
  dot.style.background = collab.color;
  me.append(dot, h('span', '', `${collab.name} (local)`));
  box.appendChild(me);
  for (const p of collab.peerList) {
    const row = h('div', 'peer');
    row.style.display = 'flex';
    row.style.alignItems = 'center';
    row.style.gap = '4px';
    const d = h('i');
    d.style.background = p.color;
    const nm = h('span', '', `${p.name}${p.role === 'spectator' ? ' [RO]' : p.playtest?.active ? ' [F6]' : ''}`);
    nm.style.flex = '1';
    nm.title = 'Teleport camera to peer';
    nm.addEventListener('click', () => vp.jumpTo(p.pos, p.yaw, p.pitch));
    const eye = h('button', 'small', vp.followPeerId === p.id ? '●' : '◎');
    eye.title = 'Spectate / follow peer camera';
    eye.addEventListener('click', (ev) => {
      ev.stopPropagation();
      vp.followPeerId = vp.followPeerId === p.id ? null : p.id;
      renderPeers();
    });
    row.append(d, nm, eye);
    if (hosting && collab.role === 'host') {
      const roleBtn = h('button', 'small', p.role === 'spectator' ? 'RO' : 'ED');
      roleBtn.title = 'Toggle role: Editor / Spectator (read-only)';
      roleBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        collab.sendAdminAction('role', p.id, p.role === 'spectator' ? 'editor' : 'spectator');
      });
      const kick = h('button', 'small', '×');
      kick.title = 'Kick peer';
      kick.addEventListener('click', (ev) => {
        ev.stopPropagation();
        collab.sendAdminAction('kick', p.id);
      });
      row.append(roleBtn, kick);
    }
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
    dot.style.background = '#c9a654';
    chip.append(dot, h('span', '', layer));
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
  const eye = h('span', 'eye', vp.hidden.has(id) ? '-' : '+');
  eye.title = 'Toggle visibility (H)';
  eye.addEventListener('click', (e) => {
    e.stopPropagation();
    vp.setHidden([id], !vp.hidden.has(id));
  });
  row.appendChild(eye);
  if (locked) row.appendChild(h('span', 'badge', 'L'));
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
    const tn = b.ent?.props.targetname ? ` [${b.ent.props.targetname}]` : '';
    const kindTag = b.disp ? 'disp ' : b.polys ? 'poly ' : b.shape === 'box' ? '' : b.shape + ' ';
    add(b.id, b.ent ? 'bent' : 'brush', `${b.ent ? b.ent.classname + tn : 'world'} ${kindTag}${dims}`, b.group, b.locked);
  });
  vp.entities.forEach((e) =>
    add(e.id, 'ent', e.props.targetname ? `${e.classname} [${e.props.targetname}]` : e.classname, e.group, e.locked)
  );
  if (shown > LIMIT) box.appendChild(h('div', 'hint', `...${shown - LIMIT} more`));
}

// ---------- Inspector ----------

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
    lab.title = `bit ${bit}`;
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
    lab.style.width = '82px';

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
        txt.value = hasBright ? `${r} ${g} ${b} ${br}` : `${r} ${g} ${b}`;
      });
      picker.addEventListener('change', () => {
        forceInspector = true;
        apply({ ...props, [k]: txt.value });
      });
      txt.addEventListener('change', () => {
        forceInspector = true;
        apply({ ...props, [k]: txt.value });
      });
      const del = h('button', 'small', 'x');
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
    const del = h('button', 'small', 'x');
    del.title = 'Delete key';
    del.addEventListener('click', () => {
      const { [k]: _gone, ...rest } = props;
      forceInspector = true;
      apply(rest);
    });
    row.append(lab, inp, del);
    parent.appendChild(row);

    if (DIR_KEYS.has(k.toLowerCase())) {
      const bar = h('div', 'row-wrap');
      bar.style.paddingLeft = '90px';
      const dirs: [string, string][] = [
        ['+X', '0 0 0'],
        ['+Y', '0 90 0'],
        ['-X', '0 180 0'],
        ['-Y', '0 270 0'],
        ['Up', '-90 0 0'],
        ['Dn', '90 0 0']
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
  k.style.flex = '0 0 82px';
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
    outIn.placeholder = 'Output';
    outIn.value = r.output;
    outIn.setAttribute('list', dlOutId);

    const tgtIn = h('input');
    tgtIn.type = 'text';
    tgtIn.placeholder = 'Target';
    tgtIn.value = r.target;
    tgtIn.setAttribute('list', 'dl-targets');

    const delBtn = h('button', 'small', 'x');
    delBtn.addEventListener('click', () => {
      rows.splice(idx, 1);
      commitRows();
    });
    r1.append(outIn, h('span', 'io-sep', '->'), tgtIn, delBtn);

    const r2 = h('div', 'io-row');
    const dlInId = `dl-io-in-${idx}`;
    const dlIn = h('datalist');
    dlIn.id = dlInId;
    for (const inpName of inputsForTarget(r.target)) dlIn.appendChild(new Option(inpName));

    const actIn = h('input');
    actIn.type = 'text';
    actIn.placeholder = 'Input';
    actIn.value = r.input;
    actIn.setAttribute('list', dlInId);

    const paramIn = h('input');
    paramIn.type = 'text';
    paramIn.placeholder = 'param';
    paramIn.value = r.param;
    paramIn.style.maxWidth = '64px';

    const delayIn = h('input');
    delayIn.type = 'number';
    delayIn.step = '0.1';
    delayIn.min = '0';
    delayIn.title = 'Delay (sec)';
    delayIn.value = r.delay;
    delayIn.style.maxWidth = '48px';

    const onceSel = h('select');
    onceSel.style.maxWidth = '50px';
    onceSel.add(new Option('inf', '-1'));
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
  const addBtn = h('button', 'small', tr('in.addio'));
  addBtn.addEventListener('click', () => {
    const defOut = def.outputs?.[0] ?? (brush ? 'OnTrigger' : 'OnMapSpawn');
    const firstTarget = vp.allTargetnames[0] ?? 'door1';
    rows.push({ output: defOut, target: firstTarget, input: 'Open', param: '', delay: '0', refires: '-1' });
    commitRows();
  });
  addRow.appendChild(addBtn);
  parent.appendChild(addRow);

  const det = h('details');
  det.style.margin = '4px 8px';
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
  textRow(box, tr('in.title'), vp.mapTitle, '', 'Chapter 1', (v) => vp.setMapTitle(v));
  textRow(box, tr('in.skybox'), vp.skyname, 'dl-sky', DEFAULT_SKY, (v) => vp.setSky(v || DEFAULT_SKY));
  const budget = estimateMapBudget(vp.getScene());
  const prof = getGameProfile(undefined, '');
  box.appendChild(
    h(
      'div',
      'hint',
      `${vp.brushes.size} solids, ${vp.entities.size} point entities | ${prof.label}\n` +
        `Budget: B ${budget.brushes}/${budget.maxBrushes} (${Math.round((budget.brushes / budget.maxBrushes) * 100)}%) · ` +
        `S ${budget.brushSides}/${budget.maxBrushSides} · E ${budget.entities}/${budget.maxEntities} · ` +
        `EntData ${Math.round(budget.entdataBytes / 1024)}/${Math.round(budget.maxEntdataBytes / 1024)} KB`
    )
  );
  const noteBar = h('div', 'row-wrap');
  const addNoteBtn = h('button', 'small', '+ 3D Note');
  addNoteBtn.addEventListener('click', async () => {
    const txt = await uiPrompt(getLang() === 'ru' ? 'Текст 3D-заметки:' : 'Sticky note text:');
    if (txt) {
      vp.addStickyNote(vp.getView().pos, txt, collab.name || 'Mapper', collab.color || '#ffd166');
      refresh(true);
    }
  });
  noteBar.appendChild(addNoteBtn);
  const studioBtn = h('button', 'small', tr('tb.modstudio'));
  studioBtn.addEventListener('click', actions.modstudio);
  const genBtn = h('button', 'small', tr('tb.gen'));
  genBtn.addEventListener('click', actions.gen);
  const liveBtn = h('button', 'small', tr('tb.livehl2'));
  liveBtn.addEventListener('click', actions.livehl2);
  const bspBtn = h('button', 'small', tr('tb.bsp'));
  bspBtn.addEventListener('click', actions.bsp);
  const erBtn = h('button', 'small', tr('tb.entrep'));
  erBtn.addEventListener('click', actions.entrep);
  noteBar.append(liveBtn, bspBtn, genBtn, studioBtn, erBtn);
  box.appendChild(noteBar);
  if (vp.stickyNotes.length) {
    for (const n of vp.stickyNotes) {
      const nr = h('div', 'row-wrap');
      const lbl = h('span', 'hint tight', `${n.resolved ? '✓ ' : ''}${n.author}: ${n.text.slice(0, 32)}`);
      lbl.style.flex = '1';
      lbl.style.cursor = 'pointer';
      lbl.addEventListener('click', () => vp.jumpTo(n.pos, 0, 0));
      const tg = h('button', 'small', n.resolved ? '↺' : '✓');
      tg.addEventListener('click', () => {
        vp.toggleStickyNoteResolved(n.id);
        refresh(true);
      });
      const del = h('button', 'small', '×');
      del.addEventListener('click', () => {
        vp.deleteStickyNote(n.id);
        refresh(true);
      });
      nr.append(lbl, tg, del);
      box.appendChild(nr);
    }
  }

  const wrap = h('div', 'row-wrap');
  const checkBtn = h('button', '', tr('in.checkmap'));
  checkBtn.addEventListener('click', actions.check);
  const skyBtn = h('button', '', tr('in.sealsky'));
  skyBtn.addEventListener('click', () => vp.sealWithSkybox(256));
  const repBtn = h('button', '', tr('in.repmat'));
  repBtn.addEventListener('click', () => openReplaceMat());
  const fgdBtn = h('button', '', tr('tb.fgd'));
  fgdBtn.addEventListener('click', () => void importFgdFile());
  const nodrawBtn = h('button', '', tr('in.autonodraw'));
  nodrawBtn.addEventListener('click', actions.autonodraw);
  const navBtn = h('button', '', tr('in.autonav'));
  navBtn.addEventListener('click', actions.autonav);
  const sky3Btn = h('button', '', tr('in.skybox3d'));
  sky3Btn.addEventListener('click', actions.skybox3d);
  const hintBtn = h('button', '', tr('in.hintskip'));
  hintBtn.addEventListener('click', actions.hintskip);
  wrap.append(checkBtn, skyBtn, repBtn, fgdBtn, nodrawBtn, navBtn, sky3Btn, hintBtn);
  box.appendChild(wrap);

  box.appendChild(h('div', 'sub', tr('in.cordon')));
  const cord = vp.cordon;
  const cordRow = h('div', 'row-wrap');
  const cordToggle = h('button', `small${cord?.active ? ' on' : ''}`, cord?.active ? 'Active' : 'Off');
  cordToggle.addEventListener('click', () => {
    vp.toggleCordon();
    refresh(true);
  });
  const cordFit = h('button', 'small', 'Fit Map');
  cordFit.addEventListener('click', () => {
    vp.setCordonFromSelection(64);
    refresh(true);
  });
  cordRow.append(cordToggle, cordFit);
  if (cord) {
    const cordClr = h('button', 'small', 'Clear');
    cordClr.addEventListener('click', () => {
      vp.clearCordon();
      refresh(true);
    });
    cordRow.appendChild(cordClr);
  }
  box.appendChild(cordRow);

  if (issues.length) {
    box.appendChild(h('div', 'sub', tr('in.problems')));
    for (const i of issues) {
      const d = h('div', `issue ${i.level}`, i.text);
      if (i.ids.length) {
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
}

function renderInspector(): void {
  const box = $('inspector');
  box.textContent = '';
  const brs = vp.selectedBrushes;
  const ents = vp.selectedEntities;
  if (!brs.length && !ents.length) return renderMapPanel(box);

  const n = brs.length + ents.length;
  const anyLocked = brs.some((b) => b.locked) || ents.some((e) => e.locked);
  const titleText = n > 1 ? `${n} selected` : brs[0] ? (brs[0].ent?.classname ?? 'worldsolid') : ents[0].classname;
  const head = h('div', 'panel-title');
  head.appendChild(h('span', '', titleText));
  const lockBtn = h('button', 'small', anyLocked ? tr('in.unlock') : tr('in.lock'));
  lockBtn.addEventListener('click', () => {
    vp.setLockedSelected(!anyLocked);
    refresh(true);
  });
  head.appendChild(lockBtn);
  box.appendChild(head);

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
  const fxB = h('button', 'small', 'Mirror X');
  fxB.addEventListener('click', () => vp.flipSelected('x'));
  const fyB = h('button', 'small', 'Mirror Y');
  fyB.addEventListener('click', () => vp.flipSelected('y'));
  const fzB = h('button', 'small', 'Mirror Z');
  fzB.addEventListener('click', () => vp.flipSelected('z'));
  const pfB = h('button', 'small', tr('in.saveprefab'));
  pfB.addEventListener('click', () => void promptSavePrefab());
  const cdB = h('button', 'small', tr('tb.cordon'));
  cdB.title = 'Set Cordon compile bounds around selection';
  cdB.addEventListener('click', () => {
    vp.setCordonFromSelection(64);
    refresh(true);
  });
  tfBar.append(simB, snapB, fxB, fyB, fzB, pfB, cdB);
  box.appendChild(tfBar);

  const curLayer = brs[0]?.layer ?? ents[0]?.layer ?? '';
  textRow(box, tr('in.layer'), curLayer, '', 'visgroup name', (v) => {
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

    const repBtn = h('button', 'small', '...');
    repBtn.title = tr('in.repmat');
    repBtn.addEventListener('click', () => openReplaceMat(brs[0].material));
    textRow(
      box,
      tr('in.custommat'),
      one((b) => b.material),
      'dl-mats',
      'brick/brickwall003a',
      (v) => {
        if (v) vp.updateSelectedBrushes({ material: v });
      },
      repBtn
    );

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
      'worldspawn',
      (v) => {
        if (v && ENTITY_DEFS[v] && !ENTITY_DEFS[v].brush) {
          void uiAlert(`${v} is a point entity; choose a brush entity such as func_detail or trigger_multiple.`);
          return refresh(true);
        }
        vp.setBrushEntity(v || null);
      },
      toWorldBtn
    );

    const detUv = h('details');
    detUv.style.margin = '4px 8px';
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

    uvRow.append(h('label', '', 'UV / Deg / LM'), scIn, rotIn, lmIn);
    detUv.appendChild(uvRow);

    const shRow = h('div', 'row3');
    shRow.style.padding = '2px 0 4px';
    const shU = h('input');
    shU.type = 'number';
    shU.step = '8';
    shU.title = 'U shift';
    shU.value = String(b0.uvShift?.[0] ?? 0);
    const shV = h('input');
    shV.type = 'number';
    shV.step = '8';
    shV.title = 'V shift';
    shV.value = String(b0.uvShift?.[1] ?? 0);
    const applyShift = (): void => {
      const uVal = Number(shU.value) || 0;
      const vVal = Number(shV.value) || 0;
      vp.updateSelectedBrushes({ uvShift: uVal || vVal ? [uVal, vVal] : undefined });
    };
    shU.addEventListener('change', applyShift);
    shV.addEventListener('change', applyShift);
    shRow.append(h('label', '', tr('in.uvshift')), shU, shV);
    detUv.appendChild(shRow);
    box.appendChild(detUv);

    // Per-face texture tools
    const faceBar = h('div', 'row-wrap');
    const paintFaceBtn = h('button', `small${vp.tool === 'face' ? ' on' : ''}`, 'Face Paint (Shift+A)');
    paintFaceBtn.addEventListener('click', () => {
      vp.setTool(vp.tool === 'face' ? 'select' : 'face');
      refresh(true);
    });
    faceBar.appendChild(paintFaceBtn);
    if (vp.lastEditedFace && brs.some((b) => b.id === vp.lastEditedFace!.brushId)) {
      const lf = vp.lastEditedFace;
      const ndBtn = h('button', 'small', `Nodraw Other (keep #${lf.faceIdx})`);
      ndBtn.title = 'Keep edited face texture and set all other sides of that brush to TOOLS/TOOLSNODRAW';
      ndBtn.addEventListener('click', () => {
        vp.nodrawOtherFaces(lf.brushId, lf.faceIdx);
        refresh(true);
      });
      const fitBtn = h('button', 'small', tr('in.fit'));
      fitBtn.title = 'Fit texture 1×1 across edited face';
      fitBtn.addEventListener('click', () => {
        vp.fitFaceTexture(lf.brushId, lf.faceIdx);
        refresh(true);
      });
      const curAlign = brs.find((b) => b.id === lf.brushId)?.faceUvs?.[lf.faceIdx]?.align ?? 'world';
      const alignBtn = h('button', 'small', `Align: ${curAlign === 'face' ? 'Face' : 'World'}`);
      alignBtn.addEventListener('click', () => {
        vp.updateFaceUv(lf.brushId, lf.faceIdx, { align: curAlign === 'face' ? 'world' : 'face' });
        refresh(true);
      });
      faceBar.append(ndBtn, fitBtn, alignBtn);
    }
    if (brs.some((b) => b.faceMats && Object.keys(b.faceMats).length > 0)) {
      const clrFaceBtn = h('button', 'small', 'Reset Faces');
      clrFaceBtn.addEventListener('click', () => {
        vp.clearFaceMaterials();
        refresh(true);
      });
      faceBar.appendChild(clrFaceBtn);
    }
    box.appendChild(faceBar);
  }

  if (n === 1 && brs[0]) {
    const b = brs[0];
    numRow(box, tr('in.origin'), srcPos(b.pos), (v) => vp.updateBrush(b.id, { pos: fromSrcPos(v) }));
    numRow(box, tr('in.size'), swapYZ(b.size), (v) => vp.updateBrush(b.id, { size: swapYZ(v.map((x) => Math.max(1, x)) as V3) }));
    numRow(box, tr('in.rot3d'), b.rot ?? [0, 0, 0], (v) => {
      const nonZero = Math.abs(v[0]) > 1e-3 || Math.abs(v[1]) > 1e-3 || Math.abs(v[2]) > 1e-3;
      vp.updateBrush(b.id, { rot: nonZero ? v : undefined, ...(nonZero ? { disp: undefined } : {}) });
    });
    if (b.rot || b.polys) {
      const polyRow = h('div', 'row-wrap');
      if (b.rot) {
        const rstRot = h('button', 'small', 'Reset 0°');
        rstRot.addEventListener('click', () => {
          vp.resetRotationSelected();
          refresh(true);
        });
        polyRow.appendChild(rstRot);
      }
      if (b.polys) {
        polyRow.appendChild(h('span', 'tag', `convex: ${b.polys.length} faces`));
        const rstBox = h('button', 'small', 'Reset to Box');
        rstBox.addEventListener('click', () => {
          const { polys: _p, faceMats: _fm, ...rest } = b;
          vp.doc.transact(() => vp.brushes.set(b.id, { ...rest, shape: 'box' }));
          refresh(true);
        });
        polyRow.appendChild(rstBox);
      }
      box.appendChild(polyRow);
    }
    if (b.ent) {
      const ent = b.ent;
      const def = defOf(ent.classname, true);
      if (def.desc) box.appendChild(h('div', 'desc-box', def.desc));
      flagsEditor(box, ent.classname, true, ent.props, (p) => vp.updateBrush(b.id, { ent: { ...ent, props: p } }));
      kvEditor(box, ent.props, (p) => vp.updateBrush(b.id, { ent: { ...ent, props: p } }));
      outputsEditor(box, ent.classname, true, ent.outputs, (s) => vp.updateBrush(b.id, { ent: { ...ent, outputs: s } }));
    }
  } else if (brs.length > 1 && brs.every((b) => b.ent && b.ent.classname === brs[0].ent?.classname)) {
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
        void uiAlert(`${v} is a brush entity: select a brush and set its Class field instead.`);
        return refresh(true);
      }
      vp.updateEntity(e.id, { classname: v, props: { ...defOf(v).props, ...e.props } });
    });
    if (def.desc) box.appendChild(h('div', 'desc-box', def.desc));
    const entTools = h('div', 'row-wrap');
    const dropBtn = h('button', 'small', tr('in.dropfloor'));
    dropBtn.addEventListener('click', () => {
      vp.dropSelectedToFloor();
      refresh(true);
    });
    entTools.appendChild(dropBtn);
    if (e.classname.startsWith('prop_')) {
      const skIn = h('input');
      skIn.type = 'number';
      skIn.min = '0';
      skIn.max = '31';
      skIn.style.maxWidth = '52px';
      skIn.title = 'MDL skin index';
      skIn.value = String(e.props.skin ?? '0');
      skIn.addEventListener('change', () => vp.updateEntity(e.id, { props: { ...e.props, skin: String(Math.max(0, Math.round(Number(skIn.value) || 0))) } }));
      const bdIn = h('input');
      bdIn.type = 'number';
      bdIn.min = '0';
      bdIn.max = '255';
      bdIn.style.maxWidth = '52px';
      bdIn.title = 'MDL bodygroup';
      bdIn.value = String(e.props.body ?? '0');
      bdIn.addEventListener('change', () => vp.updateEntity(e.id, { props: { ...e.props, body: String(Math.max(0, Math.round(Number(bdIn.value) || 0))) } }));
      entTools.append(h('span', 'hint tight', 'Skin'), skIn, h('span', 'hint tight', 'Body'), bdIn);
    }
    box.appendChild(entTools);
    numRow(box, tr('in.origin'), srcPos(e.pos), (v) => vp.updateEntity(e.id, { pos: fromSrcPos(v) }));
    flagsEditor(box, e.classname, false, e.props, (p) => vp.updateEntity(e.id, { props: p }));
    kvEditor(box, e.props, (p) => vp.updateEntity(e.id, { props: p }));
    outputsEditor(box, e.classname, false, e.outputs, (s) => vp.updateEntity(e.id, { outputs: s }));
  }

  if (brs.length) {
    box.appendChild(h('div', 'sub', tr('in.csg')));
    const csgRow = h('div', 'row-wrap');
    const punchBtn = h('button', 'small', tr('in.punch_btn'));
    punchBtn.addEventListener('click', actions.punch);
    const spX = h('button', 'small', 'Split X');
    spX.addEventListener('click', () => vp.splitSelected('x'));
    const spY = h('button', 'small', 'Split Y');
    spY.addEventListener('click', () => vp.splitSelected('y'));
    const spZ = h('button', 'small', 'Split Z');
    spZ.addEventListener('click', () => vp.splitSelected('z'));
    const clipBtn = h('button', `small${vp.tool === 'clip' ? ' on' : ''}`, 'Clip Plane (X)');
    clipBtn.addEventListener('click', () => {
      vp.setTool(vp.tool === 'clip' ? 'select' : 'clip');
      refresh(true);
    });
    csgRow.append(punchBtn, clipBtn, spX, spY, spZ);
    box.appendChild(csgRow);

    if (brs.some((b) => (b.shape === 'box' && !b.polys && !b.ent) || b.disp)) {
      box.appendChild(h('div', 'sub', tr('in.disp')));
      const dispRow = h('div', 'row-wrap');
      const presets: [string, DispPreset][] = [
        ['Flat', 'flat'],
        ['Hills', 'hills'],
        ['Crater', 'crater'],
        ['Ridge', 'ridge']
      ];
      for (const [lbl, pr] of presets) {
        const pb = h('button', 'small', lbl);
        pb.addEventListener('click', () => {
          vp.applyDisplacementToSelected(3, pr, 48);
          refresh(true);
        });
        dispRow.appendChild(pb);
      }
      const scBtn = h('button', `small${vp.tool === 'sculpt' ? ' on' : ''}`, 'Sculpt (G)');
      scBtn.addEventListener('click', () => {
        vp.setTool(vp.tool === 'sculpt' ? 'select' : 'sculpt');
        refresh(true);
      });
      dispRow.appendChild(scBtn);
      if (brs.some((b) => b.disp)) {
        const rmDisp = h('button', 'small danger', 'Remove Disp');
        rmDisp.addEventListener('click', () => {
          vp.removeDisplacementFromSelected();
          refresh(true);
        });
        dispRow.appendChild(rmDisp);
      }
      box.appendChild(dispRow);

      if (vp.tool === 'sculpt' || brs.some((b) => b.disp)) {
        const brRow = h('div', 'row3');
        const radIn = h('input');
        radIn.type = 'number';
        radIn.min = '16';
        radIn.max = '1024';
        radIn.step = '16';
        radIn.title = 'Sculpt brush radius (units)';
        radIn.value = String(vp.sculptRadius);
        radIn.addEventListener('change', () => (vp.sculptRadius = Math.max(16, Number(radIn.value) || 128)));
        const strIn = h('input');
        strIn.type = 'number';
        strIn.min = '2';
        strIn.max = '128';
        strIn.step = '2';
        strIn.title = 'Sculpt strength';
        strIn.value = String(vp.sculptStrength);
        strIn.addEventListener('change', () => (vp.sculptStrength = Math.max(2, Number(strIn.value) || 16)));
        brRow.append(h('label', '', 'Rad / Amp'), radIn, strIn);
        box.appendChild(brRow);
      }
    }

    if (brs.some((b) => b.shape === 'box' && !b.ent)) {
      const hr = h('div', 'row1');
      hr.appendChild(h('label', '', tr('in.hollow')));
      const t = h('input');
      t.type = 'number';
      t.min = '1';
      t.style.maxWidth = '46px';
      t.value = String(ui.hollow);
      t.addEventListener('change', () => (ui.hollow = Math.max(1, Number(t.value) || 16)));
      const hMode = h('select');
      hMode.add(new Option('Closed (6)', 'closed'));
      hMode.add(new Option('Open top (5)', 'open_top'));
      hMode.add(new Option('Tube X (4)', 'corridor_x'));
      hMode.add(new Option('Tube Y (4)', 'corridor_z'));
      hMode.value = ui.hollowMode;
      hMode.addEventListener('change', () => (ui.hollowMode = hMode.value as HollowMode));
      const hb = h('button', 'small', 'Apply');
      hb.addEventListener('click', () => {
        ui.hollow = Math.max(1, Number(t.value) || 16);
        if (!vp.hollowSelected(ui.hollow, ui.hollowMode)) void uiAlert('Brush is smaller than 2x wall thickness.');
      });
      hr.append(t, hMode, hb);
      box.appendChild(hr);

      const sr = h('div', 'row1');
      sr.appendChild(h('label', '', tr('in.stairs')));
      const step = h('input');
      step.type = 'number';
      step.min = '1';
      step.style.maxWidth = '42px';
      step.value = String(ui.stepH);
      step.title = 'Step height';
      step.addEventListener('change', () => (ui.stepH = Math.max(1, Number(step.value) || 8)));
      const dir = h('select');
      ['+X', '+Y', '-X', '-Y'].forEach((d, i) => dir.add(new Option(d, String(i))));
      dir.value = String(ui.stairDir);
      dir.style.maxWidth = '50px';
      dir.addEventListener('change', () => (ui.stairDir = Number(dir.value)));
      const clipLab = h('label', 'chk');
      clipLab.style.width = 'auto';
      const clipCb = h('input');
      clipCb.type = 'checkbox';
      clipCb.checked = ui.stairClip;
      clipCb.addEventListener('change', () => (ui.stairClip = clipCb.checked));
      clipLab.append(clipCb, document.createTextNode(' clip'));
      const sb = h('button', 'small', 'Apply');
      sb.addEventListener('click', () => {
        ui.stepH = Math.max(1, Number(step.value) || 8);
        vp.stairsSelected(ui.stairDir, ui.stepH, ui.stairClip);
      });
      sr.append(step, dir, clipLab, sb);
      box.appendChild(sr);

      const ar = h('div', 'row1');
      ar.appendChild(h('label', '', tr('in.arch_btn')));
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
      bvIn.title = 'Bevel size';
      bvIn.addEventListener('change', () => (ui.archBevel = Math.max(8, Number(bvIn.value) || 32)));
      const ab = h('button', 'small', 'Apply');
      ab.addEventListener('click', () => {
        if (!vp.archSelected(ui.archPillar, ui.archBevel)) void uiAlert('Brush is too narrow/short for an arch.');
      });
      ar.append(pwIn, bvIn, ab);
      box.appendChild(ar);
    }
  }

  const arrRow = h('div', 'row3');
  arrRow.appendChild(h('label', '', tr('in.array')));
  const cntIn = h('input');
  cntIn.type = 'number';
  cntIn.min = '1';
  cntIn.max = '32';
  cntIn.title = 'Copies';
  cntIn.value = String(ui.arrCount);
  cntIn.addEventListener('change', () => (ui.arrCount = Math.max(1, Math.min(32, Number(cntIn.value) || 3))));
  const offIn = h('input');
  offIn.type = 'text';
  offIn.value = ui.arrOffset.join(' ');
  offIn.title = 'Offset X Y Z';
  offIn.style.flex = '2';
  offIn.addEventListener('change', () => {
    const p = offIn.value.trim().split(/[\s,]+/).map(Number);
    if (p.length === 3 && p.every(Number.isFinite)) ui.arrOffset = p as V3;
  });
  const arrBtn = h('button', 'small', 'Apply');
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
  on('tool-clip', vp.tool === 'clip');
  on('tool-face', vp.tool === 'face');
  on('tool-sculpt', vp.tool === 'sculpt');
  on('tool-vertex', vp.tool === 'vertex');
  on('tool-measure', vp.tool === 'measure');
  on('translate', vp.tool === 'select' && vp.mode === 'translate');
  on('rotate', vp.tool === 'select' && vp.mode === 'rotate');
  on('scale', vp.tool === 'select' && vp.mode === 'scale');
  on('wire', vp.wire);
  on('realtex', vp.useRealTextures);
  on('lit', vp.litPreview);
  on('links', vp.showLinks);
  on('player', vp.showPlayer);
  on('roofs', vp.hideRoofs);
  on('cordon', !!vp.cordon?.active);
  const clipBtnEl = document.getElementById('btn-clip');
  if (clipBtnEl) {
    const base = tr('tb.clip');
    clipBtnEl.textContent =
      vp.tool === 'clip'
        ? `${base}:${vp.clipMode === 'both' ? 'AB' : vp.clipMode === 'back' ? 'A' : 'B'}`
        : base;
  }
  $<HTMLSelectElement>('view-sel').value = vp.view;
  $<HTMLSelectElement>('snap').value = String(vp.snap);
  renderOutliner();

  const key =
    [...vp.selected].sort().join(',') +
    '|' +
    vp.tool +
    '|' +
    (vp.lastEditedFace ? `${vp.lastEditedFace.brushId}:${vp.lastEditedFace.faceIdx}` : '') +
    '|' +
    (vp.cordon?.active ? '1' : '0') +
    '|' +
    (vp.selected.size ? '' : String(issues.length) + vp.hasLeak);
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
  const toolLabel =
    vp.tool === 'draw'
      ? 'block'
      : vp.tool === 'clip'
        ? `clip:${vp.clipMode}`
        : vp.tool === 'face'
          ? 'face-paint'
          : vp.tool === 'sculpt'
            ? 'terrain'
            : vp.tool === 'measure'
              ? 'measure'
              : vp.mode === 'scale'
                ? 'resize'
                : vp.mode === 'rotate'
                  ? 'rotate3d'
                  : 'move';
  const bits = [
    `grid:${vp.snap}`,
    toolLabel,
    `view:${vp.view === 'persp' ? '3d' : vp.view}`,
    vp.view === 'persp' || vp.view === 'quad' ? `spd:${Math.round(vp.speed)}` : '',
    vp.ignoreGroups ? 'ungrouped-pick' : '',
    `solids:${vp.brushes.size} ents:${vp.entities.size}`,
    vp.selected.size ? `sel:${vp.selected.size}` : '',
    `net:${netStatus}`
  ].filter(Boolean);
  const st = $('status');
  st.textContent = bits.join('   ');
  if (vp.cordon?.active) {
    st.appendChild(h('span', 'good', '   [CORDON]'));
  }
  if (vp.hasLeak) {
    st.appendChild(h('span', 'bad', '   [LEAK]'));
  } else if (bad) {
    st.appendChild(h('span', 'bad', `   [${bad} ERR]`));
  }
}

// ---------- startup ----------

async function init(): Promise<void> {
  loadStoredSnapshots();
  applyI18n();
  setTitle();
  renderPeers();
  let restored = false;
  if (api) {
    const s = await api.getSettings();
    gameReady = !!(s.binDir && s.gameDir);
    $<HTMLSelectElement>('preset').value = s.preset;
    await syncProjectMaterials();
    await autoLoadGameFgds();
    const saved = await api.autosaveRead();
    if (saved) {
      try {
        const sc = normalizeScene(JSON.parse(saved));
        if (sc.brushes.length + sc.entities.length > 0) {
          // Put starter room in background while asking via non-blocking DOM dialog (never native confirm()!)
          vp.sealedRoom();
          window.clearTimeout(autosaveTimer);
          vp.undoManager.clear();
          dirty = false;
          const yes = await uiConfirm(
            getLang() === 'ru' ? 'Восстановить несохранённую карту из прошлой сессии?' : 'Restore unsaved map from previous session?',
            'Autosave'
          );
          if (yes) {
            replaceLocalOrSharedScene(sc);
            dirty = true;
            restored = true;
            setTitle();
          } else {
            void api.autosaveClear();
          }
        }
      } catch {
        void api.autosaveClear();
      }
    }
  }
  if (!restored && vp.brushes.size + vp.entities.size === 0) {
    vp.sealedRoom();
    window.clearTimeout(autosaveTimer);
    vp.undoManager.clear();
    dirty = false;
    setTitle();
  }
  refresh(true);
}
window.addEventListener('beforeunload', (e) => {
  if (!dirty) return;
  e.preventDefault();
  e.returnValue = '';
});
void init();
