import { getLang } from '../shared/i18n';

/** Tiny DOM helper used by the dynamically built windows (Logic Graph, Library). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

/** Picks the English or Russian string for the current UI language. */
export const t = (en: string, ru: string): string => (getLang() === 'ru' ? ru : en);

export interface ModalParts {
  modal: HTMLElement;
  box: HTMLElement;
  title: HTMLElement;
  body: HTMLElement;
  btns: HTMLElement;
}

/**
 * Builds a `.modal` with the editor's standard chrome. The global Esc handler and the backdrop click
 * close it like every static modal; `data-close` buttons inside also work.
 */
export function makeModal(id: string, boxClass = 'wide'): ModalParts {
  const modal = h('div', 'modal');
  modal.id = id;
  modal.hidden = true;
  const box = h('div', `box ${boxClass}`);
  const title = h('h3');
  const body = h('div', 'modal-body');
  const btns = h('div', 'btns');
  box.append(title, body, btns);
  modal.appendChild(box);
  document.body.appendChild(modal);
  modal.addEventListener('mousedown', (e) => {
    if (e.target === modal) modal.hidden = true;
  });
  return { modal, box, title, body, btns };
}

export function closeBtn(parts: ModalParts): HTMLButtonElement {
  const b = h('button', '', t('Close', 'Закрыть'));
  b.addEventListener('click', () => (parts.modal.hidden = true));
  parts.btns.appendChild(b);
  return b;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      /* ignore */
    }
    ta.remove();
    return ok;
  }
}
