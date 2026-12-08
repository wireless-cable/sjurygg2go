// UT-DET-005: 13 good URL forms and 9 bad forms (REQ-DET-005).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { youtubeId } from '../src/shared/youtube.ts';

const ID = 'dQw4w9WgXcQ';

test('good forms give the video ID', () => {
  for (const url of [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?v=${ID}`,
    `http://www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/watch?feature=share&v=${ID}&t=42s`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?t=10`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube.com/embed/${ID}?autoplay=1&start=30`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://youtube.com/shorts/${ID}?feature=share`,
    `https://m.youtube.com/shorts/${ID}`,
  ]) {
    assert.equal(youtubeId(url), ID, url);
  }
});

test('bad forms give no ID', () => {
  for (const url of [
    'https://www.youtube.com/watch',
    'https://www.youtube.com/watch?v=short',
    `https://youtube.com.evil.example/watch?v=${ID}`,
    `https://www.youtube.com/channel/${ID}`,
    `javascript:alert('${ID}')`,
    `https://youtube.com@evil.example/watch?v=${ID}`,
    `https://www.youtube.com/watch?v=${ID}X`,
    `https://www.youtube.com./watch?v=${ID}`,
    'https://www.youtube.com/shorts/short',
  ]) {
    assert.equal(youtubeId(url), null, url);
  }
});
