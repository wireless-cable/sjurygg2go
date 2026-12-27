// Drives one test browser. B2TV_MODE selects the checks:
//   main     IT-DET-001, IT-DET-002, IT-DET-004, IT-UI-010, IT-UI-030, the host checks (IT-ARC-001,
//            IT-UI-060, IT-CST-010), the casts (IT-S2T-001, IT-CST-002, IT-CST-020, IT-CST-021, IT-UI-020,
//            IT-S2T-007), the keyboard (IT-L10N-010), the removal of a site (IT-PRV-003), a
//            toolbar click on a site with no host permission (IT-PRV-002), screenshots. The
//            sources and the start position (IT-SRC-001, IT-SRC-010, IT-CST-001, IT-CST-003, IT-UI-003), the theme
//            (IT-UI-050), another extension ID (IT-HST-004), the manifest warnings (IT-ARC-004), and the requests of
//            the extension (IT-PRV-030, Vivaldi and Chrome), a YouTube cast and its errors (IT-S2T-003)
//   private  private windows (IT-PRV-010)
//   de zh-TW the popup and the pages in one language (IT-L10N-001): also the red errors errKeyChanged and
//            errOldDaemon, the status castQueued and "Up next", screenshots
//   frames   a player frame of another site with the stream from a third site (IT-DET-002 frames), and
//            "Allow these sites too" for the frame site (IT-PRV-003 allow more). The frame finds its playlist in
//            its resource list, and a cast of it has only Referer and Origin (IT-DET-002 resource list).
//            The host permissions after the install and after "All sites" (IT-PRV-001)
// Usage: node drive.mjs vivaldi|chrome|firefox <debug-port> <page-base-url> <shot-dir> <ext-dir>
// run.zsh gives the fake sjuryggd and the host in the environment: B2TV_FAKE_PID, B2TV_CALLS, B2TV_MANIFEST,
// B2TV_HOST_EXE, B2TV_BROWSER_PID, B2TV_OTHER_EXT (the test extension with another ID), B2TV_LOAD_EXT (Chrome: the extensions to load), and B2TV_MODE, B2TV_LANG,
// DISPLAY (its Xvfb).
// Vivaldi and Chrome: Chrome DevTools Protocol (the function vivaldi()). Firefox: WebDriver BiDi. Prints one line per check, exit code 1 on a failure.
const [browser, port, base, shots, extDir] = process.argv.slice(2);
const mode = process.env.B2TV_MODE ?? 'main';
const CHROMIUM_ID = 'hnaddddbofiokonjmjdighjipiflplok';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${browser} ${name}${info ? ` (${info})` : ''}`);
};
/** Runs one group of checks. An error in it is one FAIL, and the next group runs. */
async function group(name, fn) {
  try {
    await fn();
  } catch (e) {
    check(`${name} runs to its end`, false, e instanceof Error ? (e.stack ?? e.message) : String(e));
  }
}

/** `onEvent(m)` gets each message with no ID: a CDP event. */
function connect(url, onEvent = () => {}) {
  const ws = new WebSocket(url);
  let id = 0;
  const pend = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (pend.has(m.id)) pend.get(m.id)(m), pend.delete(m.id);
    else if (m.id === undefined) onEvent(m);
  };
  const call = (method, params = {}, sessionId) =>
    new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error(`${method}: no answer in 20 s`)), 20000);
      pend.set(++id, (m) => (clearTimeout(timer), m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)} ${m.message ?? ''}`)) : res(m.result)));
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  // A closed connection (the browser crashed or exited) fails each pending call at once, not after 20 s.
  ws.onclose = () => {
    for (const f of pend.values()) f({ error: 'the browser closed the DevTools connection' });
    pend.clear();
  };
  return new Promise((res, rej) => {
    ws.onopen = () => res({ call, close: () => ws.close() });
    ws.onerror = () => rej(new Error(`cannot connect ${url}`));
  });
}

