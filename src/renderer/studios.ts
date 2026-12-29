import { getLang } from '../shared/i18n';
import { curvedArchParts, generateProceduralMap, heightmapToDisplacements, scatterPropsOnBrushes, spiralStairsParts, splineRoadDisplacements } from '../shared/generators';
import { CC_PRESETS, SKILL_PRESETS } from '../shared/modstudio';
import type { ColorCorrectionCfg, ElectronApi, Entity, SceneData, V3 } from '../shared/types';
import type { Viewport } from './viewport';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

function makeModalShell(id: string, titleText: string, wide = true): { modal: HTMLElement; body: HTMLElement; close: () => void } {
  const existing = document.getElementById(id);
  if (existing) existing.remove();
  const modal = el('div', 'modal');
  modal.id = id;
  const box = el('div', wide ? 'box wide' : 'box');
  box.style.maxHeight = '86vh';
  box.style.overflowY = 'auto';
  const h3 = el('h3', '', titleText);
  const body = el('div');
  const btns = el('div', 'btns');
  const closeBtn = el('button', 'accent', getLang() === 'ru' ? 'Закрыть' : 'Close');
  const close = (): void => {
    modal.remove();
  };
  closeBtn.addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  btns.appendChild(closeBtn);
  box.append(h3, body, btns);
  modal.appendChild(box);
  document.body.appendChild(modal);
  return { modal, body, close };
}

function makeRow(label: string, child: HTMLElement): HTMLElement {
  const r = el('div', 'path');
  r.style.marginTop = '6px';
  const lbl = el('span', 'hint tight', label);
  lbl.style.minWidth = '140px';
  r.append(lbl, child);
  return r;
}

