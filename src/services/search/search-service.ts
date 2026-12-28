/**
 * @fileoverview Search service — one in-memory row per searchable entity (every
 * BCD leaf plus every web-features entry that owns no BCD keys), ranked in six
 * named tiers with a `matched_on` echo rather than a composite score, and
 * filterable by namespace, Baseline state, web-features group, and snapshot.
 * @module services/search/search-service
 */

import { type BaselineService, getBaselineService } from '@/services/baseline/baseline-service.js';
import type { BaselineState } from '@/services/baseline/types.js';
import { getBcdService } from '@/services/bcd/bcd-service.js';
import { getTargetsService } from '@/services/targets/targets-service.js';
import { cssMatch, cssNotation, suffixMatches } from './code-notation.js';
import { groupsFor } from './feature-groups.js';
import type { IndexRow, MatchedOn, SearchFilters, SearchHit } from './types.js';

export { normalizeBcdText as stripTags } from '@/services/bcd/bcd-text.js';

/** Namespace ordering used as a within-tier tiebreak. */
const NAMESPACE_PRIORITY = [
  'api',
  'css',
  'javascript',
  'html',
  'http',
  'svg',
  'mathml',
  'webassembly',
  'manifests',
  'mediatypes',
  'webdriver',
  'webextensions',
];

/** Baseline ordering used as a within-tier tiebreak. */
const BASELINE_PRIORITY: Record<BaselineState, number> = {
  widely: 0,
  newly: 1,
  limited: 2,
  not_mapped: 3,
};

/**
 * Normalize text for both the index and the query: split camelCase, lowercase,
 * drop punctuation except `-` (`<` and `>` included, so `<dialog>` keeps
 * `dialog`), then split on whitespace and dots. Markup is stripped only from
 * BCD descriptions during BCD ingestion, before they reach this function. The
 * index widens these tokens further with `indexTokens`; a query uses them as-is.
 */
export function tokenize(value: string): string[] {
  const camelSplit = value.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  const cleaned = camelSplit.toLowerCase().replace(/[^a-z0-9\s.-]/g, ' ');
  return cleaned.split(/[\s.]+/).filter(Boolean);
}

/** Fewest characters a singular reading may keep, at index time and at query time. */
const MIN_READING_LENGTH = 3;

/** Fewest characters a query token needs before it gets singular readings. */
const MIN_PLURAL_LENGTH = 4;

/** Endings that look plural but usually are not (`class`, `status`, `axis`). */
const NON_PLURAL_ENDINGS = ['ss', 'us', 'is'];

/** Endings whose plural adds `es` rather than `s` (`boxes`, `matches`). */
const ES_PLURAL_ENDINGS = ['ses', 'xes', 'zes', 'ches', 'shes'];

/** The `-y` reading of an `-ies` word (`queries` → `query`), when it keeps three characters. */
function iesReading(word: string): string | undefined {
  if (!word.endsWith('ies')) return;
  const reading = `${word.slice(0, -3)}y`;
  return reading.length >= MIN_READING_LENGTH ? reading : undefined;
}

/**
 * Tokenize a field for the index: every `tokenize` token, plus the parts of a
 * hyphenated token (`custom-property` → `custom`, `property`), plus the `-y`
 * reading of every `-ies` word among them (`queries` → `query`), appended after
 * the `tokenize` tokens. A singular query then reaches an `-ies` plural by plain
 * substring, and a plural query's singular reading has a whole token to equal.
 */
export function indexTokens(value: string): string[] {
  const tokens = tokenize(value);
  const extra: string[] = [];
  for (const token of tokens) {
    const reading = iesReading(token);
    if (reading !== undefined) extra.push(reading);
    if (!token.includes('-')) continue;
    for (const part of token.split('-')) {
      if (part === '') continue;
      extra.push(part);
      const partReading = iesReading(part);
      if (partReading !== undefined) extra.push(partReading);
    }
  }
  return extra.length === 0 ? tokens : tokens.concat(extra);
}

/**
 * Singular readings of a plural-looking query token: `-ies` → `-y`,
 * `-(s|x|z|ch|sh)es` → drop `es`, and drop `s`, each kept only at three or
 * more characters. Only tokens of four or more characters ending in `s`, and
 * not in `ss`, `us`, or `is`, have any.
 */
export function singularReadings(token: string): string[] {
  if (token.length < MIN_PLURAL_LENGTH || !token.endsWith('s')) return [];
  if (NON_PLURAL_ENDINGS.some((ending) => token.endsWith(ending))) return [];
  const readings = new Set<string>();
  const ies = iesReading(token);
  if (ies !== undefined) readings.add(ies);
  if (ES_PLURAL_ENDINGS.some((ending) => token.endsWith(ending))) readings.add(token.slice(0, -2));
  readings.add(token.slice(0, -1));
  return [...readings].filter((reading) => reading.length >= MIN_READING_LENGTH);
}

