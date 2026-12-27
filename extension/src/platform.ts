// The only module that knows the browser (REQ-ARC-002, ARCHITECTURE.md §2 rule 3).
// Both browsers have the `chrome` namespace with promises in MV3. Only real differences are here.

// Firefox adds `browser`. chrome-types does not know it.
const ff = (globalThis as { browser?: { menus?: { onShown?: MenusShown; refresh?: () => Promise<void> } } }).browser;

interface MenusShownInfo {
  contexts: string[];
  frameId?: number;
  srcUrl?: string;
  pageUrl?: string;
}
interface MenusShown {
  addListener(fn: (info: MenusShownInfo, tab: chrome.tabs.Tab) => void): void;
}

/**
 * chrome.contextMenus on Vivaldi and Chrome, browser.menus on Firefox. Firefox has no chrome.contextMenus with the `menus`
 * permission: the background stops with "chrome.contextMenus is undefined" (browser test).
 */
export const menus: typeof chrome.contextMenus = (ff?.menus as typeof chrome.contextMenus) ?? chrome.contextMenus;

/**
 * Firefox: calls `fn` when a menu opens, then redraws the menu (ARCHITECTURE.md §3.3).
 * Chromium has no such event: returns false and the caller keeps the menu current by other events.
 */
export function onMenuShown(fn: (info: MenusShownInfo, tab: chrome.tabs.Tab) => Promise<void>): boolean {
  const shown = ff?.menus?.onShown;
  if (!shown || !ff.menus?.refresh) return false;
  const refresh = ff.menus.refresh;
  shown.addListener((info, tab) => void fn(info, tab).then(() => refresh()));
  return true;
}

type Details = Parameters<Parameters<typeof chrome.webRequest.onBeforeSendHeaders.addListener>[0]>[0];

/** The URL or the origin of the document that sent a request: `documentUrl` on Firefox, `initiator` on Chromium. */
export const requestDocument = (d: Details): string | undefined => (d as { documentUrl?: string }).documentUrl ?? d.initiator;
type HeadersFn = (d: Details) => void;

/**
 * onBeforeSendHeaders with the Cookie and Referer headers. Chromium gives them only with `extraHeaders`.
 * Firefox gives them always and refuses `extraHeaders` with a TypeError. This is the feature test.
 */
export function onRequestHeaders(fn: HeadersFn, filter: chrome.webRequest.RequestFilter): void {
  const ev = chrome.webRequest.onBeforeSendHeaders as unknown as {
    addListener(fn: HeadersFn, filter: chrome.webRequest.RequestFilter, spec: string[]): void;
  };
  try {
    ev.addListener(fn, filter, ['requestHeaders', 'extraHeaders']);
  } catch {
    ev.addListener(fn, filter, ['requestHeaders']);
  }
}

/**
 * The browser, as `sjurygg2go-host install --browser` names it. Await `browserKnown` before the first use. Not
 * `globalThis.browser`: Vivaldi has it too (browser test). Not the brands of navigator.userAgentData: Vivaldi
 * 8.2 gives "Google Chrome" too. Vivaldi adds `vivExtData` to each window (probe). The Chromium build
 * in a browser without it is Chrome.
 */
export let BROWSER: 'firefox' | 'vivaldi' | 'chrome' = chrome.runtime.getURL('').startsWith('moz-extension:') ? 'firefox' : 'chrome';
export const browserKnown: Promise<void> =
  BROWSER === 'firefox'
    ? Promise.resolve()
    : chrome.windows.getCurrent().then(
        (w) => void ('vivExtData' in w && (BROWSER = 'vivaldi')),
        () => undefined,
      );

/** The folder of the native-messaging manifest of each browser, as `sjurygg2go-host install` writes it. */
export const HOST_MANIFEST_DIRS = {
  vivaldi: '~/.config/vivaldi/NativeMessagingHosts',
  chrome: '~/.config/google-chrome/NativeMessagingHosts',
  firefox: '~/.mozilla/native-messaging-hosts',
};
