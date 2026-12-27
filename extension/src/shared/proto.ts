// The message protocol between the extension and the native host (ARCHITECTURE.md §4.1). Pure: no browser API.
// host/src/proto.rs is the other side. Keep the two the same.

import type { Source, Video } from './detect.ts';

export const VERSION = 1;
export const HOST_NAME = 'io.github.wireless_cable.sjurygg2go';
/** Longest cast URL, in bytes (REQ-HST-003). */
export const MAX_URL = 8 * 1024;
/** The only request headers that go to the host (REQ-PRV-020), in lower case. */
export const HEADER_NAMES = ['cookie', 'referer', 'origin', 'user-agent'] as const;
export type HeaderName = (typeof HEADER_NAMES)[number];

/** `dialog`: the host asks with the sjurygg dialog when the device is busy (context menu, ARCHITECTURE.md §5.1). */
export type Mode = 'ask' | 'append' | 'replace' | 'dialog';
export type Kind = 'file' | 'hls' | 'dash';
export type Action = 'pause' | 'resume' | 'stop' | 'seek' | 'volume' | 'text_track';

/** A request without `v` and `id`: `native.ts` adds them. */
export type Request =
  | { type: 'hello'; browser: string; extension_version: string }
  | { type: 'devices.list' }
  | {
      type: 'cast.url';
      device: string;
      url: string;
      kind: Kind;
      title: string;
      page_url: string;
      /** Seconds, or null for live. */
      start: number | null;
      headers: Partial<Record<HeaderName, string>>;
      mode: Mode;
    }
  | { type: 'cast.youtube'; device: string; video_id: string; start: number | null; title: string; mode: Mode }
  | { type: 'capture.start'; device: string; mime: string; title: string; mode: Mode }
  | { type: 'capture.chunk'; session: string; data: string }
  | { type: 'capture.end'; session: string }
  | { type: 'queue.remember'; mode: 'append' | 'replace' }
  | { type: 'session.control'; session: string; action: Action; value?: number | string | null };

export interface HostError {
  /** `invalid_message`, `invalid_url`, `invalid_header`, `unsupported`, `no_daemon`, `no_session_bus`,
   * `unknown_session`, `old_daemon`, `unknown_device`, `ask_user`, `url_refused`, `cancelled`, `invalid_argument`,
   * `unavailable`, `youtube_unavailable`, `sjurygg_error`, and for a session: `connect_failed`, `key_changed`, `device_lost`, `item_failed`, `item_stopped`,
   * `ffmpeg_missing`. */
  code: string;
  detail: string;
}

export interface Device {
  id: string;
  name: string;
  protocol: string;
  playing: boolean;
  /** Only for a device that the user added in sjurygg. A LAN device can announce the same name, but not this. */
  address?: string;
}

export interface SessionState {
  session: string;
  /** The device ID of the session, as in the `devices` list. */
  device: string;
  state: string;
  position: number;
  duration: number;
  live: boolean;
  dvr_window: number;
  text_tracks: { id: string; label: string }[];
  item: string;
  /** The titles after `item` in the sjurygg queue (REQ-UI-002, "Up next"). */
  up_next: string[];
  /** The place of `item` in the queue, from 1. 0: sjurygg names no current item. */
  place: number;
  /** A sjuryggd error. `detail` is the sjurygg text for the user. */
  error?: HostError;
}

/** A message from the host. `id` is set on the answer to a request. */
export type HostMessage =
  | { v: 1; type: 'result'; id: number | null; ok: boolean; error?: HostError; session?: string; mode?: 'append' | 'replace' }
  | { v: 1; type: 'devices'; id?: number; devices: Device[] }
  | ({ v: 1; type: 'session' } & SessionState)
  | { v: 1; type: 'session.ended'; session: string; last_position: number; reason: 'stopped' | 'finished' | 'error'; error?: HostError };

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** A shape check of a message from the host: the version, the type and the fields that the background reads. */
export function isHostMessage(x: unknown): x is HostMessage {
  if (!isObject(x) || x.v !== VERSION) return false;
  switch (x.type) {
    case 'result':
      return (
        (x.id === null || typeof x.id === 'number') &&
        typeof x.ok === 'boolean' &&
        (x.error === undefined || (isObject(x.error) && typeof x.error.code === 'string')) &&
        (x.session === undefined || typeof x.session === 'string') &&
        (x.mode === undefined || x.mode === 'append' || x.mode === 'replace')
      );
    case 'devices':
      return (
        Array.isArray(x.devices) &&
        x.devices.every((d) => isObject(d) && typeof d.id === 'string' && typeof d.name === 'string' &&
          (d.address === undefined || typeof d.address === 'string'))
      );
    case 'session':
      return (
        typeof x.session === 'string' &&
        typeof x.device === 'string' &&
        typeof x.state === 'string' &&
        typeof x.position === 'number' &&
        typeof x.duration === 'number' &&
        typeof x.item === 'string' &&
        Array.isArray(x.text_tracks) &&
        x.text_tracks.every((t) => isObject(t) && typeof t.id === 'string' && typeof t.label === 'string') &&
        Array.isArray(x.up_next) &&
        x.up_next.every((t) => typeof t === 'string') &&
        Number.isInteger(x.place)
      );
    case 'session.ended':
      return (
        typeof x.session === 'string' &&
        typeof x.last_position === 'number' &&
        Number.isFinite(x.last_position) &&
        (x.reason === 'stopped' || x.reason === 'finished' || x.reason === 'error') &&
        (x.error === undefined || (isObject(x.error) && typeof x.error.code === 'string' && typeof x.error.detail === 'string'))
      );
    default:
      return false;
  }
}

