// UT-DET-001 (size filter), UT-DET-002 (classification), UT-DET-003 (match rule), UT-DET-006 (source choice), UT-PRV-020 (header filter).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addStream, chooseSource, classify, cleanFrame, cleanPlaylists, MAX_PLAYLISTS, playlists, cleanHosts, hostName, MAX_HOSTS, cleanVideo, formatTime, listed, logUrl, matchStream, AFTER_PLAY, MAX_FRAMES, MAX_STREAMS,
  MAX_URL, MAX_FRAME_BYTES, MAX_SIZE, defaultSelection, MAX_VIDEOS, putFrame, sourceHost, sourceOf, withTitle,
} from '../src/shared/detect.ts';
import { filterHeaders } from '../src/shared/headers.ts';

test('UT-DET-001: skip only a small element without a duration', () => {
  assert.equal(listed(640, 360, 12), true); // large, duration
  assert.equal(listed(640, 360, NaN), true); // large, no duration
  assert.equal(listed(64, 36, 12), true); // small, duration
  assert.equal(listed(64, 36, Infinity), true); // small, live
  assert.equal(listed(64, 36, NaN), false); // small, no duration
  assert.equal(listed(64, 36, 0), false);
  assert.equal(listed(160, 89, NaN), false); // one side under the limit is small
  assert.equal(listed(160, 90, NaN), true);
});

test('UT-DET-002: classify by URL ending', () => {
  const cases = {
    'https://cdn.example/a/master.m3u8': 'hls',
    'https://cdn.example/a/MASTER.M3U8?token=1': 'hls',
    'https://cdn.example/a/manifest.mpd#t=3': 'dash',
    'https://cdn.example/a/film.mp4': 'file',
    'http://cdn.example/a/film.webm': 'file',
    'https://cdn.example/a/seg-001.ts': null,
    'https://cdn.example/a/chunk-1.m4s': null,
    'https://cdn.example/a/page.html': null,
    'https://cdn.example/a/noext': null,
    // The URL ends in the query (aniwaves.tv, Vidplay player). Only a playlist ending counts there.
    'https://cdn.example/cdns/AbC123?t.m3u8&v.m3u8': 'hls',
    'https://cdn.example/x?u=a.mpd': 'dash',
    'https://cdn.example/x?u=a.m3u8&sig=1': null,
    'https://cdn.example/x?u=a.mp4': null,
    'https://cdn.example/seg-1.ts?v.m3u8': null,
    'https://cdn.example/x#a.m3u8': null,
    'blob:https://cdn.example/1234': null,
    'data:video/mp4;base64,AAAA': null,
    'not a url': null,
  };
  for (const [url, kind] of Object.entries(cases)) assert.equal(classify(url), kind, url);
});

test('UT-DET-002: classify by Content-Type', () => {
  const u = 'https://cdn.example/play?id=7';
  assert.equal(classify(u, 'application/vnd.apple.mpegurl'), 'hls');
  assert.equal(classify(u, 'application/x-mpegURL; charset=utf-8'), 'hls');
  assert.equal(classify(u, 'application/dash+xml'), 'dash');
  assert.equal(classify(u, 'video/mp4'), 'file');
  assert.equal(classify(u, 'video/MP2T'), null);
  assert.equal(classify(u, 'text/html'), null);
  assert.equal(classify(u, ''), null);
  assert.equal(classify(u, null), null);
  // The URL ending of a playlist wins over a wrong server type. A segment stays a segment.
  assert.equal(classify('https://cdn.example/a.m3u8', 'text/plain'), 'hls');
  assert.equal(classify('https://cdn.example/s.m4s', 'video/mp4'), null);
  // The type wins over a file ending: a playlist served from a .mp4 path.
  assert.equal(classify('https://cdn.example/x.mp4', 'application/dash+xml'), 'dash');
  // Names of Object.prototype are not types or endings.
  assert.equal(classify(u, 'constructor'), null);
  assert.equal(classify(u, '__proto__'), null);
  assert.equal(classify('https://cdn.example/a.constructor'), null);
  assert.equal(classify('https://cdn.example/a.toString'), null);
});

test('addStream keeps one entry per URL and the newest MAX_STREAMS', () => {
  let list = [];
  for (let i = 0; i < 30; i++) list = addStream(list, st(`https://c.example/${i}.m3u8`, i));
  assert.equal(list.length, MAX_STREAMS);
  assert.equal(list[0].url, 'https://c.example/10.m3u8');
  const again = addStream(list, st('https://c.example/29.m3u8', 99));
  assert.equal(again, list, 'a known URL keeps its first time');
});

