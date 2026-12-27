// Background: per-tab detection state, stream detection, context menu, content-script registration
// (ARCHITECTURE.md §3.1 to §3.3).
import { addStream, type Doc, classify, cleanFrame, cleanPlaylists, logUrl, putFrame, sourceHost, sourceKey, sourceOf, withTitle } from '../shared/detect.ts';
import { filterHeaders } from '../shared/headers.ts';
import { t } from '../i18n.ts';
import { menus, onMenuShown, onRequestHeaders, requestDocument } from '../platform.ts';
import { getSettings, sitePattern } from '../settings.ts';
import { castRequest, errorMessage, type Action, type HostState, type Mode } from '../shared/proto.ts';
import { hostState, onHostState, onSessionEnded, refresh, send, startHost, type Sent } from './host.ts';
import { dropTab, getTab, resetTab, setSession, updateTab, type TabState } from './state.ts';

// ---- Private windows (REQ-PRV-010) ----

const incognito = new Map<number, boolean>();
// Starts false: until the setting is read, private tabs get nothing (the safe side).
let privateOn = false;
const privateLoaded = getSettings().then((s) => void (privateOn = s.privateWindows));

/** The answer without a wait, or undefined when the tab is not known yet. */
function allowedNow(tabId: number): boolean | undefined {
  const inc = incognito.get(tabId);
  return inc === undefined ? undefined : !inc || privateOn;
}

/** False for a tab of a private window while "Private windows" is off. Then the extension does nothing there. */
async function tabAllowed(tabId: number, known?: boolean): Promise<boolean> {
  if (known !== undefined) incognito.set(tabId, known);
  if (!incognito.has(tabId)) {
    try {
      incognito.set(tabId, (await chrome.tabs.get(tabId)).incognito);
    } catch {
      return false;
    }
  }
  await privateLoaded;
  return allowedNow(tabId)!;
}

/** Every write of tab state goes through here: a private tab with the setting off stores nothing (R4). */
async function write(tabId: number, fn: (s: TabState) => TabState | void): Promise<unknown> {
  return (await tabAllowed(tabId)) ? updateTab(tabId, fn) : undefined;
}
async function reset(tabId: number): Promise<void> {
  menuTarget.delete(tabId);
  void clearBadge(tabId);
  if (await tabAllowed(tabId)) await resetTab(tabId);
}

chrome.tabs.onCreated.addListener((tab) => tab.id !== undefined && incognito.set(tab.id, tab.incognito));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !('privateWindows' in changes)) return;
  privateOn = changes.privateWindows!.newValue === true;
  if (privateOn) return;
  // The setting went off: forget everything of the private tabs, also their page URLs and the links of their casts.
  const gone = new Set([...incognito].filter(([, inc]) => inc).map(([tabId]) => tabId));
  for (const tabId of gone) {
    pageUrl.delete(tabId);
    void dropTab(tabId);
  }
  void editLinks((l) => {
    for (const [s, x] of Object.entries(l)) if (gone.has(x.tabId)) delete l[s];
  });
});

// ---- Stream detection (REQ-DET-002, ARCHITECTURE.md §3.2) ----

interface Pending extends Doc {
  url: string;
  frameId: number;
  time: number;
  headers: Record<string, string>;
}
const pending = new Map<string, Pending>();
const WATCH: chrome.webRequest.RequestFilter = {
  urls: ['<all_urls>'],
  types: ['media', 'xmlhttprequest', 'other'] as chrome.webRequest.RequestFilter['types'],
};

