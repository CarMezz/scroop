/**
 * Logic graph: turns the flat `Output,target,Input,param,delay,refires` lines of every entity
 * into a node/edge model, lints it, lays it out and simulates (approximately) what a trigger fires.
 *
 * Pure data in, pure data out: no DOM, no Three. The Graph window (renderer/graphview.ts) draws it,
 * scripts/test-tools.ts tests it.
 */
import { ConnectionRow, parseConnections } from './check';
import { Brush, defOf, ENTITY_DEFS, Entity, SceneData } from './types';

/** Outputs/inputs offered everywhere (kept here so the inspector and the graph agree). */
export const COMMON_OUTPUTS = ['OnTrigger', 'OnStartTouch', 'OnEndTouch', 'OnPressed', 'OnOpen', 'OnClose', 'OnFullyOpen', 'OnBreak', 'OnMapSpawn', 'OnDeath', 'OnHitMax', 'OnTimer'];
export const COMMON_INPUTS = ['Open', 'Close', 'Toggle', 'Lock', 'Unlock', 'Trigger', 'Enable', 'Disable', 'TurnOn', 'TurnOff', 'Display', 'Fade', 'Spawn', 'PlaySound', 'StopSound', 'Break', 'Kill', 'Add', 'Command'];

/** Inputs/outputs every Source entity understands; never reported as "unknown". */
const GENERIC_INPUTS = new Set(
  ['kill', 'killhierarchy', 'addoutput', 'fireuser1', 'fireuser2', 'fireuser3', 'fireuser4', 'setparent', 'clearparent', 'setparentattachment', 'alpha', 'color', 'use', 'ignitelifetime', 'ignite', 'extinguish', 'setdamagefilter', 'setteam', 'setlocalorigin', 'setlocalangles', 'setanimation', 'setspeed']
);
const GENERIC_OUTPUTS = new Set(['onuser1', 'onuser2', 'onuser3', 'onuser4']);

export const SPECIAL_TARGETS = ['!self', '!activator', '!caller', '!player', '!pvsplayer', '!picker'];

export type NodeKind = 'entity' | 'brush' | 'special' | 'missing';

export interface GNode {
  id: string;
  kind: NodeKind;
  classname: string;
  /** targetname, or '' */
  name: string;
  /** Text shown in the node header. */
  label: string;
  color: number;
  /** Entity ids represented by this node (a grouped brush entity covers several brushes). */
  members: string[];
  /** Resolved outgoing rows, in source order (row index = index in `parseConnections().rows`). */
  rows: ConnectionRow[];
  badLines: string[];
  /** Raw output text of the source (kept so the UI can edit it line-safely). */
  outputsText: string;
  /** Output names that exist for this class but have no connection yet (for the "new connection" form). */
  declaredOutputs: string[];
  declaredInputs: string[];
  inCount: number;
}

export type EdgeLevel = 'ok' | 'hint' | 'warn' | 'error';

export interface GEdge {
  id: string;
  from: string;
  to: string;
  /** Index of the row inside the source node's rows. */
  rowIdx: number;
  conn: ConnectionRow;
  wildcard: boolean;
  delay: number;
  once: boolean;
  level: EdgeLevel;
  notes: string[];
  inCycle: boolean;
}

export interface GraphIssue {
  level: 'error' | 'warn' | 'info';
  text: string;
  nodeIds: string[];
  edgeIds: string[];
}

export interface LogicGraph {
  nodes: Map<string, GNode>;
  edges: GEdge[];
  issues: GraphIssue[];
}

const lc = (s: string): string => s.trim().toLowerCase();

function wildcardRe(pattern: string): RegExp {
  return new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
}

interface Source {
  id: string;
  members: string[];
  classname: string;
  props: Record<string, string>;
  outputs: string;
  brush: boolean;
}