/**
 * A query token with its singular readings and their length range, computed
 * once per query; the range skips the equality test on field tokens that
 * cannot equal any reading.
 */
interface QueryTerm {
  maxReading: number;
  minReading: number;
  readings: string[];
  token: string;
}

/** Pair a query token with its singular readings (an empty range when it has none). */
function queryTerm(token: string): QueryTerm {
  const readings = singularReadings(token);
  const lengths = readings.map((reading) => reading.length);
  return {
    token,
    readings,
    minReading: Math.min(...lengths),
    maxReading: Math.max(...lengths),
  };
}

/**
 * Split a query into the path segments the `path_suffix` tier compares against
 * a BCD key: lowercase, drop a trailing `()`, split on `.`, `:`, and whitespace,
 * and drop a `prototype` segment sitting between two others, so
 * `Array.prototype.at()` and `display: grid` read as `array.at` and `display.grid`.
 */
export function querySegments(value: string): string[] {
  const text = value.trim();
  const declaration = /^[\w-]+\s*:\s*[\w-]+\s*;$/.test(text);
  const segments = (declaration ? text.slice(0, -1) : text)
    .replace(/\(\)$/, '')
    .toLowerCase()
    .split(/[\s.:]+/)
    .filter(Boolean);
  return segments.filter(
    (segment, index) => segment !== 'prototype' || index === 0 || index === segments.length - 1,
  );
}

/** Fewest query segments the `path_suffix` tier accepts; one segment is shared too widely. */
const MIN_SUFFIX_SEGMENTS = 2;

/**
 * True when every query term matches some token of the field: the field token
 * contains the query token, or equals one of its singular readings. A reading
 * never matches as a substring.
 */
function containsAll(fieldTokens: string[], terms: QueryTerm[]): boolean {
  if (fieldTokens.length === 0) return false;
  for (const { token, readings, minReading, maxReading } of terms) {
    let matched = false;
    for (const fieldToken of fieldTokens) {
      if (
        fieldToken.includes(token) ||
        (fieldToken.length >= minReading &&
          fieldToken.length <= maxReading &&
          readings.includes(fieldToken))
      ) {
        matched = true;
        break;
      }
    }
    if (!matched) return false;
  }
  return true;
}

function addToIndex<T>(index: Map<string, T[]>, key: string, value: T): void {
  const bucket = index.get(key);
  if (bucket) bucket.push(value);
  else index.set(key, [value]);
}

/** Ranked, filterable index over every searchable entity. */
export class SearchService {
  private readonly rows: IndexRow[];
  private readonly baseline: BaselineService;
  private readonly byBcdKey = new Map<string, IndexRow>();
  private readonly byFeatureId = new Map<string, IndexRow[]>();
  private readonly exactNames = new Map<string, IndexRow[]>();
  private readonly css = new Map<string, IndexRow>();
  /** Rows keyed by the lowercased last segment of their BCD key, with the whole key's segments. */
  private readonly byLastSegment = new Map<string, { row: IndexRow; segments: string[] }[]>();

  constructor(rows: IndexRow[], baseline: BaselineService) {
    this.baseline = baseline;
    this.rows = rows;
    for (const row of rows) {
      if (row.bcd_key !== undefined) {
        this.byBcdKey.set(row.bcd_key, row);
        const spelling = cssNotation(row);
        if (spelling) this.css.set(spelling.toLowerCase(), row);
        const segments = row.bcd_key.toLowerCase().split('.');
        const last = segments[segments.length - 1] as string;
        addToIndex(this.byLastSegment, last, { row, segments });
      }
      if (row.baseline_id !== undefined) {
        addToIndex(this.byFeatureId, row.baseline_id, row);
      }
      for (const label of [row.name, row.caniuse_title]) {
        if (label !== undefined) addToIndex(this.exactNames, label.toLowerCase(), row);
      }
    }
    // Shared keys retain one owner for their fields and filters, but belong to every declaring id.
    for (const [id, entry] of Object.entries(baseline.features)) {
      if (entry.kind !== 'feature') continue;
      for (const key of entry.compat_features ?? []) {
        const row = this.byBcdKey.get(key);
        if (row && row.baseline_id !== id) addToIndex(this.byFeatureId, id, row);
      }
    }
  }

  /** Number of searchable entities in the index. */
  get size(): number {
    return this.rows.length;
  }