/** 1) Live HL2 Bridge (-netconport) modal */
export function openNetconModal(api: ElectronApi | undefined, vp: Viewport, log: (t: string) => void): void {
  const ru = getLang() === 'ru';
  const { body } = makeModalShell('v1-netcon-modal', ru ? 'Live-мост с HL2 (-netconport)' : 'Live HL2 Bridge (-netconport)', false);
  const statusEl = el('div', 'desc-box', ru ? 'Проверка статуса...' : 'Checking...');
  const portIn = el('input');
  portIn.type = 'number';
  portIn.value = '21215';
  portIn.style.maxWidth = '110px';
  const connectBtn = el('button', 'accent', ru ? 'Подключиться' : 'Connect');
  const discBtn = el('button', '', ru ? 'Отключить' : 'Disconnect');

  const refreshStatus = async (): Promise<void> => {
    const st = await api?.netconStatus?.();
    statusEl.textContent = st?.connected
      ? `${ru ? 'Подключено к HL2' : 'Connected to HL2'} (127.0.0.1:${st.port})`
      : ru ? 'Не подключено (запустите HL2 через F5 — флаг -netconport добавляется автоматически)' : 'Not connected (launch HL2 via F5 — -netconport is added automatically)';
  };
  void refreshStatus();

  connectBtn.addEventListener('click', async () => {
    const ok = await api?.netconConnect?.(Number(portIn.value) || 21215);
    log(ok ? '[netcon] Connected!\n' : '[netcon] Failed to connect.\n');
    void refreshStatus();
  });
  discBtn.addEventListener('click', async () => {
    await api?.netconDisconnect?.();
    void refreshStatus();
  });

  const connRow = el('div', 'path');
  connRow.append(portIn, connectBtn, discBtn);
  body.append(statusEl, connRow);

  const camRow = el('div', 'row-wrap');
  camRow.style.marginTop = '8px';
  const pullCam = el('button', 'small', ru ? 'Камера ← HL2' : 'Camera ← HL2');
  pullCam.addEventListener('click', async () => {
    const p = await api?.netconGetPos?.();
    if (p) vp.jumpTo(p.pos, p.yaw, p.pitch);
  });
  const pushCam = el('button', 'small', ru ? 'Телепорт HL2 → Сюда' : 'Teleport HL2 → Here');
  pushCam.addEventListener('click', async () => {
    const v = vp.getView();
    await api?.netconSetPos?.(v.pos, v.yaw, v.pitch);
  });
  camRow.append(pullCam, pushCam);
  body.appendChild(camRow);

  const dbgTitle = el('div', 'sub', ru ? 'Быстрые команды отладки' : 'Quick Debug Toggles');
  const dbgRow = el('div', 'row-wrap');
  const cmds: [string, string][] = [
    ['noclip', 'noclip'],
    ['god', 'god'],
    ['wireframe', 'sv_cheats 1; toggle mat_wireframe 0 1'],
    ['portals', 'sv_cheats 1; toggle r_drawportals 0 1'],
    ['fullbright', 'sv_cheats 1; toggle mat_fullbright 0 1'],
    ['ai_nodes', 'sv_cheats 1; ai_nodes']
  ];
  for (const [label, cmd] of cmds) {
    const b = el('button', 'small', label);
    b.addEventListener('click', () => void api?.netconCmd?.(cmd));
    dbgRow.appendChild(b);
  }
  const cmdIn = el('input');
  cmdIn.placeholder = ru ? 'Консольная команда (напр. ent_fire door1 Open)' : 'Console command (e.g. ent_fire door1 Open)';
  const sendBtn = el('button', 'small accent', ru ? 'Отправить' : 'Send');
  sendBtn.addEventListener('click', () => {
    if (cmdIn.value.trim()) {
      void api?.netconCmd?.(cmdIn.value.trim());
      cmdIn.value = '';
    }
  });
  const cmdRow = el('div', 'path');
  cmdRow.style.marginTop = '8px';
  cmdRow.append(cmdIn, sendBtn);
  body.append(dbgTitle, dbgRow, cmdRow);

  // Local MCP Server (127.0.0.1 only, OFF by default)
  const mcpTitle = el('div', 'sub', ru ? 'Локальный MCP-сервер (127.0.0.1, для AI-агентов)' : 'Local MCP Server (127.0.0.1, AI agents)');
  const mcpPort = el('input');
  mcpPort.type = 'number';
  mcpPort.value = '3456';
  mcpPort.style.maxWidth = '96px';
  const mcpStartBtn = el('button', 'small accent', ru ? 'Запустить' : 'Start');
  const mcpStopBtn = el('button', 'small', ru ? 'Остановить' : 'Stop');
  const mcpCopyBtn = el('button', 'small', ru ? 'Коп. конфиг JSON' : 'Copy Config');
  const mcpStatus = el('div', 'hint tight', '');
  const updateMcpSt = async (): Promise<void> => {
    const st = await api?.mcpStatus?.();
    mcpStatus.textContent = st?.running ? `http://127.0.0.1:${st.port}/mcp (ON)` : ru ? 'Выключен' : 'Stopped';
  };
  void updateMcpSt();
  mcpStartBtn.addEventListener('click', async () => {
    const r = await api?.mcpStart?.(Number(mcpPort.value) || 3456);
    mcpStatus.textContent = r?.ok ? `http://127.0.0.1:${r.port}/mcp` : r?.error || 'Error';
  });
  mcpStopBtn.addEventListener('click', async () => {
    await api?.mcpStop?.();
    void updateMcpSt();
  });
  mcpCopyBtn.addEventListener('click', async () => {
    const p = Number(mcpPort.value) || 3456;
    const cfg = JSON.stringify({ mcpServers: { 'srcoop-blockout': { url: `http://127.0.0.1:${p}/mcp` } } }, null, 2);
    await navigator.clipboard?.writeText(cfg).catch(() => {});
    mcpStatus.textContent = ru ? 'Конфиг скопирован в буфер' : 'MCP config copied';
  });
  const mcpRow = el('div', 'path');
  mcpRow.append(mcpPort, mcpStartBtn, mcpStopBtn, mcpCopyBtn);
  body.append(mcpTitle, mcpRow, mcpStatus);
}

