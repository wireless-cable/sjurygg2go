// Stream classification, the match rule and the source choice (REQ-DET-002, REQ-DET-003, REQ-DET-006).
// Pure: no browser API, so node --test runs it.
import { youtubeId } from './youtube.ts';

export type Kind = 'hls' | 'dash' | 'file';

/**
 * The document that a stream or a frame report comes from, as the browser gives it. A frame ID is not enough: it stays
 * the same when the frame goes to another page. `docId` is the documentId (Chrome 106, Firefox 153).
 */
export interface Doc {
  docId?: string;
  /** The origin of the document. '' or 'null': not known, or a document with no origin of its own (sandbox, srcdoc). */
  origin?: string;
}

/**
 * True when both can come from one document. With no documentId, the origin decides.
 * ponytail: Firefox 142 to 152 cannot tell two documents of one origin, or a sandboxed one. Upgrade: drop this case
 * when strict_min_version is 153.
 */
export function sameDoc(a: Doc, b: Doc): boolean {
  if (a.docId && b.docId) return a.docId === b.docId;
  const known = (d: Doc) => !!d.origin && d.origin !== 'null';
  return !known(a) || !known(b) || a.origin === b.origin;
}

/** A request that webRequest saw in a tab. `time` is ms since the epoch (webRequest `timeStamp`). */
export interface Stream extends Doc {
  url: string;
  kind: Kind;
  frameId: number;
  time: number;
  headers: Record<string, string>;
  /** True: the content script found it in the resource list of the frame (REQ-DET-002), not webRequest. */
  list?: boolean;
}

/** One `<video>` element, as the content script reports it. */
export interface Video {
  id: number;
  /** currentSrc when it is http(s), else null (blob:, MSE, empty). */
  src: string | null;
  /** Element size in CSS px, and the intrinsic video size. */
  w: number;
  h: number;
  vh: number;
  /** Seconds. null when not known. */
  duration: number | null;
  live: boolean;
  position: number;
  paused: boolean;
  drm: boolean;
  /** Date.now() at the first `playing` event that the content script saw, or null. */
  playingAt: number | null;
  title: string;
  /** The title is of the video element itself (title, aria-label), not of the document of its frame. */
  ownTitle: boolean;
  /** False when the browser would refuse captureStream (cross-origin without CORS). */
  captureOk: boolean;
}

export interface Frame extends Doc {
  url: string;
  videos: Video[];
  /** Host names of other sites that the frame plays video from (REQ-PRV-003, "Allow these sites too"). */
  hosts: string[];
}

/** Streams per tab: this many for the top frame, and this many for all other frames together. */
export const MAX_STREAMS = 20;
/** Longer URLs are dropped: a page must not fill storage.session with one URL. */
export const MAX_URL = 4096;
export const MAX_FRAMES = 50;
/** Videos per tab: this many for the top frame, and this many for all other frames together (L1: storage.session has
 * a quota). */
export const MAX_VIDEOS = 50;
/** A frame report larger than this, as JSON in UTF-8, is dropped (L1). */
export const MAX_FRAME_BYTES = 64 * 1024;
/** Other hosts per frame report (ARCHITECTURE.md §7, C1). */
export const MAX_HOSTS = 10;
/** Hosts per "Allow these sites too" click: the browser prompt then lists each one (§7, C1). */
export const MAX_ASK = 3;
/** Playlist URLs per frame report, from the resource list of the frame (REQ-DET-002, §7, C2). */
export const MAX_PLAYLISTS = 10;

/** A playlist in the resource list of a frame. `time`: ms since the epoch, when the request started. */
export interface Playlist {
  url: string;
  time: number;
}

/** REQ-DET-001: skip an element only when it is smaller than 160 x 90 px AND has no duration (NaN, 0). */
export function listed(w: number, h: number, duration: number): boolean {
  return (w >= 160 && h >= 90) || duration > 0;
}