test('UT-DET-002 resource list: the playlists of a frame, by the rule of classify, at most MAX_PLAYLISTS', () => {
  const e = (name, startTime = 5) => ({ name, startTime });
  const got = playlists([
    e('https://px.dpopdrop89.store/cdns/Ab3?t.m3u8&v.m3u8', 12.4), // the ending in the query
    e('https://cdn.example/a/manifest.mpd'),
    e('https://cdn.example/a/seg-1.ts'), // a segment
    e('https://cdn.example/a/film.mp4'), // a file: only playlists come from the resource list
    e('https://cdn.example/sprites/x/sprite.vtt'),
    e('blob:https://cdn.example/1.m3u8'),
    e('data:,x.m3u8'),
    e('https://cdn.example/a/manifest.mpd', 99), // once, with its first time
    e(`https://cdn.example/${'a'.repeat(MAX_URL)}.m3u8`),
  ], 1000);
  assert.deepEqual(got, [
    { url: 'https://px.dpopdrop89.store/cdns/Ab3?t.m3u8&v.m3u8', time: 1012 },
    { url: 'https://cdn.example/a/manifest.mpd', time: 1005 },
  ]);
  const many = playlists(Array.from({ length: 15 }, (_, i) => e(`https://c.example/${i}.m3u8`, i)), 0);
  assert.equal(many.length, MAX_PLAYLISTS);
  assert.equal(many[0].url, 'https://c.example/5.m3u8', 'the newest');
});

test('UT-DET-002 resource list: the background checks the playlists of a frame report (C2)', () => {
  const frame = 'https://play.vhscdn.to/e/abc?x=1#t=3';
  const got = cleanPlaylists([
    { url: 'https://ru-cdn1.winghoster.site/cdns/9?t.m3u8&v.m3u8', time: 7 },
    { url: 'https://ru-cdn1.winghoster.site/cdns/9?t.m3u8&v.m3u8', time: 8 },
    { url: 'javascript:alert(1)//.m3u8' }, { url: 'file:///x.m3u8' }, { url: 'https://c.example/a.mp4' },
    { url: `https://c.example/${'a'.repeat(MAX_URL)}.m3u8` }, { url: 42 }, null, 'https://c.example/s.m3u8',
    { url: 'https://c.example/m.mpd', time: 'soon' },
  ], 3, frame);
  assert.deepEqual(got, [
    { url: 'https://ru-cdn1.winghoster.site/cdns/9?t.m3u8&v.m3u8', kind: 'hls', frameId: 3, time: 7, list: true,
      headers: { Referer: 'https://play.vhscdn.to/', Origin: 'https://play.vhscdn.to' } },
    { url: 'https://c.example/m.mpd', kind: 'dash', frameId: 3, time: 0, list: true,
      headers: { Referer: 'https://play.vhscdn.to/', Origin: 'https://play.vhscdn.to' } },
  ]);
  const flood = Array.from({ length: 100 }, (_, i) => ({ url: `https://c.example/${i}.m3u8`, time: i }));
  assert.equal(cleanPlaylists(flood, 0, frame).length, MAX_PLAYLISTS);
  assert.deepEqual(cleanPlaylists(flood, 0, ''), [], 'no frame URL, no stream');
  assert.deepEqual(cleanPlaylists('x', 0, frame), []);
});

test('UT-DET-002 resource list: a webRequest entry of the same URL wins, with its headers', () => {
  const url = 'https://c.example/v.m3u8';
  const fromList = { ...st(url, 1), list: true, headers: { Referer: 'https://b.example/', Origin: 'https://b.example' } };
  const fromNet = { ...st(url, 2), headers: { Cookie: 'k=v' } };
  assert.deepEqual(addStream(addStream([], fromList), fromNet), [fromNet]);
  const kept = addStream([], fromNet);
  assert.equal(addStream(kept, fromList), kept, 'the resource list never replaces a webRequest entry');
});

const st = (url, time, frameId = 0, kind = classify(url)) => ({ url, kind, frameId, time, headers: {} });
const video = (over = {}) => ({
  id: 1, src: null, w: 640, h: 360, vh: 720, duration: 60, live: false, position: 0, paused: false, drm: false,
  playingAt: null, title: 't', ownTitle: false, captureOk: true, ...over,
});

test('UT-DET-003: one video, one stream', () => {
  const s = st('https://c.example/v/index.m3u8', 100);
  assert.equal(matchStream(video({ playingAt: 200 }), 0, [s]), s);
});