/** Collapses grouped brush entities (one VMF entity = several brushes) into a single source. */
function collectSources(scene: Pick<SceneData, 'brushes' | 'entities'>): Source[] {
  const out: Source[] = [];
  for (const e of scene.entities as Entity[]) {
    out.push({ id: e.id, members: [e.id], classname: e.classname, props: e.props, outputs: e.outputs ?? '', brush: false });
  }
  const groups = new Map<string, Source>();
  for (const b of scene.brushes as Brush[]) {
    if (!b.ent) continue;
    if (b.group) {
      const key = `${b.group}|${b.ent.classname}`;
      const g = groups.get(key);
      if (g) {
        g.members.push(b.id);
        if (!g.outputs && b.ent.outputs) g.outputs = b.ent.outputs;
        if (!g.props.targetname && b.ent.props.targetname) g.props = b.ent.props;
        continue;
      }
      const s: Source = { id: b.id, members: [b.id], classname: b.ent.classname, props: b.ent.props, outputs: b.ent.outputs ?? '', brush: true };
      groups.set(key, s);
      out.push(s);
    } else {
      out.push({ id: b.id, members: [b.id], classname: b.ent.classname, props: b.ent.props, outputs: b.ent.outputs ?? '', brush: true });
    }
  }
  return out;
}

export interface BuildOptions {
  /** Keep nodes that have no connections at all (otherwise only connected ones, plus `alwaysIds`). */
  includeIsolated?: boolean;
  /** Only isolated nodes that carry a targetname are kept when includeIsolated is set. */
  alwaysIds?: Iterable<string>;
}

export function buildGraph(scene: Pick<SceneData, 'brushes' | 'entities'>, opts: BuildOptions = {}): LogicGraph {
  const sources = collectSources(scene);
  const all = new Map<string, GNode>();
  const byName = new Map<string, string[]>();

  for (const s of sources) {
    const def = defOf(s.classname, s.brush);
    const name = (s.props.targetname ?? '').trim();
    const parsed = parseConnections(s.outputs);
    const node: GNode = {
      id: s.id,
      kind: s.brush ? 'brush' : 'entity',
      classname: s.classname,
      name,
      label: name || s.classname,
      color: def.color,
      members: s.members,
      rows: parsed.rows,
      badLines: parsed.badLines,
      outputsText: s.outputs,
      declaredOutputs: [...new Set([...(def.outputs ?? []), ...COMMON_OUTPUTS])],
      declaredInputs: [...new Set([...(def.inputs ?? []), ...COMMON_INPUTS])],
      inCount: 0
    };
    all.set(s.id, node);
    if (name) {
      const k = lc(name);
      const list = byName.get(k);
      if (list) list.push(s.id);
      else byName.set(k, [s.id]);
    }
  }

  const edges: GEdge[] = [];
  const issues: GraphIssue[] = [];
  const extra = new Map<string, GNode>();

  const special = (t: string): GNode => {
    const id = `special:${t.toLowerCase()}`;
    let n = extra.get(id);
    if (!n) {
      n = { id, kind: 'special', classname: '', name: t.toLowerCase(), label: t.toLowerCase(), color: 0x8892a6, members: [], rows: [], badLines: [], outputsText: '', declaredOutputs: [], declaredInputs: [], inCount: 0 };
      extra.set(id, n);
    }
    return n;
  };
  const missing = (t: string): GNode => {
    const id = `missing:${t.toLowerCase()}`;
    let n = extra.get(id);
    if (!n) {
      n = { id, kind: 'missing', classname: '', name: t, label: t, color: 0xe05a5a, members: [], rows: [], badLines: [], outputsText: '', declaredOutputs: [], declaredInputs: [], inCount: 0 };
      extra.set(id, n);
    }
    return n;
  };

  for (const src of all.values()) {
    src.rows.forEach((row, rowIdx) => {
      const target = row.target.trim();
      const delay = Number.parseFloat(row.delay);
      const once = row.refires.trim() === '1';
      const targets: GNode[] = [];
      let wildcard = false;
      if (target.startsWith('!')) {
        targets.push(special(target));
      } else if (target.includes('*')) {
        wildcard = true;
        const re = wildcardRe(target);
        for (const [nm, ids] of byName) if (re.test(nm)) for (const id of ids) targets.push(all.get(id)!);
        if (!targets.length) targets.push(missing(target));
      } else {
        const ids = byName.get(lc(target));
        if (ids) for (const id of ids) targets.push(all.get(id)!);
        else targets.push(missing(target));
      }
      for (const t of targets) {
        const notes: string[] = [];
        let level: EdgeLevel = 'ok';
        if (t.kind === 'missing') {
          level = 'error';
          notes.push(`target "${target}" does not exist`);
        } else if (t.kind !== 'special') {
          const sdef = ENTITY_DEFS[src.classname];
          const tdef = ENTITY_DEFS[t.classname];
          const inOk = (tdef?.inputs?.length ?? 0) === 0 || t.declaredInputs.some((i) => lc(i) === lc(row.input)) || GENERIC_INPUTS.has(lc(row.input));
          if (!inOk) {
            level = 'hint';
            notes.push(`"${row.input}" is not in the known inputs of ${t.classname}`);
          }
          const outOk = (sdef?.outputs?.length ?? 0) === 0 || src.declaredOutputs.some((o) => lc(o) === lc(row.output)) || GENERIC_OUTPUTS.has(lc(row.output));
          if (!outOk && level === 'ok') {
            level = 'hint';
            notes.push(`"${row.output}" is not in the known outputs of ${src.classname}`);
          }
        }
        edges.push({
          id: `${src.id}#${rowIdx}>${t.id}`,
          from: src.id,
          to: t.id,
          rowIdx,
          conn: row,
          wildcard,
          delay: Number.isFinite(delay) ? delay : 0,
          once,
          level,
          notes,
          inCycle: false
        });
        t.inCount++;
      }
    });
  }

  // cycles (Tarjan SCC)
  markCycles(all, extra, edges, issues);

  for (const n of all.values()) {
    for (const line of n.badLines) issues.push({ level: 'error', text: `${n.label}: malformed connection "${line}"`, nodeIds: [n.id], edgeIds: [] });
  }
  for (const e of edges) {
    if (e.level === 'error') issues.push({ level: 'error', text: `${all.get(e.from)?.label ?? e.from}: ${e.notes[0]}`, nodeIds: [e.from], edgeIds: [e.id] });
  }

  // choose visible nodes
  const keep = new Map<string, GNode>();
  const always = new Set(opts.alwaysIds ?? []);
  const touched = new Set<string>();
  for (const e of edges) {
    touched.add(e.from);
    touched.add(e.to);
  }
  for (const [id, n] of all) {
    if (touched.has(id) || n.badLines.length || always.has(id) || n.members.some((m) => always.has(m))) keep.set(id, n);
    else if (opts.includeIsolated && n.name) keep.set(id, n);
  }
  for (const [id, n] of extra) if (touched.has(id)) keep.set(id, n);

  return { nodes: keep, edges, issues };
}