/** Message keys of the error codes of the host and the background (REQ-UI-060). */
const ERROR_KEYS: Record<string, string> = {
  unsupported: 'errUnsupported', no_host: 'hostMissingTitle', host_exited: 'hostExitedTitle', no_daemon: 'noDaemonTitle', unavailable: 'noDaemonTitle',
  no_session_bus: 'noBusTitle', unknown_device: 'errUnknownDevice', unknown_session: 'errUnknownSession', old_daemon: 'errOldDaemon', no_video: 'errNoVideo',
  private: 'privateTitle', connect_failed: 'errConnectFailed', no_youtube: 'errNoYoutube', no_capture: 'errNoCapture', source_changed: 'errListChanged',
  youtube_unavailable: 'errYoutubeUnavailable',
  // The page chooses the title of the item: these errors have a fixed text, never the detail (C1).
  item_failed: 'errItemFailed', item_stopped: 'errItemFailed', ffmpeg_missing: 'errFfmpegMissing',
};

/** The message key and its substitutions for an error code: give them to `t()`. An unknown code gives `errOther`. */
export function errorMessage(code: string, detail: string): [string, ...string[]] {
  // key_changed: the detail is the device ID, from the network (B3). In single quotes for a POSIX shell, as sjurygg.
  if (code === 'key_changed') return ['errKeyChanged', `sjurygg remove-device '${detail.replaceAll("'", "'\\''")}'`];
  return Object.hasOwn(ERROR_KEYS, code) ? [ERROR_KEYS[code]!] : ['errOther', detail || code];
}

// ---- The connection to the host and sjuryggd (REQ-UI-060, mockup 6) ----

/** `ok`, or the problem that the popup and the pages show with its fix. */
export type Conn = 'ok' | 'no_host' | 'host_exited' | 'no_daemon' | 'no_session_bus' | 'unavailable' | 'error';

/** The host state of the background, in storage.session under `host` (ARCHITECTURE.md §3.1). */
export interface HostState {
  conn: Conn;
  /** The text of the browser or D-Bus error, for "Details" under the fix. */
  detail: string;
  devices: Device[];
  /** The last known names by device ID, also of devices that left the list (REQ-UI-002). Only the newest 256. */
  names: Record<string, string>;
  sessions: Record<string, SessionState>;
}

export const NO_HOST_STATE: HostState = { conn: 'ok', detail: '', devices: [], names: {}, sessions: {} };

/** The state of the connection after `devices.list`: the answer, or the error of `native.ts`. */
export function connOf(answer: HostMessage | Error): { conn: Conn; detail: string; devices?: Device[] } {
  if (answer instanceof Error) {
    // native.ts: a timeout says "no answer", a full queue "unavailable". The browser says that it found no host
    // manifest (Chromium "…host not found.", Firefox "No such native application …"). Each other error: the host
    // stopped (Chromium "Native host has exited.", native.ts "host disconnected").
    const m = answer.message;
    const conn = /^(no answer|unavailable$)/.test(m) ? 'unavailable' : /host not found|^No such native application/.test(m) ? 'no_host' : 'host_exited';
    return { conn, detail: m };
  }
  if (answer.type === 'devices') return { conn: 'ok', detail: '', devices: answer.devices };
  const code = answer.type === 'result' ? answer.error?.code : undefined;
  const known: Conn[] = ['no_daemon', 'no_session_bus', 'unavailable'];
  const conn = known.find((c) => c === code) ?? 'error';
  return { conn, detail: answer.type === 'result' ? (answer.error?.detail ?? '') : '' };
}

/** Session states after which the session does nothing more (sjurygg SessionStatus::state). */
const ENDED = new Set(['stopped', 'failed']);

/** The sessions to show, by session number. `ended` true removes the session. */
export function putSession(all: Record<string, SessionState>, s: SessionState, ended = ENDED.has(s.state)) {
  const { [s.session]: _old, ...rest } = all;
  return ended ? rest : { ...rest, [s.session]: s };
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * The host request for a cast of `src` (ARCHITECTURE.md §4.1), or null when the source cannot be cast by a request
 * of its own (capture, DRM, none). The title has no control character and at most 200 characters, as the host
 * checks.
 */
export function castRequest(src: Source, video: Video, device: string, pageUrl: string, mode: Mode = 'ask'): Request | null {
  const title = [...video.title.replace(CONTROL, ' ')].slice(0, 200).join('');
  const start = video.live ? null : Math.max(0, video.position);
  switch (src.kind) {
    case 'youtube':
      return { type: 'cast.youtube', device, video_id: src.id, start, title, mode };
    case 'file':
    case 'hls':
    case 'dash': {
      const headers: Partial<Record<HeaderName, string>> = {};
      for (const [k, v] of Object.entries(src.headers)) {
        const name = k.toLowerCase() as HeaderName;
        if (HEADER_NAMES.includes(name)) headers[name] = v;
      }
      const page_url = pageUrl.replace(CONTROL, '').slice(0, 8 * 1024);
      return { type: 'cast.url', device, url: src.url, kind: src.kind, title, page_url, start, headers, mode };
    }
    default:
      return null;
  }
}
