// Relay driver (tests/e2e/relay.zsh): opens <page> in the test Vivaldi, opens the popup for that tab, checks that the popup
// lists one stream and exactly one device named <device>, clicks that device and prints the popup text after the cast.
// Usage: node relay_drive.mjs <cdp-port> <page> <device> <screenshot.png>
import { writeFileSync } from 'node:fs';

const ID = 'hnaddddbofiokonjmjdighjipiflplok';
const [port, page, device, shot] = process.argv.slice(2);
setTimeout(() => { console.log('FAIL the driver did not end in 90 s'); process.exit(1); }, 90000).unref();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ws = new WebSocket((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
let n = 0;
const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); pend.delete(m.id); };
await new Promise((r) => (ws.onopen = r));
const call = (method, params = {}, sessionId) => new Promise((res, rej) => {
  pend.set(++n, (m) => (m.error ? rej(new Error(`${method} ${JSON.stringify(m.error)}`)) : res(m.result)));
  ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
});
const ev = async (sid, expression) => {
  const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sid);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
async function target(pred) {
  for (let i = 0; i < 40; i++) {
    const t = (await call('Target.getTargets')).targetInfos.find(pred);
    if (t) return [t, (await call('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId];
    await sleep(500);
  }
  throw new Error('no target');
}
const fail = (msg) => { console.log(`FAIL ${msg}`); process.exit(1); };

const [, sw] = await target((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${ID}/`));
const tab = await ev(sw, `chrome.tabs.create({ url: ${JSON.stringify(page)} }).then((t) => t.id)`);
await sleep(5000);
await ev(sw, `chrome.tabs.create({ url: 'chrome-extension://${ID}/popup.html?tab=${tab}' }).then(() => true)`);
// Attach only after the popup loaded: an early attach and metrics override crash Vivaldi 8.2.
await sleep(2000);
const [pt, p] = await target((t) => t.type === 'page' && t.url.startsWith(`chrome-extension://${ID}/popup.html?tab=${tab}`));
await call('Target.activateTarget', { targetId: pt.targetId });
await call('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 1, mobile: false }, p);
await sleep(3000);
const before = await ev(p, `JSON.stringify({
  text: document.body.innerText, devices: [...document.querySelectorAll('.device .ellipsis')].map((e) => e.textContent) })`).then(JSON.parse);
if (!before.text.includes('HLS')) fail(`the popup lists no HLS stream: ${before.text}`);
// Safety: click only a row with exactly this name. The caller checked that the name has exactly one device ID.
if (before.devices.filter((d) => d === device).length !== 1) fail(`not exactly one device "${device}": ${before.devices.join('|')}`);
await ev(p, `([...document.querySelectorAll('.device')].find((x) => x.querySelector('.ellipsis').textContent === ${JSON.stringify(device)}).click(), true)`);
await sleep(10000);
console.log(`POPUP ${JSON.stringify(await ev(p, 'document.body.innerText'))}`);
const h = Math.max(640, Math.ceil(await ev(p, 'document.documentElement.scrollHeight')));
const { data } = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 360, height: h, scale: 1 } }, p);
writeFileSync(shot, Buffer.from(data, 'base64'));
await call('Target.closeTarget', { targetId: pt.targetId });
ws.close();
process.exit(0);