test('UT-DET-003: two streams, the last one before the playing event', () => {
  const a = st('https://c.example/a/index.m3u8', 100);
  const b = st('https://c.example/b/index.m3u8', 20_000);
  const c = st('https://c.example/c/index.m3u8', 90_000);
  const streams = [a, b, c];
  assert.equal(matchStream(video({ playingAt: 50_000 }), 0, streams), b);
  assert.equal(matchStream(video({ playingAt: 10_000 }), 0, streams), a);
  assert.equal(matchStream(video({ playingAt: 50 }), 0, streams), a, 'a: 50 ms after the playing time, in AFTER_PLAY');
  assert.equal(matchStream(video({ playingAt: 50 }), 0, [b, c]), null, 'nothing loaded before the video started');
  assert.equal(matchStream(video({ playingAt: null }), 0, streams), c, 'not started: the last one');
});

test('UT-DET-003: a stream that starts shortly after the playing time (F2, Dailymotion: 14 ms to 327 ms)', () => {
  const master = st('https://www.example/cdn/manifest/video/x.m3u8', 10_014);
  const media = st('https://cdn.example/sec/x/720.m3u8', 10_327);
  assert.equal(matchStream(video({ playingAt: 10_000 }), 0, [master, media]), media);
  assert.equal(matchStream(video({ playingAt: 10_000 }), 0, [master]), master);
  // Bounded: a stream of the next video, seconds later, is not the stream of this one.
  const next = st('https://cdn.example/sec/y/720.m3u8', 10_000 + AFTER_PLAY + 1);
  assert.equal(matchStream(video({ playingAt: 10_000 }), 0, [next]), null);
  // The frame rule stays.
  assert.equal(matchStream(video({ playingAt: 10_000 }), 0, [st('https://cdn.example/z.m3u8', 10_100, 7)]), null);
});

test('UT-DET-003: only streams of the frame of the video', () => {
  const top = st('https://c.example/top.m3u8', 100, 0);
  const frame = st('https://c.example/frame.m3u8', 200, 7);
  assert.equal(matchStream(video(), 0, [top, frame]), top);
  assert.equal(matchStream(video(), 7, [top, frame]), frame);
  assert.equal(matchStream(video(), 3, [top, frame]), null);
});

test('UT-DET-003: a master playlist beats a media playlist from the same folder', () => {
  const master = st('https://c.example/v/master.m3u8', 1000);
  const media = st('https://c.example/v/720p/index.m3u8?t=1', 1300);
  const sameDir = st('https://c.example/v/media_1.m3u8', 1400);
  assert.equal(matchStream(video(), 0, [master, media]), master);
  assert.equal(matchStream(video(), 0, [master, sameDir]), master);
  // Another host is not a master of it.
  const other = st('https://d.example/v/index.m3u8', 1200);
  assert.equal(matchStream(video(), 0, [master, other]), other);
  // A playlist from the same folder much later is a new video, not a media playlist.
  const later = st('https://c.example/v/next.m3u8', 60_000);
  assert.equal(matchStream(video(), 0, [master, later]), later);
  // HLS is never the master of DASH.
  const dash = st('https://c.example/v/manifest.mpd', 1200);
  assert.equal(matchStream(video(), 0, [master, dash]), dash);
});

// F8: the URL shape of Vimeo (real data of 2026-12-08, tokens replaced). The media playlists are in
// ../../../<id>/avf/<id>/ of the master folder. The video and the audio playlist have the same URL path and time.
const VIMEO = 'https://vod-adaptive-ak.vimeocdn.com/exp=1~acl=x~hmac=y/d62ae05f/psid=z/v2/playlist/av/';
const vimeo = {
  master: () => st(`${VIMEO}primary/prot/cHI9NTQw/playlist.m3u8?omit=av1-hevc-opus&pr=540&sf=fmp4`, 470),
  video: () => st(`${VIMEO}d62ae05f/avf/ee1a5b81/media.m3u8?pathsig=a&r=b&st=video`, 579),
  audio: () => st(`${VIMEO}d62ae05f/avf/ee1a5b81/media.m3u8?pathsig=a&r=b&st=audio`, 579),
};

test('UT-DET-003: F8, a master playlist in another folder of the same host beats its media playlists (Vimeo)', () => {
  const { master, video: v, audio: a } = { master: vimeo.master(), video: vimeo.video(), audio: vimeo.audio() };
  assert.equal(matchStream(video(), 0, [master, v, a]), master);
  assert.equal(matchStream(video(), 0, [master, a, v]), master);
  assert.equal(matchStream(video({ playingAt: 600 }), 0, [master, a, v]), master);
});

