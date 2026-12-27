// Header filter (REQ-PRV-020): only these 4 request headers go to sjuryggd. Pure: no browser API.

const ALLOWED = new Map([
  ['cookie', 'Cookie'],
  ['referer', 'Referer'],
  ['origin', 'Origin'],
  ['user-agent', 'User-Agent'],
]);

/** Longest header value, in bytes, as in the host: a longer one can never be cast. A page chooses the size of its own
 * cookies, and storage.session has a quota. */
export const MAX_HEADER_VALUE = 16 * 1024;

export interface Header {
  name: string;
  value?: string;
}

/** Keeps Cookie, Referer, Origin and User-Agent (any case, the first one of each name) up to MAX_HEADER_VALUE. Drops
 * all other headers. */
export function filterHeaders(list: Header[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { name, value } of list ?? []) {
    const canon = ALLOWED.get(name.toLowerCase());
    if (canon && value !== undefined && !(canon in out) && new TextEncoder().encode(value).length <= MAX_HEADER_VALUE) out[canon] = value;
  }
  return out;
}
