import { parseTextMap, serializeTextMap, TextMapResult } from '../shared/textmap';
import { closeBtn, copyText, h, makeModal, t } from './ui';
import type { Viewport } from './viewport';

export interface TextModalController {
  open(): void;
  isOpen(): boolean;
  copySelection(): Promise<boolean>;
  copyMap(): Promise<boolean>;
}

/**
 * Lightweight SrcText import/export dialog (`Ctrl+J`).
 * Reuses the editor's standard `.modal` chrome so the interface stays familiar and unchanged.
 */
export function initTextModal(vp: Viewport, onChanged: (msg?: string) => void): TextModalController {
  const parts = makeModal('srctext-modal', 'wide');
  const hint = h('div', 'hint tight');
  const ta = document.createElement('textarea');
  ta.rows = 12;
  ta.spellcheck = false;
  ta.style.cssText = 'width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;resize:vertical;';
  const status = h('div', 'hint tight');
  const issues = h('div', 'hint tight');
  issues.style.cssText = 'max-height:110px;overflow:auto;font-family:monospace;font-size:11px;white-space:pre-wrap;';
  const centerLbl = h('label', 'chk');
  const centerChk = document.createElement('input');
  centerChk.type = 'checkbox';
  centerChk.checked = true;
  const centerTxt = h('span');
  centerLbl.append(centerChk, ' ', centerTxt);
  parts.body.append(hint, ta, status, issues, centerLbl);

  const btnCopySel = h('button', '');
  const btnCopyMap = h('button', '');
  const btnInsert = h('button', 'accent');
  parts.btns.append(btnCopySel, btnCopyMap, btnInsert);
  const btnClose = closeBtn(parts);

  let parsed: TextMapResult | null = null;

  const localize = (): void => {
    parts.title.textContent = t('SrcText Import / Export (Ctrl+J)', 'Импорт / экспорт SrcText (Ctrl+J)');
    hint.textContent = t(
      'Paste SrcText (or ```srcoop from chat) to validate before inserting, or copy your selection/map back as text.',
      'Вставьте SrcText (или блок ```srcoop из чата) для проверки перед вставкой, либо скопируйте выделение/карту в текст.'
    );
    ta.placeholder = '# meta skyname=sky_day01_04 title="Chapter 1"\n# room -256 -256 -16 256 256 192 floor=CONCRETE/CONCRETEFLOOR001A wall=BRICK/BRICKWALL003A ceil=CONCRETE/CONCRETEWALL001A';
    centerTxt.textContent = t('Center at camera target', 'Центрировать на камере');
    btnCopySel.textContent = t('Copy Selection', 'Коп. выделение');
    btnCopyMap.textContent = t('Copy Map', 'Коп. карту');
    btnInsert.textContent = t('Insert', 'Вставить');
    btnClose.textContent = t('Close', 'Закрыть');
  };

  const refreshPreview = (): void => {
    const raw = ta.value.trim();
    const hasSel = vp.selectedBrushes.length + vp.selectedEntities.length > 0;
    btnCopySel.disabled = !hasSel;
    if (!raw) {
      parsed = null;
      status.textContent = t('Empty — paste SrcText or load selection/map.', 'Пусто — вставьте SrcText или нажмите «Коп. выделение / карту».');
      issues.textContent = '';
      btnInsert.disabled = true;
      return;
    }
    parsed = parseTextMap(raw);
    const metaBits: string[] = [];
    if (parsed.meta?.skyname) metaBits.push(`sky=${parsed.meta.skyname}`);
    if (parsed.meta?.title) metaBits.push(`title="${parsed.meta.title}"`);
    status.textContent = t(
      `Ready: ${parsed.brushes.length} brush(es), ${parsed.entities.length} entit${parsed.entities.length === 1 ? 'y' : 'ies'}${metaBits.length ? ` | ${metaBits.join(', ')}` : ''} — ${parsed.errors.length} error(s), ${parsed.warnings.length} warning(s)`,
      `Готово: ${parsed.brushes.length} браш., ${parsed.entities.length} энтити${metaBits.length ? ` | ${metaBits.join(', ')}` : ''} — ошибок: ${parsed.errors.length}, предупреждений: ${parsed.warnings.length}`
    );
    const lines = [
      ...parsed.errors.slice(0, 20).map((e) => `error: ${e}`),
      ...parsed.warnings.slice(0, 20).map((w) => `warn:  ${w}`)
    ];
    issues.textContent = lines.join('\n');
    btnInsert.disabled = parsed.brushes.length === 0 && parsed.entities.length === 0 && !(parsed.meta?.skyname || parsed.meta?.title);
  };

  const copySelection = async (): Promise<boolean> => {
    const b = vp.selectedBrushes;
    const e = vp.selectedEntities;
    if (!b.length && !e.length) return false;
    const txt = serializeTextMap(b, e);
    ta.value = txt;
    refreshPreview();
    const ok = await copyText(txt);
    if (ok) onChanged(`[srctext] ${t(`Copied selection (${b.length} brushes, ${e.length} entities)`, `Выделение скопировано (${b.length} браш., ${e.length} энтити)`)}\n`);
    return ok;
  };

  const copyMap = async (): Promise<boolean> => {
    const sc = vp.getScene();
    const txt = serializeTextMap(sc.brushes, sc.entities, sc.meta);
    ta.value = txt;
    refreshPreview();
    const ok = await copyText(txt);
    if (ok) onChanged(`[srctext] ${t(`Copied map (${sc.brushes.length} brushes, ${sc.entities.length} entities)`, `Карта скопирована (${sc.brushes.length} браш., ${sc.entities.length} энтити)`)}\n`);
    return ok;
  };

  ta.addEventListener('input', refreshPreview);
  btnCopySel.addEventListener('click', () => void copySelection());
  btnCopyMap.addEventListener('click', () => void copyMap());
  btnInsert.addEventListener('click', () => {
    refreshPreview();
    if (!parsed) return;
    const ok = vp.insertParsed(parsed.brushes, parsed.entities, centerChk.checked, true, parsed.meta);
    vp.onTextPaste({
      brushes: parsed.brushes.length,
      entities: parsed.entities.length,
      warnings: parsed.warnings,
      errors: parsed.errors,
      inserted: ok
    });
    if (ok) {
      parts.modal.hidden = true;
      onChanged();
    }
  });

  return {
    open: () => {
      localize();
      refreshPreview();
      parts.modal.hidden = false;
      ta.focus();
    },
    isOpen: () => !parts.modal.hidden,
    copySelection,
    copyMap
  };
}
