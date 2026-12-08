// Builds extension/dist/chromium (Vivaldi and Chrome) and extension/dist/firefox from one source tree (REQ-ARC-002, REQ-ARC-004).
import * as esbuild from 'esbuild';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';

const here = new URL('.', import.meta.url);
const read = async (path) => JSON.parse(await readFile(new URL(path, here), 'utf8'));
const base = await read('manifest.base.json');
const { version } = await read('../package.json');

// Public key only. It fixes the Chromium extension ID (Vivaldi and Chrome) to hnaddddbofiokonjmjdighjipiflplok for every unpacked build.
// The private key is outside the repository (the keys folder in the scratch tree).
const CHROMIUM_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtJs19fR+FhpqbvSEhyladxMbz/3rXtTJSudHnk7/szVC2oggqZ+ObBjIpLMYvZmdO53uZeOEFsP/P7kJM6jIk4RbDhk0xcdjJ87zcKHZ9CXwDGH8rBM8IjGQrMEAhcqzjdftft2iG3we3yor62286WGJi0doLRFTZzs0poVlYK4EBKow+AoeNEW/hFba3QVbD18MHgOPLt4PHrKyLSZnVvxbsEnF17frgUcMM/VnXOWYesSzG0r6GpnnMWD4n6GRee22iFNAJKQmDlaNUU9GmYzqFq04zY0Bkyu71GB2A/QWmCaMmVNi7CbHGHTBpOiULm728qrvMlktvXU77KOmdwIDAQAB';

const targets = {
  chromium: {
    key: CHROMIUM_KEY,
    background: { service_worker: 'background.js' },
    permissions: [...base.permissions, 'contextMenus'],
  },
  firefox: {
    background: { scripts: ['background.js'] },
    // Firefox only: one-tone icons that follow the theme. In theme_icons, "light" is the light icon for a dark theme.
    action: {
      ...base.action,
      theme_icons: [16, 32].map((size) => ({ light: `icons/icon-${size}-light.png`, dark: `icons/icon-${size}-dark.png`, size })),
    },
    // Firefox: `menus` gives menus.onShown and menus.refresh (ARCHITECTURE.md §3.3).
    permissions: [...base.permissions, 'menus'],
    browser_specific_settings: {
      gecko: {
        id: 'sjurygg2go@wireless-cable.github.io',
        strict_min_version: '142.0',
        data_collection_permissions: { required: ['none'] },
      },
    },
  },
};

for (const [name, extra] of Object.entries(targets)) {
  const out = new URL(`dist/${name}/`, here);
  await rm(out, { recursive: true, force: true });
  await esbuild.build({
    entryPoints: {
      background: 'extension/src/background/index.ts',
      content: 'extension/src/content/index.ts',
      popup: 'extension/src/popup/index.ts',
      welcome: 'extension/src/pages/welcome.ts',
      options: 'extension/src/pages/options.ts',
    },
    absWorkingDir: new URL('..', here).pathname,
    outdir: out.pathname,
    bundle: true,
    format: 'iife',
    target: 'es2024',
    // A release build (B2TV_RELEASE=1) has no test hook: popup.html?tab=<id> is for the browser tests only.
    define: { B2TV_TEST_HOOKS: String(process.env.B2TV_RELEASE !== '1') },
    logLevel: 'warning',
  });
  await cp(new URL('static/', here), out, { recursive: true });
  await writeFile(new URL('manifest.json', out), JSON.stringify({ ...base, version, ...extra }, null, 2) + '\n');
}
