// Settings page (REQ-UI-040, mockup 8).
import { h, t } from '../i18n.ts';
import { ALL_SITES } from '../settings.ts';
import { bindSettings } from './common.ts';
import { showChecks } from './conn.ts';

/** The allowed sites, each with Remove (REQ-PRV-003). */
async function showSites(): Promise<void> {
  const origins = ((await chrome.permissions.getAll()).origins ?? []).filter((o) => o !== ALL_SITES);
  document.getElementById('sites-head')!.textContent = t('allowedSites', String(origins.length));
  const list = document.getElementById('sites')!;
  if (origins.length === 0) return void list.replaceChildren(h('div', { class: 'row dim' }, t('noAllowedSites')));
  list.replaceChildren(
    ...origins.map((o) => {
      const name = o.replace(/^[^:]+:\/\//, '').replace(/\/\*$/, '');
      const remove = h('button', { class: 'btn', type: 'button', 'aria-label': t('removeSite', name) }, t('remove'));
      remove.addEventListener('click', () => void chrome.permissions.remove({ origins: [o] }).then(showSites));
      return h('div', { class: 'row', role: 'listitem' }, h('span', { class: 'grow' }, name), remove);
    }),
  );
}

void bindSettings(() => void showSites());
void showSites();
chrome.permissions.onAdded.addListener(() => void showSites());
chrome.permissions.onRemoved.addListener(() => void showSites());
void showChecks();
