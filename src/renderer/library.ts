import type { AssetIndex, AssetRec, AssetThumb, ModelBounds } from '../shared/assettypes';
import { closeBtn, copyText, h, makeModal, t } from './ui';
import type { Viewport } from './viewport';

type Tab = 'materials' | 'models' | 'sounds';
type Filter = 'all' | 'mod' | 'map' | 'missing' | number;

interface Item {
  p: string;
  /** source index, -1 when the file was not found anywhere (referenced by the map only) */
  s: number;
  used: number;
}

const CHUNK = 240;

export function initLibrary(vp: Viewport, openModal: (id: string, focusId?: string) => void, onChanged: () => void): { open: (tab?: Tab) => void; isOpen: () => boolean } {
  const api = window.api;
  const m = makeModal('library-modal', 'huge');
  closeBtn(m);

  // ---------------------------------------------------------------- window layout
  const root = h('div', 'lib');
  const top = h('div', 'lib-top');
  const tabs = h('div', 'tabs lib-tabs');
  const tabBtns: Record<Tab, HTMLButtonElement> = {
    materials: h('button', 'on', t('Materials', 'Материалы')),
    models: h('button', '', t('Models', 'Модели')),
    sounds: h('button', '', t('Sounds', 'Звуки'))
  };
  tabs.append(tabBtns.materials, tabBtns.models, tabBtns.sounds);
  const search = h('input');
  search.type = 'text';
  search.placeholder = t('Search… (several words are ANDed)', 'Поиск… (несколько слов — «и»)');
  const filterSel = h('select');
  const rescan = h('button', '', t('Rescan', 'Пересканировать'));
  const stats = h('span', 'lib-stats');
  top.append(tabs, search, filterSel, rescan, stats);

  const main = h('div', 'lib-main');
  const folders = h('div', 'lib-folders');
  const list = h('div', 'lib-list');
  const side = h('div', 'lib-side');
  main.append(folders, list, side);
  root.append(top, main);
  m.body.append(root);

  // ---------------------------------------------------------------- state
  let index: AssetIndex | null = null;
  let tab: Tab = 'materials';
  let filter: Filter = 'all';
  let folder = '';
  let sel: Item | null = null;
  let items: Item[] = [];
  let shown = 0;
  let loading = false;
  const used: Record<Tab, Map<string, number>> = { materials: new Map(), models: new Map(), sounds: new Map() };
  const thumbCache = new Map<string, AssetThumb | null>();
  const boundsCache = new Map<string, ModelBounds | null>();
  let audio: HTMLAudioElement | null = null;
  let audioUrl = '';
  let io: IntersectionObserver | null = null;
  let sentinelIo: IntersectionObserver | null = null;

  // concurrency-limited request queue for thumbnails / model bounds
  const queue: (() => Promise<void>)[] = [];
  let active = 0;
  const pump = (): void => {
    while (active < 4 && queue.length) {
      const job = queue.shift()!;
      active++;
      void job().finally(() => {
        active--;
        pump();
      });
    }
  };
  const enqueue = (job: () => Promise<void>): void => {
    queue.push(job);
    pump();
  };

  // ---------------------------------------------------------------- usage in the current map
  function computeUsage(): void {
    const sc = vp.getScene();
    const bump = (map: Map<string, number>, key: string): void => {
      if (key) map.set(key, (map.get(key) ?? 0) + 1);
    };
    used.materials.clear();
    used.models.clear();
    used.sounds.clear();
    const mat = (name: string | undefined): void => {
      if (!name) return;
      const k = name.toLowerCase();
      if (k.startsWith('tools/')) return;
      bump(used.materials, k);
    };
    for (const b of sc.brushes) {
      mat(b.material);
      if (b.faceMats) for (const v of Object.values(b.faceMats)) mat(v);
    }
    const ents: { classname: string; props: Record<string, string> }[] = [...sc.entities, ...sc.brushes.filter((b) => b.ent).map((b) => b.ent!)];
    for (const e of ents) {
      const model = e.props.model?.trim();
      if (model && /\.mdl$/i.test(model)) bump(used.models, model.replace(/\\/g, '/').toLowerCase());
      if (e.classname === 'ambient_generic') {
        const msg = e.props.message?.trim();
        if (msg && (msg.includes('/') || /\.(wav|mp3|ogg)$/i.test(msg))) bump(used.sounds, msg.replace(/\\/g, '/').replace(/^[*#]+/, '').toLowerCase());
      }
    }
  }

  // ---------------------------------------------------------------- filtering
  function sourceOk(it: Item): boolean {
    if (filter === 'all') return true;
    if (filter === 'mod') return it.s === 0;
    if (filter === 'map') return it.used > 0;
    if (filter === 'missing') return it.s < 0;
    return it.s === filter;
  }

  function baseItems(): Item[] {
    if (!index) return [];
    const recs: AssetRec[] = index[tab];
    const u = used[tab];
    const out: Item[] = [];
    if (filter === 'missing') {
      const have = new Set(recs.map((r) => r.p));
      for (const [p, n] of u) if (!have.has(p)) out.push({ p, s: -1, used: n });
      return out;
    }
    for (const r of recs) out.push({ p: r.p, s: r.s, used: u.get(r.p) ?? 0 });
    if (filter === 'map') {
      // the map may also use files that do not exist: show them (red) next to the ones that do
      const have = new Set(recs.map((r) => r.p));
      for (const [p, n] of u) if (!have.has(p)) out.push({ p, s: -1, used: n });
    }
    return out.filter(sourceOk);
  }

  const topFolder = (it: Item): string => {
    const p = tab === 'models' ? it.p.replace(/^models\//, '') : it.p;
    const i = p.indexOf('/');
    return i < 0 ? '' : p.slice(0, i);
  };

  function recompute(): void {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const base = baseItems().filter((it) => words.every((w) => it.p.includes(w)));
    const counts = new Map<string, number>();
    for (const it of base) counts.set(topFolder(it), (counts.get(topFolder(it)) ?? 0) + 1);
    renderFolders(counts, base.length);
    items = folder ? base.filter((it) => topFolder(it) === folder) : base;
    renderList();
    const miss = [...used[tab]].filter(([p]) => !index?.[tab].some((r) => r.p === p)).length;
    stats.textContent = index ? t(`${items.length} shown · ${index[tab].length} total${miss ? ` · ${miss} used by the map but not found` : ''}`, `показано ${items.length} · всего ${index[tab].length}${miss ? ` · карта использует, но не найдено: ${miss}` : ''}`) : '';
    stats.style.color = miss ? '#e0a45a' : '';
  }

  function renderFolders(counts: Map<string, number>, total: number): void {
    folders.textContent = '';
    const mk = (name: string, label: string, n: number): void => {
      const b = h('button', `lib-folder${folder === name ? ' on' : ''}`);
      b.append(h('span', '', label), h('em', '', String(n)));
      b.addEventListener('click', () => {
        folder = name;
        recompute();
      });
      folders.appendChild(b);
    };
    mk('', t('All', 'Все'), total);
    for (const [name, n] of [...counts].sort((a, b) => (a[0] < b[0] ? -1 : 1))) mk(name, name || t('(root)', '(корень)'), n);
  }

  // ---------------------------------------------------------------- list rendering
  function paintThumb(canvas: HTMLCanvasElement, th: AssetThumb): void {
    canvas.width = th.w;
    canvas.height = th.h;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.putImageData(new ImageData(new Uint8ClampedArray(th.data), th.w, th.h), 0, 0);
  }

  async function getThumb(p: string): Promise<AssetThumb | null> {
    if (thumbCache.has(p)) return thumbCache.get(p)!;
    let th: AssetThumb | null = null;
    try {
      th = (await api?.assetThumb(p)) ?? null;
    } catch {
      th = null;
    }
    if (th && !(th.data instanceof Uint8Array)) th = { ...th, data: new Uint8Array(th.data as ArrayLike<number>) };
    thumbCache.set(p, th);
    return th;
  }

  async function getBounds(p: string): Promise<ModelBounds | null> {
    if (boundsCache.has(p)) return boundsCache.get(p)!;
    let b: ModelBounds | null = null;
    try {
      b = (await api?.assetModelBounds(p)) ?? null;
    } catch {
      b = null;
    }
    boundsCache.set(p, b);
    return b;
  }

  const dimsText = (b: ModelBounds): string => `${Math.round(b.max[0] - b.min[0])}×${Math.round(b.max[1] - b.min[1])}×${Math.round(b.max[2] - b.min[2])}`;

  function appendChunk(grid: HTMLElement): void {
    const end = Math.min(items.length, shown + CHUNK);
    for (let i = shown; i < end; i++) grid.appendChild(makeEntry(items[i]));
    shown = end;
  }

  function makeEntry(it: Item): HTMLElement {
    const missing = it.s < 0;
    const isSel = !!sel && sel.p === it.p;
    if (tab === 'materials') {
      const tile = h('div', `lib-tile${isSel ? ' sel' : ''}${missing ? ' missing' : ''}`);
      tile.dataset.p = it.p;
      const cv = h('canvas', 'lib-thumb');
      cv.width = 96;
      cv.height = 96;
      const name = it.p.split('/').pop() ?? it.p;
      tile.append(cv, h('div', 'lib-name', name));
      if (it.used) tile.appendChild(h('span', 'lib-badge', `×${it.used}`));
      if (missing) tile.appendChild(h('span', 'lib-badge bad', '!'));
      tile.title = it.p;
      tile.addEventListener('click', () => select(it));
      tile.addEventListener('dblclick', () => {
        select(it);
        applyMaterial(true);
      });
      io?.observe(tile);
      return tile;
    }
    const row = h('div', `lib-row${isSel ? ' sel' : ''}${missing ? ' missing' : ''}`);
    row.dataset.p = it.p;
    row.append(h('span', 'lib-path', tab === 'models' ? it.p.replace(/^models\//, '') : it.p));
    const extra = h('span', 'lib-extra');
    row.appendChild(extra);
    if (it.used) row.appendChild(h('span', 'lib-badge', `×${it.used}`));
    if (missing) row.appendChild(h('span', 'lib-badge bad', '!'));
    row.addEventListener('click', () => select(it));
    if (tab === 'sounds') row.addEventListener('dblclick', () => void togglePlay(it));
    io?.observe(row);
    return row;
  }

  function renderList(): void {
    io?.disconnect();
    sentinelIo?.disconnect();
    queue.length = 0;
    list.textContent = '';
    shown = 0;
    if (!index) {
      list.appendChild(h('div', 'hint', loading ? t('Scanning the game…', 'Сканирую игру…') : t('Select a game or mod first (Mod / Game window or Paths), then press Rescan.', 'Сначала выберите игру или мод (окно «Мод / Игра» или «Пути»), затем нажмите «Пересканировать».')));
      return;
    }
    if (!items.length) {
      list.appendChild(h('div', 'hint', t('Nothing matches.', 'Ничего не найдено.')));
      return;
    }
    io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const el = e.target as HTMLElement;
          io?.unobserve(el);
          const p = el.dataset.p!;
          if (tab === 'materials') {
            const cv = el.querySelector('canvas')!;
            enqueue(async () => {
              const th = await getThumb(p);
              if (th && th.w) paintThumb(cv, th);
              else el.classList.add('nothumb');
            });
          } else if (tab === 'models') {
            const extra = el.querySelector('.lib-extra')!;
            enqueue(async () => {
              const b = await getBounds(p);
              extra.textContent = b ? dimsText(b) : '';
            });
          }
        }
      },
      { root: list, rootMargin: '240px' }
    );
    const grid = h('div', tab === 'materials' ? 'lib-grid' : 'lib-rows');
    list.appendChild(grid);
    appendChunk(grid);
    const sentinel = h('div', 'lib-sentinel');
    list.appendChild(sentinel);
    sentinelIo = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting) && shown < items.length) appendChunk(grid);
      },
      { root: list, rootMargin: '400px' }
    );
    sentinelIo.observe(sentinel);
  }

  // ---------------------------------------------------------------- selection + side panel
  function select(it: Item): void {
    sel = it;
    list.querySelectorAll('.sel').forEach((e) => e.classList.remove('sel'));
    list.querySelectorAll<HTMLElement>('[data-p]').forEach((e) => {
      if (e.dataset.p === it.p) e.classList.add('sel');
    });
    renderSide();
  }

  const sourceName = (it: Item): string => (it.s < 0 ? t('not found in the game or mod', 'не найдено ни в игре, ни в моде') : index?.sources[it.s]?.name ?? '?');
  const btn = (label: string, fn: () => void, cls = '', disabled = false): HTMLButtonElement => {
    const b = h('button', cls, label);
    b.disabled = disabled;
    b.addEventListener('click', fn);
    return b;
  };
  const editorMat = (p: string): string => p.toUpperCase();

  function applyMaterial(setActive: boolean): void {
    if (!sel) return;
    const mat = editorMat(sel.p);
    if (setActive || !vp.selectedBrushes.length) {
      vp.drawMaterial = mat;
      vp.onPickMaterial(mat);
    }
    if (vp.selectedBrushes.length) vp.updateSelectedBrushes({ material: mat });
    onChanged();
    renderSide();
  }

  async function placeProp(cls: string): Promise<void> {
    if (!sel) return;
    const id = vp.addEntity(cls, { model: sel.p });
    const b = await getBounds(sel.p);
    if (b) {
      const dx = Math.max(4, b.max[0] - b.min[0]);
      const dy = Math.max(4, b.max[1] - b.min[1]);
      const dz = Math.max(4, b.max[2] - b.min[2]);
      // editor space is Y-up: [x, height, depth]
      vp.updateEntity(id, { size: [dx, dz, dy] });
    }
    onChanged();
  }

  function assignToSelected(prop: 'model' | 'message', classes: (c: string) => boolean): number {
    if (!sel) return 0;
    let n = 0;
    for (const e of vp.selectedEntities) {
      if (!classes(e.classname)) continue;
      vp.updateEntity(e.id, { props: { ...e.props, [prop]: sel.p } });
      n++;
    }
    if (n) onChanged();
    return n;
  }

  function selectUsers(): void {
    if (!sel) return;
    const key = sel.p;
    const ids: string[] = [];
    for (const b of vp.getScene().brushes) {
      if (tab === 'materials' && ((b.material ?? '').toLowerCase() === key || Object.values(b.faceMats ?? {}).some((v) => v.toLowerCase() === key))) ids.push(b.id);
    }
    if (tab === 'models') for (const e of vp.getScene().entities) if ((e.props.model ?? '').replace(/\\/g, '/').toLowerCase() === key) ids.push(e.id);
    if (tab === 'sounds') for (const e of vp.getScene().entities) if (e.classname === 'ambient_generic' && (e.props.message ?? '').replace(/\\/g, '/').replace(/^[*#]+/, '').toLowerCase() === key) ids.push(e.id);
    if (ids.length) {
      vp.select(ids, 'set', false);
      onChanged();
    }
  }

  async function togglePlay(it: Item): Promise<void> {
    if (audio && !audio.paused && audioUrl && audio.dataset.p === it.p) {
      audio.pause();
      renderSide();
      return;
    }
    audio?.pause();
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    const bytes = await api?.assetSound(it.p).catch(() => null);
    if (!bytes) return;
    const ext = it.p.split('.').pop()?.toLowerCase();
    const mime = ext === 'mp3' ? 'audio/mpeg' : ext === 'ogg' ? 'audio/ogg' : 'audio/wav';
    audioUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
    audio = new Audio(audioUrl);
    audio.dataset.p = it.p;
    audio.addEventListener('ended', renderSide);
    audio.addEventListener('pause', renderSide);
    void audio.play().catch(() => {});
    renderSide();
  }

  function renderSide(): void {
    side.textContent = '';
    if (!sel) {
      side.appendChild(
        h(
          'div',
          'hint',
          t(
            'Pick an asset to see details and actions. Materials: double-click applies to the selected brushes (or makes it the drawing texture). Filters: "In this map" shows what the map uses, "Missing" shows files it references that do not exist.',
            'Выберите ассет, чтобы увидеть детали и действия. Материалы: двойной клик применяет к выделенным брашам (или делает текстурой для рисования). Фильтры: «В этой карте» — что использует карта, «Отсутствуют» — файлы, на которые карта ссылается, но которых нет.'
          )
        )
      );
      return;
    }
    const it = sel;
    side.appendChild(h('div', 'panel-title', it.p.split('/').pop() ?? it.p));
    if (tab === 'materials') {
      const big = h('canvas', 'lib-big');
      big.width = 128;
      big.height = 128;
      side.appendChild(big);
      const th = thumbCache.get(it.p);
      if (th) paintThumb(big, th);
      else if (it.s >= 0) void getThumb(it.p).then((x) => x && sel?.p === it.p && paintThumb(big, x));
    }
    const pathIn = h('input');
    pathIn.type = 'text';
    pathIn.readOnly = true;
    pathIn.value = tab === 'materials' ? editorMat(it.p) : it.p;
    pathIn.addEventListener('focus', () => pathIn.select());
    side.appendChild(pathIn);
    side.appendChild(h('div', 'hint tight', `${t('Source', 'Источник')}: ${sourceName(it)}`));
    if (it.used) side.appendChild(h('div', 'hint tight', t(`Used ${it.used}× in this map`, `Используется в карте: ${it.used}×`)));
    if (it.s < 0) side.appendChild(h('div', 'msg-warn', t('⚠ The map references this file but it was not found in the game or the mod. It will show as a pink/black checker or ERROR.', '⚠ Карта ссылается на этот файл, но его нет ни в игре, ни в моде. В игре будет розово-чёрная шашечка или ERROR.')));

    const row = h('div', 'lib-actions');
    if (tab === 'materials') {
      const hasSel = vp.selectedBrushes.length > 0;
      row.append(
        btn(t('Apply to selected brushes', 'Применить к выделенным'), () => applyMaterial(false), 'accent', !hasSel),
        btn(t('Use as drawing texture', 'Текстура для рисования'), () => applyMaterial(true)),
        btn(t('Select brushes using it', 'Выделить браши с ней'), selectUsers, '', !it.used)
      );
    } else if (tab === 'models') {
      const ext = h('div', 'hint tight');
      side.appendChild(ext);
      void getBounds(it.p).then((b) => {
        ext.textContent = b ? `${t('Size', 'Габариты')}: ${dimsText(b)} ${t('units', 'юн.')} (X×Y×Z)` : '';
      });
      const hasProp = vp.selectedEntities.some((e) => e.classname.startsWith('prop_'));
      row.append(
        btn(t('Place prop_static', 'Поставить prop_static'), () => void placeProp('prop_static'), 'accent'),
        btn(t('Place prop_physics', 'Поставить prop_physics'), () => void placeProp('prop_physics')),
        btn(t('Place prop_dynamic', 'Поставить prop_dynamic'), () => void placeProp('prop_dynamic')),
        btn(t('Assign to selected prop', 'Назначить выделенному prop'), () => assignToSelected('model', (c) => c.startsWith('prop_')), '', !hasProp),
        btn(t('Select props using it', 'Выделить prop с ней'), selectUsers, '', !it.used)
      );
    } else {
      const playing = !!audio && !audio.paused && audio.dataset.p === it.p;
      const hasAmb = vp.selectedEntities.some((e) => e.classname === 'ambient_generic');
      row.append(
        btn(playing ? t('■ Stop', '■ Стоп') : t('▶ Play', '▶ Играть'), () => void togglePlay(it), 'accent', it.s < 0),
        btn(t('Create ambient_generic', 'Создать ambient_generic'), () => {
          vp.addEntity('ambient_generic', { message: it.p });
          onChanged();
        }),
        btn(t('Assign to selected ambient_generic', 'Назначить выделенному ambient_generic'), () => assignToSelected('message', (c) => c === 'ambient_generic'), '', !hasAmb),
        btn(t('Select entities using it', 'Выделить энтити с ним'), selectUsers, '', !it.used)
      );
    }
    row.appendChild(
      btn(t('Copy path', 'Копировать путь'), async () => {
        await copyText(pathIn.value);
      })
    );
    side.appendChild(row);
  }

  // ---------------------------------------------------------------- filters / loading
  function fillFilters(): void {
    filterSel.textContent = '';
    const add = (v: string, label: string): void => void filterSel.add(new Option(label, v));
    add('all', t('Everything', 'Всё'));
    add('map', t('In this map', 'В этой карте'));
    add('missing', t('Missing (used, not found)', 'Отсутствуют (используются, не найдены)'));
    add('mod', t('Only this mod / project', 'Только этот мод / проект'));
    index?.sources.forEach((s, i) => {
      if (i > 0) add(String(i), `${t('Source', 'Источник')}: ${s.name}`);
    });
    filterSel.value = String(filter);
  }

  async function load(force: boolean): Promise<void> {
    if (loading) return;
    if (index && !force) return;
    loading = true;
    stats.textContent = t('Scanning…', 'Сканирую…');
    renderList();
    try {
      index = (await api?.assetsIndex()) ?? null;
    } catch {
      index = null;
    }
    loading = false;
    thumbCache.clear();
    boundsCache.clear();
    fillFilters();
    computeUsage();
    recompute();
    if (index?.truncated) stats.textContent += t(' · list truncated at 400 000 files', ' · список обрезан на 400 000 файлов');
  }

  function setTab(next: Tab): void {
    tab = next;
    folder = '';
    sel = null;
    for (const k of Object.keys(tabBtns) as Tab[]) tabBtns[k].classList.toggle('on', k === next);
    computeUsage();
    recompute();
    renderSide();
  }
  (Object.keys(tabBtns) as Tab[]).forEach((k) => tabBtns[k].addEventListener('click', () => setTab(k)));
  let searchTimer: number | undefined;
  search.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(recompute, 120);
  });
  filterSel.addEventListener('change', () => {
    const v = filterSel.value;
    filter = v === 'all' || v === 'mod' || v === 'map' || v === 'missing' ? v : Number(v);
    folder = '';
    computeUsage();
    recompute();
  });
  rescan.addEventListener('click', () => void load(true));

  return {
    isOpen: () => !m.modal.hidden,
    open(which) {
      m.title.textContent = t('Asset library — materials, models, sounds', 'Библиотека ассетов — материалы, модели, звуки');
      openModal('library-modal');
      if (which && which !== tab) setTab(which);
      computeUsage();
      if (index) recompute();
      else void load(false);
      renderSide();
      search.focus();
    }
  };
}
