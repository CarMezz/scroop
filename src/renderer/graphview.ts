import type { ConnectionRow } from '../shared/check';
import {
  appendRow,
  Box,
  buildGraph,
  editRow,
  GEdge,
  GNode,
  HEAD_H,
  layoutGraph,
  LogicGraph,
  NODE_W,
  nodeHeight,
  renameTargetInText,
  ROW_H,
  traceCascade,
  uniqueName
} from '../shared/logicgraph';
import { closeBtn, h, makeModal, t } from './ui';
import type { Viewport } from './viewport';

const NS = 'http://www.w3.org/2000/svg';

function sv<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, parent?: Element, text?: string): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  parent?.appendChild(el);
  return el;
}

const hex = (n: number): string => `#${n.toString(16).padStart(6, '0')}`;
const LEVEL_COLOR: Record<string, string> = { ok: '#7d8aa3', hint: '#a58cff', warn: '#e0a45a', error: '#e05a5a' };
const SEL_COLOR = '#ffd166';
const POS_KEY = 'srcoop.graphpos';

/** Short names offered in the "+ Add" menu (class, base targetname). */
const ADDABLE: [string, string][] = [
  ['logic_relay', 'relay'],
  ['logic_timer', 'timer'],
  ['math_counter', 'counter'],
  ['logic_branch', 'branch'],
  ['logic_case', 'case'],
  ['logic_auto', ''],
  ['env_fade', 'fade'],
  ['game_text', 'text'],
  ['env_hudhint', 'hint'],
  ['ambient_generic', 'sound'],
  ['trigger_autosave', '']
];

function ellipsize(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s;
}

interface EdgeKey {
  from: string;
  rowIdx: number;
}

