// The host state of the background (ARCHITECTURE.md §3.1), with a stub of the browser API and of the native port.
import { test } from 'node:test';
import assert from 'node:assert/strict';

let push;
let stored;
globalThis.chrome = {
  runtime: {
    connectNative: () => ({
      onMessage: { addListener: (fn) => (push = fn) },
      onDisconnect: { addListener: () => {} },
      // The answer to devices.list: no device.
      postMessage: (m) => push({ v: 1, type: 'devices', id: m.id, devices: [] }),
    }),
  },
  storage: { session: { set: async ({ host }) => void (stored = host) } },
};
const { hostState, refresh, startHost } = await import('../src/background/host.ts');
startHost();
const devices = (...ids) => push({ v: 1, type: 'devices', devices: ids.map((id) => ({ id, name: `Name ${id}`, protocol: 'cast', playing: false })) });

test('names: a device that left the list keeps its last known name (REQ-UI-002)', async () => {
  devices('cast:tv');
  devices();
  assert.deepEqual(hostState().devices, []);
  assert.equal(hostState().names['cast:tv'], 'Name cast:tv');
  await refresh();
  assert.equal(hostState().names['cast:tv'], 'Name cast:tv');
});

test('names: devices that come and go do not fill storage.session', () => {
  // The TV stays in the list, and 1000 made-up devices come and go, one at a time.
  for (let i = 0; i < 1000; i++) devices('cast:tv', `cast:fake${i}`);
  devices();
  assert.equal(Object.keys(stored.names).length, 256);
  assert.equal(stored.names['cast:tv'], 'Name cast:tv', 'the TV was in the last list, so its name stays');
  assert.equal(stored.names['cast:fake999'], 'Name cast:fake999');
  assert.equal(stored.names['cast:fake0'], undefined);
  // Many at once, then gone.
  devices(...Array.from({ length: 1000 }, (_, i) => `cast:many${i}`));
  assert.equal(stored.devices.length, 1000);
  assert.equal(Object.keys(stored.names).length, 256);
});
