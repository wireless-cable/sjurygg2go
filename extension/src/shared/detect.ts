// Stream classification, the match rule and the source choice (REQ-DET-002, REQ-DET-003, REQ-DET-006).
// Pure: no browser API, so node --test runs it.
import { youtubeId } from './youtube.ts';

export type Kind = 'hls' | 'dash' | 'file';

/** A request that webRequest saw in a tab. `time` is ms since the epoch (webRequest `timeStamp`). */
export interface Stream {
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

export interface Frame {
  url: string;
  videos: Video[];
  /** Host names of other sites that the frame plays video from (REQ-PRV-003, "Allow these sites too"). */
  hosts: string[];
}

export const MAX_STREAMS = 20;
/** Longer URLs are dropped: a page must not fill storage.session with one URL. */
export const MAX_URL = 4096;
export const MAX_FRAMES = 50;
/** Videos per tab, all frames together (L1: storage.session has a quota). */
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
 * Adds a stream to the list of a tab: one entry per URL (the first time stays), at most MAX_STREAMS, the newest.
 * A webRequest entry replaces a resource-list entry of the same URL: it has the headers of the real request.
 */
export function addStream(list: Stream[], s: Stream): Stream[] {
  if (s.url.length > MAX_URL) return list;
  const i = list.findIndex((o) => o.url === s.url);
  if (i < 0) return [...list, s].slice(-MAX_STREAMS);
  return list[i]!.list && !s.list ? list.map((o, j) => (j === i ? s : o)) : list;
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
  if (video.src) return streams.find((s) => s.url === video.src) ?? null;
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

/** The source of one video of a frame, from the tab state. */
export function sourceOf(video: Video, frameId: number, frame: Frame, streams: Stream[], allowCapture: boolean) {
  return chooseSource({
    youtube: youtubeId(frame.url) ?? (video.src ? youtubeId(video.src) : null),
    drm: video.drm,
    stream: matchStream(video, frameId, streams),
    direct: video.src,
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
 * ponytail: two sites under a suffix such as co.uk count as one. Use it only for a display text. Upgrade: a suffix list.
 */
const siteOf = (url: string) => {
  const host = sourceHost(url).replace(/\.$/, '');
  return /^\[|\.\d+$/.test(host) ? host : host.split('.').slice(-2).join('.');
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
 * Sets the frame of a tab. A new frame past MAX_FRAMES and a report larger than MAX_FRAME_BYTES are ignored. The frame
 * keeps only the videos that fit in MAX_VIDEOS for the tab, after the videos of the other frames (L1).
 */
export function putFrame(frames: Record<string, Frame>, frameId: number, frame: Frame): Record<string, Frame> {
  if (!(frameId in frames) && Object.keys(frames).length >= MAX_FRAMES) return frames;
  if (new TextEncoder().encode(JSON.stringify(frame)).length > MAX_FRAME_BYTES) return frames;
  const others = Object.entries(frames).reduce((n, [id, f]) => (id === String(frameId) ? n : n + f.videos.length), 0);
  return { ...frames, [frameId]: { ...frame, videos: frame.videos.slice(0, Math.max(0, MAX_VIDEOS - others)) } };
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