function markCycles(all: Map<string, GNode>, extra: Map<string, GNode>, edges: GEdge[], issues: GraphIssue[]): void {
  const adj = new Map<string, GEdge[]>();
  for (const e of edges) {
    const l = adj.get(e.from);
    if (l) l.push(e);
    else adj.set(e.from, [e]);
  }
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const comp = new Map<string, number>();
  let compCount = 0;

  const strong = (v: string): void => {
    // iterative Tarjan to survive deep chains
    const work: { v: string; i: number }[] = [{ v, i: 0 }];
    idx.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    while (work.length) {
      const top = work[work.length - 1];
      const outs = adj.get(top.v) ?? [];
      if (top.i < outs.length) {
        const w = outs[top.i++].to;
        if (!idx.has(w)) {
          idx.set(w, index);
          low.set(w, index);
          index++;
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(top.v, Math.min(low.get(top.v)!, idx.get(w)!));
        }
      } else {
        if (low.get(top.v) === idx.get(top.v)) {
          let w: string;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            comp.set(w, compCount);
          } while (w !== top.v);
          compCount++;
        }
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1];
          low.set(parent.v, Math.min(low.get(parent.v)!, low.get(top.v)!));
        }
      }
    }
  };
  for (const id of [...all.keys(), ...extra.keys()]) if (!idx.has(id)) strong(id);

  const byComp = new Map<number, GEdge[]>();
  for (const e of edges) {
    const cf = comp.get(e.from);
    if (cf === undefined || cf !== comp.get(e.to)) continue;
    e.inCycle = true;
    const l = byComp.get(cf);
    if (l) l.push(e);
    else byComp.set(cf, [e]);
  }
  for (const list of byComp.values()) {
    const instant = list.every((e) => e.delay <= 0 && !e.once);
    const ids = [...new Set(list.flatMap((e) => [e.from, e.to]))];
    const names = ids.map((i) => all.get(i)?.label ?? i).slice(0, 4).join(' → ');
    if (instant) {
      for (const e of list) {
        e.level = e.level === 'error' ? 'error' : 'warn';
        e.notes.push('instant loop: every link has zero delay and fires forever');
      }
      issues.push({ level: 'warn', text: `Instant loop (zero delay, unlimited refires): ${names}${ids.length > 4 ? ' …' : ''}`, nodeIds: ids, edgeIds: list.map((e) => e.id) });
    } else {
      issues.push({ level: 'info', text: `Loop with delay/limit (timer-like): ${names}${ids.length > 4 ? ' …' : ''}`, nodeIds: ids, edgeIds: list.map((e) => e.id) });
    }
  }
}