onRequestHeaders((d) => {
  if (d.tabId < 0) return;
  const entry = () => ({ url: d.url, frameId: d.frameId, docId: d.documentId, origin: origin(requestDocument(d)), time: d.timeStamp, headers: filterHeaders(d.requestHeaders) });
  // A private tab with the setting off: the headers are not even held in memory (R4). A tab that is not known yet:
  // only learn its private state. The headers of this one request are not kept (L7).
  const ok = allowedNow(d.tabId);
  if (ok) pending.set(d.requestId, entry());
  else if (ok === undefined) void tabAllowed(d.tabId);
}, WATCH);

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    const p = pending.get(d.requestId);
    pending.delete(d.requestId);
    if (!p || d.tabId < 0) return;
    const type = d.responseHeaders?.find((x) => x.name.toLowerCase() === 'content-type')?.value;
    const kind = classify(p.url, type);
    if (!kind) return;
    console.debug('sjurygg2go: stream', kind, logUrl(p.url));
    void write(d.tabId, (s) => ({ ...s, streams: addStream(s.streams, { ...p, kind }, s.frames) }));
  },
  WATCH,
  ['responseHeaders'],
);
chrome.webRequest.onErrorOccurred.addListener((d) => void pending.delete(d.requestId), WATCH);

// ---- A new page in the tab: forget the old videos and streams ----

/** Time of the last reset per tab. A frame-0 disconnect soon after it keeps the streams of the new page. */
const resetAt = new Map<number, number>();
/** The number of new pages per tab. A port of an older number belongs to a document of an old page. */
const pages = new Map<number, number>();
const pageUrl = new Map<number, string>();
const noFragment = (u: string) => u.split('#')[0]!;
/** A private tab with the setting off keeps no URL in memory (R4). */
function setPageUrl(tabId: number, url: string): void {
  if (allowedNow(tabId) === false) pageUrl.delete(tabId);
  else pageUrl.set(tabId, url);
}

/** `at`: the time of the navigation. The background gets the event some ms later, and a fast frame of the new page
 * can load its playlist before that (Firefox, IT-DET-002 resource list). */
function newPage(tabId: number, at = Date.now()): void {
  resetAt.set(tabId, at);
  pages.set(tabId, (pages.get(tabId) ?? 0) + 1);
  // A same-document URL change (pushState) keeps the content script: it must report its videos again.
  void reset(tabId).then(() => chrome.tabs.sendMessage(tabId, { type: 'rescan' }).catch(() => {}));
}

// Allowed sites: this fires before any request of the new page.
chrome.webRequest.onBeforeRequest.addListener(
  (d) => {
    if (d.tabId < 0) return;
    setPageUrl(d.tabId, noFragment(d.url));
    newPage(d.tabId, d.timeStamp);
  },
  { urls: ['<all_urls>'], types: ['main_frame'] },
);
// Other sites: the browser gives no URL, so any "loading" is a new page. A change of the fragment only is not.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'loading') return;
  const url = tab.url === undefined ? undefined : noFragment(tab.url);
  if (url !== undefined && url === pageUrl.get(tabId)) return;
  if (url !== undefined) setPageUrl(tabId, url);
  else pageUrl.delete(tabId);
  newPage(tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  for (const m of [incognito, menuTarget, resetAt, pages, pageUrl]) m.delete(tabId);
  void dropTab(tabId);
  void editLinks((l) => {
    for (const [s, x] of Object.entries(l)) if (x.tabId === tabId) delete l[s];
  });
});

// ---- Videos from the content scripts (REQ-DET-001) ----

const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const str = (x: unknown) => (typeof x === 'string' ? x : '');
const origin = (u: string | undefined) => {
  try {
    return new URL(u ?? '').origin;
  } catch {
    return '';
  }
};

/** The video under the pointer or the last right-click, per tab (content script `pointerover` and `contextmenu`). */
const menuTarget = new Map<number, { frameId: number; id: number }>();

