// Popup: the videos and the devices of the active tab (REQ-UI-001, mockups 1, 5, 6, 10). It holds no state of its
// own: it reads the tab state from storage.session and sends user actions to the background.
import { castable, defaultSelection, formatTime, MAX_ASK, sourceHost, sourceKey, sourceOf, withTitle, type Row, type Source } from '../shared/detect.ts';
import type { TabState } from '../background/state.ts';
import { NO_HOST_STATE, errorMessage, type Action, type Device, type HostState, type SessionState } from '../shared/proto.ts';
import type { CastLink } from '../background/index.ts';
import { placeFix, refreshHost } from '../pages/conn.ts';
import { browserKnown } from '../platform.ts';
import { h, localize, t } from '../i18n.ts';
import { getSettings, sitePattern } from '../settings.ts';

const main = document.getElementById('main')!;
const site = document.getElementById('site')!;
localize();
document.getElementById('settings')!.addEventListener('click', () => void chrome.runtime.openOptionsPage());

/** build.mjs: false when B2TV_RELEASE=1 (packaging/release.zsh). */
declare const B2TV_TEST_HOOKS: boolean;

let tab: chrome.tabs.Tab;
let host = '';
let allowed = false;
let justAllowed = false;
/** The hosts of the last "Allow these sites too" grant: the popup asks for a reload. */
let allowedMore: string[] = [];
/** The host list on screen and when it last changed: the button waits MORE_WAIT ms after each change (§7, C1). */
let moreKey = '';
let moreSince = 0;
const MORE_WAIT = 1500;
/** A page can move the device buttons under the pointer, or change the source just before a click. After such a change,
 * a device click only shows a note, for DEVICE_WAIT ms. */
let deviceSince = 0;
const DEVICE_WAIT = 500;
/** The selected video and its source on screen. */
let shownVideo = '';
/** The user selected another video: the next redraw can move the device buttons, and that is no change by the page. */
let userChose = false;
/** The number of the newest render. An older render that ends later draws nothing. */
let gen = 0;
let selected: string | null = null;
let hostS: HostState = NO_HOST_STATE;
let allowCapture = true;
let noAccess = false;
let waited = false;
/** The sjurygg sessions that casts of this tab started (background `casts`, ARCHITECTURE.md §3.1). */
let links: Record<string, CastLink> = {};
let onStop: 'playOn' | 'stayPaused' = 'playOn';
/** "Cast another video from this page" is open (mockup 2A). */
let moreOpen = false;
/** The busy-TV sheet (REQ-UI-020, mockup 4A): the device and the video, the choice and "Remember my choice". */
let asking: { device: Device; row: Row } | null = null;
let askMode: 'append' | 'replace' = 'append';
let askRemember = true;

/** The session of this tab that sjurygg has now, or undefined. */
const tabSession = () => Object.keys(links).find((s) => links[s]!.tabId === tab.id && s in hostS.sessions);

const NS = 'http://www.w3.org/2000/svg';
/** An icon of the mockups: stroked paths, no page data. */
function svg(size: number, ...shapes: [string, Record<string, string>][]): SVGSVGElement {
  const el = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ width: `${size}`, height: `${size}`, viewBox: '0 0 20 20', fill: 'none',
    stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
    el.setAttribute(k, v);
  }
  for (const [tag, attrs] of shapes) {
    const s = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
    el.append(s);
  }
  return el;
}
const TV = () => svg(18, ['rect', { x: '2', y: '3.5', width: '16', height: '11', rx: '2' }], ['path', { d: 'M7 17.5h6M10 14.5v3' }]);
const PLAY = (size = 12) => svg(size, ['path', { d: 'M6 4.5v11l9-5.5z', fill: 'currentColor' }]);
const PAUSE = () => svg(18, ['rect', { x: '5', y: '4', width: '3.5', height: '12', rx: '1', fill: 'currentColor', stroke: 'none' }],
  ['rect', { x: '11.5', y: '4', width: '3.5', height: '12', rx: '1', fill: 'currentColor', stroke: 'none' }]);
