// UT-ARC-002: one source tree for both browsers. Only platform.ts knows the browser (REQ-ARC-002).
// UT-PRV-030: the extension has no network call and loads nothing from a server (REQ-PRV-030).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const src = new URL('../src/', import.meta.url).pathname;
const stat = new URL('../static/', import.meta.url).pathname;
const files = (dir, ext) => readdirSync(dir, { recursive: true }).filter((f) => ext.some((e) => f.endsWith(e))).map((f) => join(dir, f));
// The code without comments: a comment can name a browser.
const code = (f) => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('UT-ARC-002 only platform.ts has browser-specific code', () => {
  const ts = files(src, ['.ts']);
  assert.ok(ts.length > 15, `found ${ts.length} files`);
  const word = /moz-extension|chrome-extension|gecko|firefox|vivaldi|chromium|extraHeaders|contextMenus|userAgent|\.browser\b/i;
  const hits = ts.filter((f) => !f.endsWith('/platform.ts') && word.test(code(f))).map((f) => `${f}: ${code(f).match(word)[0]}`);
  assert.deepEqual(hits, []);
  assert.match(code(join(src, 'platform.ts')), word, 'control: the word list finds platform.ts');
});

test('UT-PRV-030 no network call in the source, no remote URL in the pages', () => {
  const net = /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|RTCPeerConnection|importScripts/;
  const hits = files(src, ['.ts']).filter((f) => net.test(code(f)));
  assert.deepEqual(hits, []);
  // HTML and CSS: no http(s) or protocol-relative URL in src, href, url() or @import.
  const remote = /(src|href)\s*=\s*["']?(https?:)?\/\/|url\(\s*["']?(https?:)?\/\/|@import/i;
  const pages = files(stat, ['.html', '.css']);
  assert.ok(pages.length >= 4, `found ${pages.length} files`);
  assert.deepEqual(pages.filter((f) => remote.test(readFileSync(f, 'utf8'))), []);
  assert.ok(net.test('fetch(url)') && remote.test('<img src="https://x">'), 'control: the patterns find a call and a URL');
});