chrome.runtime.onConnect.addListener((port) => {
  const tab = port.sender?.tab;
  const frameId = port.sender?.frameId;
  // Boundary C2: trust only the tab and frame that the browser gives, never IDs in the message.
  if (port.name !== 'videos' || !tab?.id || frameId === undefined) return port.disconnect();
  const tabId = tab.id;
  incognito.set(tabId, tab.incognito);
  const senderOrigin = origin(port.sender?.url);
  const doc: Doc = { docId: port.sender?.documentId, origin: senderOrigin };
  // The background gets the events in the order of the browser: the new page first, then the ports of its frames.
  const page = pages.get(tabId) ?? 0;
  // A report that waits for the browser must not bring back the state of a frame that went away.
  let closed = false;
  let reported = false;
  port.onMessage.addListener(async (m: { type?: string; url?: unknown; videos?: unknown; hosts?: unknown; playlists?: unknown; id?: unknown }) => {
    if (m?.type === 'videos' && Array.isArray(m.videos)) {
      // Boundary C2 (L6): the frame URL must have the origin that the browser gives for the sender.
      if (origin(str(m.url)) !== senderOrigin) return console.warn('sjurygg2go: frame URL of another origin');
      if (!(await mayReport(tabId, senderOrigin)) || closed) return;
      const frame = { ...cleanFrame(m.url, m.videos, m.hosts, sourceHost(senderOrigin)), ...doc };
      // REQ-DET-002: the playlists of the resource list, only from a frame of an allowed site. activeTab alone is no
      // grant (REQ-PRV-002).
      // A late report of the old page after a navigation: its playlists loaded before the reset, and they must not
      // come back (browser test IT-DET-002, a new page forgets the HLS stream of the old page). A port of the new
      // page keeps all its playlists: the background can get the reset event after the frame loaded its playlist.
      const old = page !== (pages.get(tabId) ?? 0);
      let found = cleanPlaylists(m.playlists, frameId, frame.url).filter((x) => !old || x.time >= (resetAt.get(tabId) ?? 0));
      if (found.length && !(await chrome.permissions.contains({ origins: [sitePattern(frame.url)!] }))) found = [];
      let again = false;
      await write(tabId, (s) => {
        // The document can go away during each wait above: `closed` counts at the time of the write.
        if (closed) return;
        // The first report of a top document: the other frames can be of the page before. Firefox keeps the port of a
        // page in the back/forward cache open, so no disconnect removes them. The frames of this page report again.
        const others = frameId === 0 && !reported ? {} : s.frames;
        again = others !== s.frames && Object.keys(s.frames).length > 0;
        reported = true;
        const frames = putFrame(others, frameId, frame);
        return {
          ...s,
          url: frameId === 0 ? frame.url : s.url,
          frames,
          streams: found.reduce((list, x) => addStream(list, { ...x, ...doc }, frames), s.streams),
        };
      });
      if (again) void chrome.tabs.sendMessage(tabId, { type: 'rescan' }).catch(() => {});
      // The menu is ready before the right-click (R5): Chromium cannot change a menu that is open.
      await updateMenu(tabId);
    } else if (m?.type === 'menu') {
      menuTarget.set(tabId, { frameId, id: num(m.id) });
      await updateMenu(tabId);
    }
  });
  port.onDisconnect.addListener(() => {
    closed = true;
    if (frameId === 0) {
      // The page went away. A navigation that the browser showed in the last 2 s already reset the tab, and
      // the new page can have streams by now: keep them. Else (a site without access) forget all.
      const recent = Date.now() - (resetAt.get(tabId) ?? 0) < 2000;
      if (!recent) return void reset(tabId);
      return void write(tabId, (s) => ({ ...s, frames: {} }));
    }
    void write(tabId, (s) => {
      const { [frameId]: _gone, ...frames } = s.frames;
      return { ...s, frames };
    });
  });
});

// ---- Content scripts on allowed sites (REQ-PRV-001, REQ-PRV-003) ----

let scriptSync = Promise.resolve();

/** Registers the content script for every granted host pattern, one call after the other. No port: Firefox does not match it. */
function syncContentScripts(): Promise<void> {
  scriptSync = scriptSync
    .then(async () => {
      const origins = (await chrome.permissions.getAll()).origins ?? [];
      await chrome.scripting.unregisterContentScripts().catch(() => {});
      if (origins.length === 0) return;
      await chrome.scripting.registerContentScripts([
        { id: 'detect', js: ['content.js'], matches: origins, allFrames: true, runAt: 'document_idle', persistAcrossSessions: false },
      ]);
    })
    .catch((e) => console.warn('sjurygg2go: content scripts', String(e)));
  return scriptSync;
}

