// The tab state in storage.session (ARCHITECTURE.md §3.1), with a stub of the browser API that has a quota.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const QUOTA = 10_000;
let store = {};
let broken = null;
globalThis.chrome = {
  storage: {
    session: {
      get: async (k) => (k === undefined ? { ...store } : { [k]: store[k] }),
      set: async (items) => {
        if (broken) throw broken;
        const next = { ...store, ...items };
        if (JSON.stringify(next).length > QUOTA) throw new Error('Session storage quota bytes exceeded.');
        store = next;
      },
      remove: async (k) => void delete store[k],
    },
  },
};
const { getTab, setSession, updateTab } = await import('../src/background/state.ts');
const state = (n) => ({ url: 'x'.repeat(n), frames: {}, streams: [] });

test('a full storage.session: the largest tab state goes, not the new one', async () => {
  await updateTab(1, () => state(500));
  await updateTab(2, () => state(5000));
  await updateTab(3, () => state(4000));
  assert.deepEqual(Object.keys(store), ['tab:1', 'tab:2', 'tab:3']);
  await updateTab(4, () => state(800));
  assert.equal((await getTab(4)).url.length, 800);
  assert.deepEqual(Object.keys(store), ['tab:1', 'tab:3', 'tab:4']);
  // The other keys of the background too: the host state and the cast links.
  await setSession({ casts: { 1: 'y'.repeat(5000) } });
  assert.deepEqual(Object.keys(store), ['tab:1', 'tab:4', 'casts']);
  // A value that never fits fails, and it ends.
  await assert.rejects(setSession({ host: 'z'.repeat(QUOTA) }), /quota/);
});

test('only a full storage.session removes a tab state', async () => {
  store = { 'tab:1': state(100), 'tab:2': state(200) };
  broken = new Error('An unexpected error occurred');
  await assert.rejects(setSession({ host: 1 }), broken);
  assert.deepEqual(Object.keys(store), ['tab:1', 'tab:2']);
  // The texts of Chromium and of Firefox.
  for (const text of ['Session storage quota bytes exceeded. Values were not stored.', 'QuotaExceededError: storage.session API call exceeded its quota limitations.']) {
    store = { 'tab:1': state(100), 'tab:2': state(200) };
    broken = new Error(text);
    await assert.rejects(setSession({ host: 1 }), broken);
    assert.deepEqual(store, {});
  }
  broken = null;
});