/** 2) BSP / .prt Inspector & EntSpy modal */
export function openBspInspectorModal(api: ElectronApi | undefined, vp: Viewport, mapName: string): void {
  const ru = getLang() === 'ru';
  const { body } = makeModalShell('v1-bsp-modal', ru ? 'Инспектор BSP / Порталы (.prt) / EntSpy' : 'BSP Inspector / Portals (.prt) / EntSpy', true);
  const bar = el('div', 'row-wrap');
  const loadBsp = el('button', 'accent', ru ? 'Открыть .bsp...' : 'Inspect .bsp...');
  const loadPrt = el('button', '', ru ? 'Показать .prt порталы в 3D' : 'Show .prt Portals in 3D');
  const clearPrt = el('button', '', ru ? 'Скрыть порталы' : 'Hide Portals');
  const out = el('div', 'desc-box', ru ? 'Выберите скомпилированный .bsp или загрузите .prt после F5.' : 'Pick a compiled .bsp or load a .prt after F5.');
  out.style.marginTop = '8px';
  const pakBox = el('pre', 'help');
  pakBox.style.maxHeight = '140px';
  pakBox.style.overflow = 'auto';
  const entTa = el('textarea');
  entTa.style.width = '100%';
  entTa.style.height = '180px';
  entTa.style.fontFamily = 'monospace';
  entTa.style.fontSize = '11px';
  const saveEntBtn = el('button', 'accent', ru ? 'Сохранить Entity Lump в _patched.bsp' : 'Save Patched Entity Lump (_patched.bsp)');
  saveEntBtn.disabled = true;
  let activePath = '';

  loadBsp.addEventListener('click', async () => {
    const res = await api?.bspInspect?.(mapName);
    if (!res) return;
    activePath = res.path;
    const i = res.info;
    out.textContent = `${res.path} | VBSP v${i.version} rev ${i.mapRevision} | ${(i.fileBytes / 1024).toFixed(1)} KB | Brushes: ${i.brushes} | Sides: ${i.brushSides} | Faces: ${i.faces} | Leafs: ${i.leafs} | Planes: ${i.planes} | Entities: ${(i.entitiesBytes / 1024).toFixed(1)} KB | PAK: ${i.pakFiles.length} files (${(i.pakBytes / 1024).toFixed(1)} KB)`;
    pakBox.textContent = i.pakFiles.length
      ? i.pakFiles.map((f) => `${f.name} (${f.uncompressedSize} B)`).join('\n')
      : ru ? '(Встроенный PAK-архив пуст)' : '(Embedded PAK archive is empty)';
    entTa.value = res.entities;
    saveEntBtn.disabled = false;
  });
  saveEntBtn.addEventListener('click', async () => {
    if (!activePath) return;
    const r = await api?.bspPatchEntities?.(activePath, entTa.value);
    if (r?.ok) out.textContent = `${ru ? 'Сохранено' : 'Saved'}: ${r.path}`;
  });
  loadPrt.addEventListener('click', async () => {
    const r = await api?.prtLoad?.();
    if (!r) return;
    vp.setPortals(r.data.portals);
    out.textContent = `${ru ? 'Загружены порталы' : 'Loaded portals'}: ${r.data.portals.length} (${r.data.numClusters} clusters) — ${r.path}`;
  });
  clearPrt.addEventListener('click', () => vp.setPortals(null));

  bar.append(loadBsp, loadPrt, clearPrt, saveEntBtn);
  body.append(bar, out, el('div', 'sub', ru ? 'Вшитые файлы (PAK Lump 40)' : 'Embedded PAK Files (Lump 40)'), pakBox, el('div', 'sub', 'Entity Lump (EntSpy)'), entTa);
}

/** 3) Entity Report / Bulk Editor (Ctrl+Shift+E) */
export function openEntityReportModal(vp: Viewport): void {
  const ru = getLang() === 'ru';
  const { body, close } = makeModalShell('v1-entrep-modal', ru ? 'Таблица сущностей и массовое редактирование' : 'Entity Report & Bulk Editor', true);
  const filterIn = el('input');
  filterIn.placeholder = ru ? 'Фильтр (classname / targetname / key / value)...' : 'Filter (classname / targetname / key / value)...';
  const bulkKey = el('input');
  bulkKey.placeholder = 'key (e.g. _light)';
  bulkKey.style.maxWidth = '150px';
  const bulkVal = el('input');
  bulkVal.placeholder = 'value';
  bulkVal.style.maxWidth = '180px';
  const bulkBtn = el('button', 'accent', ru ? 'Применить ко всем найденным' : 'Apply to Filtered');
  const list = el('div');
  list.style.maxHeight = '320px';
  list.style.overflowY = 'auto';
  list.style.marginTop = '8px';

  let matched: Entity[] = [];
  const render = (): void => {
    const q = filterIn.value.trim().toLowerCase();
    matched = [...vp.entities.values()].filter((e) => {
      if (!q) return true;
      return e.classname.toLowerCase().includes(q) || JSON.stringify(e.props).toLowerCase().includes(q);
    });
    list.textContent = '';
    for (const e of matched.slice(0, 300)) {
      const row = el('div', 'path');
      row.style.cursor = 'pointer';
      row.append(
        el('span', 'tag', e.classname),
        el('span', 'hint tight', e.props.targetname || e.props.model || e.id)
      );
      row.addEventListener('click', () => {
        vp.select(e.id);
        vp.frameSelected();
        close();
      });
      list.appendChild(row);
    }
  };
  filterIn.addEventListener('input', render);
  bulkBtn.addEventListener('click', () => {
    const k = bulkKey.value.trim();
    if (!k || !matched.length) return;
    const v = bulkVal.value;
    vp.doc.transact(() => {
      for (const e of matched) {
        vp.entities.set(e.id, { ...e, props: { ...e.props, [k]: v } });
      }
    });
    render();
  });
  const topRow = el('div', 'path');
  topRow.append(filterIn, bulkKey, bulkVal, bulkBtn);
  body.append(topRow, list);
  render();
}

