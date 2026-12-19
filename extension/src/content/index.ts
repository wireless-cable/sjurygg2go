// Content script: lists the <video> elements of its frame and reports them to the background (REQ-DET-001,
// REQ-DET-004, ARCHITECTURE.md §3.1). It reads only the video elements, the frame URL, the page title, the HLS and
// DASH playlist URLs of the resource list (REQ-DET-002), and the host names of the other sites that the frame plays
// video from (frame src, video src; REQ-PRV-003).
// The background injects it on a toolbar click (activeTab) or registers it for the allowed sites.
import { cleanTitle, listed, MAX_HOSTS, playlists, type Video } from '../shared/detect.ts';

const flag = globalThis as { __sjurygg2go?: boolean };

if (!flag.__sjurygg2go) {
  flag.__sjurygg2go = true;
  start();
}

function start(): void {
  const ids = new WeakMap<HTMLVideoElement, number>();
  const playingAt = new WeakMap<HTMLVideoElement, number>();
  let next = 1;
  let port: chrome.runtime.Port | null = null;
  let last = '';
  let timer = 0;
  let stopped = false;

  const httpSrc = (v: HTMLVideoElement) => (/^https?:/.test(v.currentSrc) ? v.currentSrc : null);
  const captureOk = (v: HTMLVideoElement) => {
    if (v.crossOrigin !== null || !httpSrc(v)) return true;
    try {
      return new URL(v.currentSrc).origin === location.origin;
    } catch {
      return false;
    }
  };

  function describe(v: HTMLVideoElement): Video | null {
    const r = v.getBoundingClientRect();
    const d = v.duration;
    if (!listed(r.width, r.height, d)) return null;
    if (!ids.has(v)) ids.set(v, next++);
    if (!v.paused && !playingAt.has(v)) playingAt.set(v, Date.now());
    const own = v.title || v.getAttribute('aria-label');
    const title = own || document.title || location.hostname;
    return {
      id: ids.get(v)!,
      src: httpSrc(v),
      w: Math.round(r.width),
      h: Math.round(r.height),
      vh: v.videoHeight,
      duration: Number.isFinite(d) && d > 0 ? d : null,
      live: d === Infinity,
      position: v.currentTime,
      paused: v.paused,
      drm: v.mediaKeys !== null && v.mediaKeys !== undefined,
      playingAt: playingAt.get(v) ?? null,
      title: cleanTitle(title),
      ownTitle: !!own,
      captureOk: captureOk(v),
    };
  }

  /**
   * Host names of other sites: video files first, then frames (top frame only) that are visible and of video size, so ad, consent and captcha frames do not show and cannot push the video hosts out.
   * ponytail: a player frame inside a frame of another site is not found (only the top frame reads its frames).
   * Upgrade: read the frames in each frame too, if a site nests its player.
   */
  function otherHosts(): string[] {
    // A playlist of the resource list needs no grant for its site (REQ-PRV-003): it goes as a URL, not as a host.
    const urls: string[] = [];
    for (const el of document.querySelectorAll<HTMLVideoElement | HTMLSourceElement>('video, video source')) urls.push(el.src);
    if (window === window.top) {
      for (const f of document.querySelectorAll('iframe')) {
        const r = f.getBoundingClientRect();
        if (listed(r.width, r.height, 0) && getComputedStyle(f).visibility === 'visible') urls.push(f.src);
      }
    }
    const hosts = new Set<string>();
    for (const u of urls) {
      try {
        const x = new URL(u);
        if (/^https?:$/.test(x.protocol) && x.hostname !== location.hostname) hosts.add(x.hostname);
      } catch {}
    }
    return [...hosts].slice(0, MAX_HOSTS);
  }

  function report(): void {
    timer = 0;
    const videos = [...document.querySelectorAll('video')].map(describe).filter((v) => v !== null);
    // ponytail: the resource list holds 250 entries by default; a playlist after a full list is not found.
    // Upgrade: collect the entries of the PerformanceObserver below, if a site loads its playlist late.
    const lists = playlists(performance.getEntriesByType('resource'), performance.timeOrigin);
    const msg = JSON.stringify({ type: 'videos', url: location.href, videos, hosts: otherHosts(), playlists: lists });
    if (msg === last && port) return;
    last = msg;
    send(JSON.parse(msg));
  }

  function send(m: object): void {
    if (stopped) return;
    try {
      if (!port) {
        port = chrome.runtime.connect(chrome.runtime.id, { name: 'videos' });
        port.onDisconnect.addListener(() => (port = null));
      }
      port.postMessage(m);
    } catch {
      port = null; // The extension was reloaded or removed. Nothing to do.
    }
  }

  const soon = () => {
    if (!timer) timer = setTimeout(report, 250);
  };
  // The state of each video (DRM, listed) goes to the background at once, so the menu is built before a right-click.
  // `loadstart`: the element loads a new source (a new src, also a new blob: URL of an MSE player, or load()). The
  // player can play the next video in the same element: the start time of the old video is then wrong (F2b).
  for (const ev of ['loadstart', 'loadedmetadata', 'durationchange', 'playing', 'pause', 'emptied', 'seeked', 'resize', 'encrypted']) {
    document.addEventListener(
      ev,
      (e) => {
        const v = e.target;
        if (ev === 'loadstart' && v instanceof HTMLVideoElement) playingAt.delete(v);
        if (ev === 'playing' && v instanceof HTMLVideoElement && !playingAt.has(v)) playingAt.set(v, Date.now());
        soon();
      },
      true,
    );
  }
  // The context menu needs to know which video it is for (DRM state, ARCHITECTURE.md §3.3). The pointer moves onto
  // the video before the right-click, so the hint arrives before Chromium shows the menu (R5).
  let hinted = 0;
  const hint = (e: Event) => {
    // Only real pointer events: a page script must not choose the video of the menu.
    if (!e.isTrusted) return;
    const v = e.target;
    const id = v instanceof HTMLVideoElement ? ids.get(v) : undefined;
    if (id === undefined || (id === hinted && e.type === 'pointerover')) return;
    hinted = id;
    send({ type: 'menu', id });
  };
  document.addEventListener('pointerover', hint, true);
  document.addEventListener('contextmenu', hint, true);
  new MutationObserver(soon).observe(document, { childList: true, subtree: true });
  // A playlist that loads after the last report (an XHR of the player) goes to the background too.
  new PerformanceObserver((l) => void (playlists(l.getEntries(), 0).length && soon())).observe({ type: 'resource' });
  /** currentSrc of each video at the pause of a cast. A new src at the end means another video: no seek. */
  const castSrc = new Map<number, string>();
  /** The background pauses and resumes the video of a cast (REQ-CST-002, REQ-CST-020, ARCHITECTURE.md §3.4). */
  function tabVideo(m: { id?: unknown; action?: unknown; position?: unknown; play?: unknown }): Promise<string> | void {
    const v = [...document.querySelectorAll('video')].find((x) => ids.get(x) === m.id);
    if (!v) return console.info('sjurygg2go: the video of the cast is gone');
    // REQ-CST-001: the position of now. A playing video sends no event, so its last report is old.
    if (m.action === 'position') return Promise.resolve(String(v.currentTime));
    if (m.action === 'pause') {
      castSrc.set(m.id as number, v.currentSrc);
      v.pause();
      return;
    }
    if (m.action !== 'resume') return;
    if (castSrc.get(m.id as number) !== v.currentSrc) return console.info('sjurygg2go: the page changed the video during the cast');
    castSrc.delete(m.id as number);
    if (m.position === 'end') v.currentTime = Number.isFinite(v.duration) ? v.duration : v.currentTime;
    else if (typeof m.position === 'number' && Number.isFinite(m.position)) v.currentTime = m.position;
    if (m.play !== true) return;
    // A frame with no user activation (a player frame of another site): the browser refuses play() with sound
    // (NotAllowedError), and allows it muted. The player controls show "muted"; the user unmutes there. The answer
    // 'muted' tells the background, and the popup shows a note.
    return v.play()
      .then(() => '')
      .catch((e: unknown) => {
        console.info('sjurygg2go: play', String(e));
        if ((e as Error)?.name !== 'NotAllowedError') return '';
        v.muted = true;
        return v.play().then(() => 'muted');
      })
      .catch((e: unknown) => (console.info('sjurygg2go: play muted', String(e)), ''));
  }

  chrome.runtime.onMessage.addListener((m: { type?: string; id?: unknown; action?: unknown; position?: unknown; play?: unknown }, _sender, reply) => {
    const played = m?.type === 'tabVideo' ? tabVideo(m) : undefined;
    if (played) {
      // An open channel until the answer: the background waits for it (true keeps the channel open).
      void played.then(reply);
      return true;
    }
    // The site is no longer allowed (permissions.onRemoved): report nothing more on this page.
    // ponytail: a toolbar click on this page before a reload then finds no video. Upgrade: restart on a popup rescan.
    if (m?.type === 'stop') stopped = true;
    if (m?.type === 'rescan') {
      last = '';
      report();
    }
  });
  report();
}