chrome.permissions.onAdded.addListener(() => void syncContentScripts());
chrome.permissions.onRemoved.addListener(async () => {
  await syncContentScripts();
  // Forget the tabs of the sites that are no longer allowed. Their content scripts run until the page goes: stop them
  // too. No wait for the answer: a page can block its content script. `mayReport` refuses a later report.
  const keys = Object.keys(await chrome.storage.session.get()).filter((k) => k.startsWith('tab:'));
  for (const k of keys) {
    const tabId = Number(k.slice(4));
    if (await siteAllowed(tabId)) {
      // A frame of another site ("Allow these sites too") that is no longer allowed: stop it and forget it.
      for (const [fid, f] of Object.entries((await getTab(tabId)).frames)) {
        // The origin that the browser gave, not the URL of the report: a URL over MAX_URL is empty there. A frame with
        // no site of its own (sandbox, srcdoc) counts as the page.
        const pattern = sitePattern(f.origin ?? '');
        if (fid === '0' || !pattern || (await chrome.permissions.contains({ origins: [pattern] }))) continue;
        void chrome.tabs.sendMessage(tabId, { type: 'stop' }, { frameId: Number(fid) }).catch(() => {});
        await write(tabId, (s) => {
          const { [fid]: _gone, ...frames } = s.frames;
          return { ...s, frames, streams: s.streams.filter((x) => String(x.frameId) !== fid) };
        });
      }
      continue;
    }
    void chrome.tabs.sendMessage(tabId, { type: 'stop' }).catch(() => {});
    void dropTab(tabId);
  }
});

// ---- Context menu (REQ-UI-010, ARCHITECTURE.md §3.3) ----

/** True when the site of the tab has a host permission. Without it, tabs.get gives no URL. */
async function siteAllowed(tabId: number): Promise<boolean> {
  try {
    const pattern = sitePattern((await chrome.tabs.get(tabId)).url ?? '');
    return pattern !== null && (await chrome.permissions.contains({ origins: [pattern] }));
  } catch {
    return false;
  }
}

/**
 * True when a frame can report its videos now: its site has a host permission, or it belongs to a page that the
 * extension can see. The browser gives the URL of a tab only with a host permission or with activeTab. A page from the
 * back/forward cache did not get the `stop` message, so its content script still runs after the user removed the site.
 * A frame with no site of its own (sandbox, srcdoc) counts as the page.
 */
async function mayReport(tabId: number, frameOrigin: string): Promise<boolean> {
  try {
    const pattern = sitePattern(frameOrigin);
    if (pattern && (await chrome.permissions.contains({ origins: [pattern] }))) return true;
    const { url } = await chrome.tabs.get(tabId);
    return url !== undefined && (!pattern || origin(url) === frameOrigin);
  } catch {
    return false;
  }
}

let menuBuild = Promise.resolve();
/** The state of the menu that is built now, to skip a build that changes nothing. */
let builtMenu = '';

/**
 * DRM state for the menu (R5): the video under the pointer or right-click; with no such video, DRM when every
 * video of the tab is DRM. The content script reports the state on loadedmetadata, playing and emptied.
 */
async function menuDrm(tabId: number): Promise<boolean> {
  const s = await getTab(tabId);
  const target = menuTarget.get(tabId);
  if (target) return s.frames[target.frameId]?.videos.find((v) => v.id === target.id)?.drm === true;
  const all = Object.values(s.frames).flatMap((f) => f.videos);
  return all.length > 0 && all.every((v) => v.drm);
}

