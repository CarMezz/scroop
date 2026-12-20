import {
  buildDialogEntities,
  cleanTokenId,
  CrosshairStyle,
  DEFAULT_HUD_PANELS,
  defaultModGui,
  GUI_THEME_PRESETS,
  GuiDialogCard,
  GuiFontFamily,
  GuiSaveImage,
  GuiThemePresetId,
  MENU_COMMAND_PRESETS,
  ModGuiConfig,
  normalizeModGui,
  parseSourceCoord,
  formatSourceCoord
} from '../shared/gui';
import { closeBtn, copyText, h, makeModal, t } from './ui';
import type { Viewport } from './viewport';

export interface GuiStudioController {
  open(): void;
  isOpen(): boolean;
  getConfig(): ModGuiConfig;
  reloadFromMod(): Promise<void>;
}

interface GuiStudioHooks {
  onApply: (gui: ModGuiConfig) => void;
  onTestDialog: (card: GuiDialogCard, gui: ModGuiConfig) => void;
  onLog: (msg: string) => void;
}

const DRAFT_KEY = 'srcoop_gui_draft_v1';
const HUD_W = 640;
const HUD_H = 480;

function readFileAsDataUrl(file: File, maxDim = 512): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
        const tw = Math.max(16, Math.round(img.width * scale));
        const th = Math.max(16, Math.round(img.height * scale));
        const c = document.createElement('canvas');
        c.width = tw;
        c.height = th;
        c.getContext('2d')!.drawImage(img, 0, 0, tw, th);
        resolve(c.toDataURL('image/png'));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function dataUrlToRgba(dataUrl: string | undefined, maxDim = 512): Promise<GuiSaveImage | undefined> {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(undefined);
    img.onload = () => {
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
      const w = Math.max(16, Math.round(img.width * scale));
      const hgt = Math.max(16, Math.round(img.height * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = hgt;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0, w, hgt);
      const id = ctx.getImageData(0, 0, w, hgt);
      resolve({ w, h: hgt, rgba: new Uint8Array(id.data) });
    };
    img.src = dataUrl;
  });
}

function makeField(label: string, control: HTMLElement): HTMLElement {
  const row = h('div', 'gui-field');
  const sp = h('span', '', label);
  row.append(sp, control);
  return row;
}

function makeInput(val: string, onChange: (v: string) => void, placeholder = ''): HTMLInputElement {
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.value = val;
  if (placeholder) inp.placeholder = placeholder;
  inp.addEventListener('input', () => onChange(inp.value));
  return inp;
}

function makeColor(val: string, onChange: (v: string) => void): HTMLInputElement {
  const inp = document.createElement('input');
  inp.type = 'color';
  inp.value = /^#[0-9a-f]{6}$/i.test(val) ? val : '#ffcc33';
  inp.addEventListener('input', () => onChange(inp.value));
  return inp;
}

function makeFileBtn(label: string, onPick: (dataUrl: string) => void, maxDim = 512): HTMLElement {
  const wrap = h('label', 'gui-file-btn');
  const sp = h('span', '', label);
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/png,image/jpeg,image/webp';
  inp.hidden = true;
  inp.addEventListener('change', () => {
    const f = inp.files?.[0];
    if (!f) return;
    void readFileAsDataUrl(f, maxDim)
      .then((url) => onPick(url))
      .catch(() => {});
    inp.value = '';
  });
  wrap.append(sp, inp);
  return wrap;
}

type StudioTab = 'menu' | 'theme' | 'hud' | 'brand' | 'dialogs';