const TYPES = new Map<string, Kind>(Object.entries({
  'application/vnd.apple.mpegurl': 'hls',
  'application/x-mpegurl': 'hls',
  'audio/mpegurl': 'hls',
  'audio/x-mpegurl': 'hls',
  'application/dash+xml': 'dash',
  'video/mp4': 'file',
  'video/webm': 'file',
  'video/ogg': 'file',
  'video/quicktime': 'file',
  'video/x-matroska': 'file',
}) as [string, Kind][]);
const ENDINGS = new Map<string, Kind>(Object.entries({
  m3u8: 'hls',
  mpd: 'dash',
  mp4: 'file',
  m4v: 'file',
  webm: 'file',
  mov: 'file',
  ogv: 'file',
  mkv: 'file',
}) as [string, Kind][]);
// Segments of HLS and DASH. They are never a source on their own.
const SEGMENTS = new Set(['ts', 'm4s', 'm4f', 'cmfv', 'cmfa', 'aac', 'vtt']);

/** Kind of a request by its URL ending and its Content-Type (REQ-DET-002). null: not a video. */
export function classify(href: string, contentType?: string | null): Kind | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const ending = url.pathname.split('/').pop()?.split('.').slice(1).pop()?.toLowerCase() ?? '';
  if (SEGMENTS.has(ending)) return null;
  const byEnding = ENDINGS.get(ending);
  if (byEnding === 'hls' || byEnding === 'dash') return byEnding;
  // The URL can also end in the query: a real player loads `/cdns/<id>?t.m3u8&v.m3u8` as image/jpeg.
  const byQuery = ENDINGS.get(url.search.split('.').slice(1).pop()?.toLowerCase() ?? '');
  if (byQuery === 'hls' || byQuery === 'dash') return byQuery;
  const type = contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  return TYPES.get(type) ?? byEnding ?? null;
}

/**
 * At most `max` items, the first ones, with an equal share for each site: the sites take turns. So the frames of one
 * site cannot use up a limit that they share with the player of another site.
 * ponytail: more than `max` sites with a grant can still do it. Upgrade: a limit that follows what the user selects.
 */
function fairShare<T>(items: T[], max: number, site: (x: T) => string): T[] {
  if (items.length <= max) return items;
  const count = new Map<string, number>();
  const turn = new Map<T, number>();
  for (const x of items) {
    const n = count.get(site(x)) ?? 0;
    turn.set(x, n);
    count.set(site(x), n + 1);
  }
  const keep = new Set([...items].sort((a, b) => turn.get(a)! - turn.get(b)!).slice(0, max));
  return items.filter((x) => keep.has(x));
}

/**
 * Adds a stream to the list of a tab: one entry per URL and frame, the newest up to MAX_STREAMS. In one document the
 * first time stays, and a webRequest entry replaces a resource-list entry: it has the headers of the real request. A
 * new document in the frame that loads the same URL replaces the entry of the document before. `frames`: a stream with
 * no origin (Chromium, a sandboxed frame) counts for the site of its frame.
 */
export function addStream(list: Stream[], s: Stream, frames: Record<string, Frame> = {}): Stream[] {
  if (s.url.length > MAX_URL) return list;
  const old = list.find((o) => o.url === s.url && o.frameId === s.frameId);
  if (!old) {
    const all = [...list, s];
    const site = (o: Stream) => siteOf(o.origin ?? '') || siteOf(frames[o.frameId]?.origin ?? '') || siteOf(frames[o.frameId]?.url ?? '');
    const part = (top: boolean) => fairShare(all.filter((o) => (o.frameId === 0) === top).reverse(), MAX_STREAMS, site);
    const keep = new Set([...part(true), ...part(false)]);
    return all.filter((o) => keep.has(o));
  }
  const replace = sameDoc(old, s) ? old.list && !s.list : s.time > old.time;
  return replace ? list.map((o) => (o === old ? s : o)) : list;
}