  /** Visit tiers in priority order, stopping after indexed matches unless given token terms. */
  private matches(trimmed: string, filters: SearchFilters, terms?: QueryTerm[]): SearchHit[] {
    const best = new Map<IndexRow, SearchHit>();
    const consider = (row: IndexRow, tier: number, matchedOn: MatchedOn): void => {
      if (best.has(row)) return;
      if (filters.namespace !== undefined && row.namespace !== filters.namespace) return;
      if (filters.baseline !== undefined && row.baseline_state !== filters.baseline) return;
      if (filters.group !== undefined && !row.groups.includes(filters.group)) return;
      if (filters.snapshot !== undefined && !row.snapshots.includes(filters.snapshot)) return;
      best.set(row, { row, tier, matched_on: matchedOn });
    };

    const exactKeyRow = this.byBcdKey.get(trimmed);
    if (exactKeyRow) consider(exactKeyRow, 1, 'bcd_key');

    const lower = trimmed.toLowerCase();
    const alias = this.baseline.caniuseTarget(lower);
    const redirects = this.baseline.redirectTargets(lower);
    const redirect = redirects.length === 1 ? redirects[0] : undefined;
    const id = redirect ?? alias ?? lower;
    for (const row of this.byFeatureId.get(id) ?? []) {
      consider(row, 1, alias === undefined ? 'baseline_id' : 'caniuse_id');
    }
    for (const row of this.exactNames.get(lower) ?? []) {
      consider(row, 2, row.name?.toLowerCase() === lower ? 'name' : 'caniuse_title');
    }

    if (lower.startsWith('@') || lower.startsWith(':')) {
      const row = cssMatch(lower, this.css, terms !== undefined);
      if (row) consider(row, 2, 'path_suffix');
    } else {
      const segments = querySegments(trimmed);
      const candidates = this.byLastSegment.get(segments.at(-1) ?? '');
      if (segments.length >= MIN_SUFFIX_SEGMENTS && candidates) {
        for (const row of suffixMatches(
          trimmed,
          segments,
          candidates,
          this.byBcdKey,
          terms !== undefined,
        ))
          consider(row, 2, 'path_suffix');
      }
    }

    if (!terms) return [...best.values()];
    for (const row of this.rows) {
      if (containsAll(row.nameTokens, terms)) {
        consider(row, 3, 'name');
        continue;
      }
      if (containsAll(row.lastSegmentTokens, terms)) {
        consider(row, 4, 'path_segment');
        continue;
      }
      if (
        containsAll(row.descriptionTokens, terms) ||
        (row.keyDescriptionTokens && containsAll(row.keyDescriptionTokens, terms))
      ) {
        consider(row, 5, 'description');
        continue;
      }
      if (containsAll(row.caniuseTitleTokens, terms)) {
        consider(row, 5, 'caniuse_title');
        continue;
      }
      if (containsAll(row.pathTokens, terms)) consider(row, 6, 'path_tokens');
    }

    return [...best.values()];
  }

  /** Return the strongest exact matches without scanning the token fields. */
  exactMatches(query: string): IndexRow[] {
    const trimmed = query.trim();
    if (tokenize(trimmed).length === 0) return [];
    const hits = this.matches(trimmed, {});
    // Exact labels outrank suffixes from other entities, e.g. window.external.
    const tier = hits.filter((hit) => hit.tier === hits[0]?.tier);
    const labels = tier.filter((hit) => hit.matched_on !== 'path_suffix');
    return (labels.length > 0 ? labels : tier).map((hit) => hit.row);
  }

  /** Rank indexed hits and wider token matches, keeping each row's strongest field. */
  rank(query: string, filters: SearchFilters): SearchHit[] {
    const trimmed = query.trim();
    const queryTokens = tokenize(trimmed);
    if (queryTokens.length === 0) return [];
    return this.matches(trimmed, filters, queryTokens.map(queryTerm)).sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      const aOwn = namesFeature(a);
      const bOwn = namesFeature(b);
      if (aOwn !== bOwn) return aOwn ? -1 : 1;
      if (a.row.pathSegmentCount !== b.row.pathSegmentCount) {
        return a.row.pathSegmentCount - b.row.pathSegmentCount;
      }
      if (aOwn) {
        const aGlobal = a.row.bcd_key?.startsWith('html.global_attributes.');
        const bGlobal = b.row.bcd_key?.startsWith('html.global_attributes.');
        if (aGlobal !== bGlobal) return aGlobal ? -1 : 1;
      }
      const namespaceDelta = namespaceRank(a.row.namespace) - namespaceRank(b.row.namespace);
      if (namespaceDelta !== 0) return namespaceDelta;
      const baselineDelta =
        BASELINE_PRIORITY[a.row.baseline_state] - BASELINE_PRIORITY[b.row.baseline_state];
      if (baselineDelta !== 0) return baselineDelta;
      return (a.row.bcd_key ?? a.row.baseline_id ?? '').localeCompare(
        b.row.bcd_key ?? b.row.baseline_id ?? '',
      );
    });
  }
}