test('UT-DET-003: F8, with no master, a video media playlist beats an audio-only one', () => {
  const v = vimeo.video();
  const a = vimeo.audio();
  assert.equal(matchStream(video(), 0, [a, v]), v);
  assert.equal(matchStream(video(), 0, [v, a]), v);
  assert.equal(matchStream(video(), 0, [v, { ...a, time: 900 }]), v, 'a later audio playlist too');
  assert.equal(matchStream(video(), 0, [a]), a, 'control: an audio playlist alone is still a stream');
});

test('UT-DET-003: a direct src matches its own request, never a file of another video', () => {
  const f1 = st('https://c.example/1.mp4', 100);
  const f2 = st('https://c.example/2.mp4', 200);
  assert.equal(matchStream(video({ src: 'https://c.example/1.mp4' }), 0, [f1, f2]), f1);
  assert.equal(matchStream(video({ src: null }), 0, [f1, f2]), null);
});

test('UT-DET-003: a video with a direct src never takes an unrelated playlist', () => {
  const hls = st('https://c.example/other/index.m3u8', 100);
  assert.equal(matchStream(video({ src: 'https://c.example/f.mp4' }), 0, [hls]), null);
  assert.equal(matchStream(video({ src: null }), 0, [hls]), hls, 'control: a blob: video takes it');
  const page = { url: 'https://example.org/', videos: [] };
  assert.deepEqual(sourceOf(video({ src: 'https://c.example/f.mp4' }), 0, page, [hls], true),
    { kind: 'file', url: 'https://c.example/f.mp4', headers: {} });
});

test('limits: URL length, frames per tab, videos per frame', () => {
  const long = 'https://c.example/' + 'a'.repeat(MAX_URL) + '.m3u8';
  assert.deepEqual(addStream([], st(long, 1)), []);
  assert.equal(addStream([], st('https://c.example/a.m3u8', 1)).length, 1, 'control: a short URL is added');
  assert.equal(cleanVideo({ src: long }).src, null);
  assert.equal(cleanVideo({ src: 'https://c.example/f.mp4' }).src, 'https://c.example/f.mp4');
  assert.equal(cleanVideo({ src: 'blob:https://c.example/1' }).src, null);
  assert.equal(cleanFrame(long, []).url, '');
  assert.equal(cleanFrame('https://p.example/', []).url, 'https://p.example/');
  assert.equal(cleanFrame('https://p.example/', Array(80).fill({})).videos.length, 50);
  let frames = {};
  for (let i = 0; i < 60; i++) frames = putFrame(frames, i, { url: '', videos: [], hosts: [] });
  assert.equal(Object.keys(frames).length, MAX_FRAMES);
  assert.equal(putFrame(frames, 3, { url: 'x', videos: [], hosts: [] })[3].url, 'x', 'a known frame still updates');
});

test('L1: at most MAX_VIDEOS videos for the top frame and for the other frames, and no frame report larger than MAX_FRAME_BYTES', () => {
  const vids = (n) => Array.from({ length: n }, (_, i) => cleanVideo({ id: i }));
  let frames = {};
  for (let i = 0; i < MAX_FRAMES; i++) frames = putFrame(frames, i, { url: '', videos: vids(MAX_VIDEOS), hosts: [] });
  const total = (f) => Object.values(f).reduce((n, x) => n + x.videos.length, 0);
  assert.equal(frames[0].videos.length, MAX_VIDEOS);
  assert.equal(total(frames), 2 * MAX_VIDEOS);
  // A frame that reports again keeps its own room.
  assert.equal(putFrame(frames, 0, { url: '', videos: vids(MAX_VIDEOS), hosts: [] })[0].videos.length, MAX_VIDEOS);
  frames = putFrame({}, 1, { url: '', videos: vids(30), hosts: [] });
  frames = putFrame(frames, 2, { url: '', videos: vids(30), hosts: [] });
  assert.deepEqual([frames[1].videos.length, frames[2].videos.length], [25, 25], 'two frames of one site: equal parts');
  // Large titles: about 50 x 200 characters of 3 bytes in UTF-8 is more than 64 KiB.
  const big = { url: '', videos: vids(MAX_VIDEOS).map((v) => ({ ...v, title: '電'.repeat(200), src: 'https://a/' + 'x'.repeat(1000) })), hosts: [] };
  assert.ok(new TextEncoder().encode(JSON.stringify(big)).length > MAX_FRAME_BYTES);
  assert.deepEqual(putFrame({}, 0, big), {});
});

