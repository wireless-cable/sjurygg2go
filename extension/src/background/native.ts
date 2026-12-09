// The one native-messaging port to sjurygg2go-host (ARCHITECTURE.md §3.1, §4.1): requests by `id`, pushes to
// listeners, and a new port after a disconnect.

import { HOST_NAME, VERSION, isHostMessage, type HostMessage, type Request } from '../shared/proto.ts';

const TIMEOUT_MS = 15_000;
/** `cast.youtube`: the host waits up to 30 s for `CastYouTube`, and sjuryggd up to 23 s for the YouTube app. */
const YOUTUBE_MS = 40_000;
/** The dialog limit of the host (300 s), two cast calls of up to 30 s and one D-Bus call of 20 s. */
const DIALOG_MS = 375_000;
const RETRY_MAX_MS = 60_000;
/** Open requests at most. The host runs 16 at a time. */
const MAX_PENDING = 64;

type Pending = { resolve: (m: HostMessage) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

let port: chrome.runtime.Port | null = null;
let nextId = 1;
let retryMs = 1_000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const pending = new Map<number, Pending>();
const listeners = new Set<(m: HostMessage) => void>();

/** Gives the port, or null when the browser refuses to open it (for example: no permission). */
function connect(): chrome.runtime.Port | null {
  if (port) return port;
  let p: chrome.runtime.Port;
  try {
    p = chrome.runtime.connectNative(HOST_NAME);
  } catch (e) {
    console.warn('sjurygg2go: cannot connect to the host', e);
    return null;
  }
  p.onMessage.addListener((m: unknown) => {
    if (!isHostMessage(m)) {
      console.warn('sjurygg2go: bad message from the host');
      return;
    }
    retryMs = 1_000;
    const id = 'id' in m ? m.id : undefined;
    const req = typeof id === 'number' ? pending.get(id) : undefined;
    if (req && typeof id === 'number') {
      pending.delete(id);
      clearTimeout(req.timer);
      req.resolve(m);
    } else {
      for (const fn of listeners) fn(m);
    }
  });
  p.onDisconnect.addListener(() => {
    // Firefox puts the reason on the port, Chromium in lastError.
    const why = (p as { error?: { message?: string } }).error?.message ?? chrome.runtime.lastError?.message;
    console.warn('sjurygg2go: host disconnected', why ?? '');
    port = null;
    for (const [id, req] of pending) {
      clearTimeout(req.timer);
      req.reject(new Error(why ?? 'host disconnected'));
      pending.delete(id);
    }
    // Listeners wait for pushes, so they need a port. Requests open one themselves.
    if (listeners.size > 0 && !retryTimer) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (listeners.size > 0) connect();
      }, retryMs);
      retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    }
  });
  port = p;
  return p;
}

/**
 * Sends one request. Gives the answer with the same `id`: a `result`, or `devices` for `devices.list`. A cast with
 * mode `dialog` waits for the user in the sjurygg dialog: the host closes it after 300 s.
 */
export function request(req: Request): Promise<HostMessage> {
  const cast = req.type === 'cast.url' || req.type === 'cast.youtube';
  const wait = cast && req.mode === 'dialog' ? DIALOG_MS : req.type === 'cast.youtube' ? YOUTUBE_MS : TIMEOUT_MS;
  if (pending.size >= MAX_PENDING) return Promise.reject(new Error('unavailable'));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`no answer from the host to ${req.type}`));
    }, wait);
    pending.set(id, { resolve, reject, timer });
    try {
      const p = connect();
      if (!p) throw new Error('unavailable');
      p.postMessage({ ...req, v: VERSION, id });
    } catch (e) {
      pending.delete(id);
      clearTimeout(timer);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

/** Calls `fn` for each push of the host (`devices`, `session`, `session.ended`). Gives the function that stops it. */
export function onHostMessage(fn: (m: HostMessage) => void): () => void {
  listeners.add(fn);
  connect();
  return () => listeners.delete(fn);
}
