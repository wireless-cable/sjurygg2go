// YouTube video ID from a page URL or an embed URL (REQ-DET-005). Pure: no browser API.

const ID = /^[A-Za-z0-9_-]{11}$/;
const WATCH_HOSTS = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com']);
const EMBED_HOSTS = new Set(['www.youtube.com', 'youtube.com', 'www.youtube-nocookie.com', 'youtube-nocookie.com']);

export function youtubeId(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const parts = url.pathname.split('/');
  let id: string | null | undefined;
  if (url.hostname === 'youtu.be') id = parts[1];
  else if (WATCH_HOSTS.has(url.hostname) && url.pathname === '/watch') id = url.searchParams.get('v');
  else if (WATCH_HOSTS.has(url.hostname) && parts[1] === 'shorts') id = parts[2];
  else if (EMBED_HOSTS.has(url.hostname) && parts[1] === 'embed') id = parts[2];
  return id && ID.test(id) ? id : null;
}
