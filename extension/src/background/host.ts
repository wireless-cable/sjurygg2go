// The host side of the background (ARCHITECTURE.md §3.1, §4.1): the device list, the connection state and the
// sjurygg sessions. The state is in storage.session under `host`, so the popup and the pages read it and see each
// change (storage.onChanged).
import { NO_HOST_STATE, connOf, putSession, type Device, type HostMessage, type HostState, type Request } from '../shared/proto.ts';
import { onHostMessage, request } from './native.ts';
import { setSession } from './state.ts';

let state: HostState = NO_HOST_STATE;
const changed = new Set<(s: HostState) => void>();

function set(next: Partial<HostState>): void {
  state = { ...state, ...next };
  void setSession({ host: state }).catch((e) => console.warn('sjurygg2go: host state', String(e)));
  for (const fn of changed) fn(state);
}

/** The most device names in the host state. The IDs and names come from the network: a LAN device can announce and
 * withdraw any number of them, and storage.session has a quota. */
const MAX_NAMES = 256;

/** The last known names after a new device list: the devices of the list are the newest entries, the oldest go. */
function named(devices: Device[]): Record<string, string> {
  const now = new Map(devices.map((d) => [d.id, d.name]));
  const left = Object.entries(state.names).filter(([id]) => !now.has(id));
  return Object.fromEntries([...left, ...now].slice(-MAX_NAMES));
}

export const hostState = (): HostState => state;
/** Calls `fn` after each change of the host state. */
export const onHostState = (fn: (s: HostState) => void): void => void changed.add(fn);

/** Asks the host for the devices again. The host then sends a `session` push for each session that exists. */
export async function refresh(): Promise<HostState> {
  const answer = await request({ type: 'devices.list' }).catch((e: Error) => e);
  const r = connOf(answer);
  // The host sends a `session` push for each session after the answer. A session that is not in them has ended.
  const devices = r.devices ?? [];
  set({ conn: r.conn, detail: r.detail, devices, names: named(devices), sessions: {} });
  return state;
}

/**
 * The answer of `send`: the error code ('' when done), its detail, and the session of a cast that started with the
 * queue choice that sjuryggd used (`append`: the item waits behind the item on the TV).
 */
export interface Sent {
  code: string;
  detail: string;
  session?: string;
  mode?: 'append' | 'replace';
}

/** Sends a request and gives its error code, or '' when it is done. A missing host gives `no_host`. */
export async function send(req: Request): Promise<Sent> {
  try {
    const m = await request(req);
    if (m.type === 'result' && !m.ok) {
      const code = m.error?.code ?? 'error';
      // sjuryggd has no such session now: remove its card.
      if (code === 'unknown_session' && req.type === 'session.control') {
        const s = state.sessions[req.session];
        if (s) set({ sessions: putSession(state.sessions, s, true) });
      }
      return { code, detail: m.error?.detail ?? '' };
    }
    return m.type === 'result' && m.session !== undefined ? { code: '', detail: '', session: m.session, mode: m.mode } : { code: '', detail: '' };
  } catch (e) {
    const { conn, detail } = connOf(e instanceof Error ? e : new Error(String(e)));
    return { code: conn, detail };
  }
}

const ended = new Set<(m: Extract<HostMessage, { type: 'session.ended' }>) => void>();
/** Calls `fn` for each `session.ended` push, after the session left the host state. */
export const onSessionEnded = (fn: (m: Extract<HostMessage, { type: 'session.ended' }>) => void): void => void ended.add(fn);

function onPush(m: HostMessage): void {
  if (m.type === 'devices') set({ conn: 'ok', detail: '', devices: m.devices, names: named(m.devices) });
  else if (m.type === 'session') set({ sessions: putSession(state.sessions, m) });
  // sjuryggd left the bus (ARCHITECTURE.md §4.1): its sessions are gone. The tab links go too (index.ts).
  else if (m.type === 'result' && m.error?.code === 'no_daemon') set({ conn: 'no_daemon', detail: m.error.detail, devices: [], sessions: {} });
  else if (m.type === 'session.ended') {
    const s = state.sessions[m.session];
    if (s) set({ sessions: putSession(state.sessions, s, true) });
    for (const fn of ended) fn(m);
  }
}

/** Opens the port to the host and keeps it open for the pushes. */
export function startHost(): void {
  onHostMessage(onPush);
  void refresh();
}