const PAGES = ['direct.html', 'hls.html', 'drm.html'];
const isSw = (t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${CHROMIUM_ID}/`);

/** True when the context menu has an item with this ID. menus.update rejects an unknown item ID. */
const menuHas = (b, id) =>
  b.inExt(`(globalThis.browser?.menus ?? chrome.contextMenus).update(${JSON.stringify(id)}, {}).then(() => true, () => false)`);

// IT-UI-010. `b` is the browser API of the driver: inPage(page, expr), inExt(expr), activate(page).
// A right-click on a video (the DOM event; the native menu is not drawn) reaches the background, and the menu has
// "Cast video to" with one item per device of the fake sjuryggd. The menu is for the active tab, so the driver
// activates the page first.
async function menuCheck(b) {
  const tiny = await b.inPage('direct.html', `[...document.querySelectorAll('video')].map((v) => v.title + ':' + v.duration).join(',')`);
  check('IT-DET-001 control: the page has the tiny video, with no duration', /Tiny:NaN/.test(tiny), tiny);
  const has = (id) => menuHas(b, id);
  await b.activate('direct.html');
  await sleep(1000);
  await b.inPage('direct.html', `document.querySelector('video').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })), true`);
  await sleep(1000);
  check('IT-UI-010 context menu has "Cast video to"', (await has('cast')) === true);
  check('IT-UI-010 context menu has the 3 devices of the fake sjuryggd', (await has('dev:fake:tv1')) === true && (await has('dev:fake:tv2')) === true && (await has('dev:manual:tv')) === true);
  check('IT-UI-010 control: an unknown menu item is not found', (await has('no-such-item')) === false);
  // R5: the DRM state arrives before any right-click, so the menu of a DRM page is ready when it opens.
  await b.activate('drm.html');
  await sleep(1500);
  check('IT-UI-010 DRM page, no right-click: one disabled item, no devices',
    (await has('cast')) === true && (await has('dev:fake:tv1')) === false);
}

// IT-UI-010, bug B1: a context-menu cast that fails (the fake sjuryggd answers UrlRefused) shows "!" on the button
// of the tab and the error text in its title. The popup shows the error once, at the top, and clears both.
// `b.menuClick(page, label)`: a real right-click on the first video of the page, then a click on the device item.
const REFUSED = 'sjurygg: The URL uses a blocked port.';
async function menuErrorCheck(b, tabId) {
  const badge = async () => JSON.parse(await b.inExt(`Promise.all([chrome.action.getBadgeText({ tabId: ${tabId} }),
    chrome.action.getTitle({ tabId: ${tabId} })]).then(JSON.stringify)`));
  const [before] = await badge();
  check('IT-UI-010 control: no badge before the menu click', before === '', before);
  writeFileSync(`${env.B2TV_CALLS}.refuse`, '');
  await b.activate('direct.html');
  await sleep(1000);
  await b.menuClick('direct.html', 'Test FCast');
  await sleep(1500);
  const [text, title] = await badge();
  b.screen(`${browser}-menu-error-badge`);
  check('IT-UI-010 a refused menu cast: badge "!" on the tab', text === '!', text);
  check('IT-UI-010 a refused menu cast: the url_refused text in the button title', title === REFUSED, title);
  const ERROR = `(() => { const e = document.getElementById('menu-error'); return e.hidden ? '' : e.textContent; })()`;
  let p = await b.popup(tabId, `${browser}-menu-error-popup`);
  const shown = await p.evaluate(ERROR);
  check('IT-UI-010 the popup shows the error of the menu cast at the top', shown === REFUSED, shown);
  const [after, title2] = await badge();
  check('IT-UI-010 the popup clears the badge and the title', after === '' && title2 === 'sjurygg2go', `${after} / ${title2}`);
  p = await b.popup(tabId, `${browser}-menu-error-popup-again`);
  check('IT-UI-010 the popup shows the error only once', (await p.evaluate(ERROR)) === '');
  // The same refusal from the popup: the red error line at the top, as for the menu cast, and no status text.
  await deviceClick(p, 'Test FCast');
  await sleep(1500);
  const said = await p.evaluate(`JSON.stringify([${ERROR}, document.getElementById('menu-error').className, document.getElementById('status').textContent])`).then(JSON.parse);
  await p.shot(`${browser}-url-refused`);
  check('IT-S2T-001 url_refused from the popup: the sjurygg reason in the red error line at the top',
    said[0] === REFUSED && said[1] === 'error' && said[2] === '', said.join(' | '));
  rmSync(`${env.B2TV_CALLS}.refuse`);
  // A sjuryggd from before CastUrl (UnknownMethod) gives old_daemon and its fix, not "This cast
  // has stopped.".
  writeFileSync(`${env.B2TV_CALLS}.old`, '');
  await deviceClick(p, 'Test FCast');
  await sleep(1500);
  const old = await p.evaluate(`JSON.stringify([${ERROR}, document.getElementById('menu-error').className])`).then(JSON.parse);
  await p.shot(`${browser}-old-daemon`);
  rmSync(`${env.B2TV_CALLS}.old`);
  check('IT-UI-060 an old sjuryggd: the red error line says that sjuryggd is too old, with the command', old[0] ===
    'sjuryggd is too old for this cast. Stop it with pkill -x sjuryggd, then cast again: the new sjuryggd starts by itself. This also stops all other casts of sjurygg.' &&
    old[1] === 'error', old.join(' | '));
}

/** Clicks the device row with this name in the popup (the folded lists too). */
const deviceClick = (p, name) => p.evaluate(`(() => { const d = document.querySelector('details.more'); if (d) d.open = true;
  [...document.querySelectorAll('.device')].find((x) => x.querySelector('.ellipsis').textContent === ${JSON.stringify(name)}).click(); return true; })()`);
/** The CastUrl calls of the fake sjuryggd, as objects. */
const castCalls = () => calls().split('\n').filter((l) => l.startsWith('CastUrl ')).map((l) => JSON.parse(l.slice(8)));
const ytCalls = () => calls().split('\n').filter((l) => l.startsWith('CastYouTube ')).map((l) => JSON.parse(l.slice(12)));
/** Waits up to `ms` for `fn()` to be true. Gives the last value. */
async function until(fn, ms = 10000) {
  let v;
  for (let i = 0; i < ms / 200; i++) {
    v = await fn();
    if (v) return v;
    await sleep(200);
  }
  return v;
}
const VIDEO = (sel) => `(() => { const v = document.querySelector(${JSON.stringify(sel)}); return JSON.stringify({ paused: v.paused, t: v.currentTime, seeks: globalThis.b2tvSeeks ?? [] }); })()`;
const SEEKS = (sel) => `(globalThis.b2tvSeeks = [], document.querySelector(${JSON.stringify(sel)}).addEventListener('seeked', (e) => b2tvSeeks.push(e.target.currentTime)), true)`;
const near = (seeks, x) => seeks.some((s) => Math.abs(s - x) < 0.3);
const ENDED_CMD = (cmd) => writeFileSync(`${env.B2TV_CALLS}.cmd`, cmd);

// IT-UI-001: the page changes the videos while the popup is open. The cast is always the source that the popup showed,
// and a device click just after the page changed the source or moved the buttons only shows a note. The fake refuses
// each cast, so no cast starts here.
async function swapCheck(b, tabId) {
  writeFileSync(`${env.B2TV_CALLS}.refuse`, '');
  const note = en('errListChanged');
  const p = await b.popup(tabId, null);
  const STATUS = `document.getElementById('status').textContent`;
  // Clicks the device as soon as the lists of the popup differ. Then a click 1 s later, with no change between.
  const onChange = async (change) => {
    const n = castCalls().length;
    const first = p.evaluate(`new Promise((done) => { const text = () => [...document.querySelectorAll('.video')].map((x) => x.textContent).join('|'), old = text();
      const end = setTimeout(() => done('no change'), 15000);
      const o = new MutationObserver(() => { if (text() === old) return; o.disconnect(); clearTimeout(end);
        [...document.querySelectorAll('.device')].find((d) => d.querySelector('.ellipsis').textContent === 'Test FCast').click(); done(${STATUS}); });
      o.observe(document.getElementById('main'), { childList: true, subtree: true }); })`);
    await b.inPage('direct.html', change);
    const said = await first;
    await sleep(1000);
    const early = castCalls().length - n;
    await deviceClick(p, 'Test FCast');
    await until(() => castCalls().length > n + early);
    return { said, early, later: castCalls().slice(n + early).map((c) => new URL(c.url).hostname).join() };
  };
  let r = await onChange(`(document.querySelector('video').src = '//localhost:' + location.port + '/media/a.mp4', true)`);
  check('IT-UI-001 the page changes the host of the source: a device click at once casts nothing and shows a note', r.said === note && r.early === 0, JSON.stringify(r));
  check('IT-UI-001 control: 1 s later the click casts the source that the popup shows', r.later === 'localhost', JSON.stringify(r));
  r = await onChange(`(() => { const v = document.createElement('video'); v.id = 'extra'; v.title = 'Extra'; v.src = '/media/a.mp4'; v.width = 320; v.height = 180;
    document.body.append(v); return true; })()`);
  check('IT-UI-001 the page adds a video and the device buttons move: a device click at once casts nothing and shows a note', r.said === note && r.early === 0, JSON.stringify(r));
  check('IT-UI-001 control: 1 s later the click casts', r.later === 'localhost', JSON.stringify(r));
  // The same video and place, only other text: the click works at once.
  r = await onChange(`(document.querySelector('video').title = 'Direct MP4 again', document.querySelector('video').pause(), true)`);
  check('IT-UI-001 a new title moves nothing: a device click at once casts', r.said !== note && r.early === 1, JSON.stringify(r));
  // The user selects another video. The note of the capture video goes away, so the device buttons move up.
  await b.inPage('direct.html', `fetch('/media/a.mp4').then((r) => r.blob()).then((x) => { document.getElementById('extra').src = URL.createObjectURL(x); return true; })`);
  const choose = (title) => `[...document.querySelectorAll('.video')].find((x) => x.querySelector('.ellipsis').textContent === ${JSON.stringify(title)}).querySelector('input').click()`;
  const NOTE = `!!document.querySelector('.note.panel')`;
  await until(async () => videosOf(await tabState(b, tabId)).some((v) => v.title === 'Extra' && !v.src));
  await sleep(1000);
  await p.evaluate(`(${choose('Extra')}, true)`);
  check('IT-UI-001 control: the selected capture video has its note', (await until(() => p.evaluate(NOTE))) === true);
  await sleep(1000);
  const n0 = castCalls().length;
  const moved = await p.evaluate(`new Promise((done) => { const dev = () => [...document.querySelectorAll('.device')].find((d) => d.querySelector('.ellipsis').textContent === 'Test FCast');
    const top = () => Math.round(dev().getBoundingClientRect().top), old = top(), end = setTimeout(() => done('no change'), 15000);
    const o = new MutationObserver(() => { if (${NOTE}) return; o.disconnect(); clearTimeout(end); const by = top() - old; dev().click(); done(JSON.stringify({ by, said: ${STATUS} })); });
    o.observe(document.getElementById('main'), { childList: true, subtree: true });
    ${choose('Direct MP4 again')}; })`);
  await until(() => castCalls().length > n0);
  check('IT-UI-001 the user selects another video and the device buttons move: a device click at once casts',
    /"by":-\d/.test(moved) && !moved.includes(note) && castCalls().length === n0 + 1, `${moved}, casts ${castCalls().length - n0}`);
  await sleep(1000);
  // The busy-TV sheet hides the lists. The page changes the source behind it.
  rmSync(`${env.B2TV_CALLS}.refuse`);
  await deviceClick(p, 'Test TV');
  check('IT-UI-020 control: the sheet for the busy TV is open', (await until(() => p.evaluate(`!!document.querySelector('.sheet')`))) === true);
  await b.inPage('direct.html', `(document.querySelector('video').src = '/media/a.mp4', true)`);
  await until(async () => videosOf(await tabState(b, tabId)).filter((v) => /Direct MP4/.test(v.title)).every((v) => v.src?.includes('127.0.0.1')));
  const n = castCalls().length;
  await p.evaluate(`[...document.querySelectorAll('.sheet .buttons button')].at(-1).click(), true`);
  const refused = await until(() => p.evaluate(`${MENU_ERROR} === ${JSON.stringify(note)}`));
  check('IT-UI-020 the page changes the host of the source behind the busy-TV sheet: Send casts nothing, and the popup says why',
    refused === true && castCalls().length === n, `${await p.evaluate(MENU_ERROR)}, casts ${castCalls().length - n}`);
  await b.inPage('direct.html', `(() => { const v = document.querySelector('video'); v.title = 'Direct MP4'; document.getElementById('extra').remove(); return v.play().then(() => true); })()`);
  await sleep(1000);
}

// A popup cast of the HLS page to the free device (IT-S2T-001, REQ-PRV-020), the pause of the tab video
// (IT-CST-002), Stop in the popup and a stop from the TV (Ended) with both "When the cast stops" settings
// (IT-CST-020, IT-CST-021), and ItemStopped on the card.
async function castCheck(b, tabId) {
  const video = (sel = 'video') => b.inPage('hls.html', VIDEO(sel)).then(JSON.parse);
  let p = await b.popup(tabId, `${browser}-cast-before`);
  let v = await read(p);
  check('IT-UI-002 the popup shows no card for the session of another client (mockup 2A)', v.cards === 0 && v.devices.length === 3, `cards ${v.cards}`);
  await b.activate('hls.html');
  await sleep(1000);
  await b.inPage('hls.html', SEEKS('video'));
  check('IT-CST-002 control: the tab video plays before the cast', (await video()).paused === false);
  p = await b.popup(tabId, `${browser}-cast-start`);
  const n = castCalls().length;
  // The page tab in front during the click and the check: Vivaldi pauses a muted video in a tab in the background
  // by itself, so a check on a hidden tab would pass without the extension.
  await b.activate('hls.html');
  await sleep(1000);
  check('IT-CST-002 control: the tab video plays in the front tab just before the cast', (await video()).paused === false);
  await deviceClick(p, 'Test FCast');
  await until(() => castCalls().length > n);
  const c = castCalls()[n] ?? {};
  check('IT-S2T-001 the fake sjuryggd gets the HLS URL, the kind, the title, the page URL and the start',
    c.url?.endsWith('/media/v.m3u8') && c.kind === 'hls' && c.options?.title === 'HLS stream' && c.options?.page_url?.endsWith('/hls.html')
      && typeof c.options?.start === 'number' && c.device === 'fake:tv2' && c.mode === 'ask', JSON.stringify({ ...c, headers: Object.keys(c.headers ?? {}) }));
  const names = Object.keys(c.headers ?? {});
  check('IT-PRV-020 only the allowed headers go to sjuryggd, with the cookie of the page',
    names.length > 0 && names.every((x) => ['cookie', 'referer', 'origin', 'user-agent'].includes(x)) && c.headers.cookie === 'testsession=c00kie' && !!c.headers.referer,
    names.join(','));
  const paused = await until(async () => (await video()).paused);
  check('IT-CST-002 the tab video pauses when the cast plays', paused === true);
  p = await b.popup(tabId, `${browser}-casting-card`);
  v = await read(p);
  const fold = await p.evaluate(`JSON.stringify([document.querySelector('details.more > summary')?.textContent ?? null, document.querySelector('details.more')?.open ?? null,
    document.querySelector('.cast-note')?.textContent ?? ''])`).then(JSON.parse);
  check('IT-UI-002 the popup shows the card of the tab cast, with the lists folded (mockup 2A)',
    v.cards === 1 && v.cast === 'Casting to Test FCast' && fold[0] === en('castAnother') && fold[1] === false, `${v.cards} ${v.cast} ${fold}`);
  check('IT-CST-020 the card says that Stop plays the tab video on', fold[2] === en('castNotePlayOn'), fold[2]);
  await p.shot(`${browser}-casting-card`);
  // REQ-UI-002 "Up next" (mockup 2A): the fake adds 2 items behind the item on the TV. A control first: no list yet.
  const UP_NEXT = `JSON.stringify([[...document.querySelectorAll('.up-next-head span')].map((x) => x.textContent),
    [...document.querySelectorAll('.up-next [role=listitem]')].map((x) => [...x.children].map((c) => c.textContent))])`;
  check('IT-UI-002 control: the card has no "Up next" with an empty queue', (await p.evaluate(UP_NEXT)) === '[[],[]]', await p.evaluate(UP_NEXT));
  ENDED_CMD('queue Trailer one|Trailer two');
  signal('SIGWINCH');
  const want = JSON.stringify([[en('upNext'), '2'], [['2', 'Trailer one'], ['3', 'Trailer two']]]);
  const upNext = await until(() => p.evaluate(UP_NEXT).then((x) => x === want || false));
  check('IT-UI-002 the card shows "Up next" with the 2 queued items, their places and the count (mockup 2A)', upNext === true, await p.evaluate(UP_NEXT));
  const tips = await p.evaluate(`[...document.querySelectorAll('.up-next .title')].map((x) => x.title).join('|')`);
  check('IT-UI-002 each "Up next" title has its full text as the tooltip', tips === 'Trailer one|Trailer two', tips);
  await p.shot(`${browser}-up-next`);
  // R1: "Add to the queue" from the same tab keeps the link of the session. The note stays, and Stop below still
  // resumes the tab video.
  const q = castCalls().length;
  await deviceClick(p, 'Test FCast');
  await until(() => p.evaluate(`!!document.querySelector('.sheet')`));
  await p.evaluate(`(() => { const x = document.querySelector('.sheet input[type=checkbox]'); if (x.checked) x.click();
    document.querySelector('.sheet input[value=append]').click(); [...document.querySelectorAll('.sheet .buttons button')].at(-1).click(); return true; })()`);
  await until(() => castCalls().length >= q + 2);
  const qc = castCalls().slice(q);
  check('IT-CST-020 control: "Add to the queue" from the same tab: CastUrl ask, then append', qc.length === 2 && qc[1].mode === 'append' && qc[1].device === 'fake:tv2',
    qc.map((x) => `${x.device} ${x.mode}`).join(', '));
  const queued = await until(() => p.evaluate(`document.getElementById('status').textContent === 'Added to the queue of Test FCast.'`));
  await p.shot(`${browser}-cast-queued-status`);
  check('IT-UI-020 the popup says that the video is in the queue', queued === true, await p.evaluate(`document.getElementById('status').textContent`));
  p = await b.popup(tabId, null); // The same view as casting-card: no screenshot.
  const note = await until(() => p.evaluate(`document.querySelector('.cast-note')?.textContent ?? ''`));
  check('IT-CST-020 after "Add to the queue" from the same tab, the card still says that Stop plays the tab video on', note === en('castNotePlayOn'), note);
  // ItemStopped (sjurygg 4da68de): the text on the card, and the session goes on.
  ENDED_CMD('error ItemStopped clip MEDIA_ERROR');
  signal('SIGWINCH');
  const msg = await until(() => p.evaluate(`document.querySelector('.cast .error')?.textContent ?? ''`));
  check('IT-UI-002 a session error ItemStopped shows on the card, and the card stays', /stopped an item \(MEDIA_ERROR\)/.test(msg) && (await read(p)).cards === 1, msg);
  await p.evaluate(`(() => { const s = document.querySelector('.cast .seek'); s.value = '2'; s.dispatchEvent(new Event('change')); return true; })()`);
  await until(() => /^Seek 2(\.0)?$/m.test(calls()));
  await b.inPage('hls.html', 'globalThis.b2tvSeeks = [], true');
  // The page tab in front, as under a real popup: Vivaldi does not start a video in a tab in the background.
  await b.activate('hls.html');
  await p.evaluate(`document.querySelector('.cast .stop').click(), true`);
  let after = await until(async () => {
    const x = await video();
    return !x.paused && near(x.seeks, 2) && x;
  });
  check('IT-CST-020 Stop in the popup: the tab video goes to the TV position (2 s) and plays', !!after, JSON.stringify(after || (await video())));
  check('IT-UI-002 Ended removes the card from the open popup', (await until(async () => (await read(p)).cards === 0)) === true);

  // "Stay paused" and a stop from the TV: the fake sends Ended.
  await b.inExt(`chrome.storage.local.set({ onStop: 'stayPaused' }).then(() => true)`);
  p = await b.popup(tabId, `${browser}-cast-again`);
  await b.activate('hls.html');
  await b.inPage('hls.html', `document.querySelector('video').play().then(() => true)`);
  await sleep(1000);
  await deviceClick(p, 'Test FCast');
  check('IT-CST-002 the second cast pauses the tab video', (await until(async () => (await video()).paused)) === true);
  p = await b.popup(tabId, `${browser}-cast-stay`);
  await p.evaluate(`(() => { const s = document.querySelector('.cast .seek'); s.value = '1'; s.dispatchEvent(new Event('change')); return true; })()`);
  await until(() => /^Seek 1(\.0)?$/m.test(calls()));
  await b.inPage('hls.html', 'globalThis.b2tvSeeks = [], true');
  // The page tab in front: the browser pauses a video without sound in a hidden tab, and that hides a wrong play().
  await b.activate('hls.html');
  ENDED_CMD('ended stopped');
  signal('SIGWINCH');
  after = await until(async () => {
    const x = await video();
    return near(x.seeks, 1) && x;
  });
  await sleep(1000);
  const still = await video();
  check('IT-CST-021 a stop from the TV (Ended) with "Stay paused": the tab video at the TV position (1 s), paused',
    !!after && still.paused && Math.abs(still.t - 1) < 0.3, JSON.stringify(still));
  await b.inExt(`chrome.storage.local.set({ onStop: 'playOn' }).then(() => true)`);
  await b.activate('hls.html');
  await b.inPage('hls.html', `document.querySelector('video').play().then(() => true)`);
}

// A cast that never plays: CastUrl gives a session, then sjuryggd sends Error(KeyChanged) and Ended(connect_failed, 0). The fake
// does this with <calls>.keychanged. The popup shows the red error in place of "sjurygg casts to", a menu cast gets
// the badge "!", and the tab video plays on with no seek (the session never played).
async function connFailCheck(b, hlsTab, directTab) {
  const KEY = en('errKeyChanged').replace('$CMD$', "sjurygg remove-device 'fake:tv2'");
  const ERROR = `JSON.stringify([(() => { const e = document.getElementById('menu-error'); return e.hidden ? '' : e.textContent; })(), document.getElementById('status').textContent])`;
  const video = (page) => b.inPage(page, VIDEO('video')).then(JSON.parse);
  writeFileSync(`${env.B2TV_CALLS}.keychanged`, '');
  const p = await b.popup(hlsTab, null);
  await b.activate('hls.html');
  await sleep(1000);
  // No loop during the check: the loop of the 4 s clip seeks to 0 by itself.
  await b.inPage('hls.html', `(() => { const v = document.querySelector('video'); v.loop = false; v.currentTime = 0.3; return v.play().then(() => true); })()`);
  await sleep(300);
  await b.inPage('hls.html', SEEKS('video'));
  const t0 = (await video('hls.html')).t;
  check('IT-CST-002 control: the tab video plays before the cast that does not connect', (await video('hls.html')).paused === false && t0 < 1.5, String(t0));
  const n = castCalls().length;
  await deviceClick(p, 'Test FCast');
  check('IT-S2T-001 control: the cast that does not connect reaches the fake sjuryggd', (await until(() => castCalls().length > n)) === true);
  const said = await until(async () => {
    const x = JSON.parse(await p.evaluate(ERROR));
    return x[0] && x;
  });
  check('IT-S2T-006 KeyChanged after the start: the red error line with the remove-device command, no status text',
    !!said && said[0] === KEY && said[1] === '', JSON.stringify(said));
  await sleep(1000);
  const v = await video('hls.html');
  check('IT-CST-020 a cast that never played: the tab video plays on at its own position, no seek', !v.paused && v.seeks.length === 0 && v.t > t0, JSON.stringify(v));
  // After the check: the screenshot hides the tab, and Chrome pauses a video without sound in a hidden tab.
  await p.shot(`${browser}-cast-keychanged`);
  await b.inPage('hls.html', `(() => { const v = document.querySelector('video'); v.loop = true; return v.play().then(() => true); })()`);
  // The same from the context menu: the badge "!" and the text in the title, then once in the popup.
  await b.activate('direct.html');
  await sleep(1000);
  const m = castCalls().length;
  await b.menuClick('direct.html', 'Test FCast');
  await until(() => castCalls().length > m);
  const badge = await until(async () => {
    const x = JSON.parse(await b.inExt(`Promise.all([chrome.action.getBadgeText({ tabId: ${directTab} }), chrome.action.getTitle({ tabId: ${directTab} })]).then(JSON.stringify)`));
    return x[0] && x;
  });
  b.screen(`${browser}-menu-keychanged-badge`);
  check('IT-UI-010 a menu cast that does not connect: badge "!" and the KeyChanged text in the title', !!badge && badge[0] === '!' && badge[1] === KEY, JSON.stringify(badge));
  check('IT-CST-020 a menu cast that never played: the tab video plays on', (await video('direct.html')).paused === false);
  rmSync(`${env.B2TV_CALLS}.keychanged`);
  const q = await b.popup(directTab, `${browser}-menu-keychanged-popup`);
  const shown = JSON.parse(await q.evaluate(ERROR));
  check('IT-UI-010 the popup shows the KeyChanged error of the menu cast', shown[0] === KEY, shown[0]);
  await b.activate('hls.html');
}

// The context menu on a busy device runs sjurygg-gtk (ARCHITECTURE.md §5.1, IT-S2T-007), then the popup sheet
// for a busy device (IT-UI-020). Session 1 of the fake plays on Test TV.
async function busyCheck(b, tabId) {
  const home = env.B2TV_HOME;
  const label = en('withPlaying').replace('$ARG$', 'Test TV');
  const badge = () => b.inExt(`chrome.action.getBadgeText({ tabId: ${tabId} })`);
  const video = () => b.inPage('direct.html', VIDEO('video')).then(JSON.parse);
  writeFileSync(`${home}/dialog-out`, 'replace\n');
  let n = castCalls().length;
  await b.activate('direct.html');
  await sleep(1000);
  check('IT-S2T-007 control: the tab video plays before the menu cast', (await video()).paused === false);
  await b.menuClick('direct.html', label);
  await until(() => castCalls().length >= n + 2, 6000);
  let c = castCalls().slice(n);
  const args = existsSync(`${home}/dialog-args`) ? readFileSync(`${home}/dialog-args`, 'utf8') : '';
  check('IT-S2T-007 menu cast to a busy device: sjurygg-gtk asks, with G_MESSAGES_DEBUG unset',
    args === '--ask-queue --device fake:tv1 --print-choice G_MESSAGES_DEBUG=unset\n', JSON.stringify(args));
  check('IT-S2T-007 the host casts again with the word of the dialog',
    c.length === 2 && c[0].mode === 'ask' && c[1].mode === 'replace' && c[1].device === 'fake:tv1', c.map((x) => `${x.device} ${x.mode}`).join(', '));
  check('IT-S2T-007 the replace pauses the tab video', (await until(async () => (await video()).paused)) === true);
  check('IT-S2T-007 control: the menu cast that worked shows no badge', (await badge()) === '');
  writeFileSync(`${home}/dialog-out`, '');
  writeFileSync(`${home}/dialog-code`, '1');
  n = castCalls().length;
  await b.menuClick('direct.html', label);
  await sleep(2500);
  c = castCalls().slice(n);
  check('IT-S2T-007 the dialog exits with 1: cancel, no second CastUrl and no badge',
    c.length === 1 && c[0].mode === 'ask' && (await badge()) === '' && readFileSync(`${home}/dialog-args`, 'utf8').split('\n').length === 3, c.map((x) => x.mode).join(', '));
  rmSync(`${home}/dialog-code`);

  // The popup: the sheet, "Add to the queue" without "Remember my choice".
  await b.activate('direct.html');
  await b.inPage('direct.html', `document.querySelector('video').play().then(() => true)`);
  await sleep(1000);
  let p = await b.popup(tabId, `${browser}-busy-before`);
  n = castCalls().length;
  await deviceClick(p, 'Test TV');
  await until(() => p.evaluate(`!!document.querySelector('.sheet')`));
  const sheet = await p.evaluate(`JSON.stringify([document.querySelector('.sheet h2')?.textContent, document.querySelector('.sheet p')?.textContent,
    document.querySelector('.sheet input[value=append]')?.checked, document.querySelector('.sheet input[type=checkbox]')?.checked])`).then(JSON.parse);
  await p.shot(`${browser}-busy-tv`);
  const wide = await p.evaluate(`(() => { const all = ['.sheet h2', '.sheet p', '#status'].map((q) => document.querySelector(q)), old = all.map((x) => x.textContent);
    const over = all.map((x) => { x.textContent = 'W'.repeat(200); const o = ${OVERFLOW}; x.textContent = ''; return o; });
    all.forEach((x, i) => { x.textContent = old[i]; }); return over.join(); })()`);
  check('IT-UI-050 a long name with no space stays in the head and the text of the busy-TV sheet and in the status line', wide === '0,0,0', `overflow ${wide} px`);
  // aria-modal: Shift+Tab from the first control goes to the last control of the sheet, and Tab goes back.
  const focusAt = () => p.evaluate(`JSON.stringify([document.querySelector('.sheet')?.getAttribute('aria-modal'), document.activeElement?.dataset.focus ?? document.activeElement?.tagName])`).then(JSON.parse);
  const f0 = await focusAt();
  await p.key('shift+Tab');
  await sleep(200);
  const f1 = await focusAt();
  await p.key('Tab');
  await sleep(200);
  const f2 = await focusAt();
  check('IT-UI-020 the sheet is modal: Shift+Tab from the first control and Tab from the last stay in the sheet',
    f0[0] === 'true' && f0[1] === 'queue:append' && f1[1] === 'send' && f2[1] === 'queue:append', [f0, f1, f2].map((x) => x.join(' ')).join(' / '));
  check('IT-UI-020 a busy device: the popup shows the sheet with "Add to the queue" and "Remember my choice" on (mockup 4A)',
    sheet[0] === 'Test TV is playing' && / is on the TV\. What should happen with "Direct MP4"\?$/.test(sheet[1]) && sheet[2] === true && sheet[3] === true, sheet.join(' | '));
  await p.evaluate(`(() => { const x = document.querySelector('.sheet input[type=checkbox]'); x.click(); return true; })()`);
  await b.activate('direct.html');
  await sleep(1000);
  await p.evaluate(`[...document.querySelectorAll('.sheet .buttons button')].at(-1).click(), true`);
  await until(() => castCalls().length >= n + 2);
  c = castCalls().slice(n);
  await sleep(1000);
  check('IT-UI-020 Send: CastUrl again with append, and no SetSetting', c.length === 2 && c[0].mode === 'ask' && c[1].mode === 'append' && !/^SetSetting/m.test(calls()),
    c.map((x) => x.mode).join(', '));
  check('IT-UI-020 "Add to the queue" leaves the tab video playing', (await video()).paused === false);
  const said = await p.evaluate(`document.getElementById('status').textContent`);
  check('IT-UI-020 the popup says that the video is in the queue', said === 'Added to the queue of Test TV.', said);
  // Escape is Cancel.
  p = await b.popup(tabId, `${browser}-busy-esc`);
  await deviceClick(p, 'Test TV');
  await until(() => p.evaluate(`!!document.querySelector('.sheet')`));
  await p.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), true`);
  await sleep(500);
  check('IT-UI-020 Escape closes the sheet', (await p.evaluate(`!document.querySelector('.sheet') && !!document.querySelector('.device')`)) === true);
  // R2: with "append" stored in sjurygg, a menu cast to the busy device queues with no dialog. The tab video plays on.
  const setting = async (v) => (ENDED_CMD(`set already_playing ${v}`), signal('SIGWINCH'), await sleep(300));
  await setting('append');
  await b.activate('direct.html');
  await b.inPage('direct.html', `document.querySelector('video').play().then(() => true)`);
  await sleep(1000);
  check('IT-CST-002 control: the tab video plays before the menu cast with "append" stored', (await video()).paused === false);
  const asked = readFileSync(`${home}/dialog-args`, 'utf8');
  n = castCalls().length;
  await b.menuClick('direct.html', label);
  await until(() => castCalls().length > n, 6000);
  await sleep(2500);
  c = castCalls().slice(n);
  check('IT-S2T-007 "append" stored: the menu cast is one CastUrl ask, and sjurygg-gtk does not ask',
    c.length === 1 && c[0].mode === 'ask' && readFileSync(`${home}/dialog-args`, 'utf8') === asked, c.map((x) => x.mode).join(', '));
  check('IT-CST-002 "append" stored: the menu cast that sjurygg adds to the queue leaves the tab video playing', (await video()).paused === false);
  await setting('ask');
  // Replace with "Remember my choice": SetSetting.
  n = castCalls().length;
  await deviceClick(p, 'Test TV');
  await until(() => p.evaluate(`!!document.querySelector('.sheet')`));
  await b.activate('direct.html');
  await b.inPage('direct.html', `document.querySelector('video').play().then(() => true)`);
  await sleep(1000);
  check('IT-UI-020 control: the tab video plays in the front tab before Replace', (await video()).paused === false);
  await p.evaluate(`(document.querySelector('.sheet input[value=replace]').click(), [...document.querySelectorAll('.sheet .buttons button')].at(-1).click(), true)`);
  await until(() => /^SetSetting already_playing replace$/m.test(calls()));
  c = castCalls().slice(n);
  check('IT-UI-020 Replace with "Remember my choice": CastUrl replace and SetSetting already_playing replace',
    c.at(-1)?.mode === 'replace' && /^SetSetting already_playing replace$/m.test(calls()), `${c.map((x) => x.mode).join(', ')} / ${calls().split('\n').filter((l) => l.startsWith('Set')).join(' ')}`);
  check('IT-UI-020 Replace pauses the tab video', (await until(async () => (await video()).paused)) === true);
}