/** For exact feature ids and names, prefer the feature's own key over related APIs. */
function namesFeature({ tier, matched_on, row }: SearchHit): boolean {
  return (
    tier <= 2 &&
    (matched_on === 'baseline_id' || matched_on === 'caniuse_id' || matched_on === 'name') &&
    row.baseline_id !== undefined &&
    row.bcd_key?.endsWith(`.${row.baseline_id}`) === true
  );
}

/** Position of a namespace in the fixed priority list; unknown namespaces sort last. */
function namespaceRank(namespace: string | undefined): number {
  if (namespace === undefined) return NAMESPACE_PRIORITY.length;
  const index = NAMESPACE_PRIORITY.indexOf(namespace);
  return index === -1 ? NAMESPACE_PRIORITY.length : index;
}

let servicePromise: Promise<SearchService> | undefined;

/** Build the row set from the three data services exactly once per process. */
async function loadSearchService(): Promise<SearchService> {
  const [bcd, baseline, targets] = await Promise.all([
    getBcdService(),
    getBaselineService(),
    getTargetsService(),
  ]);

  const titleFor = (featureId: string | undefined): string | undefined => {
    if (featureId === undefined) return undefined;
    for (const caniuseId of baseline.caniuseIds(featureId)) {
      const title = targets.caniuseTitle(caniuseId);
      if (title !== undefined) return title;
    }
    return undefined;
  };

  const rows: IndexRow[] = [];

  for (const [key, leaf] of bcd.entries()) {
    const owner = baseline.keyOwner(key);
    const featureId = owner?.featureId ?? bcd.webFeatureTags(leaf)[0];
    const feature = featureId === undefined ? undefined : baseline.feature(featureId);
    const description = feature?.description ?? leaf.description;
    const caniuseTitle = titleFor(featureId);
    const segments = key.split('.');
    rows.push({
      bcd_key: key,
      ...(featureId === undefined ? {} : { baseline_id: featureId }),
      ...(feature?.name === undefined ? {} : { name: feature.name }),
      ...(description === undefined ? {} : { description }),
      ...(leaf.description === undefined || leaf.description === description
        ? {}
        : {
            key_description: leaf.description,
            keyDescriptionTokens: indexTokens(leaf.description),
          }),
      ...(caniuseTitle === undefined ? {} : { caniuse_title: caniuseTitle }),
      ...(leaf.mdn_url === undefined ? {} : { mdn_url: leaf.mdn_url }),
      baseline_state: baseline.baselineForKey(key).state,
      namespace: segments[0] as string,
      pathSegmentCount: segments.length,
      nameTokens: feature?.name === undefined ? [] : indexTokens(feature.name),
      descriptionTokens: description === undefined ? [] : indexTokens(description),
      caniuseTitleTokens: caniuseTitle === undefined ? [] : indexTokens(caniuseTitle),
      lastSegmentTokens: indexTokens(segments[segments.length - 1] as string),
      pathTokens: indexTokens(key),
      groups: groupsFor(baseline, feature),
      snapshots: [...(feature?.snapshot ?? [])],
    });
  }

  for (const [id, entry] of Object.entries(baseline.features)) {
    if (entry.kind !== 'feature' || entry.compat_features?.length) continue;
    const caniuseTitle = titleFor(id);
    rows.push({
      baseline_id: id,
      name: entry.name,
      description: entry.description,
      ...(caniuseTitle === undefined ? {} : { caniuse_title: caniuseTitle }),
      baseline_state: baseline.baselineForFeature(id)?.state ?? 'not_mapped',
      pathSegmentCount: 1,
      nameTokens: indexTokens(entry.name),
      descriptionTokens: indexTokens(entry.description),
      caniuseTitleTokens: caniuseTitle === undefined ? [] : indexTokens(caniuseTitle),
      lastSegmentTokens: indexTokens(id),
      pathTokens: indexTokens(id),
      groups: groupsFor(baseline, entry),
      snapshots: [...(entry.snapshot ?? [])],
    });
  }

  return new SearchService(rows, baseline);
}

/** Promise-memoized accessor — the first caller pays the index build. */
export function getSearchService(): Promise<SearchService> {
  servicePromise ??= loadSearchService();
  return servicePromise;
}
