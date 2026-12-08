// Each literal message key in the source is in each locale (a missing key shows its name to the user).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const src = new URL('../src/', import.meta.url).pathname;
const files = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.ts')).map((f) => join(src, f));
const keys = new Set(files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\bt\('([A-Za-z0-9_]+)'/g)].map((m) => m[1])));

test('each t() key is in en, de and zh_TW', () => {
  assert.ok(keys.size > 50, `found ${keys.size} keys`);
  for (const loc of ['en', 'de', 'zh_TW']) {
    const msgs = JSON.parse(readFileSync(new URL(`../static/_locales/${loc}/messages.json`, import.meta.url), 'utf8'));
    const missing = [...keys].filter((k) => !Object.hasOwn(msgs, k));
    assert.deepEqual(missing, [], loc);
  }
});