/** 4) Procedural Generators & Heightmap Studio */
export function openGeneratorsModal(vp: Viewport): void {
  const ru = getLang() === 'ru';
  const { body, close } = makeModalShell('v1-gen-modal', ru ? 'Генераторы уровней, рельефа и архитектуры' : 'Procedural, Terrain & Architecture Generators', true);
  const info = el('div', 'desc-box', ru ? 'Все генераторы работают на 100% локально и детерминированно (без нейросетей).' : '100% local deterministic generators (no AI required).');
  body.appendChild(info);

  // Procedural sealed level
  const procSel = el('select');
  for (const [k, l] of [['bunker', 'Bunker'], ['facility', 'Facility'], ['catacombs', 'Catacombs'], ['courtyard', 'Courtyard']]) {
    const o = el('option', '', l);
    o.value = k;
    procSel.appendChild(o);
  }
  const seedIn = el('input');
  seedIn.type = 'number';
  seedIn.value = '42';
  seedIn.style.maxWidth = '90px';
  const roomsIn = el('input');
  roomsIn.type = 'number';
  roomsIn.value = '4';
  roomsIn.min = '2';
  roomsIn.max = '10';
  roomsIn.style.maxWidth = '70px';
  const genBtn = el('button', 'accent', ru ? 'Сгенерировать карту' : 'Generate Sealed Level');
  genBtn.addEventListener('click', () => {
    const sc: SceneData = generateProceduralMap(procSel.value as 'bunker' | 'facility' | 'catacombs' | 'courtyard', Number(seedIn.value) || 42, Number(roomsIn.value) || 4);
    vp.loadScene(sc);
    vp.frameSelected();
    close();
  });
  const procRow = el('div', 'path');
  procRow.append(procSel, el('span', 'hint tight', 'Seed'), seedIn, el('span', 'hint tight', ru ? 'Комнат' : 'Rooms'), roomsIn, genBtn);
  body.append(el('div', 'sub', ru ? 'Процедурная карта (герметичная)' : 'Procedural Sealed Level'), procRow);

  // Heightmap PNG -> Stitched Displacement Grid
  const hmBtn = el('button', '', ru ? 'Импорт Heightmap PNG → Сетка Displacement...' : 'Import Heightmap PNG → Displacement Grid...');
  const hmInput = el('input');
  hmInput.type = 'file';
  hmInput.accept = 'image/png,image/jpeg';
  hmInput.hidden = true;
  hmBtn.addEventListener('click', () => hmInput.click());
  hmInput.addEventListener('change', async () => {
    const f = hmInput.files?.[0];
    if (!f) return;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      const cv = document.createElement('canvas');
      cv.width = 65;
      cv.height = 65;
      const ctx = cv.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, 65, 65);
        const px = ctx.getImageData(0, 0, 65, 65).data;
        const gray = new Uint8Array(65 * 65);
        for (let i = 0; i < 65 * 65; i++) gray[i] = px[i * 4];
        const tiles = heightmapToDisplacements(65, 65, gray, [-512, 0, -512], [512, 160, 512], 2, 2, 3, 'NATURE/GRASSFLOOR002A');
        vp.doc.transact(() => {
          for (const b of tiles) vp.brushes.set(b.id, b);
        });
        info.textContent = `${ru ? 'Создано тайлов' : 'Created tiles'}: ${tiles.length}`;
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
  body.append(el('div', 'sub', 'Heightmap → Displacement'), hmBtn, hmInput);

  // Architecture helpers & Prop Scatter
  const archRow = el('div', 'row-wrap');
  const curvedBtn = el('button', 'small', ru ? 'Изогнутая арка (8 сегм.)' : 'Curved Arch (8 seg)');
  curvedBtn.addEventListener('click', () => {
    const parts = curvedArchParts([0, 96, 0], [256, 192, 24], 8, 24, 'x');
    vp.doc.transact(() => parts.forEach((b) => vp.brushes.set(b.id, b)));
  });
  const spiralBtn = el('button', 'small', ru ? 'Винтовая лестница' : 'Spiral Stairs');
  spiralBtn.addEventListener('click', () => {
    const parts = spiralStairsParts([0, 0, 0], 144, 32, 192, 16, 1, true);
    vp.doc.transact(() => parts.forEach((b) => vp.brushes.set(b.id, b)));
  });
  const radialBtn = el('button', 'small', ru ? 'Радиальный массив (×6)' : 'Radial Array (×6)');
  radialBtn.addEventListener('click', () => vp.radialArraySelected(6, 360, 0));
  const scatterBtn = el('button', 'small', ru ? 'Рассадить пропы на выделенном' : 'Prop Scatter on Selection');
  scatterBtn.addEventListener('click', () => {
    if (!vp.selectedBrushes.length) return;
    const props = scatterPropsOnBrushes(vp.selectedBrushes, 'models/props_c17/oildrum001.mdl', 10, 48, Date.now() & 0xffff, false);
    vp.doc.transact(() => props.forEach((e) => vp.entities.set(e.id, e)));
  });
  const roadBtn = el('button', 'small', ru ? 'Дорога (Spline Disp)' : 'Spline Road (Disp)');
  roadBtn.addEventListener('click', () => {
    const road = splineRoadDisplacements([[-512, 0, -256], [0, 0, -128], [256, 0, 128], [640, 0, 256]], 256, 2, 'NATURE/DIRTFLOOR001A');
    vp.doc.transact(() => road.forEach((b) => vp.brushes.set(b.id, b)));
  });
  archRow.append(curvedBtn, spiralBtn, radialBtn, roadBtn, scatterBtn);
  body.append(el('div', 'sub', ru ? 'Архитектура и детализация' : 'Architecture & Detailing'), archRow);
}

/** 5) Asset & Mod Studio (PNG->VTF+Normal, OBJ/GLB->studiomdl, WAV loop, Soundscapes, LUT, Weapon, Skill, Captions, Campaign Graph) */
export function openModStudioV1Modal(api: ElectronApi | undefined, vp: Viewport): void {
  const ru = getLang() === 'ru';
  const { body } = makeModalShell('v1-studio-modal', ru ? 'Инди-студия ассетов и скриптов v1.0' : 'Source Asset & Mod Studio v1.0', true);
  const msg = el('div', 'desc-box', ru ? 'Импорт ассетов, цветокоррекция, soundscapes, скрипты и граф кампании.' : 'Import textures/models/audio, color grading LUT, soundscapes, scripts & campaign flow.');
  body.appendChild(msg);

  // Texture PNG->VTF
  const texName = el('input');
  texName.placeholder = 'my_wall';
  texName.style.maxWidth = '130px';
  const texFmt = el('select');
  texFmt.style.maxWidth = '100px';
  for (const f of ['dxt5', 'dxt1', 'rgba8888']) {
    const o = el('option', '', f.toUpperCase());
    o.value = f;
    texFmt.appendChild(o);
  }
  const texNorm = el('input');
  texNorm.type = 'checkbox';
  const texFile = el('input');
  texFile.type = 'file';
  texFile.accept = 'image/png,image/jpeg';
  texFile.hidden = true;
  const texBtn = el('button', 'accent', ru ? 'PNG/JPG → VTF...' : 'PNG/JPG → VTF...');
  texBtn.addEventListener('click', () => texFile.click());
  texFile.addEventListener('change', async () => {
    const f = texFile.files?.[0];
    const importTex = api?.importTexture;
    if (!f || !importTex) return;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = async () => {
      const cv = document.createElement('canvas');
      cv.width = Math.min(512, img.width);
      cv.height = Math.min(512, img.height);
      const ctx = cv.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
        const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
        const r = await importTex({
          name: texName.value.trim() || f.name.replace(/\.[^.]+$/, ''),
          w: cv.width,
          h: cv.height,
          rgba: new Uint8Array(px.buffer),
          format: texFmt.value as 'dxt1' | 'dxt5' | 'rgba8888',
          mipmaps: true,
          generateNormal: texNorm.checked
        });
        msg.textContent = r.ok ? `OK: ${r.material} (${r.files?.join(', ')})` : `Error: ${r.error}`;
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
  const texRow = el('div', 'path');
  texRow.append(texName, texFmt, el('span', 'hint tight', '+Normal'), texNorm, texBtn, texFile);
  body.append(el('div', 'sub', ru ? 'Конвертер текстур (DXT1/DXT5 + Mipmaps + Normal)' : 'Texture Importer (DXT1/DXT5 + Mipmaps + Normal)'), texRow);

  // Model OBJ/GLB -> studiomdl
  const mdlFile = el('input');
  mdlFile.type = 'file';
  mdlFile.accept = '.obj,.glb';
  mdlFile.hidden = true;
  const mdlBtn = el('button', '', ru ? 'OBJ / GLB → Source .mdl...' : 'OBJ / GLB → Source .mdl...');
  mdlBtn.addEventListener('click', () => mdlFile.click());
  mdlFile.addEventListener('change', async () => {
    const f = mdlFile.files?.[0];
    if (!f || !api?.importModel) return;
    const bytes = new Uint8Array(await f.arrayBuffer());
    const r = await api.importModel({ name: f.name.replace(/\.(obj|glb)$/i, ''), fileName: f.name, bytes, scale: 32, staticProp: true });
    msg.textContent = r.ok ? `Compiled model: ${r.model}` : `Error: ${r.error}`;
  });
  // Sound WAV loop cue
  const sndFile = el('input');
  sndFile.type = 'file';
  sndFile.accept = '.wav,.mp3,.ogg';
  sndFile.hidden = true;
  const sndBtn = el('button', '', ru ? 'Аудио → WAV Loop...' : 'Audio → WAV Loop...');
  sndBtn.addEventListener('click', () => sndFile.click());
  sndFile.addEventListener('change', async () => {
    const f = sndFile.files?.[0];
    if (!f || !api?.importSound) return;
    const bytes = new Uint8Array(await f.arrayBuffer());
    const r = await api.importSound({ name: f.name, bytes, loopCue: /\.wav$/i.test(f.name) });
    msg.textContent = r.ok ? `Imported sound: ${r.sound}` : `Error: ${r.error}`;
  });
  const assetRow = el('div', 'row-wrap');
  assetRow.append(mdlBtn, mdlFile, sndBtn, sndFile);
  body.append(el('div', 'sub', ru ? 'Модели и звук' : 'Models & Audio'), assetRow);

  // Color Correction LUT Studio
  const ccSel = el('select');
  for (const k of Object.keys(CC_PRESETS)) {
    const o = el('option', '', k);
    o.value = k;
    ccSel.appendChild(o);
  }
  const ccApply = el('button', 'small', ru ? 'Превью в редакторе' : 'Preview LUT');
  const ccSave = el('button', 'small accent', ru ? 'Экспорт .raw LUT' : 'Export .raw LUT');
  const curCc = (): ColorCorrectionCfg => ({ ...(CC_PRESETS[ccSel.value] ?? CC_PRESETS.neutral) });
  ccApply.addEventListener('click', () => vp.setColorCorrection(ccSel.value === 'neutral' ? null : curCc()));
  ccSave.addEventListener('click', async () => {
    const r = await api?.saveColorCorrectionLut?.(curCc());
    msg.textContent = r?.ok ? `Saved LUT: ${r.filename}` : `Error: ${r?.error}`;
  });
  const ccRow = el('div', 'path');
  ccRow.append(ccSel, ccApply, ccSave);
  body.append(el('div', 'sub', ru ? 'Цветокоррекция (32×32×32 .raw LUT)' : 'Color Correction (32×32×32 .raw LUT)'), ccRow);

  // Skill Balance & Soundscape Quick Actions
  const cfgRow = el('div', 'row-wrap');
  for (const preset of ['classic', 'hardcore', 'horror'] as const) {
    const b = el('button', 'small', `skill.cfg: ${preset}`);
    b.addEventListener('click', async () => {
      const r = await api?.saveSkillCfg?.(SKILL_PRESETS[preset]);
      msg.textContent = r?.ok ? `Wrote ${r.path}` : `Error: ${r?.error}`;
    });
    cfgRow.appendChild(b);
  }
  const ssBtn = el('button', 'small', ru ? 'Создать soundscapes_custom.txt' : 'Write soundscapes_custom.txt');
  ssBtn.addEventListener('click', async () => {
    const r = await api?.saveSoundscapes?.('custom', [{ name: 'srcoop.indoor_hum', dsp: 1, loopSound: 'ambient/machines/fluorescent_hum_1.wav', loopVolume: 0.35 }]);
    msg.textContent = r?.ok ? `Wrote ${r.path}` : `Error: ${r?.error}`;
  });
  cfgRow.appendChild(ssBtn);
  const wpnBtn = el('button', 'small', ru ? 'weapon_pistol.txt' : 'Write weapon_pistol.txt');
  wpnBtn.addEventListener('click', async () => {
    const r = await api?.saveWeaponScript?.({
      classname: 'weapon_pistol',
      printName: 'Custom Pistol',
      bucket: 1,
      bucketPos: 0,
      clipSize: 18,
      defaultClip: 18,
      primaryAmmo: 'Pistol',
      damage: 12,
      viewmodel: 'models/weapons/v_pistol.mdl',
      playermodel: 'models/weapons/w_pistol.mdl',
      shootSound: 'Weapon_Pistol.Single'
    });
    msg.textContent = r?.ok ? `Wrote ${r.path}` : `Error: ${r?.error}`;
  });
  const capBtn = el('button', 'small', ru ? 'Субтитры (closecaption)' : 'Close Captions');
  capBtn.addEventListener('click', async () => {
    const r = await api?.saveCloseCaptions?.(ru ? 'russian' : 'english', [
      { token: 'SRCOOP.INTRO', text: ru ? 'Добро пожаловать в сектор.' : 'Welcome to the sector.', color: '#ffd166' }
    ]);
    msg.textContent = r?.ok ? `Wrote ${r.path}${r.compiled ? ' (compiled .dat)' : ''}` : `Error: ${r?.error}`;
  });
  cfgRow.append(wpnBtn, capBtn);
  body.append(el('div', 'sub', ru ? 'Скрипты и баланс мода' : 'Mod Scripts & Balance'), cfgRow);

  // Campaign Graph & Batch Compile
  const campBtn = el('button', 'accent', ru ? 'Показать граф кампании' : 'Load Campaign Graph');
  const batchBtn = el('button', '', ru ? 'Собрать все карты (Batch Compile)' : 'Batch Compile All Maps');
  const campBox = el('pre', 'help');
  campBox.style.maxHeight = '140px';
  campBox.style.overflow = 'auto';
  campBtn.addEventListener('click', async () => {
    const nodes = (await api?.getCampaignGraph?.()) ?? [];
    campBox.textContent = nodes.length
      ? nodes.map((n) => `${n.chapter ? `[Ch ${n.chapter}] ` : ''}${n.name} (${n.hasBsp ? 'BSP' : 'src only'})${n.links.length ? ' -> ' + n.links.map((l) => `${l.targetMap}${l.valid ? '' : ' [MISSING]'}`).join(', ') : ''}`).join('\n')
      : ru ? 'Нет карт в проекте.' : 'No project maps found.';
  });
  batchBtn.addEventListener('click', async () => {
    msg.textContent = ru ? 'Пакетная компиляция запущена...' : 'Batch compiling all maps...';
    const r = await api?.batchCompile?.();
    msg.textContent = r ? `Batch done: ${r.results.filter((x) => x.ok).length}/${r.results.length} OK` : 'Unavailable';
  });
  const campRow = el('div', 'row-wrap');
  campRow.append(campBtn, batchBtn);
  body.append(el('div', 'sub', ru ? 'Кампания и пакетная компиляция' : 'Campaign Flow & Batch Compile'), campRow, campBox);

  // Unused helper guard
  void makeRow;
}

export const _unusedStudioKeep: V3 = [0, 0, 0];