test('titles lose control and format characters; the row shows the punycode host', () => {
  assert.equal(cleanVideo({ title: 'A\u202Egnp.exe\u200B\u0007B' }).title, 'Agnp.exeB');
  assert.equal(cleanVideo({ title: 'Café 電影' }).title, 'Café 電影');
  // Cut by code points: 200 emoji stay whole.
  assert.equal(cleanVideo({ title: 'a' + '🎬'.repeat(300) }).title, 'a' + '🎬'.repeat(199));
  assert.equal(sourceHost('https://bücher.example/a.m3u8'), 'xn--bcher-kva.example');
  assert.equal(sourceHost('not a url'), '');
});

test('the title of a video in a player frame of the same site is the title of the tab', () => {
  const player = cleanVideo({ title: 'Dailymotion Video Player', ownTitle: false });
  const frame = 'https://geo.dailymotion.com/player.html';
  const tab = (title) => ({ title, url: 'https://www.dailymotion.com/video/x1' });
  assert.equal(withTitle(player, 7, frame, tab('The film')).title, 'The film');
  assert.equal(withTitle(player, 7, frame, tab('The next film')).title, 'The next film', 'the title at the time of use');
  for (const none of [undefined, '', ' \u200B']) assert.equal(withTitle(player, 7, frame, tab(none)).title, 'Dailymotion Video Player');
  assert.equal(withTitle(player, 0, frame, tab('The film')).title, 'Dailymotion Video Player', 'the top frame does not change');
  assert.equal(withTitle(cleanVideo({ title: 'Own', ownTitle: true }), 7, frame, tab('The film')).title, 'Own');
  // The limits of C2 also apply to the title of the tab, and nothing but the title changes.
  assert.equal(withTitle(player, 7, frame, tab('A\u202Egnp.exe\u0007' + 'x'.repeat(300))).title, 'Agnp.exe' + 'x'.repeat(192));
  assert.deepEqual(withTitle(player, 7, frame, tab('The film')), { ...player, title: 'The film' });
  assert.equal(cleanVideo({ ownTitle: 'yes' }).ownTitle, false);
});

test('a tab title that is the URL of the page does not count: it can hold a token', () => {
  const title = (tabTitle, url) => withTitle(cleanVideo({ title: 'Player' }), 7, url, { title: tabTitle, url }).title;
  const url = 'https://www.film.example/w?token=SECRET';
  for (const t of [
    'https://www.film.example/w?token=SECRET', 'www.film.example/w?token=SECRET', 'film.example/w?token=SECRET',
    'www.film.example:8443/?token=SECRET', 'www.film.example/電影 1/a b?token=SECRET', 'bücher.example/é?token=SECRET',
    `www.film.example/${'x'.repeat(300)}`, '\u200Ewww.film.example/w?token=SECRET', '[::1]/w?token=SECRET',
  ]) assert.equal(title(t, url), 'Player', t);
  assert.equal(title('nas/w?token=SECRET', 'http://nas/w?token=SECRET'), 'Player', 'a host name of one label');
  for (const t of ['The film 1/2', 'AC/DC live', 'Vol. 1/2', '電影第1集/共12集', '電影 / 完整版', 'Dr. Who: part 1/2', 'film.example'])
    assert.equal(title(t, url), t);
});

test('a video in a frame of another site keeps the title of its frame', () => {
  const embed = cleanVideo({ title: 'The film - YouTube', ownTitle: false });
  const title = (frame, url) => withTitle(embed, 7, frame, { title: 'An article', url }).title;
  for (const [frame, url] of [
    ['https://www.youtube.com/embed/x', 'https://news.example/a'],
    ['http://10.0.1.2/p', 'http://10.9.1.2/'], // the last two numbers of an IP address are no site
    ['http://[::1]/p', 'http://[::2]/'],
    ['http://a.localhost/p', 'http://localhost/'],
    ['', 'https://news.example/a'],
    ['https://www.youtube.com/embed/x', undefined],
    ['', undefined],
    ['https://www.youtube.com./embed/x', 'https://evil.com./a'],
  ]) assert.equal(title(frame, url), 'The film - YouTube', `${frame} in ${url}`);
  assert.equal(title('http://10.0.1.2:81/p', 'http://10.0.1.2/'), 'An article', 'control: the same IP address');
});