/** Builds the menu for a tab: devices, or one disabled or "allow first" item (mockup 3, menu item states). */
function updateMenu(tabId: number | undefined): Promise<void> {
  menuBuild = menuBuild.then(async () => {
    if (tabId !== undefined) {
      const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (active?.id !== tabId) return; // The menu is for the active tab only.
    }
    const allowed = tabId !== undefined && (await siteAllowed(tabId));
    const allowedPrivate = tabId === undefined || (await tabAllowed(tabId));
    const drm = tabId !== undefined && allowedPrivate && (await menuDrm(tabId));
    const devices = hostState().devices;
    const key = JSON.stringify([allowed, allowedPrivate, drm, devices]);
    if (key === builtMenu) return;
    builtMenu = key;
    await menus.removeAll();
    const root = (title: string, enabled = true) =>
      menus.create({ id: 'cast', title, contexts: ['video'], enabled });
    if (!allowedPrivate) return void root(t('menuOffPrivate'), false);
    if (drm) return void root(t('menuDrm'), false);
    if (!allowed) return void root(t('menuAllowFirst'));
    if (devices.length === 0) return void root(t('menuNoDevice'), false);
    root(t('menuCastTo'));
    devices.forEach((d, i) => {
      // The host lists the added devices first. A LAN device can announce a name that looks like "name · address":
      // it cannot get above this line.
      if (!d.address && devices[i - 1]?.address) menus.create({ id: 'added-end', parentId: 'cast', type: 'separator', contexts: ['video'] });
      const label = d.address ? `${d.name} · ${d.address}` : d.name;
      menus.create({
        id: `dev:${d.id}`,
        parentId: 'cast',
        title: d.playing ? t('withPlaying', label) : label,
        contexts: ['video'],
      });
    });
  });
  return menuBuild.catch((e) => console.warn('sjurygg2go: menu', String(e)));
}

chrome.tabs.onActivated.addListener(({ tabId }) => void updateMenu(tabId));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (tab.active && info.status === 'complete') void updateMenu(tabId);
});
chrome.permissions.onAdded.addListener(async () => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  await updateMenu(tab?.id);
});
onMenuShown((_info, tab) => updateMenu(tab.id));
// A session push changes no menu item: rebuild only when the devices change (REQ-UI-010).
let menuDevices = '';
onHostState((s) => {
  const key = JSON.stringify(s.devices);
  if (key === menuDevices) return;
  menuDevices = key;
  void chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => updateMenu(tab?.id));
});

menus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === 'cast') {
    // "Cast video to (allow this site first)": the popup has the Allow button (mockup 3).
    void chrome.action.openPopup().catch((e) => console.warn('sjurygg2go: openPopup', String(e)));
    return;
  }
  const deviceId = String(info.menuItemId).replace(/^dev:/, '');
  // Mode dialog: on a busy device the host shows the sjurygg dialog (ARCHITECTURE.md §5.1). Cancel is no error.
  const target = menuTarget.get(tab.id);
  const frameId = info.frameId ?? 0;
  void getTab(tab.id).then((s) => {
    const videos = s.frames[frameId]?.videos ?? [];
    const v =
      videos.find((x) => x.src !== null && x.src === info.srcUrl) ??
      videos.find((x) => target?.frameId === frameId && x.id === target.id);
    // L2: no match means no cast. Casting another video of the page would surprise the user.
    if (!v) return menuError(tab.id!, { code: 'no_video', detail: '' });
    void cast(tab.id!, frameId, v.id, deviceId, 'dialog').then((r) => void (r.code && r.code !== 'cancelled' && menuError(tab.id!, r)));
  });
});

/** A context-menu cast failed, or a cast that never played ended with an error: a red "!" on the button of the tab,
 * the text in its title and in the popup. */
async function menuError(tabId: number, error: { code: string; detail: string }): Promise<void> {
  console.warn('sjurygg2go: cast failed:', error.code);
  await write(tabId, (s) => ({ ...s, error }));
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#c01c28' }),
    chrome.action.setBadgeText({ tabId, text: '!' }),
    chrome.action.setTitle({ tabId, title: t(...errorMessage(error.code, error.detail)) }),
  ]).catch((e) => console.warn('sjurygg2go: badge', String(e)));
}

/** The tab has no menu error any more: the default button. A closed tab rejects, and that is no problem. */
function clearBadge(tabId: number): Promise<unknown> {
  return Promise.all([chrome.action.setBadgeText({ tabId, text: '' }), chrome.action.setTitle({ tabId, title: t('appName') })]).catch(() => {});
}

// ---- Cast ----

/**
 * Sends the cast to the host. Gives the error code ('' when the host took it) and its detail. A cast that started is
 * linked to its tab. With `remember`, the choice of the busy-TV sheet becomes the sjurygg setting (REQ-UI-020).
 * `shown`: the source that the popup showed (`sourceKey`). The page can change the source after that: then no cast.
 */