// ---------------------------------------------------------------- layout

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const NODE_W = 232;
export const HEAD_H = 40;
export const ROW_H = 20;
export const GAP_X = 120;
export const GAP_Y = 28;

export function nodeHeight(n: GNode): number {
  if (n.kind === 'special' || n.kind === 'missing') return 34;
  return HEAD_H + Math.max(1, n.rows.length + n.badLines.length) * ROW_H + 8;
}

/** Layered left→right layout (longest path layering, barycenter ordering, components stacked). */
export function layoutGraph(g: LogicGraph): Map<string, Box> {
  const ids = [...g.nodes.keys()];
  const out = new Map<string, string[]>();
  const inn = new Map<string, string[]>();
  for (const id of ids) {
    out.set(id, []);
    inn.set(id, []);
  }
  const seenPair = new Set<string>();
  for (const e of g.edges) {
    if (!g.nodes.has(e.from) || !g.nodes.has(e.to)) continue;
    const k = `${e.from}>${e.to}`;
    if (seenPair.has(k)) continue;
    seenPair.add(k);
    out.get(e.from)!.push(e.to);
    inn.get(e.to)!.push(e.from);
  }

  // weakly connected components
  const compOf = new Map<string, number>();
  const comps: string[][] = [];
  for (const id of ids) {
    if (compOf.has(id)) continue;
    const c = comps.length;
    const list: string[] = [];
    const st = [id];
    compOf.set(id, c);
    while (st.length) {
      const v = st.pop()!;
      list.push(v);
      for (const w of [...out.get(v)!, ...inn.get(v)!]) if (!compOf.has(w)) (compOf.set(w, c), st.push(w));
    }
    comps.push(list);
  }
  comps.sort((a, b) => b.length - a.length);

  const result = new Map<string, Box>();
  let cursorY = 0;
  const singles: string[] = [];

  for (const comp of comps) {
    if (comp.length === 1 && !out.get(comp[0])!.length && !inn.get(comp[0])!.length) {
      singles.push(comp[0]);
      continue;
    }
    const set = new Set(comp);
    // break cycles with a DFS: back edges are ignored for layering
    const state = new Map<string, 0 | 1 | 2>();
    const back = new Set<string>();
    const roots = comp.filter((v) => !inn.get(v)!.length).concat(comp);
    for (const r of roots) {
      if (state.get(r)) continue;
      const stack: { v: string; i: number }[] = [{ v: r, i: 0 }];
      state.set(r, 1);
      while (stack.length) {
        const t = stack[stack.length - 1];
        const outs = out.get(t.v)!;
        if (t.i < outs.length) {
          const w = outs[t.i++];
          if (!set.has(w)) continue;
          const sw = state.get(w);
          if (sw === 1) back.add(`${t.v}>${w}`);
          else if (!sw) {
            state.set(w, 1);
            stack.push({ v: w, i: 0 });
          }
        } else {
          state.set(t.v, 2);
          stack.pop();
        }
      }
    }
    const layer = new Map<string, number>();
    const indeg = new Map<string, number>();
    for (const v of comp) indeg.set(v, 0);
    for (const v of comp) for (const w of out.get(v)!) if (set.has(w) && !back.has(`${v}>${w}`)) indeg.set(w, indeg.get(w)! + 1);
    const queue = comp.filter((v) => indeg.get(v) === 0);
    for (const v of queue) layer.set(v, 0);
    for (let qi = 0; qi < queue.length; qi++) {
      const v = queue[qi];
      for (const w of out.get(v)!) {
        if (!set.has(w) || back.has(`${v}>${w}`)) continue;
        layer.set(w, Math.max(layer.get(w) ?? 0, layer.get(v)! + 1));
        indeg.set(w, indeg.get(w)! - 1);
        if (indeg.get(w) === 0) queue.push(w);
      }
    }
    for (const v of comp) if (!layer.has(v)) layer.set(v, 0);

    const maxL = Math.max(...comp.map((v) => layer.get(v)!));
    const cols: string[][] = Array.from({ length: maxL + 1 }, () => []);
    for (const v of comp) cols[layer.get(v)!].push(v);
    // initial order: by label for stability
    for (const c of cols) c.sort((a, b) => (g.nodes.get(a)!.label < g.nodes.get(b)!.label ? -1 : 1));

    const pos = new Map<string, number>();
    const reindex = (): void => cols.forEach((c) => c.forEach((v, i) => pos.set(v, i)));
    reindex();
    const bary = (v: string, nb: string[]): number => {
      const xs = nb.filter((w) => set.has(w) && pos.has(w)).map((w) => pos.get(w)!);
      return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : pos.get(v)!;
    };
    for (let pass = 0; pass < 6; pass++) {
      if (pass % 2 === 0) for (let l = 1; l <= maxL; l++) (cols[l].sort((a, b) => bary(a, inn.get(a)!) - bary(b, inn.get(b)!)), reindex());
      else for (let l = maxL - 1; l >= 0; l--) (cols[l].sort((a, b) => bary(a, out.get(a)!) - bary(b, out.get(b)!)), reindex());
    }

    let compH = 0;
    cols.forEach((c, l) => {
      let y = 0;
      for (const v of c) {
        const h = nodeHeight(g.nodes.get(v)!);
        result.set(v, { x: l * (NODE_W + GAP_X), y: cursorY + y, w: NODE_W, h });
        y += h + GAP_Y;
      }
      compH = Math.max(compH, y);
    });
    // vertically centre every column in the component
    cols.forEach((c) => {
      const used = c.reduce((s, v) => s + result.get(v)!.h + GAP_Y, 0);
      const shift = (compH - used) / 2;
      for (const v of c) result.get(v)!.y += shift;
    });
    cursorY += compH + GAP_Y * 2;
  }

  // isolated nodes in a grid below
  const perRow = 4;
  let x = 0;
  let rowH = 0;
  let y = cursorY;
  singles.forEach((v, i) => {
    const h = nodeHeight(g.nodes.get(v)!);
    if (i && i % perRow === 0) {
      y += rowH + GAP_Y;
      x = 0;
      rowH = 0;
    }
    result.set(v, { x, y, w: NODE_W, h });
    x += NODE_W + GAP_Y;
    rowH = Math.max(rowH, h);
  });
  return result;
}