/**
 * The HLS and DASH playlists of a resource list (content script, REQ-DET-002): the rule of `classify` on the URL
 * alone, http(s) only, once each, the newest MAX_PLAYLISTS. `timeOrigin` + `startTime` gives the time of the request.
 */
export function playlists(entries: readonly { name: string; startTime: number }[], timeOrigin: number): Playlist[] {
  const out = new Map<string, number>();
  for (const e of entries) {
    const kind = classify(e.name);
    if ((kind === 'hls' || kind === 'dash') && e.name.length <= MAX_URL && !out.has(e.name)) out.set(e.name, Math.round(timeOrigin + e.startTime));
  }
  return [...out].map(([url, time]) => ({ url, time })).slice(-MAX_PLAYLISTS);
}

/**
 * Boundary C2: the playlists of a frame report become streams of that frame. A hostile frame controls them, so
 * only http(s) playlist URLs of at most MAX_URL pass, once each, at most MAX_PLAYLISTS. The cast sends only the
 * `Referer` (the frame origin and `/`, as the browser sends it under strict-origin-when-cross-origin) and the
 * `Origin` of the frame, never the path or the query of the frame, never a cookie (REQ-DET-002, REQ-PRV-020).
 */
export function cleanPlaylists(x: unknown, frameId: number, frameUrl: string): Stream[] {
  const out: Stream[] = [];
  const page = httpUrl(frameUrl);
  if (!page) return out;
  const origin = new URL(page).origin;
  const headers = { Referer: `${origin}/`, Origin: origin };
  for (const p of Array.isArray(x) ? x.slice(0, MAX_PLAYLISTS) : []) {
    const url = httpUrl((p as Partial<Playlist> | null)?.url);
    const kind = url ? classify(url) : null;
    if (!url || (kind !== 'hls' && kind !== 'dash') || out.some((s) => s.url === url)) continue;
    out.push({ url, kind, frameId, time: num((p as Partial<Playlist>).time), headers: { ...headers }, list: true });
  }
  return out;
}

const origin = (href: string) => {
  try {
    return new URL(href).origin;
  } catch {
    return '';
  }
};
/** An audio-only media playlist by its path or query (Vimeo `st=audio`, `/audio/`). It has no picture (F8). */
const audioOnly = (href: string) => {
  try {
    const u = new URL(href);
    return /audio/i.test(u.pathname + u.search);
  } catch {
    return false;
  }
};
// ponytail: a master playlist is "an earlier playlist of the same kind, on the same origin, loaded at most MASTER_GAP
// ms before". The folder is no sign: a master can give its media playlists in any folder of the host (Vimeo:
// ../../../<id>/avf/<id>/, F8). The extension never reads the playlist body. Upgrade: read the body on Firefox
// (filterResponseData) if a site breaks this rule.
const MASTER_GAP = 5000;
/**
 * `playingAt` is the first time that the content script saw the video not paused. That is `play()`, and an MSE
 * player can request its playlist after it (Dailymotion: 14 ms to 327 ms, F2). A stream that starts at most AFTER_PLAY
 * ms after `playingAt` is still a stream of the video. 2 s is 6 times the gap seen, and far below the time to the
 * next video of a frame (MASTER_GAP and more).
 */
export const AFTER_PLAY = 2000;

/**
 * The stream that plays in a video (REQ-DET-003, ARCHITECTURE.md §3.2). A video with an http(s) src plays that
 * URL: only the request of that URL matches. The rule "last stream of the frame" is only for a video without an
 * http(s) src (blob:, MSE).
 */