const STOP = () => svg(18, ['rect', { x: '4.5', y: '4.5', width: '11', height: '11', rx: '1.5', fill: 'currentColor' }]);
const VOLUME = () => svg(18, ['path', { d: 'M3 7.5h3l4.5-3.5v12L6 12.5H3z' }], ['path', { d: 'M13.5 7.5a3.5 3.5 0 0 1 0 5M16 5a7 7 0 0 1 0 10' }]);
const SUBS = () => svg(18, ['rect', { x: '2.5', y: '4.5', width: '15', height: '11', rx: '2' }], ['path', { d: 'M5.5 9h5M12.5 9h2M5.5 12h2M9.5 12h5' }]);

function kindLabel(s: Source): string {
  switch (s.kind) {
    case 'hls':
      return t('kindHls');
    case 'dash':
      return t('kindDash');
    case 'youtube':
      return t('kindYoutube');
    case 'file': {
      const ext = s.url.split(/[?#]/)[0]!.split('.').pop()?.toLowerCase();
      return ext === 'mp4' ? t('kindMp4') : ext === 'webm' ? t('kindWebm') : t('kindFile');
    }
    default:
      return '';
  }
}

/** Second line of a video row: "HLS · 1080p · 15:02", "Live · HLS", or why it cannot be cast. */
function detail(r: Row): string {
  const s = r.source;
  if (s.kind === 'drm') return t('srcDrm');
  if (s.kind === 'capture') return allowed ? t('srcCapture') : t('srcBeforeClick');
  if (s.kind === 'none') return t('srcNone');
  const parts = [kindLabel(s)];
  if (r.video.vh) parts.push(`${r.video.vh}p`);
  if (r.video.live) parts.unshift(t('live'));
  else if (r.video.duration) parts.push(formatTime(r.video.duration));
  // The host of the source, so a page cannot pass off another site's stream under its own title.
  if ('url' in s && sourceHost(s.url)) parts.push(sourceHost(s.url));
  return parts.join(' · ');
}

function rowsOf(state: TabState, now: chrome.tabs.Tab | undefined): Row[] {
  const rows: Row[] = [];
  for (const [fid, frame] of Object.entries(state.frames)) {
    for (const video of frame.videos) {
      const frameId = Number(fid);
      rows.push({ frameId, video: withTitle(video, frameId, frame.url, now), key: `${fid}:${video.id}`, source: sourceOf(video, frameId, frame, state.streams, allowCapture) });
    }
  }
  return rows;
}

/** One line of text that CSS cuts at the end. The tooltip shows it in full. */
const cutLine = (text: string, cls = 'ellipsis') => h('span', { class: cls, title: text }, text);

function panel(title: string, text: string, ...extra: Node[]) {
  return h('div', { class: 'panel' }, h('h2', {}, title), h('p', {}, text), ...extra);
}

const button = (label: string, onClick: () => void, cls = 'btn') => {
  const b = h('button', { class: cls, type: 'button' }, label);
  b.addEventListener('click', onClick);
  return b;
};

/** Asks the browser for the host permission of this site (REQ-PRV-003). Must run in the click handler. */
async function allowSite(reload: boolean): Promise<void> {
  const pattern = sitePattern(tab.url ?? '');
  if (!pattern) return;
  let ok = false;
  try {
    ok = await chrome.permissions.request({ origins: [pattern] });
  } catch (e) {
    console.warn('sjurygg2go: permissions.request', String(e));
  }
  if (!ok) return status(t('allowDenied', host));
  allowed = true;
  if (reload) return reloadTab();
  justAllowed = true;
  void render();
}

/**
 * The hosts of other sites in the frame reports of the tab that have no grant (REQ-PRV-003, "Allow these sites
 * too"). With "All sites" every host has the grant, so the list is empty. At most MAX_ASK per click (§7, C1).
 */
async function moreHosts(state: TabState | undefined): Promise<string[]> {
  const all = new Set(Object.values(state?.frames ?? {}).flatMap((f) => f.hosts ?? []));
  all.delete(host);
  const out: string[] = [];
  for (const x of all) {
    if (out.length === MAX_ASK) break;
    if (!(await chrome.permissions.contains({ origins: [`*://${x}/*`] }))) out.push(x);
  }
  return out;
}

/**
 * The host list as plain text, and the button that asks for exactly these hosts. The page can change the list at
 * any time: after each change the button is off for MORE_WAIT ms, so a click meant for the old list does nothing.
 */
function moreBlock(hosts: string[]): Node[] {
  const key = hosts.join(' ');
  if (key !== moreKey) {
    moreKey = key;
    moreSince = Date.now();
    if (hosts.length) setTimeout(() => void render(), MORE_WAIT + 50);
  }
  if (hosts.length === 0) return [];
  const b = button(t('allowMore'), () => void allowMore(hosts), 'btn primary');
  (b as HTMLButtonElement).disabled = Date.now() - moreSince < MORE_WAIT;
  b.id = 'allow-more';
  b.dataset.focus = 'allow-more';
  return [h('div', { class: 'note panel more-hosts' }, h('p', {}, t('moreHostsText')),
    h('ul', {}, ...hosts.map((x) => h('li', {}, x))), h('div', {}, b))];
}

/** One browser request for all shown hosts. Must run in the click handler. */
async function allowMore(hosts: string[]): Promise<void> {
  let ok = false;
  try {
    ok = await chrome.permissions.request({ origins: hosts.map((x) => `*://${x}/*`) });
  } catch (e) {
    console.warn('sjurygg2go: permissions.request', String(e));
  }
  if (!ok) return status(t('allowDenied', hosts.join(', ')));
  // The background registers the content script for the new hosts (permissions.onAdded). A reload runs it.
  allowedMore = hosts;
  void render();
}

function reloadTab(): void {
  void chrome.tabs.reload(tab.id!).then(() => window.close());
}

function status(text: string): void {
  const el = document.getElementById('status');
  if (el) el.textContent = text;
}

async function render(): Promise<void> {
  const g = ++gen;
  await browserKnown; // The fix panel names the browser.
  const state = (await chrome.storage.session.get(`tab:${tab.id}`))[`tab:${tab.id}`] as TabState | undefined;
  const hosts = await moreHosts(state);
  const now = await chrome.tabs.get(tab.id!).catch(() => undefined);
  if (g !== gen) return;
  const chose = userChose;
  userChose = false;
  const rows = state ? rowsOf(state, now) : [];
  const more = moreBlock(hosts);
  site.textContent = site.title = allowed || !host ? host : t('thisTabOnly', host);
  const out: Node[] = [];

  if (justAllowed) {
    out.push(
      panel(t('allowedTitle', host), t('allowedText'), h('div', {}, button(t('reloadPage'), reloadTab, 'btn primary')),
        h('p', { class: 'dim' }, t('reloadNote'))),
    );
    return void main.replaceChildren(...out);
  }
  if (allowedMore.length) {
    out.push(
      panel(t('allowedMoreTitle', allowedMore.join(', ')), t('allowedMoreText'), h('div', {}, button(t('reloadPage'), reloadTab, 'btn primary')),
        h('p', { class: 'dim' }, t('reloadNote'))),
    );
    return void main.replaceChildren(...out);
  }
  // Only with a problem: placeFix empties the box when all is well, and the focus of the lists would go.
  if (hostS.conn !== 'ok') return void placeFix(main, hostS, () => void refreshHost().then(() => render()));
  if (rows.length === 0) {
    if (!waited) return; // The content scripts report within a moment. Wait before "No video".
    if (noAccess) out.push(panel(t('noAccessTitle'), t('noAccessText')));
    else
      out.push(
        panel(t('noVideoTitle'), t('noVideoText'), h('div', {}, button(t('searchAgain'), () => void rescan()))),
      );
    return void main.replaceChildren(...out, ...more);
  }

  if (asking) return void showSheet(asking);
  if (!selected || !rows.some((r) => r.key === selected && castable(r))) selected = defaultSelection(rows);
  const sel = rows.find((r) => r.key === selected);
  const video = sel ? videoKey(sel) : '';
  if (shownVideo && video !== shownVideo) deviceSince = Date.now();
  shownVideo = video;

  // REQ-CST-020: the last Stop played the tab video muted, because the browser refused play() with sound.
  if (state?.muted) out.push(h('p', { class: 'note muted-note', role: 'status' }, t('mutedNote')));
  out.push(h('div', { class: 'section' }, h('span', { id: 'videos-head' }, t('videosOnPage')), h('span', { class: 'dim' }, String(rows.length))));
  const list = h('div', { class: 'card', role: 'radiogroup', 'aria-labelledby': 'videos-head' });
  for (const r of rows) {
    const input = h('input', { type: 'radio', name: 'video', value: r.key, disabled: !castable(r), 'data-focus': `video:${r.key}` }) as HTMLInputElement;
    input.checked = r.key === selected;
    input.addEventListener('change', () => {
      selected = r.key;
      shownVideo = videoKey(r); // The user changed it, not the page.
      userChose = true;
      void render();
    });
    const thumb = h('span', { class: 'thumb', 'aria-hidden': 'true' }, PLAY());
    if (r.video.live) thumb.append(h('span', { class: 'badge' }, t('liveBadge')));
    list.append(
      h('label', { class: `row video${castable(r) ? '' : ' off'}` }, input, thumb,
        h('span', { class: 'grow' }, cutLine(r.video.title), h('span', { class: 'dim detail' }, detail(r)))),
    );
  }
  out.push(list, ...more);

  if (rows.some((r) => r.source.kind === 'drm')) out.push(h('p', { class: 'note' }, t('drmNote')));
  if (sel?.source.kind === 'capture') {
    if (!allowed) {
      out.push(
        h('div', { class: 'note panel' }, h('p', {}, t('beforeClickText', host)),
          h('div', {}, button(t('allowAndReload', host), () => void allowSite(true), 'btn primary')),
          h('p', { class: 'dim' }, t('captureOr'))),
      );
    } else {
      const limits = h('ul', {}, ...['captureLimitDelay', 'captureLimitSeek', 'captureLimitTab', 'captureLimitCpu'].map((k) => h('li', {}, t(k))));
      out.push(h('div', { class: 'note panel' }, h('strong', {}, t('captureTitle')), h('p', {}, t('captureText')), limits));
    }
  }

  const capture = sel?.source.kind === 'capture';
  // REQ-UI-060: "Search again" is always next to "Cast to". errUnknownDevice names it.
  const again = button(t('searchDevices'), () => void refreshHost().then(() => status(t('searchDone'))), 'link search');
  again.dataset.focus = 'search';
  out.push(
    h('div', { class: 'section' }, h('span', { id: 'devices-head' }, t('castTo')), again),
    h('p', { class: 'dim hint' }, hostS.devices.length && sel ? t(capture ? 'selectDeviceCapture' : 'selectDevice') : ''),
  );
  if (hostS.devices.length === 0) {
    out.push(h('div', { class: 'card panel no-device', style: 'padding: 12px' }, h('strong', {}, t('noDeviceTitle')),
      h('p', { class: 'dim' }, t('noDeviceText'))));
  } else {
    const dl = h('div', { class: 'card', role: 'list', 'aria-labelledby': 'devices-head' });
    for (const d of hostS.devices) {
      // sjurygg does not know the protocol of an added device before the device answers.
      const proto = d.protocol === 'unknown' ? '' : t(d.protocol === 'fcast' ? 'protoFcast' : 'protoGooglecast');
      const detail = [proto, d.address].filter(Boolean).join(' · ');
      const b = h('button', { class: 'row device', type: 'button', disabled: !sel, 'data-focus': `device:${d.id}` },
        TV(), h('span', { class: 'grow' }, cutLine(d.name),
          h('span', { class: 'dim' }, d.playing ? t('withPlaying', detail) : detail)));
      b.addEventListener('click', () => {
        if (!sel) return;
        if (Date.now() - deviceSince < DEVICE_WAIT) return status(t('errListChanged'));
        status(t('castSending', d.name));
        void castTo(d, sel, 'ask');
      });
      dl.append(h('div', { role: 'listitem' }, b));
    }
    out.push(dl);
  }
  if (!allowed && host && sel?.source.kind !== 'capture') {
    const allow = button(t('allowForMenu', host), () => void allowSite(false), 'link');
    allow.dataset.focus = 'allow';
    out.push(allow);
  }
  // Mockup 2A: with a cast of this tab, the lists fold under "Cast another video from this page".
  if (tabSession()) {
    const fold = h('details', { class: 'more', open: moreOpen }, h('summary', { 'data-focus': 'more' }, t('castAnother')));
    fold.addEventListener('toggle', () => void (moreOpen = (fold as HTMLDetailsElement).open));
    fold.append(...out);
    out.splice(0, out.length, fold);
  }
  const before = devicePlaces();
  replaceKeepFocus(out);
  if (!chose && devicesMoved(before, devicePlaces())) deviceSince = Date.now();
}

const videoKey = (r: Row) => `${r.key} ${sourceKey(r.source)}`;

/** The place of each device button on screen. */
const devicePlaces = () => new Map([...main.querySelectorAll<HTMLElement>('.device')].map((b) => [b.dataset.focus, b.getBoundingClientRect()]));
/** True when a device button moved, or when a new one is where a device was. A new one below all others moves nothing. */
function devicesMoved(before: Map<string | undefined, DOMRect>, now: Map<string | undefined, DOMRect>): boolean {
  const end = Math.max(...[...before.values()].map((r) => r.bottom));
  return [...now].some(([id, r]) => {
    const was = before.get(id);
    return was ? Math.round(was.top) !== Math.round(r.top) : r.top < end - 1;
  });
}

/** Keeps the keyboard focus on the same control across a redraw. Each control has data-focus. A video loop redraws
 * the lists every few seconds (IT-L10N-010). */
function replaceKeepFocus(out: Node[]): void {
  const focusKey = (document.activeElement as HTMLElement | null)?.dataset.focus;
  main.replaceChildren(...out);
  if (focusKey) main.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus();
}

/** A cast from the popup. A busy device (`ask_user`) gets the sheet, which casts again with its choice. */
async function castTo(d: Device, row: Row, mode: 'ask' | 'append' | 'replace', remember = false): Promise<void> {
  status(t('castSending', d.name));
  showError('');
  const r: { code: string; detail: string; mode?: 'append' | 'replace' } = await chrome.runtime.sendMessage({
    type: 'cast', tabId: tab.id, frameId: row.frameId, videoId: row.video.id, deviceId: d.id, mode, remember, shown: sourceKey(row.source),
  });
  if (r.code === 'ask_user') {
    status('');
    asking = { device: d, row };
    return void render();
  }
  // A refused cast: the red line at the top, as for a menu cast (REQ-UI-010). The host gives the mode that sjuryggd used.
  status(r.code ? '' : t(r.mode === 'append' ? 'castQueued' : 'castStarted', d.name));
  castSent = !r.code;
  if (r.code) showError(errorText(r.code, r.detail));
}

/** This popup started a cast: an error of the tab after the start replaces the status text. */
let castSent = false;

/** The red error line at the top (#menu-error). An empty text hides it. */
function showError(text: string): void {
  const el = document.getElementById('menu-error')!;
  el.textContent = text;
  el.hidden = !text;
}

/** Mockup 4A: "Replace" or "Add to queue", with "Remember my choice" (the sjurygg setting). Esc is Cancel. */
function showSheet(a: { device: Device; row: Row }): void {
  const item = Object.values(hostS.sessions).find((x) => x.device === a.device.id)?.item;
  const radio = (mode: 'append' | 'replace', key: string) => {
    const input = h('input', { type: 'radio', name: 'queue', value: mode, 'data-focus': `queue:${mode}` }) as HTMLInputElement;
    input.checked = askMode === mode;
    input.addEventListener('change', () => void (askMode = mode));
    return h('label', { class: 'row choice-row' }, input, h('span', {}, t(key)));
  };
  const remember = h('input', { type: 'checkbox', 'data-focus': 'remember' }) as HTMLInputElement;
  remember.checked = askRemember;
  remember.addEventListener('change', () => void (askRemember = remember.checked));
  const cancel = button(t('cancel'), closeSheet);
  cancel.dataset.focus = 'cancel';
  const go = button(t('send'), () => {
    asking = null;
    void render();
    void castTo(a.device, a.row, askMode, askRemember);
  }, 'btn primary');
  go.dataset.focus = 'send';
  const sheet = h('div', { class: 'panel sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sheet-head' },
    h('h2', { id: 'sheet-head' }, t('busyTitle', a.device.name)),
    h('p', {}, item ? t('busyText', item, a.row.video.title) : t('busyTextNoItem', a.row.video.title)),
    h('div', { class: 'card', role: 'radiogroup', 'aria-labelledby': 'sheet-head' }, radio('append', 'busyAppend'), radio('replace', 'busyReplace')),
    h('label', { class: 'remember' }, remember, h('span', {}, t('busyRemember'))),
    h('div', { class: 'buttons' }, cancel, go));
  const first = !main.querySelector('.sheet');
  replaceKeepFocus([sheet]);
  if (first) main.querySelector<HTMLElement>(`[data-focus="queue:${askMode}"]`)?.focus();
}

function closeSheet(): void {
  asking = null;
  status('');
  void render();
}
document.addEventListener('keydown', (e) => {
  const sheet = asking && main.querySelector<HTMLElement>('.sheet');
  if (!sheet) return;
  if (e.key === 'Escape') return closeSheet();
  if (e.key !== 'Tab') return;
  // aria-modal: Tab and Shift+Tab stay in the sheet. The radio group is one Tab stop, its checked radio.
  const first = sheet.querySelector<HTMLElement>('input[name=queue]:checked') ?? sheet.querySelector<HTMLElement>('input[name=queue]')!;
  const last = sheet.querySelector<HTMLElement>('.buttons button:last-child')!;
  if (sheet.contains(document.activeElement) && document.activeElement !== (e.shiftKey ? first : last)) return;
  e.preventDefault();
  (e.shiftKey ? last : first).focus();
});

const errorText = (code: string, detail: string) => t(...errorMessage(code, detail));

// ---- Casts that play: one card per sjurygg session (REQ-UI-002, REQ-CST-010, mockup 2) ----

// Mockup 2A: only the session that a cast of this tab started, above the lists (ARCHITECTURE.md §3.1).
const casts = document.getElementById('casts')!;
const cards = new Map<string, { card: HTMLElement; update: (s: SessionState) => void }>();

async function control(session: string, action: Action, value: number | string | null, out: HTMLElement): Promise<void> {
  out.textContent = '';
  const r: { code: string; detail: string } = await chrome.runtime.sendMessage({ type: 'control', session, action, value });
  if (r.code) out.textContent = errorText(r.code, r.detail);
}

function castCard(first: SessionState): { card: HTMLElement; update: (s: SessionState) => void } {
  const id = first.session;
  let s = first;
  const to = h('span', { class: 'dim ellipsis' });
  const title = h('strong', { class: 'ellipsis' });
  const live = h('span', { class: 'live' }, t('liveBadge'));
  const seek = h('input', { type: 'range', class: 'seek', min: '0', step: '1', 'aria-label': t('seek') }) as HTMLInputElement;
  const pos = h('span');
  const dur = h('span');
  const times = h('div', { class: 'dim times' }, pos, dur);
  const play = h('button', { class: 'round play', type: 'button' });
  const stop = h('button', { class: 'round stop', type: 'button', 'aria-label': t('stop'), title: t('stop') }, STOP());
  const volume = h('input', { type: 'range', min: '0', max: '1', step: '0.05', 'aria-label': t('volume') }) as HTMLInputElement;
  // ponytail: Session1 has no volume property, so the slider starts at full. It sets the level, it cannot show it.
  volume.value = '1';
  const tracks = h('select', { 'aria-label': t('subtitles') }) as HTMLSelectElement;
  const msg = h('p', { class: 'error', role: 'status' });
  const sub = h('label', { class: 'sub' }, SUBS(), h('span', { class: 'grow' }, t('subtitles')), tracks);
  seek.addEventListener('change', () => void control(id, 'seek', Number(seek.value), msg));
  seek.addEventListener('input', () => seek.setAttribute('aria-valuetext', `${formatTime(Number(seek.value))} / ${formatTime(s.duration)}`));
  play.addEventListener('click', () => void control(id, s.state === 'paused' ? 'resume' : 'pause', null, msg));
  stop.addEventListener('click', () => void control(id, 'stop', null, msg));
  volume.addEventListener('change', () => void control(id, 'volume', Number(volume.value), msg));
  // ponytail: Session1 has no property for the track that is on. The list starts at Off (REQ-UI-003: no track at the start).
  tracks.addEventListener('change', () => void control(id, 'text_track', tracks.value, msg));
  const controls = h('div', { class: 'controls' }, play, stop, h('span', { style: 'width: 8px' }), VOLUME(), volume);
  const card = h('div', { class: 'card cast', 'data-session': id },
    h('div', { class: 'controls' }, live, h('span', { class: 'grow' }, to, title)), seek, times, controls, sub, msg);
  let trackKey = '';
  const update = (next: SessionState) => {
    s = next;
    // U2: never the raw device ID. The name of the list, else the last known name, else "a device".
    const device = hostS.devices.find((d) => d.id === s.device)?.name ?? hostS.names[s.device] ?? t('aDevice');
    to.textContent = to.title = t('castingTo', device);
    title.textContent = title.title = s.item;
    // REQ-UI-002: a live stream with no DVR window has only Stop. ponytail: the DVR seek and "Go to live" wait for
    // the sjurygg DvrWindow property (ARCHITECTURE.md §5.2); today the host sends dvr_window 0.
    const noSeek = s.live && !s.dvr_window;
    live.hidden = !s.live;
    seek.hidden = times.hidden = play.hidden = noSeek;
    seek.max = String(Math.max(1, Math.round(s.duration)));
    if (document.activeElement !== seek) seek.value = String(Math.round(s.position));
    seek.setAttribute('aria-valuetext', `${formatTime(s.position)} / ${formatTime(s.duration)}`);
    pos.textContent = formatTime(s.position);
    dur.textContent = formatTime(s.duration);
    const paused = s.state === 'paused';
    play.replaceChildren(paused ? PLAY(18) : PAUSE());
    play.setAttribute('aria-label', t(paused ? 'resume' : 'pause'));
    play.title = t(paused ? 'resume' : 'pause');
    card.dataset.state = s.state;
    const key = JSON.stringify(s.text_tracks);
    if (key !== trackKey && document.activeElement !== tracks) {
      trackKey = key;
      const value = tracks.value;
      tracks.replaceChildren(h('option', { value: '' }, t('subOff')), ...s.text_tracks.map((x) => h('option', { value: x.id }, x.label)));
      tracks.value = value;
      if (tracks.selectedIndex < 0) tracks.value = '';
    }
    sub.hidden = s.text_tracks.length === 0;
    if (s.error) msg.textContent = s.error.detail || errorText(s.error.code, '');
  };
  update(first);
  return { card, update };
}

function renderCasts(): void {
  const mine = tabSession();
  const sessions = mine ? [hostS.sessions[mine]!] : [];
  for (const [id, c] of cards) {
    if (id !== mine) {
      c.card.remove();
      cards.delete(id);
      // The cast ended: "sjurygg casts to <device>" is not true any more.
      status('');
    }
  }
  for (const s of sessions) {
    const c = cards.get(s.session);
    if (c) c.update(s);
    else {
      const n = castCard(s);
      cards.set(s.session, n);
      casts.prepend(n.card);
    }
  }
  const note = links[mine ?? '']?.follow ? t(onStop === 'playOn' ? 'castNotePlayOn' : 'castNoteStayPaused') : '';
  castNote.textContent = note;
  castNote.hidden = !note;
  if (!castNote.isConnected) casts.append(castNote);
  // Mockup 2A "Up next": the queue titles after the item on the TV, with their place in the queue. List only: sjurygg
  // has no command for one queue item.
  const s = sessions[0];
  if (s?.up_next.length) {
    upNext.replaceChildren(
      h('div', { class: 'section up-next-head' }, h('span', { id: 'up-next-head' }, t('upNext')), h('span', { class: 'dim' }, String(s.up_next.length))),
      h('div', { class: 'card up-next', role: 'list', 'aria-labelledby': 'up-next-head' },
        ...s.up_next.map((title, i) => h('div', { class: 'row', role: 'listitem' },
          h('span', { class: 'dim place' }, String(s.place + i + 1)), cutLine(title, 'ellipsis title')))),
    );
  }
  upNext.hidden = !s?.up_next.length;
  if (!upNext.isConnected) casts.append(upNext);
  casts.hidden = cards.size === 0;
}
const castNote = h('p', { class: 'dim cast-note' });
const upNext = h('div', { class: 'up-next-box' });

async function rescan(): Promise<void> {
  await inject();
  await chrome.tabs.sendMessage(tab.id!, { type: 'rescan' }).catch(() => {});
}

/** Injects the content script into the tab. The toolbar click gave activeTab (REQ-PRV-002). */
async function inject(): Promise<void> {
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id!, allFrames: true }, files: ['content.js'] });
    noAccess = false;
  } catch {
    noAccess = true;
  }
}