// ---------------------------------------------------------------- cascade trace

/** What an input makes a class fire (only where it is well defined). */
const INPUT_FIRES: Record<string, Record<string, string[]>> = {
  logic_relay: { trigger: ['OnTrigger'] },
  trigger_once: { trigger: ['OnTrigger'] },
  trigger_multiple: { trigger: ['OnTrigger'] },
  func_door: { open: ['OnOpen'], close: ['OnClose'], toggle: ['OnOpen'] },
  prop_door_rotating: { open: ['OnOpen'], close: ['OnClose'], toggle: ['OnOpen'] },
  func_button: { press: ['OnPressed'] },
  logic_branch: { test: ['OnTrue', 'OnFalse'] },
  npc_maker: { spawn: ['OnSpawnNPC'] },
  func_breakable: { break: ['OnBreak'] },
  prop_physics: { break: ['OnBreak'] }
};

export interface TraceStep {
  t: number;
  depth: number;
  edgeId: string;
  from: string;
  to: string;
  input: string;
  param: string;
  /** true when the cascade could not be followed further from here although the target has outputs. */
  opaque: boolean;
}

/**
 * Approximate cascade: "if this node fires [output], which inputs hit which entities and when?".
 * Follows through entities whose input→output mapping is well defined (INPUT_FIRES);
 * everything else is listed as the last step of its branch.
 */
