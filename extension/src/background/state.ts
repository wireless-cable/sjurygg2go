// Per-tab state in storage.session (ARCHITECTURE.md §3.1). storage.session is held in memory only, so the request
// headers in it never reach the disk (REQ-PRV-021). It survives a restart of the Vivaldi service worker.
import type { Frame, Stream } from '../shared/detect.ts';

export interface TabState {
  /** URL of the top frame, when its content script reported. */
  url: string | null;
  frames: Record<string, Frame>;
  streams: Stream[];
  /** The error of the last context-menu cast, until the popup shows it (REQ-UI-010). */
  error?: { code: string; detail: string };
  /** The last Stop played the tab video muted: the browser refused play() with sound (REQ-CST-020). The next cast of
   * the tab removes it. */
  muted?: true;
}

const key = (tabId: number) => `tab:${tabId}`;
const empty = (): TabState => ({ url: null, frames: {}, streams: [] });
const queue = new Map<number, Promise<unknown>>();

export async function getTab(tabId: number): Promise<TabState> {
  const k = key(tabId);
  return ((await chrome.storage.session.get(k))[k] as TabState | undefined) ?? empty();
}

/** Read, change, write. The changes of one tab run one after the other, so no change is lost. */
export function updateTab(tabId: number, fn: (s: TabState) => TabState | void): Promise<unknown> {
  const run = (queue.get(tabId) ?? Promise.resolve()).then(async () => {
    const s = await getTab(tabId);
    await chrome.storage.session.set({ [key(tabId)]: fn(s) ?? s });
  });
  const done = run.catch((e) => console.warn('sjurygg2go: state', String(e)));
  queue.set(tabId, done);
  return done;
}

export function resetTab(tabId: number): Promise<unknown> {
  return updateTab(tabId, () => empty());
}

/**
 * Removes the state of a tab after the changes in its queue. Without the wait, a reset that the closing tab queued
 * (port disconnect) wrote an empty state again after the removal (browser test IT-PRV-010).
 */
export function dropTab(tabId: number): Promise<void> {
  const done = (queue.get(tabId) ?? Promise.resolve())
    .then(() => chrome.storage.session.remove(key(tabId)))
    .catch((e) => console.warn('sjurygg2go: state', String(e)));
  // A write queued after this call waits for the removal; the entry goes once nothing newer is queued.
  queue.set(tabId, done);
  void done.then(() => queue.get(tabId) === done && queue.delete(tabId));
  return done;
}
