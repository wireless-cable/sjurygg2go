// Header filter (REQ-PRV-020): only these 4 request headers go to sjuryggd. Pure: no browser API.

const ALLOWED = new Map([
  ['cookie', 'Cookie'],
  ['referer', 'Referer'],
  ['origin', 'Origin'],
  ['user-agent', 'User-Agent'],
]);

export interface Header {
  name: string;
  value?: string;
}

/** Keeps Cookie, Referer, Origin and User-Agent (any case, the first one of each name). Drops all other headers. */
export function filterHeaders(list: Header[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { name, value } of list ?? []) {
    const canon = ALLOWED.get(name.toLowerCase());
    if (canon && value !== undefined && !(canon in out)) out[canon] = value;
  }
  return out;
}
