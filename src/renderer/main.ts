import * as Y from 'yjs';
import { checkScene, Issue } from '../shared/check';
import { normalizeScene } from '../shared/scene';
import { exportVmf } from '../shared/vmfExporter';
import {
  BRUSH_CLASSES, Brush, CompilerSettings, DEFAULT_SKY, defOf, ENTITY_DEFS, Entity, fromSource, GRID_SIZES, MATERIALS,
  POINT_CLASSES, Preset, SHAPE_LABEL, SHAPES, Shape, swapYZ, V3
} from '../shared/types';
import { Collab } from './collab';
import { Viewport, ViewKind } from './viewport';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
const api = window.api;
const doc = new Y.Doc();
const vp = new Viewport({ canvas: $('viewport'), hud: $('hud'), marquee: $('marquee') }, doc);
const collab = new Collab(doc, () => ({ ...vp.getView(), sel: vp.selectedId }));

const SCENE_FILTER = [{ name: 'SrcCoop map', extensions: ['json'] }];
const VMF_FILTER = [{ name: 'Valve Map', extensions: ['vmf'] }];

let filePath: string | null = null;
let dirty = false;
let compiling = false;
let netStatus = 'offline';
let hosting = false;
let issues: Issue[] = [];
let forceInspector = false;
let inspKey = '';
let filter = '';
const ui = { hollow: 16, stepH: 8, stairDir: 0 };

// ---------- small helpers ----------

const srcPos = (p: V3): V3 => [p[0], 0 - p[2], p[1]];
const fromSrcPos = (p: V3): V3 => [p[0], p[2], 0 - p[1]];
const mapName = (): string => (filePath ? (filePath.split(/[\\/]/).pop() ?? '').replace(/\.srcoop\.json$|\.json$/i, '') : '') || 'srcoop_map';