test('UT-DET-006: source order for each combination', () => {
  const stream = st('https://c.example/a.m3u8', 1);
  let n = 0;
  for (const youtube of [null, 'dQw4w9WgXcQ'])
    for (const drm of [false, true])
      for (const s of [null, stream])
        for (const direct of [null, 'https://c.example/f.mp4'])
          for (const captureOk of [false, true])
            for (const allowCapture of [false, true]) {
              const got = chooseSource({ youtube, drm, stream: s, direct, captureOk, allowCapture });
              const want = youtube ? 'youtube' : drm ? 'drm' : s ? 'hls' : direct ? 'file'
                : captureOk && allowCapture ? 'capture' : 'none';
              assert.equal(got.kind, want, JSON.stringify({ youtube, drm, s: !!s, direct, captureOk, allowCapture }));
              n++;
            }
  assert.equal(n, 64);
});

test('sourceOf takes the YouTube ID from the frame URL', () => {
  const frame = { url: 'https://www.youtube.com/embed/dQw4w9WgXcQ', videos: [] };
  assert.deepEqual(sourceOf(video(), 0, frame, [], true), { kind: 'youtube', id: 'dQw4w9WgXcQ' });
  const page = { url: 'https://example.org/', videos: [] };
  assert.equal(sourceOf(video({ src: 'https://c.example/f.mp4' }), 0, page, [], true).kind, 'file');
  assert.equal(sourceOf(video({ captureOk: false }), 0, page, [], true).kind, 'none');
});

test('UT-PRV-020: the header filter keeps only 4 names', () => {
  const got = filterHeaders([
    { name: 'cookie', value: 'sess=1' },
    { name: 'Cookie', value: 'second=2' },
    { name: 'REFERER', value: 'https://p.example/' },
    { name: 'Origin', value: 'https://p.example' },
    { name: 'User-Agent', value: 'UA' },
    { name: 'Authorization', value: 'Bearer x' },
    { name: 'X-Token', value: 'y' },
    { name: 'Accept', value: '*/*' },
    { name: 'Set-Cookie', value: 'z=1' },
    { name: 'Cookie2', value: 'w' },
    { name: 'Origin' },
  ]);
  assert.deepEqual(got, { Cookie: 'sess=1', Referer: 'https://p.example/', Origin: 'https://p.example', 'User-Agent': 'UA' });
  assert.deepEqual(filterHeaders(undefined), {});
  assert.deepEqual(filterHeaders([{ name: 'Accept', value: 'x' }]), {});
});

test('formatTime and logUrl', () => {
  assert.equal(formatTime(902), '15:02');
  assert.equal(formatTime(5), '0:05');
  assert.equal(formatTime(3723.9), '1:02:03');
  assert.equal(formatTime(-1), '0:00', 'F4: never a negative time');
  assert.equal(formatTime(NaN), '0:00');
  // L3: the origin only. A path can hold a token.
  assert.equal(logUrl('https://c.example/a.m3u8?token=secret'), 'https://c.example/…');
  assert.equal(logUrl('https://u:p@c.example:8443/tok3n/a.m3u8'), 'https://c.example:8443/…');
  assert.equal(logUrl('not a url'), '…');
});

test('UT-PRV-003: the other hosts of a frame report (ARCHITECTURE.md §7, C1)', () => {
  for (const ok of ['a.localhost', 'b.localhost', 'play.vhscdn.to', 'xn--bcher-kva.example', '1.2.3.example']) assert.equal(hostName(ok), ok, ok);
  for (const bad of ['127.0.0.1', '10.1.2.3', '0x7f.1', '192.168.1.1.', '[::1]', '::1', 'fe80::1', 'localhost', 'intranet',
    'A.Example', 'bücher.example', 'a..example', '-a.example', 'a.example:8080', 'a.example/x', '', 'x'.repeat(250) + '.com', 7, null]) {
    assert.equal(hostName(bad), null, String(bad));
  }
  assert.deepEqual(cleanHosts(['b.localhost', 'b.localhost', '127.0.0.1', 'a.localhost', 'c.localhost'], 'a.localhost'),
    ['b.localhost', 'c.localhost'], 'dedupe, no IP, own host dropped');
  const many = Array.from({ length: 30 }, (_, i) => `h${i}.example`);
  assert.equal(cleanHosts(many, '').length, MAX_HOSTS);
  assert.equal(MAX_HOSTS, 10);
  assert.deepEqual(cleanHosts('b.localhost', ''), [], 'not an array');
  assert.deepEqual(cleanFrame('https://p.example/', [], ['p.example', 'q.example'], 'p.example').hosts, ['q.example']);
  assert.deepEqual(cleanFrame('https://p.example/', []).hosts, []);
});