async function cast(tabId: number, frameId: number, videoId: number, deviceId: string, mode: Mode = 'ask', remember = false, shown?: string): Promise<Sent> {
  if (!(await tabAllowed(tabId))) return { code: 'private', detail: '' };
  const s = await getTab(tabId);
  const frame = s.frames[frameId];
  const found = frame?.videos.find((v) => v.id === videoId);
  if (!frame || !found) return { code: 'no_video', detail: '' };
  const video = withTitle(found, frameId, frame.url, await chrome.tabs.get(tabId).catch(() => undefined));
  const src = sourceOf(video, frameId, frame, s.streams, (await getSettings()).allowCapture);
  if (shown !== undefined && shown !== sourceKey(src)) return { code: 'source_changed', detail: '' };
  // Never log the headers (§8.2).
  console.info('sjurygg2go: cast', src.kind, 'url' in src ? logUrl(src.url) : '', 'to', deviceId, mode);
  // REQ-CST-001: the position of the tab video now. The last report can be minutes old.
  const now = Number(await chrome.tabs.sendMessage(tabId, { type: 'tabVideo', id: videoId, action: 'position' }, { frameId }).catch(() => NaN));
  // L2: page_url is the page that holds the video: the frame, not the top frame of another site.
  const req = castRequest(src, Number.isFinite(now) ? { ...video, position: now } : video, deviceId, frame.url, mode);
  // ponytail: capture needs the content-script recorder, which does not exist yet (M5).
  if (!req) return { code: src.kind === 'capture' ? 'no_capture' : 'no_video', detail: '' };
  const r = await send(req);
  // `unsupported` for a YouTube cast: the device cannot play YouTube (an FCast device, or no YouTube app).
  if (r.code === 'unsupported' && src.kind === 'youtube') return { code: 'no_youtube', detail: '' };
  if (r.code || !r.session) return r;
  if (remember && (mode === 'append' || mode === 'replace')) {
    const saved = await send({ type: 'queue.remember', mode });
    if (saved.code) console.warn('sjurygg2go: remember my choice:', saved.code);
  }
  const session = r.session;
  if (s.muted) await write(tabId, ({ muted: _old, ...rest }) => rest);
  // The host says what sjuryggd did, also for a dialog choice or a stored choice (R2). An item added to the queue
  // plays later: the tab video goes on now, and the end of the queue is not its end.
  const append = r.mode === 'append';
  await editLinks((l) => {
    const old = l[session];
    // One cast per tab: its links to other sessions go. The link of this session stays (R1).
    for (const [k, x] of Object.entries(l)) if (x.tabId === tabId && k !== session) delete l[k];
    // Added to the queue: the link of the item on the TV stays, so its end still resumes its tab video.
    if (append && old) return;
    l[session] = { tabId, frameId, videoId, url: s.url ?? '', live: video.live, follow: !append, paused: false };
  });
  void followCasts(hostState());
  return r;
}

// ---- The tab of each cast: pause and resume the tab video (REQ-CST-002, REQ-CST-020, ARCHITECTURE.md §3.4) ----

/** The link of a sjurygg session to the tab and the video that started it. In storage.session under `casts`. */
export interface CastLink {
  tabId: number;
  frameId: number;
  videoId: number;
  /** The page of the tab at the cast. After a navigation the tab video is another video: no resume. */
  url: string;
  live: boolean;
  /** False for "Add to queue": the tab video is not paused and not resumed. */
  follow: boolean;
  /** The background paused the tab video. Only then the end of the cast resumes it. */
  paused: boolean;
  /** The session was `playing` once. An error end of a session that never played is a failed cast. */
  played?: boolean;
}

let linkQueue: Promise<unknown> = Promise.resolve();
const getLinks = async (): Promise<Record<string, CastLink>> =>
  ((await chrome.storage.session.get('casts')).casts as Record<string, CastLink> | undefined) ?? {};

