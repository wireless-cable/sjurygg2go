// Extension settings in storage.local (ARCHITECTURE.md §8.3).

export interface Settings {
  siteAccess: 'perSite' | 'allSites';
  privateWindows: boolean;
  onStop: 'playOn' | 'stayPaused';
  subtitlesDefault: 'off' | 'pageTrack';
  allowCapture: boolean;
}

export const DEFAULTS: Settings = {
  siteAccess: 'perSite',
  privateWindows: false,
  onStop: 'playOn',
  subtitlesDefault: 'off',
  allowCapture: true,
};

export async function getSettings(): Promise<Settings> {
  return { ...DEFAULTS, ...((await chrome.storage.local.get(DEFAULTS as never)) as Partial<Settings>) };
}

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]): Promise<void> {
  return chrome.storage.local.set({ [key]: value });
}

/** The host pattern for "All sites". A pattern never has a port: Firefox does not match it. */
export const ALL_SITES = '*://*/*';

/** The host pattern for one site: both schemes, no port, no path. */
export function sitePattern(href: string): string | null {
  try {
    const u = new URL(href);
    return u.protocol === 'http:' || u.protocol === 'https:' ? `*://${u.hostname}/*` : null;
  } catch {
    return null;
  }
}