const env = process.env;
const { execFileSync } = await import('node:child_process');
const { readFileSync, rmSync, existsSync, writeFileSync } = await import('node:fs');
const calls = () => (existsSync(env.B2TV_CALLS) ? readFileSync(env.B2TV_CALLS, 'utf8') : '');
/** A PID from run.zsh. 0 or a negative PID would signal a whole process group: refuse it. */
function pidOf(name) {
  const pid = Number(env[name]);
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`${name} is not a PID: ${env[name]}`);
  return pid;
}
// The fake of run.zsh, or the one that restartCheck started after it.
const signal = (sig) => process.kill(fakePid ?? pidOf('B2TV_FAKE_PID'), sig);
/** The PIDs of the host processes: children of the browser that run.zsh started, with the host binary. */
function hostPids() {
  const kids = (p) => {
    let out = [];
    try {
      out = execFileSync('pgrep', ['-P', String(p)], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number);
    } catch {}
    return out.flatMap((c) => [c, ...kids(c)]);
  };
  return kids(pidOf('B2TV_BROWSER_PID')).filter((p) => {
    try {
      return execFileSync('readlink', [`/proc/${p}/exe`], { encoding: 'utf8' }).trim() === env.B2TV_HOST_EXE;
    } catch {
      return false;
    }
  });
}
const POPUP_TEXT = `JSON.stringify((() => ({
  devices: [...document.querySelectorAll('.device .ellipsis')].map((e) => e.textContent),
  details: [...document.querySelectorAll('.device .dim')].map((e) => e.textContent),
  fix: document.querySelector('.fix h2')?.textContent ?? '',
  cmd: document.querySelector('.fix code')?.textContent ?? '',
  noDevice: !!document.querySelector('.no-device'),
  cast: document.querySelector('.cast .dim.ellipsis')?.textContent ?? '',
  state: document.querySelector('.cast')?.dataset.state ?? '',
  status: document.getElementById('status')?.textContent ?? '',
  cards: document.querySelectorAll('.cast').length,
  searchNextToCastTo: !!document.querySelector('#devices-head + .search'),
  overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
}))())`;
const read = async (p) => JSON.parse(await p.evaluate(POPUP_TEXT));

// The extension and the real host with a fake sjuryggd on a private bus. `b.popup(tabId, shot)` opens the
// popup for a tab and gives evaluate(expr); `shot` is the screenshot name. After busyCheck, session 1 of the fake
// (Test TV) is the cast of this tab.
async function hostCheck(b, tabId) {
  await restartCheck(b, tabId);
  let p = await b.popup(tabId, `${browser}-host-cast`);
  let v = await read(p);
  check('IT-UI-001 popup lists the devices of the fake sjuryggd', v.devices.join() === 'Added TV,Test TV,Test FCast', v.devices.join());
  const cut = await p.evaluate(`JSON.stringify([...document.querySelectorAll('.ellipsis')].map((x) => [x.textContent, x.title]))`).then(JSON.parse);
  check('IT-UI-001 IT-UI-002 each line that can be cut (site, videos, devices, cast) has its full text as the tooltip',
    cut.length >= 6 && cut.every(([text, tip]) => text !== '' && text === tip), JSON.stringify(cut));
  check('IT-UI-001 only the device that the user added shows its address, and it comes first',
    v.details[0] === 'living-room-television-with-a-very-long-host-name.home.arpa' && !v.details.slice(1).some((d) => /127\.0/.test(d)), v.details.join(' | '));
  check('IT-UI-060 control: with the host and sjuryggd, the popup shows no fix', v.fix === '', v.fix);
  check('IT-UI-002 the session of the tab shows its device', v.cast === 'Casting to Test TV' && v.state === 'playing', `${v.cast} ${v.state}`);
  check('IT-UI-060 "Search again" is next to "Cast to"', v.searchNextToCastTo);
  check('IT-UI-050 the popup has no horizontal scroll at 360 px', v.overflow === 0, `overflow ${v.overflow} px`);
  await p.evaluate(`document.querySelector('.cast .play').click(), true`);
  await sleep(1500);
  v = await read(p);
  check('IT-CST-010 a pause in the popup reaches the fake sjuryggd', /^Pause$/m.test(calls()), calls().trim());
  check('IT-CST-010 the popup shows the pushed paused state', v.state === 'paused', v.state);
  await p.evaluate(`(() => { const s = document.querySelector('.cast select'); s.value = '2'; s.dispatchEvent(new Event('change')); return true; })()`);
  await p.evaluate(`(() => { const s = document.querySelector('.cast .seek'); s.value = '30'; s.dispatchEvent(new Event('change')); return true; })()`);
  await sleep(1000);
  check('IT-CST-010 text track and seek reach the fake sjuryggd', /^SetTextTrack 2$/m.test(calls()) && /^Seek 30(\.0)?$/m.test(calls()), calls().trim());
  await p.evaluate(`document.querySelector('.cast .play').click(), true`);
  await p.evaluate(`(() => { const s = document.querySelector('.cast input[type=range]:not(.seek)'); s.value = '0.5'; s.dispatchEvent(new Event('change')); return true; })()`);
  await sleep(1500);
  v = await read(p);
  check('IT-CST-010 resume and volume reach the fake sjuryggd', /^Resume$/m.test(calls()) && /^SetVolume 0\.5$/m.test(calls()) && v.state === 'playing', calls().trim());
  await keyCheck(b, tabId);

  // The menu is for the active tab: the page, not the popup tab.
  p = await b.popup(tabId, null);
  await b.activate('direct.html');
  await sleep(1000);
  const before = await menuHas(b, 'dev:fake:tv3');
  // The popup is open. The new device goes below the others, so a click at once on a device above it casts.
  writeFileSync(`${env.B2TV_CALLS}.refuse`, '');
  await p.evaluate(`(() => { const d = document.querySelector('details.more'); if (d) d.open = true; return true; })()`);
  await sleep(1000);
  const casts = castCalls().length;
  const appended = p.evaluate(`new Promise((done) => { const dev = (name) => [...document.querySelectorAll('.device')].find((d) => d.querySelector('.ellipsis').textContent === name);
    const top = () => Math.round(dev('Test FCast').getBoundingClientRect().top), old = top(), end = setTimeout(() => done('no change'), 15000);
    const o = new MutationObserver(() => { if (!dev('Kitchen TV')) return; o.disconnect(); clearTimeout(end); dev('Test FCast').click();
      done(JSON.stringify({ old, now: top(), below: dev('Kitchen TV').getBoundingClientRect().top > top(), said: document.getElementById('status').textContent })); });
    o.observe(document.getElementById('main'), { childList: true, subtree: true }); })`);
  signal('SIGUSR1');
  const add = await appended;
  const a = add.startsWith('{') ? JSON.parse(add) : {};
  await until(() => castCalls().length > casts);
  check('IT-UI-001 a new device below the others: a device click at once on a device that did not move casts',
    a.old > 0 && a.now === a.old && a.below && a.said !== en('errListChanged') && castCalls().length === casts + 1, `${add}, casts ${castCalls().length - casts}`);
  rmSync(`${env.B2TV_CALLS}.refuse`);
  await sleep(1500);
  check('IT-UI-010 a DevicesChanged push adds the new device to the menu', !before && (await menuHas(b, 'dev:fake:tv3')) === true, `before: ${before}`);
  const opts = await b.options();
  check('IT-UI-040 the settings page shows the checks', opts === 'Found|Answers|4 found', opts);

  signal('SIGUSR2');
  await sleep(1500);
  p = await b.popup(tabId, `${browser}-6C-no-device`);
  v = await read(p);
  check('IT-UI-060 no device: the popup shows 6C', v.noDevice && v.devices.length === 0 && v.fix === '', JSON.stringify(v));
  check('IT-UI-010 no device: the menu has no device item', (await menuHas(b, 'dev:fake:tv1')) === false);
  check('IT-UI-002 a device that left the list keeps its last known name', v.cast === 'Casting to Test TV', v.cast);

  // A stop with no Ended (file .silent): the open popup keeps the card (control). The next control gets
  // unknown_session and removes it. A new devices.list forgets the session.
  writeFileSync(`${env.B2TV_CALLS}.silent`, '');
  await p.evaluate(`document.querySelector('.cast .stop').click(), true`);
  await sleep(1500);
  v = await read(p);
  check('IT-CST-010 stop reaches the fake sjuryggd', /^Stop$/m.test(calls()), calls().trim());
  check('IT-UI-002 control: with no Ended, the open popup still shows the stopped session', v.cards === 1, `cards ${v.cards}`);
  await p.evaluate(`document.querySelector('.cast .play').click(), true`);
  await sleep(1500);
  v = await read(p);
  check('IT-UI-002 a control that gets unknown_session removes the card', v.cards === 0, `cards ${v.cards}`);
  rmSync(`${env.B2TV_CALLS}.silent`);
  signal('SIGHUP');
  await sleep(500);
  p = await b.popup(tabId, `${browser}-after-stop`);
  v = await read(p);
  check('IT-UI-002 a new session of another client with the same number is not the cast of the tab', v.cards === 0, `cards ${v.cards}`);

  signal('SIGTERM');
  await sleep(1500);
  p = await b.popup(tabId, `${browser}-6B-no-daemon`);
  v = await read(p);
  check('IT-ARC-001 IT-UI-060 sjuryggd stopped: the popup shows 6B', v.fix === 'sjurygg does not answer' && v.cmd === 'setsid -f ~/.local/bin/sjuryggd', `${v.fix} / ${v.cmd}`);
  await keyFixCheck(b, tabId);

  const pids = hostPids();
  check('IT-UI-060 IT-HST-001 control: the browser runs the installed host (run.zsh gives both browsers the same binary)', pids.length > 0, pids.join(' '));
  rmSync(env.B2TV_MANIFEST);
  for (const pid of pids) process.kill(pid, 'SIGTERM');
  await sleep(1500);
  p = await b.popup(tabId, `${browser}-6A-no-host`);
  v = await read(p);
  check('IT-UI-050 6A: no horizontal scroll at 360 px', v.overflow === 0, `overflow ${v.overflow} px`);
  check('IT-UI-060 no host manifest: the popup shows 6A', v.fix === 'The sjurygg2go host is missing' &&
    v.cmd === `cargo build --release --manifest-path host/Cargo.toml\nhost/target/release/sjurygg2go-host install --browser ${browser}`, `${v.fix} / ${v.cmd}`);
}