/** Read, change, write: one change after the other. No write when nothing changed. */
function editLinks(fn: (l: Record<string, CastLink>) => void): Promise<unknown> {
  linkQueue = linkQueue
    .then(async () => {
      const l = await getLinks();
      const old = JSON.stringify(l);
      fn(l);
      if (JSON.stringify(l) !== old) await setSession({ casts: l });
    })
    .catch((e) => console.warn('sjurygg2go: casts', String(e)));
  return linkQueue;
}

const toTab = (x: CastLink, m: object) => chrome.tabs.sendMessage(x.tabId, m, { frameId: x.frameId }).catch(() => {});

/** The receiver plays (the first `playing` state): pause the tab video once (REQ-CST-002). */
function followCasts(state: HostState): Promise<unknown> {
  return editLinks((l) => {
    // sjuryggd stopped: a new sjuryggd numbers its sessions again from the start.
    if (state.conn === 'no_daemon') for (const k of Object.keys(l)) delete l[k];
    for (const [session, x] of Object.entries(l)) {
      if (state.sessions[session]?.state !== 'playing') continue;
      x.played = true;
      if (!x.follow || x.paused) continue;
      x.paused = true;
      void toTab(x, { type: 'tabVideo', id: x.videoId, action: 'pause' });
    }
  });
}
onHostState((s) => void followCasts(s));

/** The cast ended: the tab video goes to the last TV position, then plays or stays paused (REQ-CST-020, REQ-CST-021). */
onSessionEnded((m) => {
  let link: CastLink | undefined;
  void editLinks((l) => {
    link = l[m.session];
    delete l[m.session];
  }).then(async () => {
    const x = link;
    // The cast never played (KeyChanged, connect_failed): the error as for a menu cast. The tab video was not paused.
    if (x && m.reason === 'error' && !x.played) return menuError(x.tabId, m.error ?? { code: 'sjurygg_error', detail: '' });
    if (!x?.follow || !x.paused || (await getTab(x.tabId)).url !== x.url) return;
    const finished = m.reason === 'finished';
    const play = !finished && (await getSettings()).onStop === 'playOn';
    // A live stream has no position to go back to. The end of the video: the tab stays paused at its end.
    const position = x.live ? null : finished ? 'end' : m.last_position;
    // The content script answers 'muted' when the browser allowed play() only without sound: the popup says so.
    if ((await toTab(x, { type: 'tabVideo', id: x.videoId, action: 'resume', position, play })) === 'muted') {
      await write(x.tabId, (s) => ({ ...s, muted: true }));
    }
  });
});

chrome.runtime.onMessage.addListener((m: { type?: string } & Record<string, unknown>, sender, reply) => {
  // Only the extension pages (popup, settings) send these. A content script has a page URL.
  if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  if (m.type === 'cast') {
    // The popup asks itself (REQ-UI-020): no dialog mode from a page.
    const mode: Mode = m.mode === 'append' || m.mode === 'replace' ? m.mode : 'ask';
    void cast(num(m.tabId), num(m.frameId), num(m.videoId), str(m.deviceId), mode, m.remember === true, str(m.shown)).then(reply);
    return true;
  }
  if (m.type === 'refresh') {
    void refresh().then(reply);
    return true;
  }
  if (m.type === 'control') {
    const value = typeof m.value === 'number' || typeof m.value === 'string' ? m.value : null;
    const session = str(m.session);
    void send({ type: 'session.control', session, action: str(m.action) as Action, value }).then((r) => {
      // sjuryggd has no such session: its link goes too, so a later session with this number is not this cast.
      if (r.code === 'unknown_session') void editLinks((l) => void delete l[session]);
      reply(r);
    });
    return true;
  }
  if (m.type === 'clearError') {
    const tabId = num(m.tabId);
    void Promise.all([clearBadge(tabId), write(tabId, ({ error: _shown, ...s }) => s)]).then(() => reply(true));
    return true;
  }
  if (m.type === 'tabAllowed') {
    void tabAllowed(num(m.tabId)).then(reply);
    return true;
  }
});

// ---- Start ----

chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === 'install') void chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
});

startHost();
void (async () => {
  await syncContentScripts();
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  await updateMenu(tab?.id);
})();
