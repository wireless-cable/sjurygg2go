// Parts of the first-run page and the settings page (REQ-UI-030, REQ-UI-040).
import { localize, t } from '../i18n.ts';
import { ALL_SITES, getSettings, setSetting, type Settings } from '../settings.ts';

/**
 * Binds the controls with data-setting="<key>" to storage.local. Settings save at once (mockup 8).
 * "All sites" asks the browser for the host permission first (REQ-PRV-001). This must run in the click handler.
 */
export async function bindSettings(onChange?: () => void): Promise<void> {
  localize();
  const s = await getSettings();
  for (const el of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-setting]')) {
    const key = el.dataset.setting as keyof Settings;
    if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = s[key] === true;
    else if (el instanceof HTMLInputElement && el.type === 'radio') el.checked = s[key] === el.value;
    else el.value = String(s[key]);
    el.addEventListener('change', async () => {
      const error = document.getElementById('error');
      if (error) error.textContent = '';
      if (key === 'siteAccess') return void (await setSiteAccess(el.value as Settings['siteAccess']));
      const value = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value;
      await setSetting(key, value as never);
      onChange?.();
    });
  }

  async function setSiteAccess(mode: Settings['siteAccess']): Promise<void> {
    if (mode === 'allSites') {
      let ok = false;
      try {
        ok = await chrome.permissions.request({ origins: [ALL_SITES] });
      } catch (e) {
        console.warn('sjurygg2go: permissions.request', String(e));
      }
      if (!ok) {
        const per = document.querySelector<HTMLInputElement>('[data-setting="siteAccess"][value="perSite"]');
        if (per) per.checked = true;
        const error = document.getElementById('error');
        if (error) error.textContent = t('allSitesDenied');
        return;
      }
    } else {
      // The sites that the user allowed one by one stay allowed.
      await chrome.permissions.remove({ origins: [ALL_SITES] }).catch(() => false);
    }
    await setSetting('siteAccess', mode);
    onChange?.();
  }
}