async function start(): Promise<void> {
  // ?tab=<id>: the browser test opens the popup in a tab of its own and names the page tab. Not in a release build.
  const param = B2TV_TEST_HOOKS ? Number(new URLSearchParams(location.search).get('tab')) : 0;
  tab = param ? await chrome.tabs.get(param) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]!;
  host = (() => {
    try {
      return /^https?:$/.test(new URL(tab.url ?? '').protocol) ? new URL(tab.url!).hostname : '';
    } catch {
      return '';
    }
  })();
  if (!(await chrome.runtime.sendMessage({ type: 'tabAllowed', tabId: tab.id }))) {
    site.textContent = site.title = '';
    const open = button(t('openSettings'), () => void chrome.runtime.openOptionsPage(), 'btn primary');
    main.replaceChildren(panel(t('privateTitle'), t('privateText'), h('div', {}, open), h('p', { class: 'dim' }, t('privateNote'))));
    return;
  }
  // The error of a context-menu cast: shown once, at the top (REQ-UI-010).
  const error = ((await chrome.storage.session.get(`tab:${tab.id}`))[`tab:${tab.id}`] as TabState | undefined)?.error;
  if (error) {
    showError(errorText(error.code, error.detail));
    await chrome.runtime.sendMessage({ type: 'clearError', tabId: tab.id });
  }
  const pattern = sitePattern(tab.url ?? '');
  allowed = pattern !== null && (await chrome.permissions.contains({ origins: [pattern] }));
  ({ allowCapture, onStop } = await getSettings());
  links = ((await chrome.storage.session.get('casts')).casts as Record<string, CastLink> | undefined) ?? {};
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session') return;
    if (`tab:${tab.id}` in changes) {
      // A cast of this tab failed after its start: the red error line in place of the status text.
      // Only after a cast of this popup: another open popup of the tab leaves the error to the badge.
      const failed = (changes[`tab:${tab.id}`]!.newValue as TabState | undefined)?.error;
      if (failed && castSent) {
        castSent = false;
        status('');
        showError(errorText(failed.code, failed.detail));
        void chrome.runtime.sendMessage({ type: 'clearError', tabId: tab.id });
      }
      void render();
    }
    if (changes.casts) {
      const had = tabSession();
      links = (changes.casts.newValue as Record<string, CastLink> | undefined) ?? {};
      renderCasts();
      if (had !== tabSession()) void render();
    }
    const next = changes.host?.newValue as HostState | undefined;
    if (!next) return;
    const had = tabSession();
    const changed = JSON.stringify([next.conn, next.devices]) !== JSON.stringify([hostS.conn, hostS.devices]);
    hostS = next;
    const redraw = changed || had !== tabSession();
    renderCasts();
    if (redraw) void render();
  });
  hostS = await refreshHost();
  renderCasts();
  await inject();
  await render();
  setTimeout(() => {
    waited = true;
    void render();
  }, 700);
}

void start();
