// Page text from _locales (REQ-L10N-001). Elements carry data-i18n="key", or data-i18n-label for aria-label.

export const t = (key: string, ...subs: string[]): string => chrome.i18n.getMessage(key, subs) || key;

export function localize(root: ParentNode = document): void {
  document.documentElement.lang = chrome.i18n.getUILanguage();
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) el.textContent = t(el.dataset.i18n!);
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n-label]')) {
    el.setAttribute('aria-label', t(el.dataset.i18nLabel!));
  }
}

/** Small DOM builder: h('div', {class: 'row'}, 'text', child). Text is always plain text, never HTML. */
export function h(tag: string, attrs: Record<string, string | boolean | undefined> = {}, ...kids: (Node | string)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === true) el.setAttribute(k, '');
    else if (typeof v === 'string') el.setAttribute(k, v);
  }
  el.append(...kids);
  return el;
}