export function matchStream(video: Video, frameId: number, streams: Stream[]): Stream | null {
  if (video.src) {
    const same = streams.filter((s) => s.url === video.src);
    return same.find((s) => s.frameId === frameId) ?? same[0] ?? null;
  }
  const own = streams
    .filter((s) => s.kind !== 'file' && s.frameId === frameId)
    .filter((s) => video.playingAt === null || s.time <= video.playingAt + AFTER_PLAY)
    .sort((a, b) => a.time - b.time);
  // An audio-only playlist is never the pick, and never the master of the pick, when another playlist is there (F8).
  const av = own.filter((s) => !audioOnly(s.url));
  const list = av.length ? av : own;
  let pick = list.at(-1);
  if (!pick) return null;
  for (let i = list.length - 2; i >= 0; i--) {
    const m = list[i]!;
    if (m.kind === pick.kind && origin(m.url) === origin(pick.url) && pick.time - m.time <= MASTER_GAP) {
      pick = m;
    }
  }
  return pick;
}

export type Source =
  | { kind: 'youtube'; id: string }
  | { kind: Kind; url: string; headers: Record<string, string> }
  | { kind: 'capture' }
  | { kind: 'drm' }
  | { kind: 'none' };

/** What the popup shows of a source: its host, or the YouTube ID. A player can change the path of its playlist at any
 * time, so the full URL does not count. */
export const sourceKey = (s: Source): string => ('url' in s ? sourceHost(s.url) : s.kind === 'youtube' ? `youtube:${s.id}` : s.kind);

export interface SourceInput {
  youtube: string | null;
  drm: boolean;
  stream: Stream | null;
  direct: string | null;
  captureOk: boolean;
  allowCapture: boolean;
}

/** One source per video, in the order of REQ-DET-006 and the flow of ARCHITECTURE.md §3.2. */
export function chooseSource(i: SourceInput): Source {
  if (i.youtube) return { kind: 'youtube', id: i.youtube };
  if (i.drm) return { kind: 'drm' };
  if (i.stream) return { kind: i.stream.kind, url: i.stream.url, headers: i.stream.headers };
  if (i.direct) return { kind: 'file', url: i.direct, headers: {} };
  if (i.allowCapture && i.captureOk) return { kind: 'capture' };
  return { kind: 'none' };
}