export function initGuiStudio(
  vp: Viewport,
  openModal: (id: string) => void,
  hooks: GuiStudioHooks
): GuiStudioController {
  const parts = makeModal('gui-modal', 'huge');
  parts.title.textContent = t('Source GUI Studio (Menu / Theme / HUD / Dialogs)', 'Студия GUI для Source (Меню / Тема / HUD / Диалоги)');

  let gui: ModGuiConfig = (() => {
    try {
      const saved = localStorage.getItem(DRAFT_KEY);
      if (saved) return normalizeModGui(JSON.parse(saved));
    } catch {
      /* ignore */
    }
    return defaultModGui();
  })();

  let tab: StudioTab = 'menu';
  let selMenuIdx = 0;
  let selHudId = 'HudHealth';
  let selDlgIdx = 0;
  let donorInfo = '';

  const tabBar = h('div', 'gui-tabs');
  const mainArea = h('div', 'gui-main');
  const statusBar = h('div', 'hint tight');
  parts.body.append(tabBar, mainArea, statusBar);

  const btnApplyF6 = h('button', '', t('Apply to F6', 'Применить в F6'));
  const btnExportJson = h('button', '', t('Copy JSON', 'Коп. JSON'));
  const btnSaveMod = h('button', 'accent', t('Save to Mod', 'Сохранить в мод'));
  parts.btns.append(btnApplyF6, btnExportJson, btnSaveMod);
  closeBtn(parts);

  const persistDraft = (): void => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(gui));
    } catch {
      /* quota exceeded if huge images */
    }
    hooks.onApply(gui);
  };

  const renderTabs = (): void => {
    tabBar.replaceChildren();
    const defs: [StudioTab, string][] = [
      ['menu', t('Main Menu', 'Главное меню')],
      ['theme', t('Theme & Colors', 'Тема и цвета')],
      ['hud', t('HUD Layout (Drag)', 'Раскладка HUD')],
      ['brand', t('Branding & Loading', 'Лого и загрузка')],
      ['dialogs', t('Dialogs & Choices', 'Диалоги и выбор')]
    ];
    for (const [id, lbl] of defs) {
      const b = h('button', tab === id ? 'on' : '', lbl);
      b.addEventListener('click', () => {
        tab = id;
        renderAll();
      });
      tabBar.append(b);
    }
    const info = h('span', 'gui-donor-info', donorInfo);
    tabBar.append(info);
  };

  const renderMenuTab = (): void => {
    const preview = h('div', 'gui-preview gui-menu-preview');
    preview.style.backgroundColor = gui.theme.bg;
    preview.style.color = gui.theme.fg;
    preview.style.fontFamily = `${gui.theme.fontFamily}, sans-serif`;
    if (gui.branding.bgDataUrl) {
      preview.style.backgroundImage = `linear-gradient(90deg, rgba(0,0,0,0.68), rgba(0,0,0,0.18)), url(${gui.branding.bgDataUrl})`;
      preview.style.backgroundSize = 'cover';
      preview.style.backgroundPosition = 'center';
    }
    const col = h('div', 'gui-menu-col');
    if (gui.branding.showLogo) {
      if (gui.branding.logoDataUrl) {
        const img = document.createElement('img');
        img.src = gui.branding.logoDataUrl;
        img.className = 'gui-logo-img';
        col.append(img);
      } else {
        const lt = h('div', 'gui-logo-text', gui.branding.logoText || 'MY MOD');
        lt.style.color = gui.theme.accent;
        col.append(lt);
      }
    }
    gui.menu.forEach((item, idx) => {
      const btn = h('div', `gui-menu-btn${idx === selMenuIdx ? ' sel' : ''}`, item.label || '(empty)');
      btn.style.background = idx === selMenuIdx ? gui.theme.buttonHoverBg : gui.theme.buttonBg;
      btn.style.color = idx === selMenuIdx ? gui.theme.accent : gui.theme.fg;
      btn.style.borderColor = idx === selMenuIdx ? gui.theme.accent : 'transparent';
      if (item.onlyInGame) {
        const tag = h('span', 'gui-tag', 'in-game');
        btn.append(tag);
      }
      btn.addEventListener('click', () => {
        selMenuIdx = idx;
        renderAll();
      });
      col.append(btn);
    });
    preview.append(col);

    const side = h('div', 'gui-side');
    side.append(h('div', 'gui-sec-title', t('GameMenu.res Buttons', 'Кнопки GameMenu.res')));
    const addRow = h('div', 'gui-row');
    const btnAdd = h('button', 'small accent', t('+ Button', '+ Кнопка'));
    btnAdd.addEventListener('click', () => {
      gui.menu.push({ id: `btn_${gui.menu.length + 1}`, label: 'Custom Button', command: 'OpenOptionsDialog' });
      selMenuIdx = gui.menu.length - 1;
      persistDraft();
      renderAll();
    });
    const btnReset = h('button', 'small', t('Reset', 'Сброс'));
    btnReset.addEventListener('click', () => {
      gui.menu = defaultModGui(gui.branding.logoText).menu;
      selMenuIdx = 0;
      persistDraft();
      renderAll();
    });
    addRow.append(btnAdd, btnReset);
    side.append(addRow);

    const item = gui.menu[selMenuIdx];
    if (item) {
      const lblIn = makeInput(item.label, (v) => {
        item.label = v;
        persistDraft();
        renderMenuPreviewOnly(preview);
      });
      const cmdIn = makeInput(item.command, (v) => {
        item.command = v;
        persistDraft();
      });
      const presetSel = document.createElement('select');
      const opt0 = document.createElement('option');
      opt0.value = '';
      opt0.textContent = t('— pick preset —', '— выбрать команду —');
      presetSel.append(opt0);
      for (const p of MENU_COMMAND_PRESETS) {
        const o = document.createElement('option');
        o.value = p.command;
        o.textContent = `${p.label} (${p.command})`;
        presetSel.append(o);
      }
      presetSel.addEventListener('change', () => {
        if (!presetSel.value) return;
        item.command = presetSel.value;
        cmdIn.value = presetSel.value;
        persistDraft();
      });
      const chkInGame = document.createElement('input');
      chkInGame.type = 'checkbox';
      chkInGame.checked = !!item.onlyInGame;
      chkInGame.addEventListener('change', () => {
        item.onlyInGame = chkInGame.checked || undefined;
        persistDraft();
        renderAll();
      });
      const chkNotInGame = document.createElement('input');
      chkNotInGame.type = 'checkbox';
      chkNotInGame.checked = !!item.notInGame;
      chkNotInGame.addEventListener('change', () => {
        item.notInGame = chkNotInGame.checked || undefined;
        persistDraft();
      });
      const moveRow = h('div', 'gui-row');
      const up = h('button', 'small', '↑');
      const dn = h('button', 'small', '↓');
      const del = h('button', 'small danger', t('Delete', 'Удалить'));
      up.disabled = selMenuIdx <= 0;
      dn.disabled = selMenuIdx >= gui.menu.length - 1;
      up.addEventListener('click', () => {
        [gui.menu[selMenuIdx - 1], gui.menu[selMenuIdx]] = [gui.menu[selMenuIdx], gui.menu[selMenuIdx - 1]];
        selMenuIdx--;
        persistDraft();
        renderAll();
      });
      dn.addEventListener('click', () => {
        [gui.menu[selMenuIdx + 1], gui.menu[selMenuIdx]] = [gui.menu[selMenuIdx], gui.menu[selMenuIdx + 1]];
        selMenuIdx++;
        persistDraft();
        renderAll();
      });
      del.addEventListener('click', () => {
        gui.menu.splice(selMenuIdx, 1);
        selMenuIdx = Math.max(0, selMenuIdx - 1);
        persistDraft();
        renderAll();
      });
      moveRow.append(up, dn, del);
      side.append(
        makeField(t('Label', 'Текст'), lblIn),
        makeField(t('Preset', 'Шаблон'), presetSel),
        makeField(t('Command', 'Команда'), cmdIn),
        makeField(t('Only in game', 'Только в игре'), chkInGame),
        makeField(t('Only main menu', 'Только в меню'), chkNotInGame),
        moveRow
      );
    }
    const hint = h(
      'div',
      'hint tight',
      t(
        'Saves directly to resource/GameMenu.res and UTF-16LE localization tokens. Custom commands use Source "engine <cmd>".',
        'Пишется в resource/GameMenu.res и UTF-16LE токены локализации. Свои команды работают через "engine <cmd>".'
      )
    );
    side.append(hint);
    mainArea.append(preview, side);
  };

  const renderMenuPreviewOnly = (preview: HTMLElement): void => {
    const btns = preview.querySelectorAll('.gui-menu-btn');
    btns.forEach((b, idx) => {
      const it = gui.menu[idx];
      if (!it) return;
      b.firstChild && (b.firstChild.textContent = it.label || '(empty)');
    });
  };

  const renderThemeTab = (): void => {
    const preview = h('div', 'gui-preview gui-theme-preview');
    preview.style.background = `linear-gradient(135deg, ${gui.theme.bg}, ${gui.theme.panelBg})`;
    preview.style.color = gui.theme.fg;
    preview.style.fontFamily = `${gui.theme.fontFamily}, sans-serif`;

    const card = h('div', 'gui-sample-card');
    card.style.background = gui.theme.panelBg;
    card.style.borderColor = gui.theme.accent;
    const ttl = h('div', 'gui-sample-title', gui.branding.logoText || 'MOD THEME');
    ttl.style.color = gui.theme.accent;
    const txt = h('div', 'gui-sample-txt', t('Preview of SourceScheme / ClientScheme buttons, HUD counters and crosshair.', 'Превью кнопок SourceScheme / ClientScheme, HUD и прицела.'));
    const b1 = h('span', 'gui-sample-btn', t('Normal Button', 'Обычная'));
    b1.style.background = gui.theme.buttonBg;
    b1.style.color = gui.theme.fg;
    const b2 = h('span', 'gui-sample-btn', t('Hover / Active', 'Активная'));
    b2.style.background = gui.theme.buttonHoverBg;
    b2.style.color = gui.theme.accent;
    const b3 = h('span', 'gui-sample-btn', t('Danger / Damage', 'Урон'));
    b3.style.background = gui.theme.danger;
    b3.style.color = '#fff';
    const hudRow = h('div', 'gui-sample-hud');
    const hpBox = h('span', 'gui-hud-badge', 'HP 100');
    hpBox.style.color = gui.theme.accent;
    hpBox.style.borderColor = gui.theme.accent;
    hpBox.style.fontSize = `${Math.min(26, gui.theme.hudFontSize)}px`;
    const suitBox = h('span', 'gui-hud-badge', 'SUIT 45');
    suitBox.style.color = gui.theme.fg;
    suitBox.style.borderColor = gui.theme.buttonHoverBg;
    suitBox.style.fontSize = `${Math.min(26, gui.theme.hudFontSize)}px`;
    hudRow.append(hpBox, suitBox);
    const chBox = h('div', `gui-sample-cross cross-${gui.theme.crosshairStyle}`);
    chBox.style.setProperty('--ch-color', gui.theme.crosshairColor);
    const rowBtns = h('div', 'gui-row');
    rowBtns.append(b1, b2, b3);
    card.append(ttl, txt, rowBtns, hudRow, chBox);
    preview.append(card);

    const side = h('div', 'gui-side');
    side.append(h('div', 'gui-sec-title', t('Presets', 'Пресеты')));
    const presetsWrap = h('div', 'gui-presets');
    for (const [id, p] of Object.entries(GUI_THEME_PRESETS) as [Exclude<GuiThemePresetId, 'custom'>, typeof GUI_THEME_PRESETS.hl2][]) {
      const b = h('button', `small${gui.theme.preset === id ? ' accent' : ''}`, id.toUpperCase());
      b.style.borderLeft = `4px solid ${p.accent}`;
      b.addEventListener('click', () => {
        gui.theme = { preset: id, ...p };
        persistDraft();
        renderAll();
      });
      presetsWrap.append(b);
    }
    side.append(presetsWrap);

    const colorKeys: [keyof typeof GUI_THEME_PRESETS.hl2, string][] = [
      ['accent', t('Accent / HUD', 'Акцент / HUD')],
      ['fg', t('Text Color', 'Цвет текста')],
      ['bg', t('Background', 'Фон')],
      ['panelBg', t('Panel Bg', 'Фон панелей')],
      ['buttonBg', t('Button Bg', 'Кнопка')],
      ['buttonHoverBg', t('Button Hover', 'Наведение')],
      ['danger', t('Danger / Low HP', 'Урон / Критично')],
      ['crosshairColor', t('Crosshair', 'Цвет прицела')]
    ];
    for (const [k, label] of colorKeys) {
      side.append(
        makeField(
          label,
          makeColor(String(gui.theme[k]), (v) => {
            (gui.theme as unknown as Record<string, string | number>)[k] = v;
            gui.theme.preset = 'custom';
            persistDraft();
            renderAll();
          })
        )
      );
    }
    const fontSel = document.createElement('select');
    for (const f of ['Tahoma', 'Verdana', 'Segoe UI', 'Consolas', 'Arial'] as GuiFontFamily[]) {
      const o = document.createElement('option');
      o.value = f;
      o.textContent = f;
      if (gui.theme.fontFamily === f) o.selected = true;
      fontSel.append(o);
    }
    fontSel.addEventListener('change', () => {
      gui.theme.fontFamily = fontSel.value as GuiFontFamily;
      persistDraft();
      renderAll();
    });
    const sizeIn = document.createElement('input');
    sizeIn.type = 'range';
    sizeIn.min = '12';
    sizeIn.max = '32';
    sizeIn.value = String(gui.theme.hudFontSize);
    sizeIn.addEventListener('input', () => {
      gui.theme.hudFontSize = Number(sizeIn.value);
      persistDraft();
      renderAll();
    });
    const chSel = document.createElement('select');
    for (const s of ['brackets', 'dot', 'cross'] as CrosshairStyle[]) {
      const o = document.createElement('option');
      o.value = s;
      o.textContent = s;
      if (gui.theme.crosshairStyle === s) o.selected = true;
      chSel.append(o);
    }
    chSel.addEventListener('change', () => {
      gui.theme.crosshairStyle = chSel.value as CrosshairStyle;
      persistDraft();
      renderAll();
    });
    side.append(
      makeField(t('Font', 'Шрифт'), fontSel),
      makeField(t(`HUD Size (${gui.theme.hudFontSize})`, `Размер HUD (${gui.theme.hudFontSize})`), sizeIn),
      makeField(t('Crosshair Style', 'Форма прицела'), chSel),
      h(
        'div',
        'hint tight',
        t(
          'Patches color tokens in donor SourceScheme.res / ClientScheme.res (keeping every HL2 font & border intact).',
          'Патчит цвета в оригинальных SourceScheme.res / ClientScheme.res (сохраняя все шрифты и рамки HL2).'
        )
      )
    );
    mainArea.append(preview, side);
  };

  const renderHudTab = (): void => {
    const preview = h('div', 'gui-preview gui-hud-wrap');
    const stage = h('div', 'gui-hud-stage');
    stage.style.backgroundColor = '#1b2026';
    if (gui.branding.bgDataUrl) {
      stage.style.backgroundImage = `linear-gradient(rgba(0,0,0,0.45), rgba(0,0,0,0.55)), url(${gui.branding.bgDataUrl})`;
      stage.style.backgroundSize = 'cover';
    }
    const selBoxNodes = new Map<string, HTMLElement>();
    for (const p of gui.hud) {
      const x = parseSourceCoord(p.xpos, HUD_W);
      const y = parseSourceCoord(p.ypos, HUD_H);
      const node = h('div', `gui-hud-item${p.id === selHudId ? ' sel' : ''}${p.visible ? '' : ' off'}`);
      node.style.left = `${(x / HUD_W) * 100}%`;
      node.style.top = `${(y / HUD_H) * 100}%`;
      node.style.width = `${(p.wide / HUD_W) * 100}%`;
      node.style.height = `${(p.tall / HUD_H) * 100}%`;
      node.style.borderColor = p.id === selHudId ? gui.theme.accent : 'rgba(255,255,255,0.45)';
      node.style.color = gui.theme.accent;
      node.style.fontFamily = `${gui.theme.fontFamily}, sans-serif`;
      node.textContent = p.label;
      node.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        selHudId = p.id;
        const rect = stage.getBoundingClientRect();
        const startX = e.clientX;
        const startY = e.clientY;
        const origX = parseSourceCoord(p.xpos, HUD_W);
        const origY = parseSourceCoord(p.ypos, HUD_H);
        node.setPointerCapture(e.pointerId);
        const onMove = (ev: PointerEvent): void => {
          const dx = ((ev.clientX - startX) / Math.max(1, rect.width)) * HUD_W;
          const dy = ((ev.clientY - startY) / Math.max(1, rect.height)) * HUD_H;
          const nx = Math.max(0, Math.min(HUD_W - p.wide, Math.round((origX + dx) / 4) * 4));
          const ny = Math.max(0, Math.min(HUD_H - p.tall, Math.round((origY + dy) / 4) * 4));
          const ax = p.xpos.startsWith('r') ? 'r' : p.xpos.startsWith('c') ? 'c' : 'l';
          const ay = p.ypos.startsWith('r') ? 'r' : p.ypos.startsWith('c') ? 'c' : 'l';
          p.xpos = formatSourceCoord(nx, HUD_W, ax);
          p.ypos = formatSourceCoord(ny, HUD_H, ay);
          node.style.left = `${(nx / HUD_W) * 100}%`;
          node.style.top = `${(ny / HUD_H) * 100}%`;
        };
        const onUp = (): void => {
          node.removeEventListener('pointermove', onMove);
          node.removeEventListener('pointerup', onUp);
          persistDraft();
          renderAll();
        };
        node.addEventListener('pointermove', onMove);
        node.addEventListener('pointerup', onUp);
      });
      selBoxNodes.set(p.id, node);
      stage.append(node);
    }
    preview.append(stage);

    const side = h('div', 'gui-side');
    side.append(h('div', 'gui-sec-title', t('HudLayout.res (640x480 Virtual)', 'HudLayout.res (640×480)')));
    const sel = document.createElement('select');
    for (const p of gui.hud) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = `${p.label} (${p.id})`;
      if (p.id === selHudId) o.selected = true;
      sel.append(o);
    }
    sel.addEventListener('change', () => {
      selHudId = sel.value;
      renderAll();
    });
    side.append(makeField(t('Panel', 'Элемент'), sel));

    const p = gui.hud.find((x) => x.id === selHudId);
    if (p) {
      const chkVis = document.createElement('input');
      chkVis.type = 'checkbox';
      chkVis.checked = p.visible;
      chkVis.addEventListener('change', () => {
        p.visible = chkVis.checked;
        persistDraft();
        renderAll();
      });
      side.append(
        makeField(t('Visible', 'Видим'), chkVis),
        makeField('xpos', makeInput(p.xpos, (v) => { p.xpos = v; persistDraft(); const n = selBoxNodes.get(p.id); if (n) n.style.left = `${(parseSourceCoord(v, HUD_W) / HUD_W) * 100}%`; })),
        makeField('ypos', makeInput(p.ypos, (v) => { p.ypos = v; persistDraft(); const n = selBoxNodes.get(p.id); if (n) n.style.top = `${(parseSourceCoord(v, HUD_H) / HUD_H) * 100}%`; })),
        makeField('wide', makeInput(String(p.wide), (v) => { const n = Number(v); if (n > 8) { p.wide = n; persistDraft(); } })),
        makeField('tall', makeInput(String(p.tall), (v) => { const n = Number(v); if (n > 8) { p.tall = n; persistDraft(); } }))
      );
    }
    const btnReset = h('button', 'small', t('Reset HL2 Defaults', 'Сброс как в HL2'));
    btnReset.addEventListener('click', () => {
      gui.hud = DEFAULT_HUD_PANELS.map((x) => ({ ...x }));
      persistDraft();
      renderAll();
    });
    side.append(
      btnReset,
      h(
        'div',
        'hint tight',
        t(
          'Drag any panel directly on the 640x480 stage. Uses real Source r/c anchors (r=from right/bottom, c=from center). Applied live in F6 Playtest.',
          'Перетаскивайте панели прямо по сетке 640×480. Поддерживает r/c якоря Source (r=от края, c=от центра). Сразу работает в F6.'
        )
      )
    );
    mainArea.append(preview, side);
  };

  const renderBrandTab = (): void => {
    const preview = h('div', 'gui-preview gui-brand-preview');
    const bgCard = h('div', 'gui-brand-box');
    bgCard.style.backgroundColor = gui.theme.bg;
    if (gui.branding.bgDataUrl) {
      bgCard.style.backgroundImage = `url(${gui.branding.bgDataUrl})`;
      bgCard.style.backgroundSize = 'cover';
      bgCard.style.backgroundPosition = 'center';
    }
    const bLabel = h('div', 'gui-brand-cap', t('Menu Background (background01.vtf)', 'Фон меню (background01.vtf)'));
    bgCard.append(bLabel);
    if (gui.branding.showLogo) {
      if (gui.branding.logoDataUrl) {
        const img = document.createElement('img');
        img.src = gui.branding.logoDataUrl;
        img.className = 'gui-logo-img';
        bgCard.append(img);
      } else {
        const lt = h('div', 'gui-logo-text', gui.branding.logoText || 'MY MOD');
        lt.style.color = gui.theme.accent;
        bgCard.append(lt);
      }
    }
    const loadCard = h('div', 'gui-brand-box');
    loadCard.style.backgroundColor = gui.theme.panelBg;
    if (gui.branding.loadingDataUrl) {
      loadCard.style.backgroundImage = `linear-gradient(rgba(0,0,0,0.5), rgba(0,0,0,0.65)), url(${gui.branding.loadingDataUrl})`;
      loadCard.style.backgroundSize = 'cover';
      loadCard.style.backgroundPosition = 'center';
    }
    const lBox = h('div', 'gui-loading-mock');
    lBox.style.borderColor = gui.theme.accent;
    const lt2 = h('div', '', gui.branding.loadingTitle || 'Loading...');
    lt2.style.color = gui.theme.accent;
    const lTip = h('div', 'hint', gui.branding.loadingTip || '');
    const bar = h('div', 'gui-loading-bar');
    const fill = h('div', 'gui-loading-fill');
    fill.style.background = gui.theme.accent;
    bar.append(fill);
    lBox.append(lt2, bar, lTip);
    loadCard.append(h('div', 'gui-brand-cap', t('Loading Dialog (srcoop_loading.vtf)', 'Экран загрузки (srcoop_loading.vtf)')), lBox);
    preview.append(bgCard, loadCard);

    const side = h('div', 'gui-side');
    side.append(h('div', 'gui-sec-title', t('Mod Branding Assets', 'Оформление мода')));
    const chkLogo = document.createElement('input');
    chkLogo.type = 'checkbox';
    chkLogo.checked = gui.branding.showLogo;
    chkLogo.addEventListener('change', () => {
      gui.branding.showLogo = chkLogo.checked;
      persistDraft();
      renderAll();
    });
    const chkLoad = document.createElement('input');
    chkLoad.type = 'checkbox';
    chkLoad.checked = gui.branding.writeLoadingRes;
    chkLoad.addEventListener('change', () => {
      gui.branding.writeLoadingRes = chkLoad.checked;
      persistDraft();
    });
    const logoRow = h('div', 'gui-row');
    logoRow.append(
      makeFileBtn(t('Upload Logo...', 'Загрузить лого...'), (url) => { gui.branding.logoDataUrl = url; persistDraft(); renderAll(); }, 512),
      (() => { const b = h('button', 'small', '×'); b.addEventListener('click', () => { delete gui.branding.logoDataUrl; persistDraft(); renderAll(); }); return b; })()
    );
    const bgRow = h('div', 'gui-row');
    bgRow.append(
      makeFileBtn(t('Upload Menu BG...', 'Фон меню...'), (url) => { gui.branding.bgDataUrl = url; persistDraft(); renderAll(); }, 512),
      (() => { const b = h('button', 'small', '×'); b.addEventListener('click', () => { delete gui.branding.bgDataUrl; persistDraft(); renderAll(); }); return b; })()
    );
    const ldRow = h('div', 'gui-row');
    ldRow.append(
      makeFileBtn(t('Upload Loading Art...', 'Арт загрузки...'), (url) => { gui.branding.loadingDataUrl = url; persistDraft(); renderAll(); }, 512),
      (() => { const b = h('button', 'small', '×'); b.addEventListener('click', () => { delete gui.branding.loadingDataUrl; persistDraft(); renderAll(); }); return b; })()
    );
    side.append(
      makeField(t('Show Logo', 'Показывать лого'), chkLogo),
      makeField(t('Logo Title', 'Название'), makeInput(gui.branding.logoText, (v) => { gui.branding.logoText = v; persistDraft(); renderAll(); })),
      logoRow,
      bgRow,
      makeField(t('Loading Title', 'Заголовок загрузки'), makeInput(gui.branding.loadingTitle, (v) => { gui.branding.loadingTitle = v; persistDraft(); })),
      makeField(t('Loading Tip', 'Подсказка'), makeInput(gui.branding.loadingTip, (v) => { gui.branding.loadingTip = v; persistDraft(); })),
      ldRow,
      makeField(t('Export LoadingDialog.res', 'Писать LoadingDialog.res'), chkLoad),
      h(
        'div',
        'hint tight',
        t(
          'Uploaded PNG/JPG images are encoded straight into valid VTF v7.2 + UnlitGeneric .vmt files when you click Save to Mod.',
          'PNG/JPG автоматически кодируются в валидные VTF v7.2 + .vmt при нажатии «Сохранить в мод».'
        )
      )
    );
    mainArea.append(preview, side);
  };

  const renderDialogsTab = (): void => {
    const card = gui.dialogs[selDlgIdx];
    const preview = h('div', 'gui-preview gui-dlg-preview');
    preview.style.background = `linear-gradient(160deg, #1b222c, #0f1318)`;
    if (card) {
      const box = h('div', `gui-dlg-box pos-${card.position}`);
      box.style.background = gui.theme.panelBg;
      box.style.borderColor = card.accentColor ?? gui.theme.accent;
      box.style.color = gui.theme.fg;
      box.style.fontFamily = `${gui.theme.fontFamily}, sans-serif`;
      if (card.portraitDataUrl) {
        const pImg = document.createElement('img');
        pImg.src = card.portraitDataUrl;
        pImg.className = 'gui-dlg-portrait';
        pImg.style.borderColor = card.accentColor ?? gui.theme.accent;
        box.append(pImg);
      }
      const body = h('div', 'gui-dlg-body');
      const spk = h('div', 'gui-dlg-speaker', card.speaker || 'NPC');
      spk.style.color = card.accentColor ?? gui.theme.accent;
      const txt = h('div', 'gui-dlg-text', card.text);
      body.append(spk, txt);
      if (card.choices.length) {
        const chWrap = h('div', 'gui-dlg-choices');
        card.choices.forEach((c, ci) => {
          const cb = h('div', 'gui-dlg-choice', `${ci + 1}. ${c.label}`);
          cb.style.background = gui.theme.buttonBg;
          cb.style.borderColor = card.accentColor ?? gui.theme.accent;
          chWrap.append(cb);
        });
        body.append(chWrap);
      }
      box.append(body);
      preview.append(box);
    }

    const side = h('div', 'gui-side');
    side.append(h('div', 'gui-sec-title', t('Dialog Cards (F6 + HL2 game_text)', 'Диалоги (F6 + HL2 game_text)')));
    const sel = document.createElement('select');
    gui.dialogs.forEach((d, idx) => {
      const o = document.createElement('option');
      o.value = String(idx);
      o.textContent = `${d.speaker}: ${d.title} (${d.id})`;
      if (idx === selDlgIdx) o.selected = true;
      sel.append(o);
    });
    sel.addEventListener('change', () => {
      selDlgIdx = Number(sel.value) || 0;
      renderAll();
    });
    const topRow = h('div', 'gui-row');
    const bAdd = h('button', 'small accent', t('+ Dialog', '+ Диалог'));
    bAdd.addEventListener('click', () => {
      gui.dialogs.push({
        id: `dlg_${gui.dialogs.length + 1}`,
        title: `Dialog ${gui.dialogs.length + 1}`,
        speaker: 'SCIENTIST',
        text: 'Watch the telemetry readings.',
        accentColor: gui.theme.accent,
        position: 'bottom',
        holdTime: 6,
        typewriter: true,
        choices: []
      });
      selDlgIdx = gui.dialogs.length - 1;
      persistDraft();
      renderAll();
    });
    const bDel = h('button', 'small danger', t('Delete', 'Удалить'));
    bDel.disabled = gui.dialogs.length === 0;
    bDel.addEventListener('click', () => {
      gui.dialogs.splice(selDlgIdx, 1);
      selDlgIdx = Math.max(0, selDlgIdx - 1);
      persistDraft();
      renderAll();
    });
    topRow.append(bAdd, bDel);
    side.append(makeField(t('Card', 'Карточка'), sel), topRow);

    if (card) {
      const ta = document.createElement('textarea');
      ta.rows = 3;
      ta.value = card.text;
      ta.addEventListener('input', () => { card.text = ta.value; persistDraft(); });
      const posSel = document.createElement('select');
      for (const pos of ['bottom', 'center', 'top'] as const) {
        const o = document.createElement('option');
        o.value = pos;
        o.textContent = pos;
        if (card.position === pos) o.selected = true;
        posSel.append(o);
      }
      posSel.addEventListener('change', () => {
        card.position = posSel.value as 'bottom' | 'center' | 'top';
        persistDraft();
        renderAll();
      });
      const chkType = document.createElement('input');
      chkType.type = 'checkbox';
      chkType.checked = card.typewriter;
      chkType.addEventListener('change', () => { card.typewriter = chkType.checked; persistDraft(); });
      const portRow = h('div', 'gui-row');
      portRow.append(
        makeFileBtn(t('Portrait...', 'Портрет...'), (url) => { card.portraitDataUrl = url; persistDraft(); renderAll(); }, 160),
        (() => { const b = h('button', 'small', '×'); b.addEventListener('click', () => { delete card.portraitDataUrl; persistDraft(); renderAll(); }); return b; })()
      );
      side.append(
        makeField('ID', makeInput(card.id, (v) => { card.id = cleanTokenId(v).toLowerCase(); persistDraft(); })),
        makeField(t('Speaker', 'Имя'), makeInput(card.speaker, (v) => { card.speaker = v; persistDraft(); })),
        makeField(t('Text', 'Текст'), ta),
        makeField(t('Accent', 'Цвет'), makeColor(card.accentColor ?? gui.theme.accent, (v) => { card.accentColor = v; persistDraft(); renderAll(); })),
        makeField(t('Position', 'Позиция'), posSel),
        makeField(t('Hold (sec)', 'Длительность'), makeInput(String(card.holdTime), (v) => { const n = Number(v); if (n >= 1) { card.holdTime = n; persistDraft(); } })),
        makeField(t('Typewriter', 'Печатн. машинка'), chkType),
        portRow
      );

      side.append(h('div', 'gui-sec-title', t('Choices (F6 I/O targets)', 'Варианты ответа (F6 I/O)')));
      card.choices.forEach((ch, ci) => {
        const cr = h('div', 'gui-row');
        const li = makeInput(ch.label, (v) => { ch.label = v; persistDraft(); }, t('Choice text', 'Текст ответа'));
        const ti = makeInput(ch.target, (v) => { ch.target = v; persistDraft(); }, 'targetname');
        const xBtn = h('button', 'small', '×');
        xBtn.addEventListener('click', () => { card.choices.splice(ci, 1); persistDraft(); renderAll(); });
        cr.append(li, ti, xBtn);
        side.append(cr);
      });
      if (card.choices.length < 4) {
        const bCh = h('button', 'small', t('+ Choice', '+ Вариант'));
        bCh.addEventListener('click', () => { card.choices.push({ label: 'Continue', target: '' }); persistDraft(); renderAll(); });
        side.append(bCh);
      }

      const actRow = h('div', 'gui-row');
      const bTest = h('button', 'small accent', t('Test in F6', 'Тест в F6'));
      bTest.addEventListener('click', () => {
        persistDraft();
        parts.modal.hidden = true;
        hooks.onTestDialog(card, gui);
      });
      const bIns = h('button', 'small', t('Insert game_text', 'Вставить game_text'));
      bIns.addEventListener('click', () => {
        const ents = buildDialogEntities(card, [0, 0, 0], gui.theme);
        vp.addEntity('game_text', ents[0].props);
        statusBar.textContent = t(
          `Inserted game_text "dlg_${card.id}" at camera target.`,
          `Вставлен game_text "dlg_${card.id}" в точку камеры.`
        );
      });
      actRow.append(bTest, bIns);
      side.append(actRow);
    }
    side.append(
      h(
        'div',
        'hint tight',
        t(
          'In F6 Playtest you get full visual-novel dialogs with portraits & clickable choices. In vanilla HL2 without C++, dialogs export cleanly as scripts/titles.txt + UTF-16LE tokens + game_text entities.',
          'В F6 работают полноценные диалоги с портретами и кликабельным выбором. В чистом HL2 без C++ они выгружаются в scripts/titles.txt, UTF-16LE токены и game_text.'
        )
      )
    );
    mainArea.append(preview, side);
  };

  const renderAll = (): void => {
    renderTabs();
    mainArea.replaceChildren();
    if (tab === 'menu') renderMenuTab();
    else if (tab === 'theme') renderThemeTab();
    else if (tab === 'hud') renderHudTab();
    else if (tab === 'brand') renderBrandTab();
    else renderDialogsTab();
  };

  const reloadFromMod = async (): Promise<void> => {
    if (!window.api?.guiLoad) return;
    try {
      const res = await window.api.guiLoad();
      if (res.gui) {
        gui = res.gui;
        hooks.onApply(gui);
      }
      donorInfo = res.hasDonorSchemes && res.hasDonorHudLayout
        ? t('Donor HL2 .res detected', 'Найдены базовые .res HL2')
        : t('No donor .res (safe mode)', 'Нет базовых .res (безопасный режим)');
      renderAll();
    } catch {
      /* ignore */
    }
  };

  btnApplyF6.addEventListener('click', () => {
    persistDraft();
    statusBar.textContent = t('Applied theme, HUD layout & dialogs to F6 Playtest.', 'Тема, HUD и диалоги применены в F6 Playtest.');
  });
  btnExportJson.addEventListener('click', () => {
    void copyText(JSON.stringify(gui, null, 2)).then((ok) => {
      statusBar.textContent = ok
        ? t('Copied ModGuiConfig JSON to clipboard.', 'JSON конфигурации GUI скопирован в буфер.')
        : t('Copy failed.', 'Не удалось скопировать.');
    });
  });
  btnSaveMod.addEventListener('click', () => {
    persistDraft();
    if (!window.api?.guiSave) {
      statusBar.textContent = t('Desktop app required to write .res/.vtf files into a mod.', 'Запись .res/.vtf файлов в мод доступна в десктопной сборке.');
      return;
    }
    statusBar.textContent = t('Saving .res / .vtf / localization files...', 'Сохраняю .res / .vtf / локализацию...');
    void (async () => {
      const [logo, bg, loading] = await Promise.all([
        dataUrlToRgba(gui.branding.logoDataUrl, 512),
        dataUrlToRgba(gui.branding.bgDataUrl, 512),
        dataUrlToRgba(gui.branding.loadingDataUrl, 512)
      ]);
      const res = await window.api!.guiSave!({ gui, images: { ...(logo ? { logo } : {}), ...(bg ? { bg } : {}), ...(loading ? { loading } : {}) } });
      statusBar.textContent = res.notes.join(' | ');
      hooks.onLog(`[gui] ${res.notes.join('\n[gui] ')}\n`);
    })();
  });

  return {
    open: () => {
      renderAll();
      openModal('gui-modal');
      void reloadFromMod();
    },
    isOpen: () => !parts.modal.hidden,
    getConfig: () => gui,
    reloadFromMod
  };
}