export function initGraphView(
  vp: Viewport,
  openModal: (id: string, focusId?: string) => void,
  onChanged: () => void
): { open: () => void; isOpen: () => boolean } {
  const m = makeModal('graph-modal', 'huge');
  m.btns.classList.add('gv-btns');
  closeBtn(m);

  // ---------------------------------------------------------------- layout of the window
  const root = h('div', 'gv');
  const top = h('div', 'gv-top');
  const search = h('input');
  search.type = 'text';
  search.placeholder = t('Filter by name or class…', 'Фильтр по имени или классу…');
  const allLbl = h('label', 'chk');
  const allChk = h('input');
  allChk.type = 'checkbox';
  allLbl.append(allChk, h('span', '', ' ' + t('all named entities', 'все именованные')));
  const addSel = h('select');
  addSel.title = t('Create a logic entity', 'Создать логическую энтити');
  addSel.add(new Option(t('+ Add logic…', '+ Логика…'), ''));
  for (const [c] of ADDABLE) addSel.add(new Option(c, c));
  const btnLayout = h('button', '', t('Auto layout', 'Раскладка'));
  const btnFit = h('button', '', t('Fit', 'Вписать'));
  const stats = h('span', 'gv-stats');
  top.append(search, allLbl, addSel, btnLayout, btnFit, stats);

  const main = h('div', 'gv-main');
  const svg = sv('svg', { class: 'gv-svg', tabindex: 0 });
  const side = h('div', 'gv-side');
  main.append(svg as unknown as HTMLElement, side);
  const help = h(
    'div',
    'hint tight',
    t(
      'Drag a node by its header · drag the ● handle onto another node to link · click a link to edit · Del removes it · double-click a node to look at it in 3D · wheel zooms, drag the background to pan',
      'Тяните узел за заголовок · тяните ● на другой узел, чтобы связать · клик по связи — правка · Del удаляет · двойной клик по узлу — показать в 3D · колесо — масштаб, фон — перемещение'
    )
  );
  root.append(top, main, help);
  m.body.append(root);

  // ---------------------------------------------------------------- svg scaffolding
  const defs = sv('defs', {}, svg);
  for (const [name, color] of [...Object.entries(LEVEL_COLOR), ['sel', SEL_COLOR], ['trace', '#6fcf97']]) {
    const mk = sv('marker', { id: `gv-ar-${name}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
    sv('path', { d: 'M0,0 L10,5 L0,10 z', fill: color }, mk);
  }
  const world = sv('g', { class: 'gv-world' }, svg);
  const gEdges = sv('g', {}, world);
  const gNodes = sv('g', {}, world);
  const gTemp = sv('g', {}, world);

  // ---------------------------------------------------------------- state
  let g: LogicGraph = { nodes: new Map(), edges: [], issues: [] };
  const pos = new Map<string, { x: number; y: number }>();
  const nodeEls = new Map<string, SVGGElement>();
  const edgeEls = new Map<string, { path: SVGPathElement; hit: SVGPathElement; label: SVGTextElement | null }>();
  const edgesOf = new Map<string, GEdge[]>();
  let view = { x: 40, y: 40, k: 1 };
  let selNode: string | null = null;
  let selEdge: EdgeKey | null = null;
  let traceEdges = new Set<string>();
  let dirty = false;
  let fitted = false;
  let lastSelSig = '';
  let timer: number | undefined;
  let newConn: { from: string; to: string } | null = null;

  try {
    const saved = JSON.parse(localStorage.getItem(POS_KEY) ?? '{}') as Record<string, [number, number]>;
    for (const [id, p] of Object.entries(saved)) if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) pos.set(id, { x: p[0], y: p[1] });
  } catch {
    /* no saved layout */
  }
  const savePos = (): void => {
    try {
      const out: Record<string, [number, number]> = {};
      let n = 0;
      for (const [id, p] of pos) {
        if (n++ > 3000) break;
        out[id] = [Math.round(p.x), Math.round(p.y)];
      }
      localStorage.setItem(POS_KEY, JSON.stringify(out));
    } catch {
      /* storage full or unavailable */
    }
  };

  // keep the viewport's own doc-change hook and add ours
  const prevDocChange = vp.onDocChange;
  vp.onDocChange = () => {
    prevDocChange();
    dirty = true;
  };

  // ---------------------------------------------------------------- helpers over the scene
  const realNode = (id: string): GNode | undefined => {
    const n = g.nodes.get(id);
    return n && (n.kind === 'entity' || n.kind === 'brush') ? n : undefined;
  };

  function setOutputs(node: GNode, text: string): void {
    vp.doc.transact(() => {
      for (const mid of node.members) {
        const e = vp.entities.get(mid);
        if (e) vp.updateEntity(mid, { outputs: text });
        else {
          const b = vp.brushes.get(mid);
          if (b?.ent) vp.updateBrush(mid, { ent: { ...b.ent, outputs: text } });
        }
      }
    });
    onChanged();
  }

  function setTargetname(node: GNode, name: string): void {
    vp.doc.transact(() => {
      for (const mid of node.members) {
        const e = vp.entities.get(mid);
        if (e) vp.updateEntity(mid, { props: { ...e.props, targetname: name } });
        else {
          const b = vp.brushes.get(mid);
          if (b?.ent) vp.updateBrush(mid, { ent: { ...b.ent, props: { ...b.ent.props, targetname: name } } });
        }
      }
    });
  }

  const boxOf = (id: string): Box => {
    const n = g.nodes.get(id)!;
    const p = pos.get(id) ?? { x: 0, y: 0 };
    return { x: p.x, y: p.y, w: NODE_W, h: nodeHeight(n) };
  };

  // ---------------------------------------------------------------- build & render
  function rebuild(): void {
    const scene = vp.getScene();
    g = buildGraph(scene, { includeIsolated: allChk.checked, alwaysIds: vp.selected });
    const lay = layoutGraph(g);
    for (const [id, b] of lay) if (!pos.has(id)) pos.set(id, { x: b.x, y: b.y });
    // after a rebuild an edge of the same source row keeps its selection even if the target changed
    if (selEdge && !g.edges.some((e) => e.from === selEdge!.from && e.rowIdx === selEdge!.rowIdx)) selEdge = null;
    if (selNode && !g.nodes.has(selNode)) selNode = null;
    render();
  }

  function visibleSet(): Set<string> {
    const q = search.value.trim().toLowerCase();
    const all = new Set(g.nodes.keys());
    if (!q) return all;
    const hit = new Set<string>();
    for (const [id, n] of g.nodes) if (n.label.toLowerCase().includes(q) || n.classname.toLowerCase().includes(q) || n.name.toLowerCase().includes(q)) hit.add(id);
    const out = new Set(hit);
    for (const e of g.edges) {
      if (hit.has(e.from)) out.add(e.to);
      if (hit.has(e.to)) out.add(e.from);
    }
    return out;
  }

  function edgeGeometry(e: GEdge): { d: string; mx: number; my: number } {
    const a = boxOf(e.from);
    const b = boxOf(e.to);
    const sx = a.x + a.w;
    const sy = a.y + HEAD_H + e.rowIdx * ROW_H + 10;
    const tn = g.nodes.get(e.to);
    const ex = b.x;
    const ey = b.y + (tn && (tn.kind === 'special' || tn.kind === 'missing') ? 17 : HEAD_H / 2);
    if (e.from === e.to) {
      const top2 = a.y - 34 - (e.rowIdx % 3) * 8;
      return { d: `M${sx},${sy} C${sx + 70},${sy} ${sx + 70},${top2} ${a.x + a.w / 2},${top2} S${a.x - 50},${ey} ${ex},${ey}`, mx: a.x + a.w / 2, my: top2 };
    }
    if (ex < sx + 30) {
      // back / same-column link: swing below both nodes so it does not cut through them
      const low = Math.max(a.y + a.h, b.y + b.h) + 44;
      const mid = (sy + ey) / 2;
      const ctrl = mid + ((low - mid) * 4) / 3;
      return { d: `M${sx},${sy} C${sx + 70},${ctrl} ${ex - 70},${ctrl} ${ex},${ey}`, mx: (sx + ex) / 2, my: mid * 0.25 + ctrl * 0.75 };
    }
    const dx = Math.max(50, Math.abs(ex - sx) / 2);
    const c1x = sx + dx;
    const c2x = ex - dx;
    const mx = (sx + 3 * c1x + 3 * c2x + ex) / 8;
    const my = (sy * 4 + ey * 4) / 8;
    return { d: `M${sx},${sy} C${c1x},${sy} ${c2x},${ey} ${ex},${ey}`, mx, my };
  }

  const edgeLabel = (e: GEdge): string => {
    const bits: string[] = [];
    if (e.delay > 0) bits.push(`${e.delay}s`);
    if (e.once) bits.push('1×');
    return bits.join(' · ');
  };

  const isSelEdge = (e: GEdge): boolean => !!selEdge && selEdge.from === e.from && selEdge.rowIdx === e.rowIdx;

  function styleEdge(e: GEdge): void {
    const els = edgeEls.get(e.id);
    if (!els) return;
    const sel = isSelEdge(e);
    const tr = traceEdges.has(e.id);
    const color = sel ? SEL_COLOR : tr ? '#6fcf97' : LEVEL_COLOR[e.level];
    const mk = sel ? 'sel' : tr ? 'trace' : e.level;
    els.path.setAttribute('stroke', color);
    els.path.setAttribute('stroke-width', sel || tr ? '2.6' : '1.6');
    els.path.setAttribute('marker-end', `url(#gv-ar-${mk})`);
    els.path.setAttribute('stroke-dasharray', e.wildcard ? '6 4' : e.level === 'hint' ? '2 4' : '');
    els.path.style.opacity = !selNode && !selEdge ? '0.9' : sel || tr || (selNode && (e.from === selNode || e.to === selNode)) ? '1' : '0.28';
    if (els.label) els.label.setAttribute('fill', sel ? SEL_COLOR : '#b9c2d6');
  }

  function drawEdges(): void {
    gEdges.textContent = '';
    edgeEls.clear();
    const vis = visibleSet();
    for (const e of g.edges) {
      if (!vis.has(e.from) || !vis.has(e.to)) continue;
      const geo = edgeGeometry(e);
      const path = sv('path', { d: geo.d, fill: 'none', class: 'gv-edge' }, gEdges);
      const hit = sv('path', { d: geo.d, fill: 'none', stroke: 'transparent', 'stroke-width': 12, class: 'gv-hit' }, gEdges);
      hit.dataset.edge = e.id;
      const lbl = edgeLabel(e);
      const label = lbl ? sv('text', { x: geo.mx, y: geo.my - 4, class: 'gv-elabel', 'text-anchor': 'middle' }, gEdges, lbl) : null;
      edgeEls.set(e.id, { path, hit, label });
      styleEdge(e);
    }
  }

  function redrawEdgesOf(id: string): void {
    for (const e of edgesOf.get(id) ?? []) {
      const els = edgeEls.get(e.id);
      if (!els) continue;
      const geo = edgeGeometry(e);
      els.path.setAttribute('d', geo.d);
      els.hit.setAttribute('d', geo.d);
      if (els.label) {
        els.label.setAttribute('x', String(geo.mx));
        els.label.setAttribute('y', String(geo.my - 4));
      }
    }
  }

  function drawNode(n: GNode): void {
    const b = boxOf(n.id);
    const sel = selNode === n.id || (vp.selected.size > 0 && n.members.some((mm) => vp.selected.has(mm)));
    const col = hex(n.color);
    const grp = sv('g', { class: 'gv-node', transform: `translate(${b.x},${b.y})` }, gNodes);
    grp.dataset.node = n.id;
    const inCycle = g.edges.some((e) => e.inCycle && (e.from === n.id || e.to === n.id));
    sv('rect', { class: 'gn-bg', width: b.w, height: b.h, rx: 6, stroke: sel ? SEL_COLOR : n.kind === 'missing' ? '#e05a5a' : col, 'stroke-width': sel ? 2.4 : 1.4 }, grp);
    if (n.kind === 'special' || n.kind === 'missing') {
      sv('text', { x: 12, y: 21, class: n.kind === 'missing' ? 'gn-miss' : 'gn-title' }, grp, n.kind === 'missing' ? `⚠ ${ellipsize(n.label, 26)}` : ellipsize(n.label, 28));
      sv('circle', { cx: 0, cy: 17, r: 5, class: 'gn-in' }, grp);
      return;
    }
    sv('rect', { class: 'gn-head', width: b.w, height: HEAD_H - 4, rx: 6, fill: col, 'fill-opacity': 0.22 }, grp);
    sv('text', { x: 10, y: 17, class: 'gn-title' }, grp, ellipsize(n.label, 28));
    const sub = `${n.classname}${n.kind === 'brush' ? ' [brush]' : ''}${n.members.length > 1 ? ` ×${n.members.length}` : ''}${inCycle ? ' ⟲' : ''}`;
    sv('text', { x: 10, y: 31, class: 'gn-sub' }, grp, ellipsize(sub, 36));
    sv('circle', { cx: 0, cy: HEAD_H / 2, r: 5, class: 'gn-in' }, grp);
    const add = sv('circle', { cx: b.w, cy: 14, r: 7, class: 'gn-add' }, grp);
    add.dataset.add = n.id;
    sv('text', { x: b.w, y: 18, class: 'gn-plus', 'text-anchor': 'middle', 'pointer-events': 'none' }, grp, '+');
    n.rows.forEach((r, i) => {
      const y = HEAD_H + i * ROW_H;
      const txt = `${r.output} → ${r.input}${r.param ? `(${r.param})` : ''}`;
      sv('text', { x: 10, y: y + 14, class: 'gn-row' }, grp, ellipsize(txt, 34));
      const edge = g.edges.find((e) => e.from === n.id && e.rowIdx === i);
      sv('circle', { cx: b.w, cy: y + 10, r: 3.6, class: 'gn-out', fill: edge ? LEVEL_COLOR[edge.level] : '#7d8aa3' }, grp);
    });
    n.badLines.forEach((l, i) => sv('text', { x: 10, y: HEAD_H + (n.rows.length + i) * ROW_H + 14, class: 'gn-miss' }, grp, `✖ ${ellipsize(l, 32)}`));
  }

  function render(): void {
    gNodes.textContent = '';
    nodeEls.clear();
    edgesOf.clear();
    const vis = visibleSet();
    for (const e of g.edges) {
      for (const id of [e.from, e.to]) {
        const l = edgesOf.get(id);
        if (l) l.push(e);
        else edgesOf.set(id, [e]);
      }
    }
    drawEdges();
    for (const [id, n] of g.nodes) {
      if (!vis.has(id)) continue;
      drawNode(n);
    }
    gNodes.querySelectorAll<SVGGElement>('[data-node]').forEach((el) => nodeEls.set(el.dataset.node!, el));
    applyView();
    const errs = g.issues.filter((i) => i.level === 'error').length;
    const warns = g.issues.filter((i) => i.level === 'warn').length;
    stats.textContent = t(`${g.nodes.size} nodes · ${g.edges.length} links · ${errs} errors · ${warns} warnings`, `${g.nodes.size} узлов · ${g.edges.length} связей · ошибок: ${errs} · предупреждений: ${warns}`);
    stats.style.color = errs ? '#e05a5a' : warns ? '#e0a45a' : '#8fd19e';
    if (!side.contains(document.activeElement) || !(document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLSelectElement)) renderSide();
  }

  function applyView(): void {
    world.setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.k})`);
  }

  function fit(): void {
    const vis = visibleSet();
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const id of vis) {
      if (!g.nodes.has(id)) continue;
      const b = boxOf(id);
      x0 = Math.min(x0, b.x);
      y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.w);
      y1 = Math.max(y1, b.y + b.h);
    }
    const r = svg.getBoundingClientRect();
    if (!Number.isFinite(x0) || r.width < 10) {
      view = { x: 40, y: 40, k: 1 };
    } else {
      const k = Math.max(0.15, Math.min(1.2, Math.min((r.width - 80) / (x1 - x0), (r.height - 80) / (y1 - y0))));
      view = { k, x: (r.width - (x1 - x0) * k) / 2 - x0 * k, y: (r.height - (y1 - y0) * k) / 2 - y0 * k };
    }
    applyView();
  }

  // ---------------------------------------------------------------- side panel
  const field = (label: string, el: HTMLElement): HTMLElement => {
    const row = h('div', 'gv-field');
    row.append(h('span', '', label), el);
    return row;
  };
  const input = (value: string, list?: string): HTMLInputElement => {
    const i = h('input');
    i.type = 'text';
    i.value = value;
    if (list) i.setAttribute('list', list);
    return i;
  };

  function datalists(from: GNode | undefined, target: GNode | undefined): HTMLElement {
    const box = h('div');
    box.hidden = true;
    const mk = (id: string, items: Iterable<string>): void => {
      const dl = h('datalist');
      dl.id = id;
      for (const it of new Set(items)) dl.appendChild(new Option(it));
      box.appendChild(dl);
    };
    mk('gv-dl-out', from?.declaredOutputs ?? []);
    mk('gv-dl-in', target?.declaredInputs ?? []);
    const names: string[] = [];
    for (const n of g.nodes.values()) if (n.name && (n.kind === 'entity' || n.kind === 'brush')) names.push(n.name);
    mk('gv-dl-tgt', [...names, '!activator', '!self', '!caller', '!player']);
    return box;
  }

  function rowOf(e: GEdge): ConnectionRow {
    return { ...e.conn };
  }

  function nameToNode(name: string): GNode | undefined {
    const low = name.trim().toLowerCase();
    for (const n of g.nodes.values()) if ((n.kind === 'entity' || n.kind === 'brush') && n.name.toLowerCase() === low) return n;
    return undefined;
  }

  function connForm(src: GNode, initial: ConnectionRow, onSave: (r: ConnectionRow) => void, saveLabel: string, onDelete?: () => void): HTMLElement {
    const box = h('div', 'gv-form');
    const out = input(initial.output, 'gv-dl-out');
    const tgt = input(initial.target, 'gv-dl-tgt');
    const inp = input(initial.input, 'gv-dl-in');
    const par = input(initial.param);
    const dly = input(initial.delay);
    dly.type = 'number';
    dly.step = '0.1';
    dly.min = '0';
    const once = h('select');
    once.add(new Option(t('unlimited', 'без ограничений'), '-1'));
    once.add(new Option(t('once', 'один раз'), '1'));
    once.value = initial.refires.trim() === '1' ? '1' : '-1';
    box.append(
      field(t('Output', 'Выход'), out),
      field(t('Target', 'Цель'), tgt),
      field(t('Input', 'Вход'), inp),
      field(t('Parameter', 'Параметр'), par),
      field(t('Delay, s', 'Задержка, с'), dly),
      field(t('Fires', 'Срабатываний'), once)
    );
    const read = (): ConnectionRow => ({ output: out.value.trim(), target: tgt.value.trim(), input: inp.value.trim(), param: par.value.trim(), delay: dly.value.trim() || '0', refires: once.value });
    const valid = (): boolean => !!(out.value.trim() && tgt.value.trim() && inp.value.trim());
    const warn = h('div', 'msg-warn');
    const refreshWarn = (): void => {
      const tn = nameToNode(tgt.value);
      warn.textContent = tgt.value.trim() && !tn && !tgt.value.startsWith('!') && !tgt.value.includes('*') ? `⚠ ${t('no entity is named', 'нет энтити с именем')} "${tgt.value.trim()}"` : '';
      const dl = document.getElementById('gv-dl-in');
      if (dl) {
        dl.textContent = '';
        for (const i of new Set(tn?.declaredInputs ?? [])) dl.appendChild(new Option(i));
      }
    };
    tgt.addEventListener('input', refreshWarn);
    refreshWarn();
    const btns = h('div', 'btns');
    const save = h('button', 'accent', saveLabel);
    save.addEventListener('click', () => {
      if (valid()) onSave(read());
    });
    btns.appendChild(save);
    if (onDelete) {
      const del = h('button', 'danger', t('Delete link', 'Удалить связь'));
      del.addEventListener('click', onDelete);
      btns.appendChild(del);
    }
    box.append(warn, btns);
    void src;
    return box;
  }

  function renderSide(): void {
    side.textContent = '';
    const edge = selEdge ? g.edges.find((e) => e.from === selEdge!.from && e.rowIdx === selEdge!.rowIdx) : undefined;

    if (newConn) {
      const from = realNode(newConn.from);
      const to = g.nodes.get(newConn.to);
      if (from && to) {
        side.append(h('div', 'panel-title', t('New link', 'Новая связь')), h('div', 'hint tight', `${from.label} → ${to.label}`));
        side.appendChild(datalists(from, to));
        const row: ConnectionRow = { output: from.declaredOutputs[0] ?? 'OnTrigger', target: to.name || to.label, input: to.declaredInputs[0] ?? 'Trigger', param: '', delay: '0', refires: '-1' };
        if (!to.name && (to.kind === 'entity' || to.kind === 'brush')) {
          // the target has no name yet: give it one so the link can exist
          row.target = uniqueName(to.classname.replace(/^(logic_|func_|trigger_|env_|prop_|npc_)/, ''), vp.allTargetnames);
          side.appendChild(h('div', 'hint tight', t(`"${to.label}" has no targetname: it will be named "${row.target}".`, `У «${to.label}» нет targetname: ему будет присвоено «${row.target}».`)));
        }
        side.appendChild(
          connForm(
            from,
            row,
            (r) => {
              if (!to.name && (to.kind === 'entity' || to.kind === 'brush')) setTargetname(to, r.target);
              setOutputs(from, appendRow(from.outputsText, r));
              selEdge = { from: from.id, rowIdx: from.rows.length };
              newConn = null;
              dirty = true;
            },
            t('Create link', 'Создать связь')
          )
        );
        const cancel = h('button', '', t('Cancel', 'Отмена'));
        cancel.addEventListener('click', () => {
          newConn = null;
          renderSide();
        });
        side.appendChild(cancel);
        return;
      }
      newConn = null;
    }

    if (edge) {
      const src = realNode(edge.from);
      if (src) {
        side.append(h('div', 'panel-title', t('Link', 'Связь')));
        const hdr = h('div', 'hint tight', `${src.label}  →  ${g.nodes.get(edge.to)?.label ?? edge.to}`);
        side.append(hdr, datalists(src, g.nodes.get(edge.to)));
        for (const n of edge.notes) side.appendChild(h('div', edge.level === 'error' ? 'msg-err' : 'msg-warn', (edge.level === 'error' ? '✖ ' : '⚠ ') + n));
        side.appendChild(
          connForm(
            src,
            rowOf(edge),
            (r) => {
              setOutputs(src, editRow(src.outputsText, edge.rowIdx, r));
              dirty = true;
            },
            t('Apply', 'Применить'),
            () => {
              setOutputs(src, editRow(src.outputsText, edge.rowIdx, null));
              selEdge = null;
              dirty = true;
            }
          )
        );
        const go = h('div', 'btns');
        const a = h('button', '', t('Select source', 'Выбрать источник'));
        a.addEventListener('click', () => selectInEditor(src));
        go.appendChild(a);
        const tn = realNode(edge.to);
        if (tn) {
          const b2 = h('button', '', t('Select target', 'Выбрать цель'));
          b2.addEventListener('click', () => selectInEditor(tn));
          go.appendChild(b2);
        }
        side.appendChild(go);
        return;
      }
    }

    const node = selNode ? g.nodes.get(selNode) : undefined;
    if (node && (node.kind === 'entity' || node.kind === 'brush')) {
      side.append(h('div', 'panel-title', node.label), h('div', 'hint tight', `${node.classname}${node.kind === 'brush' ? ' [brush entity]' : ''}${node.members.length > 1 ? `, ${node.members.length} solids` : ''}`));
      const nameIn = input(node.name);
      nameIn.placeholder = 'targetname';
      nameIn.addEventListener('change', () => {
        const nn = nameIn.value.trim().replace(/[^\w.\-*!]/g, '_');
        if (nn === node.name) return;
        vp.doc.transact(() => {
          setTargetname(node, nn);
          if (node.name && nn)
            for (const other of g.nodes.values()) {
              if (other.kind !== 'entity' && other.kind !== 'brush') continue;
              const nt = renameTargetInText(other.outputsText, node.name, nn);
              if (nt !== other.outputsText) setOutputs(other, nt);
            }
        });
        dirty = true;
      });
      side.appendChild(field(t('Name', 'Имя'), nameIn));
      side.appendChild(h('div', 'hint tight', t('Renaming also updates every link that points here.', 'Переименование обновляет и все связи, которые сюда ведут.')));

      const btns = h('div', 'btns');
      const sel = h('button', '', t('Select in editor', 'Выделить в редакторе'));
      sel.addEventListener('click', () => selectInEditor(node));
      const look = h('button', '', t('Look at it (3D)', 'Показать в 3D'));
      look.addEventListener('click', () => lookAt(node));
      btns.append(sel, look);
      side.appendChild(btns);

      const outs = g.edges.filter((e) => e.from === node.id);
      const ins = g.edges.filter((e) => e.to === node.id);
      side.appendChild(h('div', 'sub', `${t('Outgoing', 'Исходящие')} (${outs.length})`));
      for (const e of outs) side.appendChild(edgeButton(e, `${e.conn.output} → ${g.nodes.get(e.to)?.label ?? '?'} . ${e.conn.input}`));
      side.appendChild(h('div', 'sub', `${t('Incoming', 'Входящие')} (${ins.length})`));
      for (const e of ins) side.appendChild(edgeButton(e, `${g.nodes.get(e.from)?.label ?? '?'} : ${e.conn.output} → ${e.conn.input}`));

      // cascade trace
      side.appendChild(h('div', 'sub', t('What happens when it fires?', 'Что произойдёт, когда сработает?')));
      const outSel = h('select');
      outSel.add(new Option(t('any output', 'любой выход'), ''));
      for (const o of new Set(node.rows.map((r) => r.output))) outSel.add(new Option(o, o));
      const run = h('button', 'accent', t('Trace', 'Проследить'));
      const res = h('div', 'gv-trace');
      run.addEventListener('click', () => {
        const steps = traceCascade(g, node.id, outSel.value || undefined);
        traceEdges = new Set(steps.map((s) => s.edgeId));
        res.textContent = '';
        if (!steps.length) res.appendChild(h('div', 'hint tight', t('Nothing is connected to that output.', 'К этому выходу ничего не подключено.')));
        for (const s of steps) {
          const row = h('button', 'gv-step');
          row.textContent = `${s.t.toFixed(2)}s  ${g.nodes.get(s.to)?.label ?? s.to}.${s.input}${s.param ? `(${s.param})` : ''}${s.opaque ? '  …' : ''}`;
          row.style.paddingLeft = `${6 + s.depth * 12}px`;
          row.addEventListener('click', () => {
            const e = g.edges.find((x) => x.id === s.edgeId);
            if (e) selectEdge(e);
          });
          res.appendChild(row);
        }
        if (steps.some((s) => s.opaque)) res.appendChild(h('div', 'hint tight', t('… = the target has its own outputs; what they do depends on the entity, so the trace stops there.', '… = у цели есть свои выходы; что они сделают, зависит от энтити, поэтому трассировка здесь останавливается.')));
        for (const e of g.edges) styleEdge(e);
      });
      side.append(h('div', 'path'), outSel, run, res);
      return;
    }

    // nothing selected: issues
    side.appendChild(h('div', 'panel-title', t('Problems', 'Проблемы')));
    if (!g.issues.length) side.appendChild(h('div', 'hint tight', t('No problems found in the logic.', 'В логике проблем не найдено.')));
    for (const i of g.issues) {
      const b = h('button', `gv-issue ${i.level}`);
      b.textContent = `${i.level === 'error' ? '✖' : i.level === 'warn' ? '⚠' : 'ℹ'} ${i.text}`;
      b.addEventListener('click', () => {
        const e = i.edgeIds.length ? g.edges.find((x) => x.id === i.edgeIds[0]) : undefined;
        if (e) selectEdge(e);
        else if (i.nodeIds[0]) selectNode(i.nodeIds[0]);
      });
      side.appendChild(b);
    }
    side.appendChild(h('div', 'hint', t('Click a node or a link to edit it. Drag the ● on a node onto another node to connect them.', 'Выберите узел или связь, чтобы править. Перетащите ● с узла на другой узел, чтобы соединить их.')));
  }

  function edgeButton(e: GEdge, text: string): HTMLButtonElement {
    const b = h('button', `gv-issue ${e.level === 'ok' ? '' : e.level}`);
    b.textContent = text;
    b.addEventListener('click', () => selectEdge(e));
    return b;
  }

  // ---------------------------------------------------------------- selection plumbing
  function selectInEditor(n: GNode): void {
    if (n.members.length) vp.select(n.members, 'set', false);
  }

  function lookAt(n: GNode): void {
    selectInEditor(n);
    m.modal.hidden = true;
    vp.frameSelected();
  }

  function selectNode(id: string, pushToEditor = true): void {
    selNode = id;
    selEdge = null;
    traceEdges = new Set();
    const n = g.nodes.get(id);
    if (pushToEditor && n && n.members.length) {
      lastSelSig = [...n.members].sort().join(',');
      vp.select(n.members, 'set', false);
    }
    refreshStyles();
    renderSide();
  }

  function selectEdge(e: GEdge): void {
    selEdge = { from: e.from, rowIdx: e.rowIdx };
    selNode = null;
    traceEdges = new Set();
    refreshStyles();
    renderSide();
  }

  function refreshStyles(): void {
    for (const e of g.edges) styleEdge(e);
    for (const [id, el] of nodeEls) {
      const n = g.nodes.get(id);
      const rect = el.querySelector('.gn-bg');
      if (!n || !rect) continue;
      const sel = selNode === id || n.members.some((mm) => vp.selected.has(mm));
      rect.setAttribute('stroke', sel ? SEL_COLOR : n.kind === 'missing' ? '#e05a5a' : hex(n.color));
      rect.setAttribute('stroke-width', sel ? '2.4' : '1.4');
    }
  }

  // ---------------------------------------------------------------- pointer interaction
  type Drag =
    | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number; moved: boolean }
    | { kind: 'node'; id: string; ox: number; oy: number; sx: number; sy: number; moved: boolean }
    | { kind: 'link'; from: string; tmp: SVGPathElement; moved: boolean };
  let drag: Drag | null = null;

  const toWorld = (cx: number, cy: number): { x: number; y: number } => {
    const r = svg.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k };
  };

  svg.addEventListener('pointerdown', (ev) => {
    const e = ev as PointerEvent;
    if (e.button !== 0) return;
    const el = e.target as Element;
    const add = el.closest('[data-add]') as SVGElement | null;
    const nodeEl = el.closest('[data-node]') as SVGElement | null;
    const edgeEl = el.closest('[data-edge]') as SVGElement | null;
    svg.setPointerCapture(e.pointerId);
    svg.focus();
    if (add) {
      const from = realNode(add.dataset.add!);
      if (!from) return;
      const tmp = sv('path', { fill: 'none', stroke: SEL_COLOR, 'stroke-width': 2, 'stroke-dasharray': '5 4', 'pointer-events': 'none' }, gTemp);
      drag = { kind: 'link', from: from.id, tmp, moved: false };
    } else if (nodeEl) {
      const id = nodeEl.dataset.node!;
      const p = pos.get(id) ?? { x: 0, y: 0 };
      const w = toWorld(e.clientX, e.clientY);
      drag = { kind: 'node', id, ox: w.x - p.x, oy: w.y - p.y, sx: e.clientX, sy: e.clientY, moved: false };
    } else if (edgeEl) {
      const edge = g.edges.find((x) => x.id === edgeEl.dataset.edge);
      if (edge) selectEdge(edge);
    } else {
      drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
    }
  });

  svg.addEventListener('pointermove', (ev) => {
    const e = ev as PointerEvent;
    if (!drag) return;
    if (drag.kind === 'pan') {
      if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 3) drag.moved = true;
      view.x = drag.vx + (e.clientX - drag.sx);
      view.y = drag.vy + (e.clientY - drag.sy);
      applyView();
    } else if (drag.kind === 'node') {
      if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 3) drag.moved = true;
      if (!drag.moved) return;
      const w = toWorld(e.clientX, e.clientY);
      const p = { x: Math.round((w.x - drag.ox) / 8) * 8, y: Math.round((w.y - drag.oy) / 8) * 8 };
      pos.set(drag.id, p);
      nodeEls.get(drag.id)?.setAttribute('transform', `translate(${p.x},${p.y})`);
      redrawEdgesOf(drag.id);
    } else {
      drag.moved = true;
      const w = toWorld(e.clientX, e.clientY);
      const a = boxOf(drag.from);
      const sx = a.x + a.w;
      const sy = a.y + 14;
      drag.tmp.setAttribute('d', `M${sx},${sy} C${sx + 60},${sy} ${w.x - 60},${w.y} ${w.x},${w.y}`);
    }
  });

  svg.addEventListener('pointerup', (ev) => {
    const e = ev as PointerEvent;
    const d = drag;
    drag = null;
    if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId);
    if (!d) return;
    if (d.kind === 'pan') {
      if (!d.moved) {
        selNode = null;
        selEdge = null;
        traceEdges = new Set();
        refreshStyles();
        renderSide();
      }
    } else if (d.kind === 'node') {
      if (d.moved) savePos();
      else {
        selectNode(d.id);
      }
    } else {
      d.tmp.remove();
      const under = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-node]') as SVGElement | null;
      const to = under?.dataset.node;
      if (to && g.nodes.get(to) && g.nodes.get(to)!.kind !== 'special') {
        selNode = null;
        selEdge = null;
        newConn = { from: d.from, to };
        renderSide();
      }
    }
  });

  svg.addEventListener('dblclick', (ev) => {
    // pointer capture retargets events to the svg itself, so look the node up by position
    const under = document.elementFromPoint(ev.clientX, ev.clientY);
    const nodeEl = under?.closest('[data-node]') as SVGElement | null;
    const n = nodeEl ? realNode(nodeEl.dataset.node!) : undefined;
    if (n) lookAt(n);
  });

  svg.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      const e = ev as WheelEvent;
      const r = svg.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      const k = Math.max(0.12, Math.min(2.6, view.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
      view.x = mx - ((mx - view.x) / view.k) * k;
      view.y = my - ((my - view.y) / view.k) * k;
      view.k = k;
      applyView();
    },
    { passive: false }
  );

  m.modal.addEventListener('keydown', (e) => {
    const typing = e.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
    if (typing) return;
    if ((e.code === 'Delete' || e.code === 'Backspace') && selEdge) {
      const edge = g.edges.find((x) => x.from === selEdge!.from && x.rowIdx === selEdge!.rowIdx);
      const src = edge ? realNode(edge.from) : undefined;
      if (edge && src) {
        e.preventDefault();
        setOutputs(src, editRow(src.outputsText, edge.rowIdx, null));
        selEdge = null;
        dirty = true;
      }
    } else if (e.code === 'KeyF') {
      e.preventDefault();
      fit();
    }
  });

  // ---------------------------------------------------------------- top bar actions
  search.addEventListener('input', () => {
    render();
  });
  allChk.addEventListener('change', rebuild);
  btnFit.addEventListener('click', fit);
  btnLayout.addEventListener('click', () => {
    pos.clear();
    try {
      localStorage.removeItem(POS_KEY);
    } catch {
      /* ignore */
    }
    rebuild();
    fit();
  });
  addSel.addEventListener('change', () => {
    const cls = addSel.value;
    addSel.value = '';
    if (!cls) return;
    const base = ADDABLE.find((a) => a[0] === cls)?.[1] ?? '';
    const extra: Record<string, string> = base ? { targetname: uniqueName(base, vp.allTargetnames) } : {};
    const id = vp.addEntity(cls, extra);
    const r = svg.getBoundingClientRect();
    const w = toWorld(r.left + r.width / 2, r.top + r.height / 2);
    // put it at the centre of the view, nudged down until it overlaps nothing
    let px = Math.round(w.x / 8) * 8 - NODE_W / 2;
    let py = Math.round(w.y / 8) * 8;
    for (let i = 0; i < 60; i++) {
      const clash = [...g.nodes.keys()].some((nid) => {
        const b = boxOf(nid);
        return px < b.x + b.w + 12 && b.x < px + NODE_W + 12 && py < b.y + b.h + 12 && b.y < py + 70 + 12;
      });
      if (!clash) break;
      py += 32;
    }
    pos.set(id, { x: px, y: py });
    onChanged();
    rebuild();
    const node = [...g.nodes.values()].find((n) => n.members.includes(id));
    if (node) selectNode(node.id, false);
  });

  // ---------------------------------------------------------------- live updates while open
  function tick(): void {
    if (m.modal.hidden) {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
      return;
    }
    const sig = [...vp.selected].sort().join(',');
    if (dirty) {
      dirty = false;
      lastSelSig = sig;
      rebuild();
    } else if (sig !== lastSelSig) {
      lastSelSig = sig;
      // an entity selected in the 3D view that is not in the graph yet (no links) gets added
      const missing = [...vp.selected].some((id) => ![...g.nodes.values()].some((n) => n.members.includes(id)));
      if (missing && vp.selected.size < 40) rebuild();
      else {
        const first = [...g.nodes.values()].find((n) => n.members.some((mm) => vp.selected.has(mm)));
        if (first && vp.selected.size === 1) {
          selNode = first.id;
          selEdge = null;
          traceEdges = new Set();
        }
        refreshStyles();
        renderSide();
      }
    }
  }

  return {
    isOpen: () => !m.modal.hidden,
    open() {
      m.title.textContent = t('Logic graph — what triggers what', 'Граф логики — что что запускает');
      openModal('graph-modal');
      lastSelSig = [...vp.selected].sort().join(',');
      dirty = false;
      rebuild();
      const first = [...g.nodes.values()].find((n) => n.members.some((mm) => vp.selected.has(mm)));
      if (first && vp.selected.size === 1) selectNode(first.id, false);
      if (!fitted || !pos.size) {
        fit();
        fitted = true;
      } else if (first) {
        const b = boxOf(first.id);
        const r = svg.getBoundingClientRect();
        view.x = r.width / 2 - (b.x + b.w / 2) * view.k;
        view.y = r.height / 2 - (b.y + b.h / 2) * view.k;
        applyView();
      }
      if (timer === undefined) timer = window.setInterval(tick, 250);
    }
  };
}