test('L4: the default selection prefers the top frame; cleanVideo clamps the size', () => {
  assert.equal(cleanVideo({ w: 1e12, h: -5, vh: Infinity }).w, MAX_SIZE);
  assert.equal(cleanVideo({ w: 1e12, h: -5 }).h, 0);
  const row = (frameId, w, paused = false, kind = 'hls') => ({ frameId, key: `${frameId}:${w}`, source: { kind }, video: cleanVideo({ w, h: w, paused }) });
  // A large video in an ad frame does not take the selection from the video of the top frame.
  assert.equal(defaultSelection([row(3, 1e9), row(0, 640)]), '0:640');
  assert.equal(defaultSelection([row(3, 1e9, true), row(0, 640, true)]), '0:640');
  // REQ-UI-001 control: in one frame, the largest video that plays.
  assert.equal(defaultSelection([row(0, 320), row(0, 640), row(0, 1280, true)]), '0:640');
  // Only frames of other sites: the largest video that plays.
  assert.equal(defaultSelection([row(3, 320), row(4, 640)]), '4:640');
  // A video that plays comes before a paused video of the top frame.
  assert.equal(defaultSelection([row(0, 640, true), row(3, 320)]), '3:320');
  assert.equal(defaultSelection([row(0, 640, false, 'drm')]), null);
});

test('UT-DET-003: a stream belongs to the document that requested it, not only to its frame ID', () => {
  const frame = (doc) => ({ url: 'https://good.example/', videos: [], hosts: [], ...doc });
  const source = (stream, doc) => sourceOf(video(), 7, frame(doc), [{ ...st('https://c.example/v.m3u8', 100, 7), ...stream }], false).kind;
  const good = 'https://good.example';
  assert.equal(source({ docId: 'A', origin: good }, { docId: 'A', origin: good }), 'hls', 'control: the same document');
  assert.equal(source({ docId: 'A', origin: good }, { docId: 'B', origin: good }), 'none', 'the page before in the same frame');
  // No documentId (Firefox before 153): the origin decides.
  assert.equal(source({ origin: 'https://evil.example' }, { origin: good }), 'none');
  assert.equal(source({ origin: good }, { origin: good }), 'hls');
  // A sandboxed frame has no origin of its own, and a request of a worker can have no documentId: no refusal.
  assert.equal(source({ origin: good }, { origin: 'null' }), 'hls');
  assert.equal(source({ origin: good }, { docId: 'B', origin: good }), 'hls');
  assert.equal(source({}, { docId: 'B', origin: good }), 'hls');
});

test('addStream: the same URL in two frames, and in the next document of a frame', () => {
  const url = 'https://c.example/v.m3u8';
  const a = { ...st(url, 1, 3), docId: 'A' };
  const other = { ...st(url, 2, 4), docId: 'X' };
  assert.deepEqual(addStream([a], other), [a, other], 'a frame that knows the URL of another frame does not take its stream');
  const b = { ...st(url, 5, 3), docId: 'B' };
  assert.deepEqual(addStream([a, other], b), [b, other], 'one entry for each frame, also after many reloads');
  assert.deepEqual(addStream([b], a), [b], 'a late entry of the old document does not come back');
  // A direct src takes the request of its own frame first: the Referer is of that frame.
  assert.equal(matchStream(video({ src: url }), 4, [a, other]), other);
  assert.equal(matchStream(video({ src: url }), 9, [a, other]), a);
});

test('a frame of one site cannot take the videos, the frames or the streams of another frame', () => {
  const vids = (n) => Array.from({ length: n }, (_, i) => cleanVideo({ id: i }));
  const ad = (i, n) => [i, { url: `https://a${i}.ad.example/`, origin: `https://a${i}.ad.example`, videos: vids(n), hosts: [] }];
  const player = { url: 'https://player.example/', origin: 'https://player.example', videos: vids(2), hosts: [] };
  const top = { url: 'https://page.example/', origin: 'https://page.example', videos: vids(1), hosts: [] };
  // One frame with all the videos, and many frames with one video each. They report first.
  for (const ads of [[ad(1, MAX_VIDEOS)], Array.from({ length: 80 }, (_, i) => ad(i + 1, 1))]) {
    let frames = {};
    for (const [id, f] of ads) frames = putFrame(frames, id, f);
    frames = putFrame(putFrame(frames, 900, player), 0, top);
    assert.equal(frames[0].videos.length, 1, 'the top frame');
    assert.equal(frames[900].videos.length, 2, 'the player frame');
    assert.ok(Object.keys(frames).length <= MAX_FRAMES);
    // The ads report again: nothing changes for the others.
    for (const [id, f] of ads) frames = putFrame(frames, id, f);
    assert.deepEqual([frames[0].videos.length, frames[900].videos.length], [1, 2]);
  }
  const of = (url, time, frameId, origin) => ({ ...st(url, time, frameId), origin });
  let list = [];
  for (let i = 0; i < 15; i++) list = addStream(list, of(`https://c.example/top${i}.m3u8`, i, 0, 'https://page.example'));
  list = addStream(list, of('https://c.example/master.m3u8', 20, 900, 'https://player.example'));
  list = addStream(list, of('https://c.example/media.m3u8', 21, 900, 'https://player.example'));
  // 100 playlists, each one from its own frame on its own host of the ad site.
  for (let i = 0; i < 100; i++) list = addStream(list, of(`https://x.example/${i}.m3u8`, 30 + i, i + 1, `https://a${i}.ad.example`));
  assert.equal(list.filter((s) => s.frameId === 0).length, 15);
  assert.equal(matchStream(video(), 900, list)?.url, 'https://c.example/master.m3u8');
  assert.equal(list.length, 15 + MAX_STREAMS);
});

