/**
 * @fileoverview Code notation for tier 2. A useful suffix may omit a receiver
 * or a condition. Only the complete form participates in exact resolution.
 * @module services/search/code-notation
 */

import type { IndexRow } from './types.js';

/**
 * Navigator attributes returning the like-named interface, from Web IDL
 * (@webref/idl 3.88.3, including mixins). BCD records no return types:
 * serviceWorker returns ServiceWorkerContainer, storage returns StorageManager.
 */
const navigatorAttributes = new Set([
  'audioSession',
  'bluetooth',
  'clipboard',
  'devicePosture',
  'geolocation',
  'gpu',
  'hid',
  'ink',
  'keyboard',
  'mediaCapabilities',
  'mediaDevices',
  'mediaSession',
  'ml',
  'permissions',
  'presentation',
  'scheduling',
  'serial',
  'usb',
  'userActivation',
  'virtualKeyboard',
  'wakeLock',
  'windowControlsOverlay',
]);

/** Index actual selector spellings, including :host and :host() as distinct entries. */
export function cssNotation(row: IndexRow): string | undefined {
  // BCD records support for a selector argument separately from plain ::cue.
  if (row.bcd_key === 'css.selectors.cue.selector_argument') return '::cue()';
  if (!row.bcd_key || row.pathSegmentCount !== 3) return;
  if (row.bcd_key.startsWith('css.at-rules.'))
    return `@${row.bcd_key.slice('css.at-rules.'.length)}`;
  if (!row.bcd_key.startsWith('css.selectors.')) return;
  const description = row.key_description ?? row.description;
  const pseudo = description?.match(/(?:^|\()(:{1,2}[\w-]+(?:\(\))?)\)?$/)?.[1];
  if (pseudo) return pseudo;
  const slug = row.mdn_url?.split('/').at(-1);
  return slug?.startsWith(':') ? slug : undefined;
}

// Only the four CSS2 pseudo-elements allow the single-colon spelling.
const legacyPseudos = new Set([':before', ':after', ':first-line', ':first-letter']);

/** Read an at-rule or pseudo without treating its arguments as evidence for the bare key. */
export function cssMatch(query: string, index: ReadonlyMap<string, IndexRow>, discovery: boolean) {
  const exact = index.get(query);
  if (exact) return exact;
  if (query.startsWith('@')) {
    if (!discovery) return;
    const rule = /^@[-\w]+(?=[\s({])/.exec(query)?.[0];
    return rule ? index.get(rule) : undefined;
  }
  const token = /^:{1,2}[\w-]+/.exec(query)?.[0];
  if (!token) return;
  const rest = query.slice(token.length);
  if (!discovery && rest !== '' && rest !== '()') return;
  const name = legacyPseudos.has(token) ? `:${token}` : token;
  if (rest.startsWith('(')) {
    // BCD spells these two functional pseudo-elements without parentheses.
    if (name === '::part' || name === '::slotted') return index.get(name);
    return index.get(`${name}()`);
  }
  return index.get(name) ?? (discovery ? index.get(`${name}()`) : undefined);
}

/**
 * Compare from the end, once per last-segment candidate. A full match
 * always wins. Only dotted chains may discard a prefix for discovery.
 */
export function suffixMatches(
  query: string,
  segments: string[],
  candidates: { row: IndexRow; segments: string[] }[],
  keys: ReadonlyMap<string, IndexRow>,
  discovery: boolean,
) {
  const dotted = /^[\w-]+(?:\.[\w-]+){2,}(?:\(\))?$/.test(query);
  const parts = dotted ? query.replace(/\(\)$/, '').split('.') : [];
  const property = parts.at(-2);
  // BCD also indexes events and subfeatures like type_text-html under each interface.
  const navigator =
    property !== undefined &&
    navigatorAttributes.has(property) &&
    /^[a-zA-Z][a-zA-Z0-9]*$/.test(parts.at(-1) ?? '') &&
    parts.at(-3) === 'navigator' &&
    (parts.length === 3 ||
      (parts.length === 4 &&
        (parts[0] === 'window' || parts[0] === 'self') &&
        keys.has('api.Window.navigator'))) &&
    keys.has(`api.Navigator.${property}`);
  let longest = 2;
  const matches: IndexRow[] = [];
  for (const candidate of candidates) {
    if (query.endsWith(';') && !candidate.row.bcd_key?.startsWith('css.properties.')) continue;
    const path = candidate.segments;
    let count = 0;
    while (
      count < path.length &&
      count < segments.length &&
      path.at(-1 - count) === segments.at(-1 - count)
    )
      count++;
    if (count < longest) continue;
    if (
      count < segments.length &&
      !(discovery && dotted) &&
      !(navigator && count === 2 && path.length === 3 && path[0] === 'api')
    )
      continue;
    if (count > longest) {
      matches.length = 0;
      longest = count;
    }
    matches.push(candidate.row);
  }
  return matches;
}