// IT-ARC-001 restart: sjuryggd stops and starts again. A new sjuryggd numbers its sessions from the start, so the new session 1
// is not the tab cast with the number 1 (busyCheck): its Ended does not touch the tab video. No popup opens between
// the stop and the Ended (a popup asks for the devices again, and that also forgets the links). Then the new fake
// gets "replace" stored and session 1 again, and the tab casts to Test TV again, as hostCheck expects.
let fakePid = null;
async function restartCheck(b, tabId) {
  const video = () => b.inPage('direct.html', VIDEO('video')).then(JSON.parse);
  const links = async () => Object.keys(JSON.parse(await b.inExt(`chrome.storage.session.get('casts').then((s) => JSON.stringify(s.casts ?? {}))`)));
  const play = () => b.inPage('direct.html', `document.querySelector('video').play().then(() => true)`);
  const before = await links();
  check('IT-ARC-001 restart control: session 1 is the tab cast', before.includes('1'), before.join());
  // The user plays the tab video again during the cast.
  await b.activate('direct.html');
  await play();
  await sleep(1000);
  signal('SIGTERM');
  await sleep(1500);
  const { spawn } = await import('node:child_process');
  const fake = spawn('python3', ['-I', new URL('fake_sjuryggd.py', import.meta.url).pathname, env.B2TV_CALLS], {
    env: { ...env, DBUS_SESSION_BUS_ADDRESS: env.B2TV_BUS },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  fakePid = fake.pid;
  process.on('exit', () => fake.exitCode === null && fake.signalCode === null && fake.kill('SIGTERM'));
  let owns = false;
  fake.stdout.on('data', (d) => (owns ||= /owns/.test(String(d))));
  check('IT-ARC-001 restart control: the new fake sjuryggd owns the name', (await until(() => owns, 5000)) === true);
  await sleep(1500);
  const after = await links();
  check('IT-ARC-001 sjuryggd stopped and started again: the background has no old tab link', !after.includes('1'), after.join());
  await b.inPage('direct.html', SEEKS('video'));
  ENDED_CMD('ended stopped');
  signal('SIGWINCH');
  await sleep(2000);
  const v = await video();
  // The video loops: a seek to 0 is the loop. A resume would seek to the end (position 83 s of the fake, a 4 s video).
  check('IT-CST-020 the Ended of session 1 of the new sjuryggd does not resume or seek the tab video', !v.seeks.some((x) => x > 0.5), JSON.stringify(v));
  ENDED_CMD('set already_playing replace');
  signal('SIGWINCH');
  signal('SIGHUP');
  await sleep(500);
  await play();
  const p = await b.popup(tabId, `${browser}-restart-cast`);
  await deviceClick(p, 'Test TV');
  await b.activate('direct.html');
  check('IT-CST-002 the cast to Test TV of the new sjuryggd pauses the tab video', (await until(async () => (await video()).paused)) === true);
  const again = await until(async () => (await links()).includes('1'));
  check('IT-ARC-001 restart control: session 1 is the tab cast again', again === true);
}

// A page script cannot choose the video of the context menu. drm.html gets a second, plain video in the top
// left corner. A real pointer move onto it makes it the video of the menu: the menu has the devices. Then untrusted
// events on the DRM video change nothing.
async function hintCheck(b) {
  const has = (id) => menuHas(b, id);
  await b.activate('drm.html');
  await sleep(1000);
  await b.inPage('drm.html', `(() => { const v = document.createElement('video'); v.id = 'plain'; v.src = '/media/a.mp4'; v.muted = true;
    v.width = 640; v.height = 360; v.style = 'position: fixed; left: 0; top: 0; z-index: 9'; document.body.append(v); return true; })()`);
  await sleep(2500);
  // First away from the video: the pointer of the test screen can be where the new video appears.
  await b.pointerTo('drm.html', 100, 600);
  await b.pointerTo('drm.html', 10, 10);
  await b.pointerTo('drm.html', 100, 100);
  await sleep(1500);
  check('IT-UI-010 control: drm.html, the pointer on the plain video: the menu has the devices', (await has('dev:fake:tv1')) === true);
  await b.inPage('drm.html', `(() => { const v = document.querySelector('video'); for (const t of ['pointerover', 'contextmenu'])
    v.dispatchEvent(new MouseEvent(t, { bubbles: true })); return true; })()`);
  await sleep(1500);
  check('IT-UI-010 a page event on the DRM video does not change the menu', (await has('dev:fake:tv1')) === true);
  await b.inPage('drm.html', `(document.getElementById('plain').remove(), true)`);
  await sleep(1000);
}

// IT-DET-002: a new page forgets the streams of the old page. A change of the fragment only keeps them (the control).
async function navCheck(b, tabId) {
  const streams = async () => {
    const s = JSON.parse(await b.inExt(STATE_PROBE))[`tab:${tabId}`];
    return (s?.streams ?? []).map((x) => x.url);
  };
  await b.navigate('hls.html', base + 'hls.html#x');
  await sleep(1500);
  const same = await streams();
  check('IT-DET-002 control: a fragment change keeps the HLS stream', same.some((u) => u.endsWith('/media/v.m3u8')), same.join(' '));
  await b.navigate('hls.html', base + 'direct.html?after-hls');
  await sleep(3000);
  const after = await streams();
  check('IT-DET-002 a new page forgets the HLS stream of the old page', !after.some((u) => u.endsWith('/media/v.m3u8')), after.join(' '));
  await documentCheck(b, tabId);
}

// IT-DET-003: a stream belongs to the document that requested it. A document that goes away can still send requests
// and reports until the next one is there (a slow page: 1.5 s). The next document has a video with no stream URL.
async function documentCheck(b, tabId) {
  const state = () => tabState(b, tabId);
  const rows = async () => JSON.parse(await (await b.popup(tabId, null)).evaluate(ROWS));
  const has = async (x) => (await state()).streams.some((s) => s.url.endsWith(x));
  await b.activate('hls.html');
  await b.navigate('hls.html', base + 'direct.html?before');
  await sleep(3000);
  await b.activate('hls.html');
  await b.inPage('hls.html', `(setTimeout(() => fetch('/media/v.m3u8?late'), 700), setTimeout(() => {
    const f = document.createElement('iframe'); f.src = '/frame.html'; f.width = 640; f.height = 360; document.body.append(f); }, 700),
    location.href = '/bare.html?slow', true)`);
  await sleep(7000);
  let s = await state();
  let r = await rows();
  check('IT-DET-003 control: the old page requested a playlist after the navigation started', s?.url?.endsWith('/bare.html?slow') && (await has('?late')), JSON.stringify(s));
  check('IT-DET-003 a playlist that the old page requested late is not the source of the video of the new page', r.length > 0 && !r.some((x) => /HLS/.test(x)), r.join(' | '));
  check('IT-DET-001 the videos of the old page and its frames are gone', videosOf(s).length === 1 && videosOf(s)[0].title === 'No playlist', videosOf(s).map((v) => v.title).join());
  // A frame that goes to another page, in the same tab and with the same frame ID.
  await b.activate('hls.html');
  await b.inPage('hls.html', `(() => { const f = document.createElement('iframe'); f.id = 'f'; f.src = '/hls.html'; f.width = 640; f.height = 360; document.body.append(f); return true; })()`);
  await sleep(5000);
  r = await rows();
  check('IT-DET-003 control: the video of a frame has the HLS stream of the frame', r.filter((x) => /HLS/.test(x)).length === 1, r.join(' | '));
  await b.activate('hls.html');
  await b.inPage('hls.html', `document.getElementById('f').src = '/bare.html', true`);
  await sleep(5000);
  r = await rows();
  s = await state();
  check('IT-DET-003 the next page of the frame does not get the stream of the page before', r.length === 2 && videosOf(s).every((v) => v.title === 'No playlist') && !r.some((x) => /HLS/.test(x)), r.join(' | '));
  // The same page again: the same playlist URL is now a stream of the new document.
  await b.activate('hls.html');
  await b.inPage('hls.html', `document.getElementById('f').src = '/hls.html?again', true`);
  await sleep(5000);
  r = await rows();
  check('IT-DET-003 a page that loads the same playlist again has its stream', r.filter((x) => /HLS/.test(x)).length === 1, r.join(' | '));
}

// The checks run in the popup page, opened in a tab with ?tab=<id> of the page tab.
// The second line of each row only (R1): the title is page text and can say anything.
const POPUP_PROBE_SRC = `[...document.querySelectorAll('.video .detail')].map((r) => r.textContent)`;
const POPUP_PROBE = `(() => ${POPUP_PROBE_SRC})()`;
const CHECKS_PROBE = `['check-host', 'check-daemon', 'check-devices'].map((id) => document.getElementById(id)?.textContent).join('|')`;
const STATE_PROBE = `chrome.storage.session.get(null).then((s) => JSON.stringify(s))`;

function verify(state, popupRows) {
  const tabs = Object.values(state);
  const byPage = (p) => tabs.find((s) => s.url?.endsWith('/' + p));
  const direct = byPage('direct.html');
  const videos = direct ? Object.values(direct.frames).flatMap((f) => f.videos) : [];
  check('IT-DET-001 background has 3 videos (frame included, tiny skipped)', videos.length === 3,
    videos.map((v) => v.title).join(', '));
  check('IT-DET-001 popup shows 3 rows', popupRows.direct.length === 3, popupRows.direct.join(' | '));
  const hls = byPage('hls.html');
  const hlsStream = hls?.streams.find((s) => s.url.endsWith('/media/v.m3u8'));
  check('IT-DET-002 background has the HLS URL', hlsStream?.kind === 'hls', hlsStream ? hlsStream.url : JSON.stringify(hls?.streams));
  check('IT-DET-002 HLS request has the Cookie and Referer', hlsStream?.headers?.Cookie === 'testsession=c00kie' && !!hlsStream?.headers?.Referer,
    Object.keys(hlsStream?.headers ?? {}).join(','));
  check('IT-DET-002 popup row shows HLS and the source host', popupRows.hls.length === 1 && /^HLS\b/.test(popupRows.hls[0])
    && popupRows.hls[0].endsWith('127.0.0.1'), popupRows.hls.join(' | '));
  check('IT-DET-002 control: no direct-file row says HLS', popupRows.direct.length > 0 && !popupRows.direct.some((r) => /HLS/.test(r)),
    popupRows.direct.join(' | '));
  const drm = byPage('drm.html');
  const drmVideo = drm && Object.values(drm.frames).flatMap((f) => f.videos)[0];
  check('IT-DET-004 background marks the video DRM', drmVideo?.drm === true);
  check('IT-DET-004 popup row says DRM', popupRows.drm.length === 1 && /DRM/.test(popupRows.drm[0]), popupRows.drm.join(' | '));
}

// ---- Messages of the extension: the expected texts, and the English text that must not show (IT-L10N-001) ----

const messages = (dir) => JSON.parse(readFileSync(`${extDir}/_locales/${dir}/messages.json`, 'utf8'));
const EN = messages('en');
// A missing key gives a text that matches no page text: the check fails, and the driver goes on.
const en = (key) => EN[key]?.message ?? `(no message ${key})`;
/** A message as a full-match pattern: each placeholder ($NAME$ or $1) stands for any text. */
const pattern = (m) => new RegExp(`^${m.split(/\$[A-Za-z0-9_]+\$|\$\d/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+?')}$`, 's');

// ---- Keyboard (IT-L10N-010) ----

/** The focused control: a stable name, and whether a focus ring shows (outline or box-shadow) on :focus-visible. */
const FOCUS = `(() => {
  const e = document.activeElement;
  if (!e || e === document.body || e === document.documentElement) return 'null';
  const cs = getComputedStyle(e);
  const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none';
  let id = e.tagName + ':' + (e.getAttribute('aria-label') || e.textContent.trim()).slice(0, 30);
  if (e.closest('.device')) id = 'device:' + e.querySelector('.ellipsis').textContent;
  else if (e.closest('.cast')) id = 'card:' + (e.matches('select') ? 'subtitles' : e.matches('.seek') ? 'seek' : e.matches('input') ? 'volume'
    : e.classList.contains('play') ? 'play' : e.classList.contains('stop') ? 'stop' : e.tagName);
  else if (e.matches('.search')) id = 'search';
  else if (e.matches('summary')) id = 'more';
  else if (e.closest('.cmd')) id = 'copy';
  else if (e.closest('.fix') && e.matches('.primary')) id = 'try-again';
  else if (e.matches('input[type=radio]')) id = 'video:' + e.value;
  else if (e.id) id = '#' + e.id;
  return JSON.stringify({ id, ring, fv: e.matches(':focus-visible') });
})()`;
/** Every control that the keyboard must reach: visible, enabled, and of a radio group only the checked radio. */
const CONTROLS = `JSON.stringify([...document.querySelectorAll('button, input, select, a[href], summary, [tabindex]')]
  .filter((e) => !e.disabled && e.getClientRects().length > 0 && e.checkVisibility() && !(e.type === 'radio' && !e.checked)).length)`;

/** Presses `combo` until the focus is back on a control seen before or leaves the page. Gives the focus list. */
async function walk(p, combo) {
  const seen = [];
  for (let i = 0; i < 40; i++) {
    await p.key(combo);
    await sleep(100);
    const f = JSON.parse(await p.evaluate(FOCUS));
    if (!f || seen.some((s) => s.id === f.id)) break;
    seen.push(f);
  }
  return seen;
}
/** Tab from the top of a new page to the control `id`, then press `key`. Gives false when Tab does not reach it. */
async function pressOn(p, id, key) {
  for (let i = 0; i < 40; i++) {
    await p.key('Tab');
    await sleep(100);
    if (JSON.parse(await p.evaluate(FOCUS))?.id === id) {
      if (key) await p.key(key);
      return true;
    }
  }
  return false;
}

const openFold = (p) => p.evaluate(`(() => { const d = document.querySelector('details.more'); if (d) d.open = true; return true; })()`);

async function keyCheck(b, tabId) {
  let p = await b.popup(tabId, `${browser}-keyboard`);
  const fwd = await walk(p, 'Tab');
  const ids = fwd.map((f) => f.id);
  const need = ['#settings', 'card:play', 'card:stop', 'card:seek', 'card:volume', 'card:subtitles', 'more'];
  const controls = JSON.parse(await p.evaluate(CONTROLS));
  check('IT-L10N-010 Tab reaches each control of the session card and "Cast another video"',
    need.every((n) => ids.includes(n)) && ids.length === controls, `${ids.join(', ')} (${controls} controls)`);
  check('IT-L10N-010 the focus is visible on each control (outline or box-shadow on :focus-visible)',
    fwd.length > 0 && fwd.every((f) => f.ring && f.fv), fwd.filter((f) => !(f.ring && f.fv)).map((f) => f.id).join(', '));
  p = await b.popup(tabId, `${browser}-keyboard-back`);
  const back = (await walk(p, 'shift+Tab')).map((f) => f.id);
  check('IT-L10N-010 Shift+Tab goes through the same controls in the opposite order', back.join() === [...ids].reverse().join(), back.join(', '));

  // Enter on "Cast another video" opens the lists: Tab then reaches "Search again" and each device row.
  p = await b.popup(tabId, `${browser}-keyboard-fold`);
  const opened = await pressOn(p, 'more', 'Enter');
  await sleep(300);
  const inner = (await walk(p, 'Tab')).map((f) => f.id);
  check('IT-L10N-010 Enter on "Cast another video" opens the lists; Tab reaches "Search again" and each device row',
    opened && ['search', 'device:Test TV', 'device:Test FCast'].every((n) => inner.includes(n)), inner.join(', '));

  const lines = () => calls().trim().split('\n');
  const before = lines().length;
  p = await b.popup(tabId, `${browser}-keyboard-space`);
  const spaced = await pressOn(p, 'card:play', 'Space');
  await sleep(1500);
  // Control: with the focus ring taken away, the same probe says "not visible".
  await p.evaluate(`document.head.append(Object.assign(document.createElement('style'), { id: 'no-ring', textContent: '*:focus-visible { outline: none !important; box-shadow: none !important }' })), true`);
  const bare = JSON.parse(await p.evaluate(FOCUS));
  await p.evaluate(`document.getElementById('no-ring').remove(), true`);
  check('IT-L10N-010 control: with no focus ring the probe finds none', bare?.id === 'card:play' && !bare.ring, JSON.stringify(bare));
  check('IT-L10N-010 Space on pause reaches the fake sjuryggd', spaced && lines().length === before + 1 && /^(Pause|Resume)$/.test(lines().at(-1)), lines().slice(before).join(' '));
  p = await b.popup(tabId, `${browser}-keyboard-enter`);
  await openFold(p);
  const searched = await pressOn(p, 'search', 'Enter');
  await sleep(1500);
  const said = await p.evaluate(`document.getElementById('status').textContent`);
  check('IT-L10N-010 Enter on "Search again" searches', searched && said === en('searchDone'), said);
  p = await b.popup(tabId, `${browser}-keyboard-device`);
  await openFold(p);
  // The test videos loop every 4 s, and each loop redraws the video list and the device list. The focus must stay.
  const kept = [];
  for (const id of ['device:Test TV', 'search']) {
    const reached = await pressOn(p, id, null);
    await sleep(6000);
    kept.push(`${id}: ${reached ? JSON.parse(await p.evaluate(FOCUS))?.id : 'not reached'}`);
    p = await b.popup(tabId, `${browser}-keyboard-device`);
    await openFold(p);
  }
  check('IT-L10N-010 the focus stays on its control when the popup redraws', kept.every((k) => k.split(': ')[0] === k.split(': ')[1]), kept.join(', '));
  const sent = await pressOn(p, 'device:Test TV', 'Enter');
  await sleep(1500);
  const cast = await p.evaluate(`document.getElementById('status').textContent`);
  // The fake has "replace" stored for Test TV (busyCheck): no sheet.
  check('IT-L10N-010 Enter on a device row starts a cast', sent && cast === 'sjurygg casts to Test TV.', cast);
}

/** The fix panel (6B): Tab reaches Copy and "Try again", Enter on Copy copies the command. */
async function keyFixCheck(b, tabId) {
  let p = await b.popup(tabId, `${browser}-keyboard-6B`);
  const ids = (await walk(p, 'Tab')).map((f) => f.id);
  check('IT-L10N-010 Tab reaches Copy and "Try again" of the fix panel', ids.includes('copy') && ids.includes('try-again'), ids.join(', '));
  p = await b.popup(tabId, `${browser}-keyboard-6B-copy`);
  const ok = await pressOn(p, 'copy', 'Enter');
  await sleep(1000);
  const said = await p.evaluate(`document.querySelector('.fix [role=status]')?.textContent ?? ''`);
  check('IT-L10N-010 Enter on Copy copies the command', ok && said === en('copied'), said);
}

// ---- The sources and the start of a cast (IT-SRC-001, IT-CST-001, IT-CST-003, IT-SRC-010, IT-UI-003) ----

/** Opens a test page in a new front tab. Gives its tab ID. */
async function openTab(b, page) {
  const id = Number(await b.inExt(`chrome.tabs.create({ url: ${JSON.stringify(base + page)}, active: true }).then((t) => t.id)`));
  await sleep(5000);
  return id;
}
const front = (b, id) => b.inExt(`chrome.tabs.update(${id}, { active: true }).then(() => true)`);
/** Runs `fn` (source text) in the top frame of the tab. Gives its result. */
const inTab = async (b, id, fn) => JSON.parse(await b.inExt(`chrome.scripting.executeScript({ target: { tabId: ${id} }, func: ${fn} })
  .then((r) => JSON.stringify(r[0].result))`));
/** The sessions of the fake sjuryggd (GetManagedObjects on the private bus), as gdbus prints them. */
const fakeObjects = () => execFileSync('gdbus', ['call', '--session', '--dest', 'io.github.wireless_cable.Sjurygg', '--object-path', '/io/github/wireless_cable/Sjurygg',
  '--method', 'org.freedesktop.DBus.ObjectManager.GetManagedObjects'], { encoding: 'utf8', env: { ...env, DBUS_SESSION_BUS_ADDRESS: env.B2TV_BUS } });
const ROWS = `JSON.stringify(${POPUP_PROBE_SRC})`;
const MENU_ERROR = `(() => { const e = document.getElementById('menu-error'); return e.hidden ? '' : e.textContent; })()`;

// IT-S2T-003 (REQ-S2T-003): a YouTube cast and the errors of sjuryggd for it. A local test page cannot have a
// youtube.com URL, so the driver writes the URL of a YouTube video into the tab state of a local page. The video of
// the page is paused first: then the content script sends no new report that writes the local URL back.
async function youtubeCheck(b) {
  const ID = 'dQw4w9WgXcQ';
  const id = await openTab(b, 'start.html');
  await inTab(b, id, `() => { const v = document.querySelector('video'); v.pause(); return true; }`);
  await sleep(1000);
  await b.inExt(`chrome.storage.session.get('tab:${id}').then((s) => { const t = s['tab:${id}'];
    t.frames[0].url = 'https://www.youtube.com/watch?v=${ID}'; return chrome.storage.session.set({ 'tab:${id}': t }); }).then(() => true)`);
  const cast = async (device, shot) => {
    const p = await b.popup(id, `${browser}-${shot}`);
    const rows = JSON.parse(await p.evaluate(ROWS));
    await front(b, id);
    const n = ytCalls().length;
    await deviceClick(p, device);
    await until(() => ytCalls().length > n);
    const said = await until(() => p.evaluate(MENU_ERROR));
    await p.shot(`${browser}-${shot}`);
    return { rows, c: ytCalls()[n] ?? {}, said };
  };
  let r = await cast('Test FCast', 'youtube-fcast');
  check('IT-S2T-003 control: the popup row of the video says YouTube', r.rows.length === 1 && r.rows[0].startsWith(en('kindYoutube')), r.rows.join(' | '));
  check('IT-S2T-003 a YouTube video: CastYouTube with the video ID, the title, the start and the mode ask',
    r.c.video_id === ID && r.c.device === 'fake:tv2' && r.c.mode === 'ask' && r.c.options?.title === 'Long MP4' && typeof r.c.options?.start === 'number',
    JSON.stringify(r.c));
  check('IT-S2T-003 an FCast device: the popup says that the device cannot play YouTube videos', r.said === en('errNoYoutube'), r.said);
  writeFileSync(`${env.B2TV_CALLS}.ytfail`, '');
  try {
    r = await cast('Test TV', 'youtube-unavailable');
  } finally {
    rmSync(`${env.B2TV_CALLS}.ytfail`, { force: true });
  }
  check('IT-S2T-003 YouTubeUnavailable: the popup says that YouTube refused the cast', r.c.device === 'fake:tv1' && r.said === en('errYoutubeUnavailable'),
    `${r.c.device} "${r.said}"`);
  await b.inExt(`chrome.tabs.remove(${id}).then(() => true)`);
}

async function sourceCheck(b) {
  // IT-CST-001: a direct file plays on for some seconds after a seek, with no video event. The cast starts at the
  // position of now, not at the position of the last event.
  const id = await openTab(b, 'start.html');
  let p = await b.popup(id, `${browser}-start`);
  // The page tab in front: Vivaldi pauses a muted video in a tab in the background.
  await front(b, id);
  await inTab(b, id, `() => { const v = document.querySelector('video'); v.currentTime = 3; return v.play().then(() => true); }`);
  await sleep(6000);
  let n = castCalls().length;
  const t0 = await inTab(b, id, `() => document.querySelector('video').currentTime`);
  await deviceClick(p, 'Test FCast');
  await until(() => castCalls().length > n);
  let c = castCalls()[n] ?? {};
  check('IT-SRC-001 a direct MP4 file: CastUrl with its URL and the kind file', c.url?.endsWith('/media/long.mp4') && c.kind === 'file' && c.device === 'fake:tv2',
    JSON.stringify({ url: c.url, kind: c.kind, device: c.device }));
  // More than 2 s: a start of the last video event (the seek to 3 s) is then outside ± 2 s.
  check('IT-CST-001 control: the tab video played on for more than 2.5 s after its seek to 3 s', t0 > 5.5, String(t0));
  check('IT-CST-001 the cast starts at the position of the tab video (± 2 s)', Math.abs((c.options?.start ?? -99) - t0) <= 2, `start ${c.options?.start}, tab ${t0}`);
  // IT-UI-003: the card lists the 2 text tracks of the fake sjuryggd, and "Off" is selected.
  p = await b.popup(id, `${browser}-subtitles`);
  const TRACKS = `JSON.stringify([...document.querySelectorAll('.cast select option')].map((o) => o.textContent + '=' + o.value + (o.selected ? '*' : '')))`;
  const tracks = await until(() => p.evaluate(TRACKS).then((x) => x !== '[]' && x));
  check('IT-UI-003 the card lists the text tracks of the cast, and no track is on at the start',
    tracks === JSON.stringify([`${en('subOff')}=*`, 'English=1', 'Deutsch=2']), String(tracks));
  // IT-CST-003: the tab closes during the cast. The host sends no Stop, and the session stays.
  const onTv2 = () => (fakeObjects().match(/'Device': <'fake:tv2'>/g) ?? []).length;
  check('IT-CST-003 control: the fake sjuryggd has a session on Test FCast before the tab closes', onTv2() === 1, fakeObjects());
  const before = calls().length;
  await b.inExt(`chrome.tabs.remove(${id}).then(() => true)`);
  await sleep(2500);
  const later = calls().slice(before).trim();
  check('IT-CST-003 the tab closes during a cast: no Stop goes to sjuryggd, and the session goes on', later === '' && onTv2() === 1, `calls "${later}", sessions on Test FCast ${onTv2()}`);
  ENDED_CMD('ended stopped');
  signal('SIGWINCH');
  await sleep(1000);

  // IT-SRC-010: a live HLS stream (no end tag, duration Infinity) and a DASH stream.
  const live = await openTab(b, 'live.html');
  p = await b.popup(live, `${browser}-live`);
  const rows = JSON.parse(await p.evaluate(ROWS));
  check('IT-SRC-010 a live HLS stream: the popup row says live and HLS', rows.length === 1 && rows[0].startsWith(en('live')) && /HLS/.test(rows[0]), rows.join(' | '));
  await front(b, live);
  n = castCalls().length;
  await deviceClick(p, 'Test FCast');
  await until(() => castCalls().length > n);
  c = castCalls()[n] ?? {};
  check('IT-SRC-010 IT-CST-001 a live HLS stream: CastUrl with the playlist, the kind hls and no start (the live edge)',
    c.url?.endsWith('/media/live.m3u8') && c.kind === 'hls' && !!c.options && !('start' in c.options), JSON.stringify({ url: c.url, kind: c.kind, options: c.options }));
  // F4: the fake gives the duration -1, as a Google Cast receiver does for live. The card has the live badge, no seek
  // bar, no times and no negative time.
  const card = await until(() => p.evaluate(`(() => { const c = document.querySelector('.cast'); if (!c) return null;
    const shown = (s) => !!c.querySelector(s) && !c.querySelector(s).closest('[hidden]');
    return JSON.stringify({ live: shown('.live'), seek: shown('.seek'), times: shown('.times'), text: c.textContent }); })()`).then(JSON.parse));
  check('IT-SRC-010 REQ-UI-002 a live cast: the card shows live, no seek bar and no time',
    card?.live && !card.seek && !card.times && !/-\d/.test(card.text), JSON.stringify(card));
  ENDED_CMD('ended stopped');
  signal('SIGWINCH');
  await sleep(1000);
  await b.inExt(`chrome.tabs.remove(${live}).then(() => true)`);
  const dash = await openTab(b, 'dash.html');
  p = await b.popup(dash, `${browser}-dash`);
  const drows = JSON.parse(await p.evaluate(ROWS));
  check('IT-SRC-010 a DASH stream: the popup row says DASH', drows.length === 1 && drows[0].startsWith(en('kindDash')), drows.join(' | '));
  await front(b, dash);
  n = castCalls().length;
  await deviceClick(p, 'Test FCast');
  await until(() => castCalls().length > n);
  c = castCalls()[n] ?? {};
  const said = await until(() => p.evaluate(MENU_ERROR));
  await p.shot(`${browser}-dash-refused`);
  check('IT-SRC-010 a DASH stream: CastUrl with the kind dash, and the popup shows the refusal of sjuryggd in the red error line',
    c.url?.endsWith('/media/v.mpd') && c.kind === 'dash' && said === REFUSED, `${c.url} ${c.kind} "${said}"`);
  await b.inExt(`chrome.tabs.remove(${dash}).then(() => true)`);

  // IT-DET-003 F8: the master playlist in another folder of the same host, not the audio media playlist.
  // IT-DET-003 F2b: the next video in the same element, with its playlist more than AFTER_PLAY after the first play.
  for (const [page, want, control] of [
    ['vimeo.html', '/av/primary/prot/cHI9NTQw/playlist.m3u8?pr=540', `() => performance.getEntriesByType('resource').filter((e) => e.name.includes('/av/')).length`],
    ['next.html', '/media/v.m3u8?n=2', `() => Number(document.querySelector('video').dataset.loads)`],
  ]) {
    const tab = await openTab(b, page);
    const ctl = await until(() => inTab(b, tab, control).then((x) => (x >= 2 ? x : 0)), 10000);
    check(`IT-DET-003 control: ${page} loaded its playlists`, ctl >= 2, String(ctl));
    p = await b.popup(tab, `${browser}-${page}`);
    await front(b, tab);
    n = castCalls().length;
    await deviceClick(p, 'Test FCast');
    await until(() => castCalls().length > n);
    c = castCalls()[n] ?? {};
    const st = await tabState(b, tab);
    const seen = JSON.stringify({ videos: Object.values(st?.frames ?? {}).flatMap((f) => f.videos.map((v) => v.playingAt)), streams: (st?.streams ?? []).map((x) => [x.url.replace(base, '/'), x.time]) });
    check(`IT-DET-003 ${page}: CastUrl with the playlist of the video that plays`, c.url?.endsWith(want) && c.kind === 'hls', `${c.url} ${c.kind} ${seen}`);
    ENDED_CMD('ended stopped');
    signal('SIGWINCH');
    await sleep(1000);
    await b.inExt(`chrome.tabs.remove(${tab}).then(() => true)`);
  }
}

// IT-PRV-021: after the casts, storage.local (the disk) has no cookie. Firefox keeps it compressed in IndexedDB, so the
// grep of run.zsh cannot see it there. Control: the casts sent the cookie to the fake sjuryggd.
async function storedCheck(b) {
  const local = await b.inExt(`chrome.storage.local.get(null).then(JSON.stringify)`);
  check('IT-PRV-021 control: the casts of this run sent the cookie to the fake sjuryggd', calls().includes('testsession=c00kie'));
  check('IT-PRV-021 storage.local of the extension has no cookie value', typeof local === 'string' && !local.includes('c00kie'), local);
}

// ---- IT-UI-050: the popup and the pages follow the browser theme ----

async function themeCheck(b, tabId) {
  const BG = `JSON.stringify([matchMedia('(prefers-color-scheme: dark)').matches, getComputedStyle(document.body).backgroundColor])`;
  // The relative luminance of "rgb(r, g, b)": below 0.2 is a dark background.
  const lum = (rgb) => {
    const [r, g, bl] = (rgb.match(/\d+(\.\d+)?/g) ?? []).map(Number).map((x) => ((x /= 255) <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  for (const [name, show] of [['popup', () => b.popup(tabId, null)], ['first-run page', () => b.page('welcome.html')], ['settings page', () => b.page('options.html')]]) {
    const p = await show();
    for (const theme of b.themes) {
      await p.scheme(theme);
      const [dark, bg] = JSON.parse(await p.evaluate(BG));
      check(`IT-UI-050 ${name}, ${theme} theme: the background is ${theme}`, dark === (theme === 'dark') && (lum(bg) < 0.2) === (theme === 'dark'),
        `prefers dark ${dark}, background ${bg}, luminance ${lum(bg).toFixed(2)}`);
    }
    await p.scheme(null);
  }
}

// ---- IT-HST-004, IT-ARC-004: another extension ID, and the manifest warnings ----

const HOST_NAME = 'io.github.wireless_cable.sjurygg2go';
const HELLO = `chrome.runtime.sendNativeMessage(${JSON.stringify(HOST_NAME)}, { v: 1, id: 1, type: 'hello', browser: ${JSON.stringify(browser)}, extension_version: '0' })
  .then((r) => 'answer ' + JSON.stringify(r), (e) => 'error ' + (e?.message ?? String(e)))`;

/** `b.other(expr)` runs code in the test extension with another ID. `b.warnings(own)` gives the manifest warnings. */
async function otherCheck(b) {
  const own = await b.inExt(HELLO);
  check('IT-HST-004 control: the sjurygg2go extension gets an answer of the host', /^answer \{"v":1,.*"ok":true/.test(own), own);
  const other = await b.other(HELLO);
  check('IT-HST-004 an extension with another ID cannot connect to the host', /^error /.test(other), other);
}

/** IT-ARC-004. Vivaldi: in the private mode, after developer mode and a reload (the error console then collects). */
async function manifestCheck(b) {
  const [ownWarn, otherWarn] = [await b.warnings(true), await b.warnings(false)];
  check('IT-ARC-004 control: the probe finds the manifest warning of the test extension (an unknown key)', /b2tv_unknown_key/.test(JSON.stringify(otherWarn)), JSON.stringify(otherWarn));
  const mv = await b.inExt('chrome.runtime.getManifest().manifest_version');
  check('IT-ARC-004 the build loads as Manifest V3 with no manifest warning or error', mv === 3 && Array.isArray(ownWarn) && ownWarn.length === 0, `manifest_version ${mv}, warnings ${JSON.stringify(ownWarn)}`);
}

// ---- Allow a site, then remove it on the settings page (IT-PRV-003) ----

const tabState = async (b, id) => JSON.parse(await b.inExt(STATE_PROBE))[`tab:${id}`];
const hlsOf = (s) => s?.streams?.find((x) => x.url.endsWith('/media/v.m3u8'));
const videosOf = (s) => Object.values(s?.frames ?? {}).flatMap((f) => f.videos);

async function siteCheck(b) {
  // localhost is the same test server, but not in the host permission of the test build.
  const site = base.replace('127.0.0.1', 'localhost');
  const id = Number(await b.inExt(`chrome.tabs.create({ url: ${JSON.stringify(site + 'hls.html')}, active: false }).then((t) => t.id)`));
  const has = () => b.inExt(`chrome.permissions.contains({ origins: ['*://localhost/*'] })`);
  const scripts = () => b.inExt(`chrome.scripting.getRegisteredContentScripts().then((s) => s.flatMap((x) => x.matches).join(' '))`);
  await sleep(4000);
  let s = await tabState(b, id);
  check('IT-PRV-003 control: a site with no grant has no stream and no video', (await has()) === false && !hlsOf(s) && videosOf(s).length === 0, JSON.stringify(s));
  // The popup asks with chrome.permissions.request in its click handler (allowSite). It needs activeTab for the
  // tab, which only a click on the toolbar button gives. The settings page makes the same call here, in the handler
  // of a real click, and the browser asks the user.
  let o = await b.page('options.html');
  await o.evaluate(`(() => { const x = document.createElement('button'); x.id = 'grant'; x.textContent = 'grant'; x.style = 'position: fixed; left: 0; top: 0; width: 120px; height: 40px; z-index: 9';
    x.onclick = () => chrome.permissions.request({ origins: ['*://localhost/*'] }).then((r) => (x.dataset.r = String(r)), (e) => (x.dataset.r = String(e)));
    document.body.append(x); return true; })()`);
  await o.click('#grant');
  await sleep(1500);
  await b.allowPrompt();
  await sleep(1500);
  check('IT-PRV-003 control: the browser asked and the user allowed the site', (await has()) === true, await o.evaluate(`document.getElementById('grant').dataset.r ?? 'no answer'`));
  // Active: Vivaldi loads no media in a tab in the background.
  await b.inExt(`chrome.tabs.update(${id}, { active: true }).then(() => chrome.tabs.reload(${id})).then(() => true)`);
  await sleep(5000);
  s = await tabState(b, id);
  const script = await scripts();
  check('IT-PRV-003 an allowed site: the stream, the video and the content script', !!hlsOf(s) && videosOf(s).length === 1 && script.includes('*://localhost/*'),
    `${hlsOf(s)?.url} ${videosOf(s).length} video(s), scripts: ${script}`);
  // A page of the site that waits in the back/forward cache when the user removes the site.
  await b.navigate('hls.html', site + 'direct.html?back');
  await b.activate('hls.html');
  await sleep(4000);
  const back = Number(await b.inExt(`chrome.tabs.query({ url: '*://localhost/*' }).then((t) => t.find((x) => x.url.endsWith('?back')).id)`));
  s = await tabState(b, back);
  check('IT-PRV-003 control: the page for the back/forward cache reports its videos', videosOf(s).length > 0, JSON.stringify(s));
  await b.inPage('hls.html', `addEventListener('pageshow', (e) => { globalThis.b2tvBack = e.persisted; }), true`);
  await b.inPage('hls.html', `location.href = ${JSON.stringify(base + 'live.html?away')}, true`);
  await sleep(2000);
  o = await b.page('options.html');
  const rows = () => o.evaluate(`[...document.querySelectorAll('#sites [role=listitem]')].map((r) => r.firstChild.textContent).join(' ')`);
  check('IT-PRV-003 the settings page lists the allowed site', (await rows()).split(' ').includes('localhost'), await rows());
  await o.evaluate(`[...document.querySelectorAll('#sites [role=listitem]')].find((r) => r.firstChild.textContent === 'localhost').querySelector('button').id = 'rm', true`);
  await o.click('#rm');
  // A loop of the test video makes the content script report again (seeked). Wait for more than one loop (4 s).
  await sleep(6000);
  s = await tabState(b, id);
  check('IT-PRV-003 Remove: the browser took the grant back and the list has no such site', (await has()) === false && !(await rows()).split(' ').includes('localhost'), await rows());
  check('IT-PRV-003 Remove: the state of the tab of the site goes', s === undefined, JSON.stringify(s));
  check('IT-PRV-003 Remove: no content script is registered for the site', !(await scripts()).includes('localhost'), await scripts());
  await b.activate('hls.html');
  await b.inPage('hls.html', 'history.back(), true');
  // More than one loop of the video (4 s): each loop makes the content script report.
  await sleep(6000);
  const page = await b.inPage('hls.html', `JSON.stringify([location.hostname, globalThis.b2tvBack, document.querySelector('video').paused])`);
  // Vivaldi 8.3 loads the page again in this test: only Chrome and Firefox show the case.
  if (browser !== 'vivaldi') check('IT-PRV-003 Remove control: "Back" shows the page from the back/forward cache, and its video plays', page === '["localhost",true,false]', page);
  else console.log(`INFO ${browser} "Back" to the removed site: [host, from the back/forward cache, paused] ${page}`);
  s = await tabState(b, back);
  check('IT-PRV-003 Remove: a page from the back/forward cache cannot report its videos',
    videosOf(s).length === 0 && !hlsOf(s) && !JSON.stringify(s ?? {}).includes('localhost'), JSON.stringify(s));
  await b.navigate('hls.html', base + 'hls.html');
  await b.inExt(`chrome.tabs.reload(${id}).then(() => true)`);
  await sleep(5000);
  s = await tabState(b, id);
  check('IT-PRV-003 Remove: after a reload the site has no stream and no video', !hlsOf(s) && videosOf(s).length === 0, JSON.stringify(s));
}

// ---- A toolbar click on a site with no host permission (IT-PRV-002) ----

async function toolbarCheck(b) {
  // The site of siteCheck: its grant is gone.
  const url = base.replace('127.0.0.1', 'localhost') + 'direct.html?toolbar';
  const id = Number(await b.inExt(`chrome.tabs.create({ url: ${JSON.stringify(url)}, active: true }).then((t) => t.id)`));
  await sleep(3000);
  const seen = () => b.inExt(`chrome.tabs.get(${id}).then((t) => String(t.url))`);
  check('IT-PRV-002 control: with no click, the extension does not see the page', (await seen()) === 'undefined' && videosOf(await tabState(b, id)).length === 0, await seen());
  await b.toolbar();
  const s = await until(async () => ((x) => videosOf(x).length > 0 && x)(await tabState(b, id)));
  check('IT-PRV-002 a toolbar click on a site with no host permission: the videos of the page', videosOf(s).length > 0 && s.url === url && (await seen()) === url, JSON.stringify(s));
  await b.inExt(`chrome.tabs.remove(${id}).then(() => true)`);
}

// ---- A player frame of another site, with the stream from a third site (IT-DET-002 frames) ----

// The hosts of the requests that the extension sees, with the frame ID: the evidence in the log of the test.
const LOG_ON = `(globalThis.d1log = [], chrome.webRequest.onBeforeRequest.addListener((d) => d1log.push(d.type + ':' + new URL(d.url).hostname + ':' + d.frameId), { urls: ['<all_urls>'] }), true)`;
const LOG = `JSON.stringify([...new Set(globalThis.d1log ?? [])])`;

/**
 * frames.html on a.localhost has no video. Its frame from b.localhost plays HLS from c.localhost. A grant of
 * a.localhost alone gives no access to the other two sites: no video of the frame, no stream (the control). "All sites" gives the video of the frame and the HLS URL of the third site, linked to that frame.
 */
async function framesCheck(b) {
  const page = base.replace('127.0.0.1', 'a.localhost') + 'frames.html';
  const id = Number(await b.inExt(`chrome.tabs.create({ url: ${JSON.stringify(page)}, active: true }).then((t) => t.id)`));
  const seen = async (name) => {
    await b.inExt(LOG_ON);
    await b.inExt(`chrome.tabs.update(${id}, { active: true }).then(() => chrome.tabs.reload(${id})).then(() => true)`);
    await sleep(6000);
    const log = await b.inExt(LOG);
    console.log(`INFO ${browser} frames ${name}: requests seen ${log}`);
    const s = await tabState(b, id);
    const hls = s?.streams?.find((x) => x.url.endsWith('?t.m3u8&v.m3u8'));
    const frame = Object.entries(s?.frames ?? {}).find(([, f]) => f.videos.length > 0);
    return { s, hls, frame, log };
  };
  // IT-PRV-001: after the install, no host permission. The test build adds only the test server (run.zsh).
  const built = JSON.parse(readFileSync(new URL(`../../extension/dist/${browser === 'firefox' ? 'firefox' : 'chromium'}/manifest.json`, import.meta.url), 'utf8'));
  const origins = await b.inExt(`chrome.permissions.getAll().then((p) => JSON.stringify(p.origins))`);
  check('IT-PRV-001 after the install the build has no host permission, and the test build only the test server',
    built.host_permissions === undefined && origins === '["*://127.0.0.1/*"]', `build ${JSON.stringify(built.host_permissions)}, test build ${origins}`);
  // The site only, as "Allow this site" asks for it (REQ-PRV-003).
  let o = await b.page('options.html');
  await o.evaluate(`(() => { const x = document.createElement('button'); x.id = 'grant'; x.textContent = 'grant'; x.style = 'position: fixed; left: 0; top: 0; width: 120px; height: 40px; z-index: 9';
    x.onclick = () => chrome.permissions.request({ origins: ['*://a.localhost/*'] }).then((r) => (x.dataset.r = String(r)), (e) => (x.dataset.r = String(e)));
    document.body.append(x); return true; })()`);
  await o.click('#grant');
  await sleep(1500);
  await b.allowPrompt();
  await sleep(1500);
  let r = await seen('site');
  check('IT-DET-002 frames control: the page site is allowed, and it has no video and no stream of its own',
    r.log.includes('main_frame:a.localhost:0') && r.s?.frames?.[0]?.url?.endsWith('/frames.html') && (r.s?.frames?.[0]?.videos.length ?? 1) === 0, JSON.stringify(r.s));
  check('IT-DET-002 frames, only the page site allowed: no access to the frame site and the stream site',
    !/b\.localhost|c\.localhost/.test(r.log) && !r.frame && !r.hls, `${r.log} ${JSON.stringify(r.s)}`);
  // "Allow these sites too" (REQ-PRV-003). The popup lists the frame site, and one click asks the browser
  // for it. After a reload the frame reports its playlist from its resource list: the stream site needs no grant
  // and is not listed (REQ-DET-002).
  const listed = (p) => p.evaluate(`JSON.stringify([[...document.querySelectorAll('.more-hosts li')].map((e) => e.textContent).join(),
    document.getElementById('allow-more')?.disabled ?? null])`).then(JSON.parse);
  /** Waits up to 4 s for the popup list `want`. Gives [list, button disabled]. */
  const waitList = async (p, want, enabled) => {
    let v = await listed(p);
    for (let i = 0; i < 40 && (v[0] !== want || (enabled && v[1] !== false)); i++) v = await listed(p).catch(() => v), await sleep(100);
    return v;
  };
  // The whole X screen: the browser prompt is browser UI, outside the page.
  const screen = (name) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1280x800', '-i', process.env.DISPLAY,
    '-frames:v', '1', `${shots}/${name}.png`]);
  const inTab = async (fn) => JSON.parse(await b.inExt(`chrome.scripting.executeScript({ target: { tabId: ${id} }, func: ${fn} })
    .then((r) => JSON.stringify(r[0].result))`));
  const more = async (name) => {
    const p = await b.popup(id, `${browser}-allow-more-${name[0]}`);
    const [hosts] = await waitList(p, name, true);
    check(`IT-PRV-003 allow more: the popup lists only ${name}`, hosts === name, hosts || 'no list');
    if (hosts !== name) return false;
    await p.shot(`${browser}-allow-more-${name[0]}`);
    await p.click('#allow-more');
    await sleep(1500);
    screen(`${browser}-allow-more-${name[0]}-prompt`);
    await b.allowPrompt();
    await sleep(1500);
    const ok = await b.inExt(`chrome.permissions.contains({ origins: ['*://${name}/*'] })`);
    check(`IT-PRV-003 allow more: the browser asked for ${name} and the user allowed it`, ok === true,
      await p.evaluate(`document.querySelector('#main h2')?.textContent ?? document.getElementById('status').textContent`));
    return ok === true;
  };
  const frames = await inTab(`() => [...document.querySelectorAll('iframe')].map((f) => new URL(f.src).hostname + ' ' + f.width + 'x' + f.height).join()`);
  check('IT-PRV-003 allow more: an ad frame of 1 x 1 px from another site is not listed',
    /d\.localhost 1x1/.test(frames) && !(r.s?.frames?.[0]?.hosts ?? ['?']).includes('d.localhost'), `frames ${frames}, hosts ${r.s?.frames?.[0]?.hosts}`);
  if (await more('b.localhost')) {
    r = await seen('b');
    check('IT-DET-002 resource list control: c.localhost has no grant, and webRequest saw no request to it',
      (await b.inExt(`chrome.permissions.contains({ origins: ['*://c.localhost/*'] })`)) === false && !/c\.localhost/.test(r.log), r.log);
    check('IT-DET-002 resource list: after the grant of the frame site only, the HLS URL of the stream site, in that frame',
      r.frame?.[1].url.includes('//b.localhost:') && r.frame[1].videos.length === 1 && !!r.hls && r.hls.list === true
        && new URL(r.hls.url).hostname === 'c.localhost' && String(r.hls.frameId) === r.frame[0], `${r.log} ${JSON.stringify(r.s)}`);
    // The playlist URL ends in the query, and the frame also requests thumbnails from f.localhost.
    const seenHosts = await b.inExt(`chrome.scripting.executeScript({ target: { tabId: ${id}, allFrames: true }, func: () =>
      performance.getEntriesByType('resource').map((e) => new URL(e.name).hostname) }).then((r) => [...new Set(r.flatMap((x) => x.result ?? []))].join())`);
    check('IT-PRV-003 allow more, playlist in the query: the frame lists no host, not the site of its playlist and not the site of its thumbnails',
      /f\.localhost/.test(seenHosts) && /c\.localhost/.test(seenHosts) && r.frame?.[1].hosts.length === 0, `frame hosts ${r.frame?.[1].hosts}, requested ${seenHosts}`);
    let p = await b.popup(id, `${browser}-resource-list`);
    const [shown] = await waitList(p, '', false);
    const popupText = () => p.evaluate(`document.body.innerText`);
    const rowText = (await until(async () => ((t) => /HLS[^\n]*c\.localhost/.test(t) && t)(await popupText()))) || (await popupText());
    check('IT-DET-002 resource list: the popup lists the HLS stream of c.localhost, and "Allow these sites too" does not list c.localhost',
      /HLS[^\n]*c\.localhost/.test(rowText) && shown === '', `list "${shown}", popup: ${rowText.replace(/\s+/g, ' ').slice(0, 300)}`);
    check('IT-UI-001 frames, a player frame of another site: the row has the title of the frame, not of the tab',
      rowText.split('\n').some((x) => x.trim() === 'Player') && !rowText.includes('Player in a frame'), `popup: ${rowText.replace(/\s+/g, ' ').slice(0, 300)}`);
    await p.shot(`${browser}-resource-list`);
    // The page changes the list while the popup is open. A click at once does nothing; 1.5 s later it works.
    p = await b.popup(id, `${browser}-allow-more-swap`);
    const before = await listed(p);
    await inTab(`() => { const f = document.createElement('iframe'); f.width = 640; f.height = 360;
      f.src = location.href.replace('//a.', '//e.').replace('frames.html', 'ad.html'); document.body.append(f); return true; }`);
    const [now, off] = await waitList(p, 'e.localhost', false);
    await p.click('#allow-more');
    await sleep(1000);
    const asked = await p.evaluate(`document.getElementById('status').textContent + (document.querySelector('#main h2')?.textContent ?? '')`);
    check('IT-PRV-003 allow more: a list that the page changes turns the button off, and a click at once asks nothing',
      before[0] === '' && now === 'e.localhost' && off === true && asked === '' && (await b.inExt(`chrome.permissions.contains({ origins: ['*://e.localhost/*'] })`)) === false,
      `before "${before[0]}", now "${now}", disabled ${off}, popup said "${asked}"`);
    const [, later] = await waitList(p, 'e.localhost', true);
    check('IT-PRV-003 allow more control: 1.5 s after the change the button is on again', later === false, `disabled ${later}`);
    // The cast comes after this check: the card of a cast folds the lists of the popup.
    const n = castCalls().length;
    await b.inExt(`chrome.tabs.update(${id}, { active: true }).then(() => true)`);
    p = await b.popup(id, `${browser}-resource-list-cast`);
    await deviceClick(p, 'Test FCast');
    await until(() => castCalls().length > n);
    const c = castCalls()[n] ?? {};
    const frameUrl = r.frame?.[1].url ?? '?';
    check('IT-DET-002 resource list: the cast of the HLS URL has the Referer and Origin of the frame, and no Cookie and no other header',
      c.url === r.hls?.url && c.kind === 'hls' && JSON.stringify(Object.keys(c.headers ?? {}).sort()) === '["origin","referer"]'
        && c.headers.referer === new URL(frameUrl).origin + '/' && c.headers.origin === new URL(frameUrl).origin,
      JSON.stringify({ url: c.url, kind: c.kind, headers: c.headers, frame: frameUrl }));
    check('IT-DET-002 resource list: page_url of the cast is the URL of the frame, not of the top frame (L2)',
      c.options?.page_url === frameUrl && frameUrl.includes('//b.localhost:'), JSON.stringify({ page_url: c.options?.page_url, frame: frameUrl }));
    check('IT-UI-002 frames, a player frame of another site: the cast has the title of the frame', c.options?.title === 'Player', JSON.stringify(c.options));
    // IT-CST-020 frames (the real aniwaves cast): Stop in the popup, and the video of the frame has sound and the
    // frame has no user activation. The browser refuses play() with NotAllowedError (default autoplay policy).
    // The test copy of play() in the world of the content script logs each result.
    const inFrame = (fn) => b.inExt(`chrome.scripting.executeScript({ target: { tabId: ${id}, frameIds: [${Number(r.frame?.[0])}] }, func: ${fn} })
      .then((r) => JSON.stringify(r[0].result))`).then(JSON.parse);
    const setup = await inFrame(`() => { const v = document.querySelector('video'); globalThis.b2tvPlays = []; globalThis.b2tvSeeks = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { const x = play.call(this); x.then(() => b2tvPlays.push('ok'), (e) => b2tvPlays.push(e.name)); return x; };
      v.addEventListener('seeked', () => b2tvSeeks.push(v.currentTime));
      v.muted = false; return [v.muted, navigator.userActivation?.hasBeenActive ?? false]; }`);
    check('IT-CST-020 frames control: the video of the frame has sound, and the frame has no user activation', setup[0] === false && setup[1] === false, JSON.stringify(setup));
    p = await b.popup(id, null);
    await until(() => p.evaluate(`!!document.querySelector('.cast .seek')`));
    await p.evaluate(`(() => { const s = document.querySelector('.cast .seek'); s.value = '1'; s.dispatchEvent(new Event('change')); return true; })()`);
    await until(() => /^Seek 1(\.0)?$/m.test(calls()));
    // The page tab in front, as under a real popup.
    await b.inExt(`chrome.tabs.update(${id}, { active: true }).then(() => true)`);
    await sleep(1000);
    await p.evaluate(`document.querySelector('.cast .stop').click(), true`);
    const FRAME = `() => { const v = document.querySelector('video'); return { paused: v.paused, muted: v.muted, plays: b2tvPlays, seeks: b2tvSeeks }; }`;
    const after = await until(async () => ((x) => !x.paused && x)(await inFrame(FRAME)));
    const got = after || (await inFrame(FRAME));
    // Vivaldi refuses play() with sound. Firefox lets the content script play with sound.
    check('IT-CST-020 frames: Stop in the popup, the video of the frame goes to the TV position (1 s) and plays, muted only when the browser refused play() with sound',
      !!after && near(got.seeks, 1) && (got.plays[0] === 'ok' ? !got.muted : got.plays[0] === 'NotAllowedError' && got.muted), JSON.stringify(got));
    // The muted play shows a note in the popup (REQ-CST-020). The next cast of the tab removes it.
    const MUTED = `document.querySelector('.muted-note')?.textContent ?? ''`;
    p = await b.popup(id, null);
    const mutedNote = await until(() => p.evaluate(MUTED), got.muted ? 5000 : 1500);
    await p.shot(`${browser}-muted-note`);
    check('IT-CST-020 frames: the popup says "unmute it in the player" only when the tab video plays muted',
      got.muted ? mutedNote === en('mutedNote') : !mutedNote, `muted ${got.muted}, note "${mutedNote}"`);
    if (got.muted) {
      const m = castCalls().length;
      await deviceClick(p, 'Test FCast');
      await until(() => castCalls().length > m);
      const gone = await until(() => p.evaluate(`${MUTED} === ''`));
      check('IT-CST-020 frames: the next cast of the tab removes the muted note', gone === true, await p.evaluate(MUTED));
      ENDED_CMD('ended stopped');
      signal('SIGWINCH');
      await until(() => p.evaluate(`!document.querySelector('.cast')`));
    }
    // The page site has no grant, only the frame site (the real case: play.vhscdn.to allowed, aniwaves.tv not). The
    // reset of a new page then comes from tabs.onUpdated, and the frame loads its playlist at once. The HLS URL of
    // the frame must be in the tab state after the load and after a reload.
    const other = page.replace('//a.', '//g.');
    const g = Number(await b.inExt(`chrome.tabs.create({ url: ${JSON.stringify(other)}, active: true }).then((t) => t.id)`));
    // "subframe": the player frame adds a frame later (an ad), and the tab loads again without a new page.
    for (const step of ['load', 'reload', 'subframe']) {
      // A busy extension (500 ms): the background gets the events of the reload late, as on a slow computer.
      if (step === 'reload') await b.inExt(`(() => { chrome.tabs.reload(${g}); const t = Date.now(); while (Date.now() - t < 500); return true; })()`);
      if (step === 'subframe') {
        const fid = Object.entries((await tabState(b, g))?.frames ?? {}).find(([, f]) => f.url.includes('//b.localhost:'))?.[0];
        console.log('INFO subframe added', await b.inExt(`chrome.scripting.executeScript({ target: { tabId: ${g}, frameIds: [${Number(fid)}] }, func: () => {
          const f = document.createElement('iframe'); f.src = location.origin.replace('//b.', '//d.') + '/ad.html?late'; document.body.append(f); return true; } })
          .then((r) => String(r[0].result), (e) => String(e))`));
      }
      await sleep(6000);
      const s = await tabState(b, g);
      const hls = s?.streams?.find((x) => x.url.endsWith('?t.m3u8&v.m3u8'));
      const frame = Object.values(s?.frames ?? {}).find((f) => f.videos.length > 0);
      check(`IT-DET-002 resource list, the page site has no grant (${step}): the frame of the frame site and its HLS URL of the stream site`,
        (await b.inExt(`chrome.permissions.contains({ origins: ['*://g.localhost/*'] })`)) === false && frame?.url.includes('//b.localhost:')
          && !!hls && new URL(hls.url).hostname === 'c.localhost' && hls.list === true, JSON.stringify(s));
    }
    await b.inExt(`chrome.tabs.remove(${g}).then(() => true)`);
  }
  // A frame with a URL over the limit of the tab state (4096 characters): the state holds no URL, and its host must
  // go like each other host. In the front tab, so that the video plays and the content script reports.
  await b.inExt(`chrome.tabs.update(${id}, { active: true }).then(() => true)`);
  const long = await b.inExt(`chrome.scripting.executeScript({ target: { tabId: ${id}, allFrames: true }, func: () =>
    location.hostname === 'b.localhost' && (history.replaceState(null, '', '?' + 'x'.repeat(5000)), document.querySelector('video').play(), true) }).then((r) => r.some((x) => x.result === true))`);
  await sleep(6000);
  const longState = Object.values((await tabState(b, id))?.frames ?? {});
  check('IT-PRV-003 allow more control: the frame with the long URL reports its video', long === true && longState.some((f) => f.url === '' && f.videos.length === 1), JSON.stringify(longState));
  // The grant of the frame site goes, so the check below shows what "All sites" gives.
  await b.inExt(`chrome.permissions.remove({ origins: ['*://b.localhost/*'] })`);
  // The video of the frame loops every 4 s and reports again: wait for more than one loop.
  await sleep(6000);
  const rest = await tabState(b, id);
  const left = Object.values(rest?.frames ?? {}).map((f) => f.url);
  check('IT-PRV-003 allow more: a removed host loses its frames in the tab state, and its content script stops (L5)',
    left.length > 0 && !left.some((u) => u === '' || u.includes('//b.localhost:')) && !videosOf(rest).length && !rest.streams.length, JSON.stringify(rest));
  // "All sites" on the settings page (REQ-PRV-001): the real switch, and the browser asks.
  o = await b.page('options.html');
  await o.click('[data-setting="siteAccess"][value="allSites"]');
  await sleep(1500);
  await b.allowPrompt();
  await sleep(1500);
  const all = await b.inExt(`Promise.all([chrome.permissions.contains({ origins: ['*://*/*'] }), chrome.storage.local.get('siteAccess')]).then(([x, s]) => JSON.stringify([x, s.siteAccess]))`);
  check('IT-PRV-001 "All sites" on the settings page: the browser gives the permission for all sites, and the setting is stored', all === '[true,"allSites"]', all);
  r = await seen('allSites');
  check('IT-DET-002 frames, All sites: the video of the frame site and the HLS URL of the stream site, in that frame',
    !!r.hls && new URL(r.hls.url).hostname === 'c.localhost' && r.frame?.[1].url.includes('//b.localhost:') && r.frame[1].videos.length === 1
      && String(r.hls.frameId) === r.frame[0], `${r.hls?.url} frame ${r.frame?.[0]}=${r.frame?.[1].url} stream frame ${r.hls?.frameId}`);
  check('IT-DET-002 resource list, All sites: webRequest also saw the playlist, and its entry stays (it has the request headers)',
    !!r.hls && r.hls.list !== true, JSON.stringify(r.hls ?? null));
  // A player frame of the same site: b.a.localhost in a.localhost. The video has no title of its own.
  const same = Number(await b.inExt(`chrome.tabs.create({ url: ${JSON.stringify(page + '?same')}, active: true }).then((t) => t.id)`));
  const sameVideo = async () => Object.values((await tabState(b, same))?.frames ?? {}).find((f) => f.url.includes('//b.a.localhost:'))?.videos[0];
  const reported = await until(async () => ((v) => v?.playingAt && v)(await sameVideo()), 10_000);
  const hasRow = (p, title) => until(() => p.evaluate(`document.body.innerText.split('\\n').some((x) => x.trim() === ${JSON.stringify(title)})`));
  let p = await b.popup(same, `${browser}-same-site`);
  check('IT-UI-001 frames, a player frame of the same site: the row has the title of the tab, not of the frame',
    reported?.title === 'Player' && (await hasRow(p, 'Player in a frame')) === true, `frame title "${reported?.title}", popup: ${await p.evaluate('document.body.innerText')}`);
  // The title of the tab changes after the frame report, as for the next video of the same page.
  await b.inExt(`chrome.scripting.executeScript({ target: { tabId: ${same} }, func: () => { document.title = 'Next in the same page'; } }).then(() => true)`);
  await until(() => b.inExt(`chrome.tabs.get(${same}).then((t) => t.title === 'Next in the same page')`));
  p = await b.popup(same, `${browser}-same-site-cast`);
  await hasRow(p, 'Next in the same page');
  const n = castCalls().length;
  await deviceClick(p, 'Test FCast');
  await until(() => castCalls().length > n);
  check('IT-UI-002 frames, a player frame of the same site: the cast has the title that the tab has now',
    castCalls()[n]?.options?.title === 'Next in the same page', JSON.stringify(castCalls()[n] ?? null));
  ENDED_CMD('ended stopped');
  signal('SIGWINCH');
  await until(() => p.evaluate(`!document.querySelector('.cast')`));
  // A page with no title: the title of the tab is its URL, and the URL can hold a token.
  const bare = page.replace('frames.html', 'notitle.html?token=SECRET&x=a%20b%E9%9B%BB');
  const noTitle = Number(await b.inExt(`chrome.tabs.create({ url: ${JSON.stringify(bare)}, active: true }).then((t) => t.id)`));
  await until(async () => Object.values((await tabState(b, noTitle))?.frames ?? {}).some((f) => f.url.includes('//b.a.localhost:') && f.videos[0]?.playingAt), 10_000);
  const tabTitle = await b.inExt(`chrome.tabs.get(${noTitle}).then((t) => t.title)`);
  console.log(`INFO ${browser} the tab title of a page with no title: ${JSON.stringify(tabTitle)}`);
  check('IT-UI-001 frames control: the title of a tab with no title element is the URL with the token', /SECRET/.test(tabTitle), tabTitle);
  p = await b.popup(noTitle, `${browser}-no-title`);
  await until(() => p.evaluate(`!!document.querySelector('.device') && /Player|SECRET/.test(document.body.innerText)`));
  const bareText = await p.evaluate('document.body.innerText');
  check('IT-UI-001 frames, a page with no title: the row has the title of the frame, and the popup never shows the token',
    !bareText.includes('SECRET') && bareText.split('\n').some((x) => x.trim() === 'Player'), bareText.replace(/\s+/g, ' '));
  const k = castCalls().length;
  await deviceClick(p, 'Test FCast');
  await until(() => castCalls().length > k);
  check('IT-UI-002 frames, a page with no title: the cast has the title of the frame, and no token',
    castCalls()[k]?.options?.title === 'Player' && !JSON.stringify(castCalls()[k]).includes('SECRET'), JSON.stringify(castCalls()[k] ?? null));
}

// ---- Private windows (IT-PRV-010) ----

async function privateCheck(b) {
  check('IT-PRV-010 control: the browser lets the extension run in private windows',
    (await b.inExt(`chrome.extension.isAllowedIncognitoAccess()`)) === true);
  // Active: Vivaldi loads no media in a tab in the background.
  const normal = Number(await b.inExt(`chrome.tabs.create({ url: ${JSON.stringify(base + 'hls.html')}, active: true }).then((t) => t.id)`));
  await sleep(3000);
  const [win, priv] = JSON.parse(await b.inExt(`chrome.windows.create({ incognito: true, url: ${JSON.stringify(base + 'hls.html?private')} })
    .then((w) => JSON.stringify([w.id, w.tabs[0].id]))`));
  await sleep(6000);
  const incognito = await b.inExt(`chrome.tabs.get(${priv}).then((t) => t.incognito)`);
  const first = await tabState(b, normal);
  check('IT-PRV-010 control: the normal window has the HLS stream and its cookie, the other window is private',
    hlsOf(first)?.headers?.Cookie === 'testsession=c00kie' && incognito === true, `incognito ${incognito}, normal tab ${normal}: ${JSON.stringify(first?.streams)}`);
  let s = await b.inExt(STATE_PROBE);
  check('IT-PRV-010 setting off: no state and no header of the private tab', !(`tab:${priv}` in JSON.parse(s)), s.slice(0, 300));
  const p = await b.popup(priv, `${browser}-5E-private`);
  const panel = await p.evaluate(`document.querySelector('.panel h2')?.textContent ?? ''`);
  check('IT-PRV-010 setting off: the popup shows 5E for the private tab', panel === en('privateTitle'), panel);
  const o = await b.page('options.html');
  await o.click('[data-setting="privateWindows"]');
  await sleep(500);
  check('IT-PRV-010 control: the settings switch turns the setting on', (await b.inExt(`chrome.storage.local.get('privateWindows').then((x) => x.privateWindows)`)) === true);
  await b.inExt(`chrome.tabs.reload(${priv}).then(() => true)`);
  await sleep(6000);
  const on = await tabState(b, priv);
  check('IT-PRV-010 setting on: the private tab has the HLS stream and its cookie', hlsOf(on)?.headers?.Cookie === 'testsession=c00kie', hlsOf(on)?.url);
  // The setting goes off again: the state and the cast links of the private tab go, the link of the normal tab stays.
  const link = (tabId) => ({ tabId, frameId: 0, videoId: 1, url: base + 'hls.html', live: false, follow: true, paused: false });
  await b.inExt(`chrome.storage.session.get('casts').then((x) => chrome.storage.session.set({ casts: { ...x.casts,
    'test-priv': ${JSON.stringify(link(priv))}, 'test-normal': ${JSON.stringify(link(normal))} } })).then(() => true)`);
  await o.click('[data-setting="privateWindows"]');
  await sleep(1000);
  const links = JSON.parse(await b.inExt(`chrome.storage.session.get('casts').then((x) => JSON.stringify(Object.keys(x.casts ?? {})))`));
  s = await b.inExt(STATE_PROBE);
  check('IT-PRV-010 setting off again: no state and no cast link of the private tab; the link of the normal tab stays',
    !links.includes('test-priv') && links.includes('test-normal') && !(`tab:${priv}` in JSON.parse(s)), `links ${links}, keys ${Object.keys(JSON.parse(s)).join(' ')}`);
  await b.inExt(`chrome.storage.session.get('casts').then((x) => { delete x.casts['test-normal']; return chrome.storage.session.set({ casts: x.casts }); }).then(() => true)`);
  await b.inExt(`chrome.windows.remove(${win}).then(() => true)`);
  await sleep(1500);
  s = await b.inExt(STATE_PROBE);
  const left = Object.entries(JSON.parse(s)).filter(([k]) => k !== `tab:${normal}`);
  check('IT-PRV-010 the private window closed: no state and no header of its tab',
    !(`tab:${priv}` in JSON.parse(s)) && !JSON.stringify(left).includes('c00kie'),
    `private tab ${priv}: ${JSON.stringify(JSON.parse(s)[`tab:${priv}`])}, keys: ${Object.keys(JSON.parse(s)).join(' ')}, cookie: ${JSON.stringify(left).includes('c00kie')}`);
}

// ---- Languages (IT-L10N-001) ----

/** The text of the page: text nodes, aria-label, title, placeholder, and the document title. */
const TEXTS = `JSON.stringify((() => {
  const out = [document.title];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) if (!n.parentElement.closest('script, style') && n.textContent.trim()) out.push(n.textContent.trim());
  for (const el of document.querySelectorAll('[aria-label], [title], [placeholder]'))
    for (const a of ['aria-label', 'title', 'placeholder']) if (el.getAttribute(a)) out.push(el.getAttribute(a).trim());
  return out;
})())`;
// The page wider than the window, or the popup content wider than the popup (360 px, ui.css).
const OVERFLOW = `Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth,
  document.body.classList.contains('popup') ? document.body.scrollWidth - 360 : 0)`;

async function l10nCheck(b) {
  const lang = process.env.B2TV_LANG;
  const LOC = messages(lang.replace('-', '_'));
  // The English messages that the language changes, and the message names (t() gives the name of a missing message).
  const english = Object.keys(EN).filter((k) => LOC[k]?.message !== EN[k].message && /[A-Za-z]{2}/.test(EN[k].message.replace(/\$[A-Za-z0-9_]+\$/g, '')));
  const own = Object.keys(LOC).map((k) => pattern(LOC[k].message));
  const english_in = (texts) => texts.filter((x) => english.some((k) => pattern(EN[k].message).test(x)) || Object.hasOwn(EN, x));
  const id = Number(await b.inExt(`chrome.tabs.create({ url: ${JSON.stringify(base + 'direct.html')}, active: true }).then((t) => t.id)`));
  await sleep(5000);
  // A message of this language with its one placeholder filled.
  const loc = (k, arg = '') => LOC[k].message.replace(/\$[A-Za-z0-9_]+\$/, arg);
  const ERROR = `(() => { const e = document.getElementById('menu-error'); return e.hidden ? '' : e.textContent; })()`;
  // A cast of this tab, so the popup shows its card and the folded lists.
  const first = await b.popup(id, `${browser}-${lang}-cast`);
  // The long red errors first, while Test FCast is free: KeyChanged, then an old sjuryggd.
  for (const [file, key, arg] of [['keychanged', 'errKeyChanged', "sjurygg remove-device 'fake:tv2'"], ['old', 'errOldDaemon']]) {
    writeFileSync(`${env.B2TV_CALLS}.${file}`, '');
    await deviceClick(first, 'Test FCast');
    const said = await until(() => first.evaluate(ERROR));
    await first.shot(`${browser}-${lang}-${file}`);
    rmSync(`${env.B2TV_CALLS}.${file}`);
    check(`IT-L10N-001 ${lang} the red error ${key}`, said === loc(key, arg), said);
    await sleep(1500);
  }
  await deviceClick(first, 'Test FCast');
  await sleep(2000);
  // The busy-TV sheet (mockup 4A): session 1 of the fake plays on Test TV.
  await deviceClick(first, 'Test TV');
  const asked = await until(() => first.evaluate(`!!document.querySelector('.sheet')`));
  await first.shot(`${browser}-${lang}-busy-tv`);
  const sheetEnglish = english_in(JSON.parse(await first.evaluate(TEXTS)));
  check(`IT-L10N-001 ${lang} busy-TV sheet: no English text`, asked === true && sheetEnglish.length === 0, `${asked} ${sheetEnglish.join(' | ')}`);
  // "Add to the queue" (no "Remember"): the card of the tab shows the Test TV session with "Up next".
  await first.evaluate(`(() => { const x = document.querySelector('.sheet input[type=checkbox]'); if (x.checked) x.click();
    document.querySelector('.sheet input[value=append]').click(); [...document.querySelectorAll('.sheet .buttons button')].at(-1).click(); return true; })()`);
  const queued = await until(() => first.evaluate(`document.getElementById('status').textContent`).then((x) => x === loc('castQueued', 'Test TV') && x));
  const head = await until(() => first.evaluate(`document.querySelector('.up-next-head span')?.textContent ?? ''`));
  await first.shot(`${browser}-${lang}-queued`);
  await first.evaluate(`document.getElementById('status').scrollIntoView(), true`);
  await first.shot(`${browser}-${lang}-queued-status`);
  const gap = await first.evaluate(`document.querySelector('.more[open] .hint:not(:empty)').getBoundingClientRect().top - document.getElementById('devices-head').getBoundingClientRect().bottom`);
  check(`IT-UI-050 ${lang} the hint of the folded lists is below its heading`, gap >= 0, `${gap} px`);
  check(`IT-L10N-001 ${lang} the status castQueued and the card head upNext`, queued && head === loc('upNext'), `${queued} | ${head}`);
  check(`IT-L10N-001 control: the browser language is ${lang}`, (await b.inExt(`chrome.i18n.getUILanguage()`)) === lang, await b.inExt(`chrome.i18n.getUILanguage()`));
  const pages = [['popup', () => b.popup(id, `${browser}-${lang}-popup`)], ['first-run page', () => b.page('welcome.html', `${browser}-${lang}-welcome`)],
    ['settings page', () => b.page('options.html', `${browser}-${lang}-options`)]];
  for (const [name, show] of pages) {
    const p = await show();
    await sleep(500);
    const texts = JSON.parse(await p.evaluate(TEXTS));
    const hits = english_in(texts);
    const mine = texts.filter((x) => own.some((r) => r.test(x)));
    check(`IT-L10N-001 ${lang} ${name}: no English text`, hits.length === 0 && mine.length > 5, `${hits.join(' | ')} (${mine.length} texts of ${lang})`);
    if (name === 'popup') {
      check(`IT-L10N-001 ${lang} control: the popup has devices and a session`, texts.includes('Test TV') && texts.includes('Test FCast') && !!(await p.evaluate(`document.querySelector('.cast') !== null`)));
      // Control: an English text in the page is found.
      await p.evaluate(`document.body.append(Object.assign(document.createElement('p'), { id: 'en-probe', textContent: ${JSON.stringify(en('searchDevices'))} })), true`);
      const found = english_in(JSON.parse(await p.evaluate(TEXTS)));
      await p.evaluate(`document.getElementById('en-probe').remove(), true`);
      check(`IT-L10N-001 ${lang} control: the probe finds an English text`, found.join() === en('searchDevices'), found.join(' | '));
    }
    const over = await p.evaluate(OVERFLOW);
    // Vivaldi: 360 px. Firefox: its narrowest window, 500 px.
    const width = await p.evaluate('innerWidth');
    check(`IT-L10N-001 IT-UI-050 ${lang} ${name}: no horizontal scroll in the narrowest window`, over === 0 && width <= (browser === 'firefox' ? 500 : 360),
      `overflow ${over} px, window ${width} px`);
  }
}

/** Real key presses: Tab, shift+Tab, Enter, Space. */
const KEYS = { Tab: ['Tab', 'Tab', 9, ''], Enter: ['Enter', 'Enter', 13, '\r'], Space: [' ', 'Space', 32, ' '] };
/** XTEST key presses on the Xvfb of run.zsh, for a native browser dialog that no protocol reaches. */
const xkey = (...keys) => execFileSync('python3', ['-I', new URL('xkey.py', import.meta.url).pathname, ...keys]);
/** A grab of the whole Xvfb screen: the toolbar with the extension button. */
const screen = (name) =>
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1280x800', '-i', env.DISPLAY, '-frames:v', '1', `${shots}/${name}.png`]);

async function vivaldi() {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  // IT-PRV-030: each request of the service worker and the extension pages (CDP Network on their sessions).
  const netlog = [];
  const cdp = await connect(version.webSocketDebuggerUrl, (m) => m.method === 'Network.requestWillBeSent' && netlog.push(m.params.request.url));
  const evaluate = async (sessionId, expression) =>
    (await cdp.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
  const findSw = async () => {
    let targetInfos = [];
    for (let i = 0; i < 20 && !targetInfos.some(isSw); i++) {
      await sleep(500);
      ({ targetInfos } = await cdp.call('Target.getTargets'));
    }
    return { sw: targetInfos.find(isSw), targetInfos };
  };
  // Chrome loads an unpacked extension only through CDP (run.zsh).
  for (const path of env.B2TV_LOAD_EXT?.split(',') ?? []) await cdp.call('Extensions.loadUnpacked', { path });
  let { sw, targetInfos } = await findSw();
  check('extension service worker runs', !!sw, sw?.url);
  if (!sw) return;
  const welcome = targetInfos.some((t) => t.type === 'page' && t.url === `chrome-extension://${CHROMIUM_ID}/welcome.html`);
  check('IT-UI-030 the first-run page opens after the install', welcome);
  let { sessionId: swSession } = await cdp.call('Target.attachToTarget', { targetId: sw.targetId, flatten: true });
  await cdp.call('Network.enable', {}, swSession);
  // Vivaldi never loads a tab that Target.createTarget makes (its UI does not adopt it). chrome.tabs.create works.
  // Vivaldi 8.2 crashes (SIGSEGV in the UI thread, from an X11 event) when the driver attaches to a new tab and
  // changes it before the tab has loaded. So the driver attaches only after tabs.get gives "complete".
  const open = async (url) => {
    const tab = Number(await evaluate(swSession, `chrome.tabs.create({ url: ${JSON.stringify(url)} }).then((t) => t.id)`));
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      if ((await evaluate(swSession, `chrome.tabs.get(${tab}).then((t) => t.status)`)) !== 'complete') continue;
      const t = (await cdp.call('Target.getTargets')).targetInfos.find((x) => x.type === 'page' && x.url === url);
      if (!t) continue;
      const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      if (url.startsWith('chrome-extension://')) await cdp.call('Network.enable', {}, sessionId);
      return { targetId: t.targetId, sessionId };
    }
    throw new Error(`tab did not open: ${url}`);
  };
  /** A page of the extension: evaluate, real key presses and clicks (CDP Input), screenshots. */
  const pageOf = (t) => ({
    evaluate: (expr) => evaluate(t.sessionId, expr),
    scheme: (theme) => cdp.call('Emulation.setEmulatedMedia', { features: theme ? [{ name: 'prefers-color-scheme', value: theme }] : [] }, t.sessionId),
    shot: async (name) => {
      // Chrome draws no hidden tab: a screenshot of it gets no answer.
      if (browser === 'chrome') await cdp.call('Page.bringToFront', {}, t.sessionId);
      for (const theme of ['light', 'dark']) {
        await cdp.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, t.sessionId);
        await sleep(200);
        await writeShot(`${name}-${theme}.png`, (await cdp.call('Page.captureScreenshot', { format: 'png' }, t.sessionId)).data);
      }
      await cdp.call('Emulation.setEmulatedMedia', { features: [] }, t.sessionId);
    },
    key: async (combo) => {
      const shift = combo.startsWith('shift+');
      const [key, code, vk, text] = KEYS[combo.replace('shift+', '')];
      const ev = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: shift ? 8 : 0 };
      await cdp.call('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text: text || undefined, ...ev }, t.sessionId);
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', ...ev }, t.sessionId);
    },
    click: async (sel) => {
      const [x, y] = JSON.parse(await evaluate(t.sessionId, `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
        return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]); })()`));
      for (const type of ['mousePressed', 'mouseReleased']) await cdp.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, t.sessionId);
    },
  });
  const pages = {};
  const api = {
    inExt: (expr) => evaluate(swSession, expr),
    allowPrompt: () => xkey('Tab', 'Return'), // The native dialog has the focus on Deny. Tab goes to Allow.
    themes: ['light', 'dark'],
    // The service worker of the test extension with another ID (IT-HST-004).
    other: async (expr) => {
      const { targetInfos: all } = await cdp.call('Target.getTargets');
      const o = all.find((t) => t.type === 'service_worker' && /^chrome-extension:\/\/[a-p]{32}\/bg\.js$/.test(t.url));
      if (!o) return 'no service worker of the test extension';
      const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: o.targetId, flatten: true });
      const r = await cdp.call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
      return r.exceptionDetails ? `exception ${r.exceptionDetails.exception?.description}` : r.result.value;
    },
    // The install warnings and manifest errors of vivaldi://extensions (developerPrivate).
    warnings: async (own) => {
      const ext = await open('chrome://extensions/');
      const r = await evaluate(ext.sessionId, `chrome.developerPrivate.getExtensionsInfo().then((all) => JSON.stringify(all.filter((e) => ${own} ? e.id === '${CHROMIUM_ID}' : e.name.startsWith('sjurygg2go test:'))
        .flatMap((e) => [...e.installWarnings, ...e.manifestErrors.map((x) => x.message)])))`);
      await cdp.call('Target.closeTarget', { targetId: ext.targetId });
      return JSON.parse(r);
    },
  };
  let n = 0;
  let last = null;
  const show = async (path) => {
    if (last) await cdp.call('Target.closeTarget', { targetId: last.targetId });
    last = await open(`chrome-extension://${CHROMIUM_ID}/${path}${path.includes('?') ? '&' : '?'}n=${++n}`);
    await cdp.call('Target.activateTarget', { targetId: last.targetId });
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 1, mobile: false }, last.sessionId);
    await sleep(2000);
    return last;
  };
  api.popup = async (tabId, shot) => {
    const t = await show(`popup.html?tab=${tabId}`);
    if (shot) await writeShot(`${shot}.png`, (await cdp.call('Page.captureScreenshot', { format: 'png' }, t.sessionId)).data);
    return pageOf(t);
  };
  /** A page at 360 px. The screenshot (when `shot` names one) has the full height of the page. */
  api.page = async (path, shot) => {
    const t = await show(path);
    if (shot) {
      const h = Math.ceil(await evaluate(t.sessionId, 'document.documentElement.scrollHeight'));
      const { data } = await cdp.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 360, height: h, scale: 1 } }, t.sessionId);
      await writeShot(`${shot}.png`, data);
    }
    return pageOf(t);
  };
  api.options = async () => (await api.page('options.html')).evaluate(CHECKS_PROBE);

  if (mode === 'private') {
    // "Allow in Incognito" of vivaldi://extensions, through its own API. The change reloads the extension, and an
    // extension of --load-extension is then off unless developer mode is on.
    const ext = await open('chrome://extensions/');
    await evaluate(ext.sessionId, `chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })`);
    await evaluate(ext.sessionId, `chrome.developerPrivate.updateExtensionConfiguration({ extensionId: '${CHROMIUM_ID}', incognitoAccess: true })`);
    // IT-ARC-004: with developer mode on, a reload fills the error console. The test extension is the control.
    await evaluate(ext.sessionId, `chrome.developerPrivate.getExtensionsInfo().then((a) => Promise.all(a.filter((e) => e.name.startsWith('sjurygg2go test:'))
      .map((e) => chrome.developerPrivate.reload(e.id, { failQuietly: true })))).then(() => true)`);
    await sleep(2000);
    await evaluate(ext.sessionId, `window.open('chrome-extension://${CHROMIUM_ID}/welcome.html'), true`); // Starts the service worker.
    ({ sw } = await findSw());
    if (!sw) return check('extension service worker runs after the reload', false);
    ({ sessionId: swSession } = await cdp.call('Target.attachToTarget', { targetId: sw.targetId, flatten: true }));
    await group('manifestCheck', () => manifestCheck(api));
    return privateCheck(api);
  }
  if (mode === 'frames') return framesCheck(api);
  if (mode !== 'main') return l10nCheck(api);

  for (const p of PAGES) pages[p] = await open(base + p);
  await sleep(6000);
  Object.assign(api, {
    inPage: (p, expr) => evaluate(pages[p].sessionId, expr),
    activate: (p) => cdp.call('Target.activateTarget', { targetId: pages[p].targetId }),
    navigate: (p, url) => cdp.call('Page.navigate', { url }, pages[p].sessionId),
    screen,
    // The key of the toolbar button in the test manifest (run.zsh). The browser gives activeTab as for a click.
    toolbar: async () => xkey('ctrl+shift+u'),
    // A CDP right-click opens the real Vivaldi menu. XTEST keys: Up from no selection goes to the last item
    // ("Developer Tools"), then "Fullscreen", then "Cast video to". Right opens it on the first device.
    pointerTo: (p, x, y) => cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, pages[p].sessionId),
    menuClick: async (p, device) => {
      const [x, y] = JSON.parse(await evaluate(pages[p].sessionId, `(() => { const r = document.querySelector('video').getBoundingClientRect();
        return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]); })()`));
      for (const type of ['mousePressed', 'mouseReleased']) await cdp.call('Input.dispatchMouseEvent', { type, x, y, button: 'right', clickCount: 1 }, pages[p].sessionId);
      await sleep(1500);
      // Chrome has no "Fullscreen" there: one Up less. The first item is the added device.
      xkey('Up', 'Up', ...(browser === 'vivaldi' ? ['Up'] : []), 'Right', 'Down', ...(device === 'Test FCast' ? ['Down'] : []), 'Return');
    },
  });
  await menuCheck(api);
  const state = JSON.parse(await evaluate(swSession, STATE_PROBE));
  const tabOf = (p) => Object.entries(state).find(([, s]) => s.url?.endsWith('/' + p))?.[0].replace('tab:', '');
  const rows = {};
  for (const p of PAGES) {
    const name = p.replace('.html', '');
    const popup = await open(`chrome-extension://${CHROMIUM_ID}/popup.html?tab=${tabOf(p)}`);
    await cdp.call('Target.activateTarget', { targetId: popup.targetId }); // A tab in the background does not paint.
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 1, mobile: false }, popup.sessionId);
    await sleep(1500);
    rows[name] = (await evaluate(popup.sessionId, POPUP_PROBE)) ?? [];
    for (const theme of ['light', 'dark']) {
      await cdp.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, popup.sessionId);
      await sleep(200);
      const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' }, popup.sessionId);
      await writeShot(`${browser}-${name}-${theme}.png`, data);
    }
  }
  verify(state, rows);
  await group('otherCheck', () => otherCheck(api));
  await group('themeCheck', () => themeCheck(api, tabOf('direct.html')));
  await group('hintCheck', () => hintCheck(api));
  await group('menuErrorCheck', () => menuErrorCheck(api, tabOf('direct.html')));
  await group('swapCheck', () => swapCheck(api, tabOf('direct.html')));
  await group('castCheck', () => castCheck(api, tabOf('hls.html')));
  await group('connFailCheck', () => connFailCheck(api, tabOf('hls.html'), tabOf('direct.html')));
  await group('sourceCheck', () => sourceCheck(api));
  await group('youtubeCheck', () => youtubeCheck(api));
  await group('navCheck', () => navCheck(api, tabOf('hls.html')));
  await group('busyCheck', () => busyCheck(api, tabOf('direct.html')));
  await group('hostCheck', () => hostCheck(api, tabOf('direct.html')));
  await group('siteCheck', () => siteCheck(api));
  await group('toolbarCheck', () => toolbarCheck(api));
  await group('storedCheck', () => storedCheck(api));
  // IT-PRV-030. Control: a fetch of a popup page to the test server is in the log.
  const probe = await api.popup(tabOf('direct.html'), null);
  const ctl = [base + 'direct.html?netlog-popup', base + 'direct.html?netlog-worker'];
  await probe.evaluate(`fetch(${JSON.stringify(ctl[0])}).then(() => true, () => true)`);
  await api.inExt(`fetch(${JSON.stringify(ctl[1])}).then(() => true, () => true)`);
  await sleep(500);
  check('IT-PRV-030 control: the network log has a test fetch of the popup and one of the service worker', ctl.every((u) => netlog.includes(u)), `${netlog.length} requests`);
  const out = netlog.filter((u) => !/^(chrome-extension|data|blob):/.test(u) && !ctl.includes(u));
  check('IT-PRV-030 the service worker and the extension pages send no request to a server', out.length === 0, [...new Set(out)].join(' '));
  cdp.close();
}