function log(text: string): void {
  const box = $('log');
  for (const part of text.split(/(?<=\n)/)) {
    if (!part) continue;
    const s = h('span');
    s.textContent = part;
    if (/^=== Done|^Wrote/.test(part)) s.className = 'done';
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

// ---------- files ----------

async function saveScene(saveAs: boolean): Promise<void> {
  const content = JSON.stringify(vp.getScene());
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

function loadText(text: string, path: string | null): void {
  try {
    vp.loadScene(normalizeScene(JSON.parse(text)));
    filePath = path;
    dirty = false;
    issues = [];
    vp.setLeak(null);
    vp.resetCamera();
    setTitle();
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
    if (f) loadText(await f.text(), null);
  };
  inp.click();
}

async function exportFile(): Promise<void> {
  const vmf = exportVmf(vp.getScene(), { grid: vp.snap });
  if (api) await api.saveFile({ defaultName: `${mapName()}.vmf`, filters: VMF_FILTER, content: vmf });
  else download(`${mapName()}.vmf`, vmf);
}

let autosaveTimer = 0;
function scheduleAutosave(): void {
  if (!api) return;
  window.clearTimeout(autosaveTimer);
  autosaveTimer = window.setTimeout(() => void api.autosaveWrite(JSON.stringify(vp.getScene())), 4000);
}

doc.on('update', () => {
  if (!dirty) {
    dirty = true;
    setTitle();
  }
  scheduleAutosave();
});

// ---------- compile ----------

async function compile(runOnly = false): Promise<void> {
  if (!api) return alert('Compiling only works in the desktop app.');
  if (compiling) return;
  compiling = true;
  const btn = $<HTMLButtonElement>('btn-compile');
  btn.disabled = true;
  btn.textContent = 'Compiling...';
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
    btn.textContent = 'Compile & Run';
    refresh();
  }
}

// ---------- actions ----------

const actions: Record<string, () => void> = {
  open: () => void openScene(),
  save: () => void saveScene(false),
  saveas: () => void saveScene(true),
  export: () => void exportFile(),
  undo: () => vp.undo(),
  redo: () => vp.redo(),
  'tool-select': () => vp.setTool('select'),
  'tool-draw': () => vp.setTool('draw'),
  brush: () => vp.addBrush(),
  room: () => vp.sealedRoom(),
  dup: () => vp.duplicateSelected(),
  del: () => vp.deleteSelected(),
  rotl: () => vp.rotateSelected(-1),
  rotr: () => vp.rotateSelected(1),
  translate: () => vp.setMode('translate'),
  scale: () => vp.setMode('scale'),
  wire: () => vp.setWire(!vp.wire),
  frame: () => vp.frameSelected(),
  check: () => {
    issues = checkScene(vp.getScene());
    vp.select(null);
    forceInspector = true;
    refresh();
  },
  compile: () => void compile(false),
  runonly: () => void compile(true),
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

for (const g of GRID_SIZES) $<HTMLSelectElement>('snap').add(new Option(String(g), String(g)));
$<HTMLSelectElement>('snap').value = '16';
$('snap').addEventListener('change', (e) => vp.setSnap(Number((e.target as HTMLSelectElement).value)));
$('view-sel').addEventListener('change', (e) => vp.setView((e.target as HTMLSelectElement).value as ViewKind));

const shapeSel = $<HTMLSelectElement>('shape-sel');
for (const s of SHAPES) shapeSel.add(new Option(SHAPE_LABEL[s], s));
shapeSel.addEventListener('change', () => (vp.drawShape = shapeSel.value as Shape));
const matSel = $<HTMLSelectElement>('mat-sel');
for (const m of MATERIALS) matSel.add(new Option(m.replace(/^(DEV|TOOLS)\//, '').toLowerCase(), m));
matSel.addEventListener('change', () => (vp.drawMaterial = matSel.value));

const entAdd = $<HTMLSelectElement>('ent-add');
entAdd.add(new Option('+ Entity...', ''));
for (const c of POINT_CLASSES) entAdd.add(new Option(c, c));
entAdd.addEventListener('change', () => {
  if (entAdd.value) vp.addEntity(entAdd.value);
  entAdd.value = '';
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
  if (ctrl && e.code === 'KeyS') {
    e.preventDefault();
    void saveScene(e.shiftKey);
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

// ---------- settings ----------

async function openSettings(): Promise<void> {
  if (!api) return alert('Settings are only available in the desktop app.');
  const s = await api.getSettings();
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

let detected: { binDir: string; gameDir: string; gameExe: string }[] = [];
$('s-detect-btn').addEventListener('click', async () => {
  if (!api) return;
  const sel = $<HTMLSelectElement>('s-detect');
  const list = await api.detectSteam();
  detected = list;
  sel.length = 0;
  sel.add(new Option(list.length ? 'Choose a game...' : 'Nothing found: set the paths manually', ''));
  list.forEach((g, i) => sel.add(new Option(`${g.label}  (${g.gameDir})`, String(i))));
});
$('s-detect').addEventListener('change', (e) => {
  const g = detected[Number((e.target as HTMLSelectElement).value)];
  if (!g) return;
  $<HTMLInputElement>('s-bin').value = g.binDir;
  $<HTMLInputElement>('s-game').value = g.gameDir;
  $<HTMLInputElement>('s-exe').value = g.gameExe;
});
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
  $('settings-modal').hidden = true;
});

// ---------- co-op ----------

async function openNet(): Promise<void> {
  $('net-modal').hidden = false;
}

function netInfo(t: string): void {
  $('n-info').textContent = t;
}

collab.onStatus = (s) => {
  netStatus = s;
  netInfo(s);
  $('chat').hidden = !collab.connected;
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
collab.onBeforeSync = () => vp.clearScene();
vp.onPing = (pos) => {
  vp.ping(pos, collab.color);
  if (collab.connected) collab.sendPing(pos);
};

$('n-host').addEventListener('click', async () => {
  if (!api) return netInfo('Hosting is only available in the desktop app.');
  const port = Number($<HTMLInputElement>('n-port').value) || 12345;
  const pw = $<HTMLInputElement>('n-pass').value;
  try {
    const info = await api.hostStart(port, pw);
    hosting = true;
    collab.connect(`ws://127.0.0.1:${info.port}`, $<HTMLInputElement>('n-name').value, pw, false);
    netInfo(`Hosting on port ${info.port}. Friends join with: ${info.ips.map((ip) => `${ip}:${info.port}`).join(' or ') || '(no network found)'}${pw ? '  (password required)' : ''}`);
  } catch (e) {
    netInfo(`Cannot host: ${(e as Error).message}`);
  }
});
$('n-join').addEventListener('click', () => {
  let a = $<HTMLInputElement>('n-addr').value.trim();
  if (!a) return netInfo('Enter the host address, e.g. 192.168.0.10:12345');
  if (!/^wss?:\/\//.test(a)) a = `ws://${a}`;
  if (vp.brushes.size + vp.entities.size > 0 && !confirm('Joining replaces your current map with the host\'s. Continue?')) return;
  collab.connect(a, $<HTMLInputElement>('n-name').value, $<HTMLInputElement>('n-pass').value, true);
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
    box.appendChild(h('div', 'hint', 'Not in a co-op session.'));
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

// ---------- outliner ----------

$('filter').addEventListener('input', (e) => {
  filter = (e.target as HTMLInputElement).value.trim().toLowerCase();
  renderOutliner();
});

function itemRow(id: string, cls: string, label: string): HTMLElement {
  const row = h('div', `item ${cls}${vp.selected.has(id) ? ' sel' : ''}${vp.hidden.has(id) ? ' off' : ''}`);
  const eye = h('span', 'eye', vp.hidden.has(id) ? '\u25cb' : '\u25cf');
  eye.title = 'Show / hide (H)';
  eye.addEventListener('click', (e) => {
    e.stopPropagation();
    vp.setHidden([id], !vp.hidden.has(id));
  });
  row.append(eye, h('span', '', label));
  row.addEventListener('click', (e) => vp.select(id, e.ctrlKey || e.shiftKey ? 'toggle' : 'set'));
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
  const add = (id: string, cls: string, label: string): void => {
    if (filter && !label.toLowerCase().includes(filter)) return;
    if (shown++ < LIMIT) box.appendChild(itemRow(id, cls, label));
  };
  vp.brushes.forEach((b) => {
    const dims = swapYZ(b.size).join('x');
    add(b.id, b.ent ? 'bent' : 'brush', `${b.ent ? b.ent.classname : 'brush'}  ${b.shape === 'box' ? '' : b.shape + '  '}${dims}`);
  });
  vp.entities.forEach((e) => add(e.id, 'ent', e.props.targetname ? `${e.classname}  "${e.props.targetname}"` : e.classname));
  if (shown > LIMIT) box.appendChild(h('div', 'hint', `...${shown - LIMIT} more (use the filter)`));
}

// ---------- inspector ----------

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

function selectRow(parent: HTMLElement, label: string, options: [string, string][], value: string, apply: (v: string) => void, mixed = false): void {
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

function textRow(parent: HTMLElement, label: string, value: string, list: string, placeholder: string, apply: (v: string) => void): void {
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
  parent.appendChild(row);
}

function kvEditor(parent: HTMLElement, props: Record<string, string>, apply: (p: Record<string, string>) => void): void {
  parent.appendChild(h('div', 'sub', 'Properties'));
  for (const [k, v] of Object.entries(props)) {
    const row = h('div', 'row1 kv');
    const lab = h('label', '', k);
    lab.title = k;
    lab.style.width = '90px';
    const inp = h('input');
    inp.type = 'text';
    inp.value = v;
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
  }
  const row = h('div', 'row1 kv');
  const k = h('input');
  k.type = 'text';
  k.placeholder = 'key';
  k.style.flex = '0 0 90px';
  const v = h('input');
  v.type = 'text';
  v.placeholder = 'value';
  const add = h('button', 'small', 'Add');
  add.addEventListener('click', () => {
    const key = k.value.trim().replace(/["\s]/g, '');
    if (!key) return;
    forceInspector = true;
    apply({ ...props, [key]: v.value });
  });
  row.append(k, v, add);
  parent.appendChild(row);
}

function outputsEditor(parent: HTMLElement, outputs: string, apply: (s: string) => void): void {
  const row = h('div', 'row1 wide');
  row.appendChild(h('label', '', 'Connections  (Output,target,Input,param,delay,refires)'));
  const ta = h('textarea');
  ta.rows = 3;
  ta.spellcheck = false;
  ta.placeholder = 'OnTrigger,door1,Open,,0,-1';
  ta.value = outputs;
  ta.addEventListener('change', () => apply(ta.value));
  row.appendChild(ta);
  parent.appendChild(row);
}

function renderMapPanel(box: HTMLElement): void {
  box.appendChild(h('div', 'panel-title', 'Map'));
  textRow(box, 'Skybox', vp.skyname, 'dl-sky', DEFAULT_SKY, (v) => vp.setSky(v || DEFAULT_SKY));
  box.appendChild(h('div', 'hint', `${vp.brushes.size} brushes, ${vp.entities.size} entities`));
  const row = h('div', 'row1');
  const b = h('button', 'accent', 'Check map');
  b.addEventListener('click', actions.check);
  row.appendChild(b);
  box.appendChild(row);
  if (issues.length) {
    box.appendChild(h('div', 'sub', 'Problems'));
    for (const i of issues) {
      const d = h('div', `issue ${i.level}`, i.text);
      if (i.ids.length) {
        d.title = 'Click to select';
        d.addEventListener('click', () => vp.select(i.ids));
      }
      box.appendChild(d);
    }
  }
  if (vp.hasLeak) {
    const r = h('div', 'row1');
    const c = h('button', 'small', 'Hide leak line');
    c.addEventListener('click', () => {
      vp.setLeak(null);
      refresh(true);
    });
    r.appendChild(c);
    box.appendChild(r);
  }
  box.appendChild(h('div', 'hint', 'Draw (B) brushes by dragging, or pick the Select tool (V).\nPress ? for all shortcuts.'));
}

function renderInspector(): void {
  const box = $('inspector');
  box.textContent = '';
  const brs = vp.selectedBrushes;
  const ents = vp.selectedEntities;
  if (!brs.length && !ents.length) return renderMapPanel(box);

  const n = brs.length + ents.length;
  const title = n > 1 ? `${n} objects` : brs[0] ? (brs[0].ent?.classname ?? 'Brush') : ents[0].classname;
  box.appendChild(h('div', 'panel-title', title));

  if (brs.length) {
    const one = (f: (b: Brush) => string): string => (brs.every((b) => f(b) === f(brs[0])) ? f(brs[0]) : '');
    const mats = MATERIALS.map((m): [string, string] => [m, m]);
    selectRow(box, 'Material', mats, one((b) => b.material), (v) => vp.updateSelectedBrushes({ material: v }), !one((b) => b.material));
    const shapes = SHAPES.map((s): [string, string] => [s, SHAPE_LABEL[s]]);
    selectRow(box, 'Shape', shapes, one((b) => b.shape), (v) => vp.updateSelectedBrushes({ shape: v as Shape }), !one((b) => b.shape));
    textRow(box, 'Entity', one((b) => b.ent?.classname ?? ''), 'dl-brush', '(world geometry)', (v) => {
      if (v && ENTITY_DEFS[v] && !ENTITY_DEFS[v].brush) {
        alert(`${v} is a point entity; pick a brush entity such as func_detail or trigger_multiple.`);
        return refresh(true);
      }
      vp.setBrushEntity(v || null);
    });
  }

  if (n === 1 && brs[0]) {
    const b = brs[0];
    numRow(box, 'Origin', srcPos(b.pos), (v) => vp.updateBrush(b.id, { pos: fromSrcPos(v) }));
    numRow(box, 'Size', swapYZ(b.size), (v) => vp.updateBrush(b.id, { size: swapYZ(v.map((x) => Math.max(1, x)) as V3) }));
    if (b.ent) {
      const ent = b.ent;
      kvEditor(box, ent.props, (p) => vp.updateBrush(b.id, { ent: { ...ent, props: p } }));
      outputsEditor(box, ent.outputs, (s) => vp.updateBrush(b.id, { ent: { ...ent, outputs: s } }));
    }
  } else if (n === 1 && ents[0]) {
    const e: Entity = ents[0];
    textRow(box, 'Class', e.classname, 'dl-point', '', (v) => {
      if (!v) return refresh(true);
      if (ENTITY_DEFS[v]?.brush) {
        alert(`${v} is a brush entity: select a brush and set its Entity field instead.`);
        return refresh(true);
      }
      vp.updateEntity(e.id, { classname: v, props: { ...defOf(v).props, ...e.props } });
    });
    numRow(box, 'Origin', srcPos(e.pos), (v) => vp.updateEntity(e.id, { pos: fromSrcPos(v) }));
    kvEditor(box, e.props, (p) => vp.updateEntity(e.id, { props: p }));
    outputsEditor(box, e.outputs, (s) => vp.updateEntity(e.id, { outputs: s }));
  }

  if (brs.some((b) => b.shape === 'box' && !b.ent)) {
    box.appendChild(h('div', 'sub', 'Generate'));
    const hr = h('div', 'row1');
    hr.appendChild(h('label', '', 'Hollow'));
    const t = h('input');
    t.type = 'number';
    t.min = '1';
    t.value = String(ui.hollow);
    t.title = 'Wall thickness';
    t.addEventListener('change', () => (ui.hollow = Math.max(1, Number(t.value) || 16)));
    const hb = h('button', '', 'Hollow (Ctrl+H)');
    hb.addEventListener('click', () => {
      ui.hollow = Math.max(1, Number(t.value) || 16);
      if (!vp.hollowSelected(ui.hollow)) alert('The box is too thin for that wall thickness.');
    });
    hr.append(t, hb);
    box.appendChild(hr);

    const sr = h('div', 'row1');
    sr.appendChild(h('label', '', 'Stairs'));
    const step = h('input');
    step.type = 'number';
    step.min = '1';
    step.value = String(ui.stepH);
    step.title = 'Step height';
    step.addEventListener('change', () => (ui.stepH = Math.max(1, Number(step.value) || 8)));
    const dir = h('select');
    ['+X', '+Y', '-X', '-Y'].forEach((d, i) => dir.add(new Option(`rise ${d}`, String(i))));
    dir.value = String(ui.stairDir);
    dir.addEventListener('change', () => (ui.stairDir = Number(dir.value)));
    const sb = h('button', '', 'Make');
    sb.addEventListener('click', () => {
      ui.stepH = Math.max(1, Number(step.value) || 8);
      vp.stairsSelected(ui.stairDir, ui.stepH);
    });
    sr.append(step, dir, sb);
    box.appendChild(sr);
  }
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
  on('translate', vp.mode === 'translate');
  on('scale', vp.mode === 'scale');
  on('wire', vp.wire);
  $<HTMLSelectElement>('view-sel').value = vp.view;
  $<HTMLSelectElement>('snap').value = String(vp.snap);
  renderOutliner();

  const key = [...vp.selected].sort().join(',') + '|' + (vp.selected.size ? '' : String(issues.length) + vp.hasLeak);
  const inInspector = document.activeElement instanceof HTMLElement && $('inspector').contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
  if (forceInspector || key !== inspKey || !inInspector) {
    renderInspector();
    inspKey = key;
    forceInspector = false;
  }

  const bad = issues.filter((i) => i.level === 'error').length;
  const bits = [
    `Grid ${vp.snap}`,
    `${vp.tool === 'draw' ? 'Draw' : 'Select'} tool`,
    `View: ${vp.view === 'persp' ? '3D' : vp.view}`,
    vp.view === 'persp' ? `Fly speed ${Math.round(vp.speed)}` : '',
    `${vp.brushes.size} brushes, ${vp.entities.size} entities`,
    vp.selected.size ? `${vp.selected.size} selected` : '',
    vp.hidden.size ? `${vp.hidden.size} hidden` : '',
    `Co-op: ${netStatus}`
  ].filter(Boolean);
  const st = $('status');
  st.textContent = bits.join('  |  ');
  if (vp.hasLeak) {
    const s = h('span', 'bad', '  |  LEAK shown (red line)');
    st.appendChild(s);
  } else if (bad) st.appendChild(h('span', 'bad', `  |  ${bad} error(s): press Check`));
}

// ---------- startup ----------

async function init(): Promise<void> {
  setTitle();
  renderPeers();
  if (api) {
    const s = await api.getSettings();
    $<HTMLSelectElement>('preset').value = s.preset;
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
    // the starter room is not "unsaved work": no autosave prompt for it next time
    window.clearTimeout(autosaveTimer);
    vp.undoManager.clear();
    dirty = false;
    setTitle();
  }
  refresh();
}
void init();