test('addStream: a stream with no origin of its own counts for the site of its frame', () => {
  const frame = (url, origin) => ({ url, origin, videos: [], hosts: [] });
  const frames = { 900: frame('https://player.example/embed', 'null') };
  for (let i = 1; i <= 100; i++) frames[i] = frame('', `https://a${i}.ad.example`);
  // Chromium gives the initiator "null" for the requests of a sandboxed frame.
  const sandboxed = (url, time, frameId) => ({ ...st(url, time, frameId), origin: 'null' });
  let list = addStream([], sandboxed('https://c.example/master.m3u8', 1, 900), frames);
  for (let i = 1; i <= 100; i++) list = addStream(list, sandboxed(`https://x.example/${i}.m3u8`, 30 + i, i), frames);
  assert.equal(matchStream(video(), 900, list)?.url, 'https://c.example/master.m3u8');
  assert.equal(list.length, MAX_STREAMS);
});

test('UT-PRV-020: a header value longer than the limit of the host is not kept', () => {
  const max = 16 * 1024;
  assert.deepEqual(filterHeaders([{ name: 'Cookie', value: 'c'.repeat(max) }]), { Cookie: 'c'.repeat(max) });
  assert.deepEqual(filterHeaders([{ name: 'Cookie', value: 'c'.repeat(max + 1) }, { name: 'Referer', value: 'https://p.example/' }]), { Referer: 'https://p.example/' });
  assert.deepEqual(filterHeaders([{ name: 'Cookie', value: '電'.repeat(max / 2) }]), {}, 'bytes, not characters');
});

test('an http video of an https page is cast as https, as the browser requests it', () => {
  const url = (src, page, streams = [], origin) => sourceOf(video({ src }), 0, { url: page, origin, videos: [], hosts: [] }, streams, false).url;
  const film = 'http://cdn.example/film.mp4?token=1';
  const tls = 'https://cdn.example/film.mp4?token=1';
  assert.equal(url(film, 'https://p.example/'), tls);
  assert.equal(url(film, '', [], 'https://p.example'), tls, 'a page URL that is too long: its origin counts');
  assert.equal(url('http://cdn.example:8080/f.mp4', 'https://p.example/'), 'https://cdn.example:8080/f.mp4');
  // The browser keeps http for an IP address and in an http page.
  assert.equal(url('http://192.168.1.5/f.mp4', 'https://p.example/'), 'http://192.168.1.5/f.mp4');
  assert.equal(url('http://[fd00::5]/f.mp4', 'https://p.example/'), 'http://[fd00::5]/f.mp4');
  // Loopback names are trusted: the browser does not upgrade them.
  for (const h of ['localhost:8080', 'tv.localhost', 'localhost.', '127.0.0.1', '127.8.9.1']) assert.equal(url(`http://${h}/f.mp4`, 'https://p.example/'), `http://${h}/f.mp4`);
  assert.equal(url('http://notlocalhost/f.mp4', 'https://p.example/'), 'https://notlocalhost/f.mp4');
  assert.equal(url(film, 'http://p.example/'), film);
  // The request that webRequest saw wins, with its headers: HSTS on an http page, and http that the user allowed.
  const seen = (u) => [{ ...st(u, 1), headers: { Cookie: 'k=v' } }];
  assert.equal(url(film, 'http://p.example/', seen(tls)), tls);
  assert.equal(url(film, 'https://p.example/', seen(film)), film);
  assert.deepEqual(sourceOf(video({ src: film }), 0, { url: 'https://p.example/', videos: [], hosts: [] }, seen(tls), false).headers, { Cookie: 'k=v' });
});