async function firefox() {
  const bidi = await connect(`ws://127.0.0.1:${port}/session`);
  await bidi.call('session.new', { capabilities: {} });
  // moz:allowPrivateBrowsing: "Run in private windows" of about:addons. Source: Firefox 158,
  // chrome/remote/content/webdriver-bidi/modules/root/webExtension.sys.mjs in /opt/firefox/omni.ja.
  // With it, the install reloads the extension (see below).
  await bidi.call('webExtension.install', { extensionData: { type: 'path', path: extDir }, ...(mode === 'private' ? { 'moz:allowPrivateBrowsing': true } : {}) });
  await sleep(mode === 'private' ? 4000 : 1500);
  if (mode === 'private') {
    // The first-run page of before the reload stays open, but its extension calls never answer. The probe tab is a
    // new first-run page, opened by the browser UI (chrome scope).
    const { contexts: top } = await bidi.call('browsingContext.getTree', { 'moz:scope': 'chrome' });
    const r = await bidi.call('script.evaluate', { target: { context: top[0].context }, awaitPromise: false, expression: `(() => {
      const url = WebExtensionPolicy.getByID('sjurygg2go@wireless-cable.github.io').getURL('welcome.html');
      for (const t of [...gBrowser.tabs]) if (t.linkedBrowser.currentURI.spec === url) gBrowser.removeTab(t);
      gBrowser.selectedTab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      return true; })()` });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    await sleep(1500);
  }
  const ctx = [];
  // IT-HST-004: the test extension with another ID. It opens its page; the driver runs code there.
  if (mode === 'main') await bidi.call('webExtension.install', { extensionData: { type: 'path', path: env.B2TV_OTHER_EXT } });
  if (mode === 'main') {
    for (const p of PAGES) {
      const { context } = await bidi.call('browsingContext.create', { type: 'tab' });
      await bidi.call('browsingContext.navigate', { context, url: base + p, wait: 'complete' });
      ctx.push(context);
    }
    await sleep(6000);
  }
  // BiDi refuses to navigate a tab to moz-extension://. The extension opens welcome.html itself after the install
  // (REQ-UI-030). That tab is the probe, and it moves to other extension pages through `location`.
  const { contexts } = await bidi.call('browsingContext.getTree', {});
  const welcome = contexts.find((c) => /^moz-extension:\/\/[^/]+\/welcome\.html$/.test(c.url));
  const probe = welcome?.context;
  const ext = welcome?.url.replace('welcome.html', '');
  if (mode !== 'private') check('IT-UI-030 the first-run page opens after the install', !!probe, contexts.map((c) => c.url).join(' '));
  if (!probe) return;
  const evaluate = async (context, expression) => {
    const r = await bidi.call('script.evaluate', { expression, target: { context }, awaitPromise: true });
    return r.result?.value;
  };
  // The window as narrow as Firefox lets it be: 360 px is the popup width (ui.css), but Firefox keeps a window at
  // 500 px or more. BiDi browsingContext.setViewport refuses an extension page ("privileged scope").
  await evaluate(probe, `browser.windows.getCurrent().then((w) => browser.windows.update(w.id, { width: 360 + outerWidth - innerWidth,
    height: 640 + outerHeight - innerHeight })).then(() => true)`);
  // BiDi refuses screenshots of an extension page. Grab the Xvfb screen and crop the page: mozInnerScreenX/Y is the
  // page position on the screen.
  const shot = async (name) => {
    const pos = await evaluate(probe, `browser.tabs.getCurrent().then((t) => browser.tabs.update(t.id, { active: true }))
      .then(() => [Math.min(innerWidth, document.body.classList.contains('popup') ? 360 : 1280), Math.min(innerHeight, 640), Math.round(mozInnerScreenX), Math.round(mozInnerScreenY)].join(':'))`);
    await sleep(500);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1280x800', '-i', process.env.DISPLAY,
      '-frames:v', '1', '-vf', `crop=${pos}`, `${shots}/${name}.png`]);
  };
  const go = async (url) => {
    await evaluate(probe, `location.href = ${JSON.stringify(url)}, true`);
    await sleep(1500);
    // The keyboard focus to the page: a Tab past the last control of the page before moved it to the browser UI.
    await evaluate(probe, `browser.tabs.getCurrent().then((t) => browser.tabs.update(t.id, { active: true })).then(() => true)`);
    const { contexts: top } = await bidi.call('browsingContext.getTree', { 'moz:scope': 'chrome' });
    await evaluate(top[0].context, `gBrowser.selectedBrowser.focus(), true`);
  };
  const raw = await evaluate(probe, STATE_PROBE);
  check('extension pages run', typeof raw === 'string');
  if (typeof raw !== 'string') return;
  const act = (actions) => bidi.call('input.performActions', { context: probe, actions });
  const KEY = { Tab: '', Enter: '', Space: ' ', shift: '' };
  /** The probe tab: evaluate, real key presses and clicks (BiDi input). */
  const probePage = {
    evaluate: (expr) => evaluate(probe, expr),
    // The theme of a Firefox run is fixed (B2TV_FF_SCHEME in run.zsh).
    scheme: async () => {},
    shot: (name) => shot(`${name}-${theme}`),
    key: (combo) => {
      const keys = combo.split('+').map((k) => KEY[k]);
      return act([{ type: 'key', id: 'k', actions: [...keys.map((value) => ({ type: 'keyDown', value })), ...keys.reverse().map((value) => ({ type: 'keyUp', value }))] }]);
    },
    click: async (sel) => {
      const [x, y] = JSON.parse(await evaluate(probe, `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
        return JSON.stringify([Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]); })()`));
      await act([{ type: 'pointer', id: 'm', actions: [{ type: 'pointerMove', x, y }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }]);
    },
  };
  const theme = process.env.B2TV_THEME ?? 'light';
  const page = (p) => ctx[PAGES.indexOf(p)];
  const api = {
    inPage: (p, expr) => evaluate(page(p), expr),
    inExt: (expr) => evaluate(probe, expr),
    activate: (p) => bidi.call('browsingContext.activate', { context: page(p) }),
    navigate: (p, url) => bidi.call('browsingContext.navigate', { context: page(p), url, wait: 'complete' }),
    screen,
    // XTEST keys do not reach Firefox: the chrome scope runs the action of the toolbar button, as a click does.
    toolbar: async () => {
      const { contexts: top } = await bidi.call('browsingContext.getTree', { 'moz:scope': 'chrome' });
      const r = await bidi.call('script.evaluate', { target: { context: top[0].context }, awaitPromise: false, expression: `(() => {
        const { ExtensionParent } = ChromeUtils.importESModule('resource://gre/modules/ExtensionParent.sys.mjs');
        const { extension } = WebExtensionPolicy.getByID('sjurygg2go@wireless-cable.github.io');
        ExtensionParent.apiManager.global.browserActionFor(extension).triggerAction(window); return true; })()` });
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    },
    // A BiDi right-click opens the real Firefox menu. XTEST keys do not reach it (no window manager gives the
    // focus), so the chrome scope sends the command of the device item, as a click does.
    pointerTo: (p, x, y) => bidi.call('input.performActions', { context: page(p), actions: [{ type: 'pointer', id: 'r', actions: [{ type: 'pointerMove', x, y }] }] }),
    menuClick: async (p, device) => {
      const [x, y] = JSON.parse(await evaluate(page(p), `(() => { const r = document.querySelector('video').getBoundingClientRect();
        return JSON.stringify([Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]); })()`));
      await bidi.call('input.performActions', { context: page(p), actions: [{ type: 'pointer', id: 'r',
        actions: [{ type: 'pointerMove', x, y }, { type: 'pointerDown', button: 2 }, { type: 'pointerUp', button: 2 }] }] });
      await sleep(1500);
      const { contexts: top } = await bidi.call('browsingContext.getTree', { 'moz:scope': 'chrome' });
      const ok = await evaluate(top[0].context, `(() => { const m = document.getElementById('contentAreaContextMenu');
        const item = m.state === 'open' && [...m.querySelectorAll('menuitem')].find((i) => i.label === ${JSON.stringify(device)});
        const own = [...m.querySelectorAll('menuitem')].find((i) => i.label === 'Added TV · living-room-television-with-a-very-long-host-name.home.arpa');
        const added = own?.nextElementSibling?.localName === 'menuseparator' && own.parentNode.querySelectorAll('menuseparator').length === 1;
        item?.doCommand(); m.hidePopup(); return JSON.stringify([!!item, added]); })()`).then(JSON.parse);
      check('IT-UI-010 control: the open Firefox menu has the device item', ok[0] === true);
      check('IT-UI-010 the menu shows the address of the added device, and a separator after it', ok[1] === true);
    },
    popup: async (tabId, name) => {
      await go(`${ext}popup.html?tab=${tabId}`);
      await sleep(500);
      if (name) await shot(`${name}-${theme}`);
      return probePage;
    },
    page: async (path, name) => {
      await go(ext + path);
      await sleep(500);
      if (name) await shot(`${name}-${theme}`);
      return probePage;
    },
    themes: [theme],
    other: async (expr) => {
      const { contexts: all } = await bidi.call('browsingContext.getTree', {});
      const o = all.find((c) => /^moz-extension:\/\/[^/]+\/page\.html$/.test(c.url));
      return o ? evaluate(o.context, expr) : `no page of the test extension: ${all.map((c) => c.url).join(' ')}`;
    },
    // The warnings of the manifest, as about:debugging shows them (Extension.warnings, chrome scope).
    warnings: async (own) => {
      const { contexts: top } = await bidi.call('browsingContext.getTree', { 'moz:scope': 'chrome' });
      const id = own ? 'sjurygg2go@wireless-cable.github.io' : 'other@sjurygg2go.test';
      return JSON.parse(await evaluate(top[0].context, `JSON.stringify(WebExtensionPolicy.getByID(${JSON.stringify(id)})?.extension?.warnings ?? null)`));
    },
    // The permission doorhanger is browser UI: click its main button ("Allow") in the chrome scope of BiDi.
    allowPrompt: async () => {
      const { contexts: top } = await bidi.call('browsingContext.getTree', { 'moz:scope': 'chrome' });
      await evaluate(top[0].context, `PopupNotifications.panel.querySelector('popupnotification:not([hidden])').button.click(), true`);
    },
  };
  api.options = async () => (await api.page('options.html')).evaluate(CHECKS_PROBE);
  if (mode === 'private') return privateCheck(api);
  if (mode === 'frames') return framesCheck(api);
  if (mode !== 'main') return l10nCheck(api);

  await menuCheck(api);
  const state = JSON.parse(raw);
  const tabOf = (p) => Object.entries(state).find(([, s]) => s.url?.endsWith('/' + p))?.[0].replace('tab:', '');
  const rows = {};
  for (const p of PAGES) {
    const name = p.replace('.html', '');
    await go(`${ext}popup.html?tab=${tabOf(p)}`);
    const v = await bidi.call('script.evaluate', { expression: POPUP_PROBE, target: { context: probe }, awaitPromise: false });
    rows[name] = (v.result?.value ?? []).map((x) => x.value);
    await shot(`firefox-${name}-${theme}`);
  }
  verify(state, rows);
  await group('otherCheck', () => otherCheck(api));
  await group('manifestCheck', () => manifestCheck(api));
  await group('themeCheck', () => themeCheck(api, tabOf('direct.html')));
  await group('hintCheck', () => hintCheck(api));
  await group('menuErrorCheck', () => menuErrorCheck(api, tabOf('direct.html')));
  await group('swapCheck', () => swapCheck(api, tabOf('direct.html')));
  await group('castCheck', () => castCheck(api, tabOf('hls.html')));
  await group('connFailCheck', () => connFailCheck(api, tabOf('hls.html'), tabOf('direct.html')));
  await group('sourceCheck', () => sourceCheck(api));
  await group('youtubeCheck', () => youtubeCheck(api));
  await group('navCheck', () => navCheck(api, tabOf('hls.html')));
  await group('busyCheck', () => busyCheck(api, tabOf('direct.html')));
  await group('hostCheck', () => hostCheck(api, tabOf('direct.html')));
  await group('siteCheck', () => siteCheck(api));
  await group('toolbarCheck', () => toolbarCheck(api));
  await group('storedCheck', () => storedCheck(api));
  bidi.close();
}

async function writeShot(name, b64) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(`${shots}/${name}`, Buffer.from(b64, 'base64'));
}

try {
  await (browser === 'firefox' ? firefox() : vivaldi());
} catch (e) {
  check('driver', false, String(e));
}
process.exit(failed ? 1 : 0);