export function traceCascade(g: LogicGraph, startId: string, output?: string, maxSteps = 200): TraceStep[] {
  const outEdges = new Map<string, GEdge[]>();
  for (const e of g.edges) {
    const l = outEdges.get(e.from);
    if (l) l.push(e);
    else outEdges.set(e.from, [e]);
  }
  const steps: TraceStep[] = [];
  const guard = new Set<string>();
  const walk = (id: string, outputs: string[] | null, t: number, depth: number): void => {
    if (steps.length >= maxSteps || depth > 8) return;
    for (const e of outEdges.get(id) ?? []) {
      if (outputs && !outputs.some((o) => lc(o) === lc(e.conn.output))) continue;
      const key = `${e.id}@${depth}`;
      if (guard.has(key)) continue;
      guard.add(key);
      const tn = g.nodes.get(e.to);
      const mapping = tn ? INPUT_FIRES[tn.classname]?.[lc(e.conn.input)] : undefined;
      const hasOuts = !!tn && tn.rows.length > 0;
      const at = t + Math.max(0, e.delay);
      steps.push({
        t: at,
        depth,
        edgeId: e.id,
        from: e.from,
        to: e.to,
        input: e.conn.input,
        param: e.conn.param,
        opaque: hasOuts && !mapping
      });
      if (mapping && tn) walk(tn.id, mapping, at, depth + 1);
    }
  };
  walk(startId, output ? [output] : null, 0, 0);
  return steps.sort((a, b) => a.t - b.t || a.depth - b.depth);
}

// ---------------------------------------------------------------- line-safe editing

export interface ParsedLine {
  raw: string;
  /** index among valid rows, or -1 for comments / blank / malformed lines */
  rowIdx: number;
}

export function splitLines(text: string): ParsedLine[] {
  const lines = (text ?? '').split(/\r?\n/);
  let r = 0;
  return lines.map((raw) => {
    const line = raw.trim();
    if (!line || line.startsWith('//')) return { raw, rowIdx: -1 };
    const parts = line.split(',');
    if (parts.length < 3 || !parts[0].trim() || !parts[1].trim() || !parts[2].trim()) return { raw, rowIdx: -1 };
    return { raw, rowIdx: r++ };
  });
}

export function formatRow(r: ConnectionRow): string {
  return `${r.output.trim()},${r.target.trim()},${r.input.trim()},${r.param.trim()},${(r.delay || '0').trim() || '0'},${(r.refires || '-1').trim() || '-1'}`;
}

/** Replaces (or deletes, with `null`) the `rowIdx`-th valid connection and keeps comments and broken lines. */
export function editRow(text: string, rowIdx: number, row: ConnectionRow | null): string {
  const lines = splitLines(text);
  const out: string[] = [];
  for (const l of lines) {
    if (l.rowIdx === rowIdx) {
      if (row) out.push(formatRow(row));
    } else out.push(l.raw);
  }
  return out.join('\n').replace(/\n+$/, '');
}

export function appendRow(text: string, row: ConnectionRow): string {
  const base = (text ?? '').replace(/\s+$/, '');
  return base ? `${base}\n${formatRow(row)}` : formatRow(row);
}

/** Retargets every row that points at `oldName` (exact, case-insensitive) – used when a node is renamed. */
export function renameTargetInText(text: string, oldName: string, newName: string): string {
  return splitLines(text)
    .map((l) => {
      if (l.rowIdx < 0) return l.raw;
      const p = l.raw.split(',');
      if (lc(p[1] ?? '') === lc(oldName)) p[1] = newName;
      return p.join(',');
    })
    .join('\n');
}

/** Returns `base`, `base_2`, `base_3`… not used as a targetname yet. */
export function uniqueName(base: string, taken: Iterable<string>): string {
  const set = new Set([...taken].map(lc));
  if (!set.has(lc(base))) return base;
  for (let i = 2; i < 10000; i++) if (!set.has(lc(`${base}_${i}`))) return `${base}_${i}`;
  return `${base}_${Date.now()}`;
}