/** An IP address as the host of a URL. */
const isIp = (host: string) => /^\[|\.\d+$/.test(host);
const isLocalhost = (host: string) => /(^|\.)localhost\.?$/.test(host);

/**
 * The URL that the browser requests for an http video of an https page: it changes http to https, except for an IP
 * address or localhost (Mixed Content, "upgrade a mixed content request"). `currentSrc` keeps the http URL.
 * ponytail: an http page with an HSTS video host stays http, unless webRequest saw the https request. No browser API
 * tells it.
 */
function requestedUrl(src: string, frame: Frame): string {
  const secure = (frame.url || frame.origin || '').startsWith('https:');
  const host = sourceHost(src);
  return secure && !isIp(host) && !isLocalhost(host) ? src.replace(/^http:/, 'https:') : src;
}

/** The source of one video of a frame, from the tab state. A stream of another document of the frame does not count. */
export function sourceOf(video: Video, frameId: number, frame: Frame, streams: Stream[], allowCapture: boolean) {
  const own = streams.filter((s) => s.frameId !== frameId || sameDoc(s, frame));
  // The request that webRequest saw decides: http stays http when the browser sent it so.
  const secured = video.src?.replace(/^http:/, 'https:') ?? null;
  const seen = matchStream(video, frameId, own) ?? (secured === video.src ? null : matchStream({ ...video, src: secured }, frameId, own));
  return chooseSource({
    youtube: youtubeId(frame.url) ?? (video.src ? youtubeId(video.src) : null),
    drm: video.drm,
    stream: seen,
    direct: video.src && requestedUrl(video.src, frame),
    captureOk: video.captureOk,
    allowCapture,
  });
}

/** A video row of the popup. */
export interface Row {
  frameId: number;
  video: Video;
  source: Source;
  key: string;
}

export const castable = (r: Row) => r.source.kind !== 'drm' && r.source.kind !== 'none';

/**
 * REQ-UI-001: the largest video that plays, else the first one that can be cast. L4: a video of the top frame comes
 * first, so a frame of another site cannot take the selection with a large size.
 */
export function defaultSelection(rows: Row[]): string | null {
  const top = (r: Row) => (r.frameId === 0 ? 0 : 1);
  const ok = rows.filter(castable).sort((a, b) => top(a) - top(b));
  const playing = ok.filter((r) => !r.video.paused).sort((a, b) => top(a) - top(b) || b.video.w * b.video.h - a.video.w * a.video.h);
  return (playing[0] ?? ok[0])?.key ?? null;
}

const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const str = (x: unknown) => (typeof x === 'string' ? x : '');
/** A size in px: 0 to MAX_SIZE (L4: a page cannot win the default selection with a huge size). */
export const MAX_SIZE = 16384;
const size = (x: unknown) => Math.min(Math.max(num(x), 0), MAX_SIZE);
/** An http(s) URL of at most MAX_URL characters, else null. */
export const httpUrl = (x: unknown): string | null => {
  const u = str(x);
  return /^https?:/.test(u) && u.length <= MAX_URL ? u : null;
};

/** A title from a page loses control and format characters (bidi overrides, zero-width), so it cannot fake other text.
 * At most 200 code points, the unit of the host limit: a cut never splits a surrogate pair. */
export const cleanTitle = (x: unknown) => [...str(x).replace(/[\p{Cc}\p{Cf}]/gu, '')].slice(0, 200).join('');

/** Boundary C2: a video from a page process. Keeps only known fields of the right type. */
export function cleanVideo(v: Partial<Video>): Video {
  return {
    id: num(v.id),
    src: httpUrl(v.src),
    w: size(v.w),
    h: size(v.h),
    vh: size(v.vh),
    duration: typeof v.duration === 'number' && v.duration > 0 ? v.duration : null,
    live: v.live === true,
    position: num(v.position),
    paused: v.paused !== false,
    drm: v.drm === true,
    playingAt: typeof v.playingAt === 'number' ? v.playingAt : null,
    title: cleanTitle(v.title),
    ownTitle: v.ownTitle === true,
    captureOk: v.captureOk === true,
  };
}

/**
 * The site of a URL: the last two labels of its host name, or the full IP address.
 * ponytail: two sites under a suffix such as co.uk count as one. Use it only for a display text or a share of a limit.
 * Upgrade: a suffix list.
 */
const siteOf = (url: string) => {
  const host = sourceHost(url).replace(/\.$/, '');
  return isIp(host) ? host : host.split('.').slice(-2).join('.');
};

/**
 * The browser gives the URL of a page with no title as the title of the tab, with or without the scheme, and with
 * decoded escapes. The path and the query can hold a token. Such a title has a host name before its first "/": no
 * white space, and a "." or a ":". The host name of `url` can also be one label ("nas/film").
 * ponytail: a real title such as "Vol.1/2" also counts as a URL. The cost is only the better title.
 */
function isUrlTitle(title: string, url: string): boolean {
  const first = /^[^\s/]+(?=\/)/.exec(title)?.[0];
  return first !== undefined && (/[.:]/.test(first) || !sourceHost(url).includes('.'));
}

/**
 * The video with the title to show and to cast. The document of a player frame often has the name of the player as its
 * title, so a video of a subframe with no title of its own gets the title of the tab, when the two are of the same
 * site. An embed from another site keeps the title of its frame: the tab then has the title of an article. Call it at
 * the time of use: the title of the tab can change after the frame report. The browser can give no title and no URL of
 * the tab (no grant for the top site). A title that is a URL does not count.
 */
export function withTitle(video: Video, frameId: number, frameUrl: string, tab?: { title?: string; url?: string }): Video {
  const site = siteOf(frameUrl);
  const use = frameId !== 0 && !video.ownTitle && site !== '' && site === siteOf(tab?.url ?? '');
  const title = use ? cleanTitle(tab?.title).trim() : '';
  return title && !isUrlTitle(title, tab?.url ?? '') ? { ...video, title } : video;
}

/**
 * A host name that the popup can show and ask a grant for (ARCHITECTURE.md §7, C1): lower-case DNS syntax with at
 * least one dot, in the form that the URL parser gives (punycode). The last label starts with a letter, so no IPv4
 * form passes (127.0.0.1, 0x7f.1). IPv6 has ':' or '[' and fails the syntax.
 */
export function hostName(x: unknown): string | null {
  const s = str(x);
  if (s.length > 253 || !/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) return null;
  try {
    return new URL(`http://${s}/`).hostname === s ? s : null;
  } catch {
    return null;
  }
}

/** Boundary C2: the other hosts of a frame report. Valid names only, once each, not `own`, at most MAX_HOSTS. */
export function cleanHosts(x: unknown, own: string): string[] {
  const out = new Set<string>();
  for (const h of Array.isArray(x) ? x.slice(0, 100) : []) {
    const n = hostName(h);
    if (n && n !== own) out.add(n);
  }
  return [...out].slice(0, MAX_HOSTS);
}

/** Boundary C2: a frame report. The URL is dropped when it is not http(s) or too long. `own`: the sender host. */
export function cleanFrame(url: unknown, videos: unknown[], hosts?: unknown, own = ''): Frame {
  return {
    url: httpUrl(url) ?? '',
    videos: videos.slice(0, MAX_VIDEOS).map((v) => cleanVideo((v ?? {}) as Partial<Video>)),
    hosts: cleanHosts(hosts, own),
  };
}

/**
 * Sets the frame of a tab. A report larger than MAX_FRAME_BYTES is ignored. The top frame always has its place and its
 * own MAX_VIDEOS. The other frames share the rest of MAX_FRAMES and one more MAX_VIDEOS (L1, `fairShare`).
 */
export function putFrame(frames: Record<string, Frame>, frameId: number, frame: Frame): Record<string, Frame> {
  if (new TextEncoder().encode(JSON.stringify(frame)).length > MAX_FRAME_BYTES) return frames;
  const own = String(frameId);
  // The frame of this report is the last one: with equal shares, the frames before it keep theirs.
  const all: [string, Frame][] = [...Object.entries(frames).filter(([id]) => id !== own), [own, { ...frame, videos: frame.videos.slice(0, MAX_VIDEOS) }]];
  const site = (f: Frame) => siteOf(f.origin ?? f.url);
  const subs = fairShare(all.filter(([id]) => id !== '0'), MAX_FRAMES - 1, ([, f]) => site(f));
  // The first video of each frame, then the second one, and so on.
  const videos = subs.flatMap(([, f]) => f.videos.map((video, i) => ({ f, video, i }))).sort((a, b) => a.i - b.i);
  const keep = new Set(fairShare(videos, MAX_VIDEOS, (x) => site(x.f)).map((x) => x.video));
  return Object.fromEntries([...all.filter(([id]) => id === '0'), ...subs.map(([id, f]): [string, Frame] => [id, { ...f, videos: f.videos.filter((v) => keep.has(v)) }])]);
}

/** The host name of a source URL for the popup row, in punycode form (an IDN cannot look like another host). */
export function sourceHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** 902 -> "15:02", 3723 -> "1:02:03". A negative or not finite value is "0:00". */
export function formatTime(sec: number): string {
  const s = Number.isFinite(sec) ? Math.max(0, Math.floor(sec)) : 0;
  const mm = String(Math.floor(s / 60) % 60);
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}

/** A URL for a log line: the origin only, then "/…" (ARCHITECTURE.md §8.2). A path can hold a token. */
export function logUrl(href: string): string {
  try {
    return `${new URL(href).origin}/…`;
  } catch {
    return '…';
  }
}
