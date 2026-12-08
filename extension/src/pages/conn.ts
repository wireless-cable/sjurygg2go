// The connection checks and their fixes (REQ-UI-030, REQ-UI-040, REQ-UI-060, mockups 6A, 6B, 7, 8). The popup and
// the pages use the same texts and commands. Each command was run (ARCHITECTURE.md §8.1).
import type { HostState } from '../shared/proto.ts';
import { h, t } from '../i18n.ts';
import { BROWSER, HOST_MANIFEST_DIRS, browserKnown } from '../platform.ts';

/** The commands of the fixes. The host commands run in the top folder of the sjurygg2go repository. */
export const HOST_BUILD = 'cargo build --release --manifest-path host/Cargo.toml';
export const hostInstall = () => `host/target/release/sjurygg2go-host install --browser ${BROWSER}`;
/** sjurygg `packaging/install.sh` puts sjuryggd in ~/.local/bin. */
export const DAEMON_START = 'setsid -f ~/.local/bin/sjuryggd';

/** Asks the background to run `devices.list` again. Gives the new state. */
export const refreshHost = (): Promise<HostState> => chrome.runtime.sendMessage({ type: 'refresh' });

/** A command with a Copy button. The text stays selectable. The result of Copy goes to a live region. */
function command(lines: string[]): HTMLElement {
  const copy = h('button', { class: 'btn', type: 'button' }, t('copy'));
  const said = h('span', { class: 'dim', role: 'status' });
  copy.addEventListener('click', () => {
    void navigator.clipboard.writeText(lines.join('\n')).then(
      () => void (said.textContent = t('copied')),
      () => void (said.textContent = t('copyFailed')),
    );
  });
  return h('div', {}, h('div', { class: 'cmd' }, h('code', {}, lines.join('\n')), copy), said);
}

/** The fix for a connection problem (mockup 6A or 6B), or null when the host and sjuryggd answer. Await
 * `browserKnown` first. */
export function fixPanel(s: HostState, retry: () => void): HTMLElement | null {
  if (s.conn === 'ok') return null;
  const again = h('button', { class: 'btn primary', type: 'button' }, t('tryAgain'));
  again.addEventListener('click', retry);
  const parts: Node[] = [];
  if (s.conn === 'no_host') {
    parts.push(
      h('h2', {}, t('hostMissingTitle')),
      h('p', {}, t('hostMissingText')),
      command([HOST_BUILD, hostInstall()]),
      h('p', { class: 'dim' }, t('hostMissingNote', `${HOST_MANIFEST_DIRS[BROWSER]}/io.github.wireless_cable.sjurygg2go.json`)),
    );
  } else if (s.conn === 'host_exited') {
    parts.push(h('h2', {}, t('hostExitedTitle')), h('p', {}, t('hostExitedText')));
  } else if (s.conn === 'no_session_bus') {
    parts.push(h('h2', {}, t('noBusTitle')), h('p', {}, t('noBusText')));
  } else {
    parts.push(h('h2', {}, t('noDaemonTitle')), h('p', {}, t('noDaemonText')), command([DAEMON_START]),
      h('p', { class: 'dim' }, t('noDaemonNote')));
  }
  // The raw browser or D-Bus text is English only: it goes under a localized "Details".
  if (s.detail) parts.push(h('details', { class: 'dim' }, h('summary', {}, t('details')), h('p', {}, s.detail)));
  parts.push(h('div', {}, again));
  return h('div', { class: 'panel fix', role: 'alert', 'data-key': `${s.conn}\n${s.detail}` }, ...parts);
}

/**
 * Puts the fix for `s` into `box`, or removes it. A fix with the same problem stays as it is, so a screen reader
 * does not read it again on each state change. Gives true when a fix shows.
 */
export function placeFix(box: HTMLElement, s: HostState, retry: () => void): boolean {
  const old = box.querySelector<HTMLElement>(':scope > .fix');
  if (s.conn !== 'ok' && old?.dataset.key === `${s.conn}\n${s.detail}`) return true;
  const fix = fixPanel(s, retry);
  box.replaceChildren(...(fix ? [fix] : []));
  return fix !== null;
}

/** Fills the check rows of a page (`#check-host`, `#check-daemon`, `#check-devices`) and the fix under them. */
export async function showChecks(): Promise<void> {
  const fill = (s: HostState) => {
    const set = (id: string, text: string, ok: boolean) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      el.classList.toggle('bad', !ok);
    };
    const host = s.conn !== 'no_host' && s.conn !== 'host_exited';
    const daemon = s.conn === 'ok';
    set('check-host', host ? t('checkFound') : t(s.conn === 'host_exited' ? 'checkStopped' : 'checkMissing'), host);
    set('check-daemon', !host ? t('checkNotChecked') : daemon ? t('checkAnswers') : t('checkNoAnswer'), daemon);
    set('check-devices', !daemon ? t('checkNotChecked') : t('checkDevicesFound', String(s.devices.length)), s.devices.length > 0);
    const fix = document.getElementById('fix');
    if (fix) placeFix(fix, s, () => void refreshHost().then(fill));
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.host?.newValue) fill(changes.host.newValue as HostState);
  });
  await browserKnown;
  fill(await refreshHost());
}
