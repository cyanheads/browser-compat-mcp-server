/**
 * @fileoverview Tests for browsercompat_search_features — the worked
 * "container query" limit-3 example, zero-hit notices per filter combo,
 * truncation and offset paging, the group and snapshot filters and their
 * errors, dotted and tag-shaped queries, and both output surfaces.
 * @module tests/tools/browsercompat-search-features.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { browsercompatSearchFeatures } from '@/mcp-server/tools/definitions/browsercompat-search-features.tool.js';
import { getSearchService } from '@/services/search/search-service.js';

async function run(input: {
  query: string;
  namespace?: string;
  baseline?: string;
  group?: string;
  snapshot?: string;
  limit?: number;
  offset?: number;
}) {
  const ctx = createMockContext({ errors: browsercompatSearchFeatures.errors });
  const parsed = browsercompatSearchFeatures.input.parse(input);
  return { ctx, result: await browsercompatSearchFeatures.handler(parsed, ctx) };
}

describe('browsercompat_search_features — worked example: "container query" limit 3', () => {
  it('returns exactly 3 ranked matches, best first', async () => {
    const { result } = await run({ query: 'container query', limit: 3 });
    expect(result.results).toHaveLength(3);
    expect(result.results[0]).toMatchObject({
      bcd_key: 'api.CSSContainerRule',
      baseline_id: 'container-queries',
      name: 'Container queries (size)',
      baseline_state: 'widely',
      matched_on: 'name',
    });
    expect(result.results[0]?.support_summary).toContain('Chrome 105');
  });

  it('matches the singular query on the plural feature name in both output surfaces', async () => {
    const response = await runToolContract(browsercompatSearchFeatures, {
      query: 'container query',
      limit: 3,
    });
    expect(response.structuredContent).toMatchObject({
      totalCount: 30,
      results: [
        { bcd_key: 'api.CSSContainerRule', matched_on: 'name' },
        { bcd_key: 'api.CSSContainerRule.containerName', matched_on: 'name' },
        { bcd_key: 'api.CSSContainerRule.containerQuery', matched_on: 'name' },
      ],
    });
    const text = response.content.map((block) => (block as { text: string }).text).join('\n');
    expect(text).toContain('bcd_key api.CSSContainerRule · baseline_id container-queries');
    expect(text).toContain('**matched_on:** name');
    expect(text).not.toContain('**matched_on:** path_segment');
    expect(text).toContain('**30 total**');
  });

  it('reports the truncation trailer in enrichment since matches exceed limit', async () => {
    const { ctx } = await run({ query: 'container query', limit: 3 });
    expect(getEnrichment(ctx).truncated).toBe(true);
    expect(getEnrichment(ctx).shown).toBe(3);
    expect(getEnrichment(ctx).cap).toBe(3);
    expect(getEnrichment(ctx).totalCount as number).toBeGreaterThan(3);
  });

  it('conforms to the declared output schema', async () => {
    const { result } = await run({ query: 'container query', limit: 3 });
    expect(result).toEqual(expect.schemaMatching(browsercompatSearchFeatures.output));
  });
});

describe('browsercompat_search_features — filters', () => {
  it('namespace filter restricts results to that subtree', async () => {
    const { result } = await run({ query: ':has()', namespace: 'css' });
    expect(result.results.length).toBeGreaterThan(0);
    expect(result.results[0]?.bcd_key).toMatch(/^css\./);
  });

  it('baseline filter restricts results to that Baseline state', async () => {
    const { result } = await run({ query: 'has', baseline: 'widely', limit: 50 });
    for (const item of result.results) expect(item.baseline_state).toBe('widely');
  });

  it('does not populate truncated when results fit within limit', async () => {
    const { ctx } = await run({ query: 'css.selectors.has', limit: 10 });
    expect(getEnrichment(ctx).truncated).toBeUndefined();
  });
});

describe('browsercompat_search_features — zero-hit notices (per filter combo)', () => {
  it('counts unfiltered results across every page', async () => {
    const response = await runToolContract(browsercompatSearchFeatures, {
      query: 'fromAsync',
      limit: 1,
    });
    expect(response.structuredContent).toMatchObject({ totalCount: 8, nextOffset: 1 });
    expect(contentText(response)).toContain('**8 total**');
  });

  it.each([
    { namespace: 'mathml' },
    { baseline: 'not_mapped' },
    { group: 'selectors' },
    { snapshot: 'ecmascript-2023' },
  ] as const)('gives query guidance for a global miss under %o', async (filters) => {
    const response = await runToolContract(browsercompatSearchFeatures, {
      query: 'zzzqqqxx',
      ...filters,
    });
    expect(response.structuredContent).toMatchObject({
      results: [],
      totalCount: 0,
      appliedFilters: filters,
      noMatchNotice: expect.stringContaining('No feature matched "zzzqqqxx"'),
    });
    expect(contentText(response)).toContain('No feature matched "zzzqqqxx"');
    expect(contentText(response)).not.toContain('Re-run without');
  });

  it('unfiltered zero hits echoes the query and points at list_reference', async () => {
    const { ctx, result } = await run({ query: 'zzzznomatch12345' });
    expect(result.results).toEqual([]);
    const notice = getEnrichment(ctx).noMatchNotice as string | undefined;
    expect(notice).toContain('zzzznomatch12345');
    expect(notice).toContain('browsercompat_list_reference');
  });

  it('a zero-hit result is a success, not an error', async () => {
    const { result } = await run({ query: 'zzzznomatch12345' });
    expect(result).toEqual({ results: [] });
  });
});

describe('browsercompat_search_features — enrichment', () => {
  it('appliedFilters is populated only when namespace or baseline was set', async () => {
    const { ctx: withFilters } = await run({ query: 'has', namespace: 'css', baseline: 'widely' });
    expect(getEnrichment(withFilters).appliedFilters).toEqual({
      namespace: 'css',
      baseline: 'widely',
    });

    const { ctx: withoutFilters } = await run({ query: 'has' });
    expect(getEnrichment(withoutFilters).appliedFilters).toBeUndefined();
  });

  it('renders totalCount, truncation, and filters in the content[] trailer as well as structuredContent', async () => {
    const response = await runToolContract(browsercompatSearchFeatures, {
      query: 'display',
      namespace: 'css',
      limit: 2,
    });
    expect(response.structuredContent).toMatchObject({
      totalCount: 359,
      truncated: true,
      shown: 2,
      cap: 2,
      appliedFilters: { namespace: 'css' },
    });
    const text = response.content.map((block) => (block as { text: string }).text).join('\n');
    expect(text).toContain('# 2 matches');
    expect(text).toContain('**Filters:** namespace css');
    expect(text).toContain('**359 total**');
    expect(text).toContain('**truncated:** true');
    expect(text).toContain('**shown:** 2');
    expect(text).toContain('**cap:** 2');
  });

  it('always echoes data_version and totalCount (matches across every page)', async () => {
    const { ctx } = await run({ query: 'has', limit: 1 });
    expect(getEnrichment(ctx).data_version).toMatchObject({ bcd: '8.1.14' });
    expect(typeof getEnrichment(ctx).totalCount).toBe('number');
  });
});

describe('browsercompat_search_features — errors (invalid_query)', () => {
  it('rejects a punctuation-only query that normalizes to zero tokens', async () => {
    const ctx = createMockContext({ errors: browsercompatSearchFeatures.errors });
    const input = browsercompatSearchFeatures.input.parse({ query: '!!!' });
    await expect(browsercompatSearchFeatures.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_query' },
    });
  });

  it('rejects a whitespace-only query at the handler boundary', async () => {
    const ctx = createMockContext({ errors: browsercompatSearchFeatures.errors });
    const input = browsercompatSearchFeatures.input.parse({ query: '   .   ' });
    await expect(browsercompatSearchFeatures.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_query' },
    });
  });

  it('rejects an empty query without filters at the handler boundary', async () => {
    const response = await runToolContract(browsercompatSearchFeatures, { query: '' });
    expect(response.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_query' } },
    });
    expect(contentText(response)).toContain('invalid_query');
  });

  it('rejects a query over 100 characters at the schema boundary', () => {
    expect(browsercompatSearchFeatures.input.safeParse({ query: 'a'.repeat(101) }).success).toBe(
      false,
    );
  });

  it('defaults limit to 10 when omitted', () => {
    const parsed = browsercompatSearchFeatures.input.parse({ query: 'x' });
    expect(parsed.limit).toBe(10);
  });
});

describe('browsercompat_search_features — limit is the page size, up to 1000 (#40)', () => {
  /**
   * One assembled page, with the ranked keys it should hold read from the search
   * index itself. Match counts are for BCD 8.1.14, web-features 3.51.0, and
   * caniuse-lite 1.0.30001835: "has" 457, "a" 21,322.
   */
  async function page(query: string, paging: { limit?: number; offset?: number }) {
    const response = await runToolContract(browsercompatSearchFeatures, { query, ...paging });
    expect(response.isError).not.toBe(true);
    const ranked = (await getSearchService()).rank(query, {});
    const offset = paging.offset ?? 0;
    const output = browsercompatSearchFeatures.output.parse(response.structuredContent);
    const text = contentText(response);
    return {
      total: ranked.length,
      structured: response.structuredContent as Record<string, unknown>,
      keys: output.results.map((row) => row.bcd_key ?? row.baseline_id),
      expected: ranked
        .slice(offset, offset + (paging.limit ?? 10))
        .map((hit) => hit.row.bcd_key ?? hit.row.baseline_id),
      headings: text.split('\n').filter((line) => line.startsWith('## ')).length,
      text,
    };
  }

  it('limit 51 on "has" returns 51 rows with shown, cap, and nextOffset 51, on both surfaces', async () => {
    const result = await page('has', { limit: 51 });
    expect(result.total).toBe(457);
    expect(result.keys).toHaveLength(51);
    expect(result.keys).toEqual(result.expected);
    expect(result.structured).toMatchObject({
      totalCount: 457,
      truncated: true,
      shown: 51,
      cap: 51,
      nextOffset: 51,
    });
    expect(result.headings).toBe(51);
    expect(result.text).toContain('# 51 matches');
    expect(result.text).toContain('**cap:** 51');
    expect(result.text).toContain('**nextOffset:** 51');
  });

  it('limit 1000 on "has" returns all 457 matches with no continuation, on both surfaces', async () => {
    const result = await page('has', { limit: 1000 });
    expect(result.keys).toHaveLength(457);
    expect(result.keys).toEqual(result.expected);
    expect(result.structured).toMatchObject({ totalCount: 457 });
    for (const field of ['truncated', 'shown', 'cap', 'nextOffset', 'offsetNotice']) {
      expect(result.structured).not.toHaveProperty(field);
    }
    expect(result.headings).toBe(457);
    expect(result.text).toContain('# 457 matches');
  });

  it('limit 1000 on "a" returns 1000 rows with nextOffset 1000, on both surfaces', async () => {
    const result = await page('a', { limit: 1000 });
    expect(result.total).toBe(21_322);
    expect(result.keys).toHaveLength(1000);
    expect(result.keys).toEqual(result.expected);
    expect(result.structured).toMatchObject({
      totalCount: 21_322,
      truncated: true,
      shown: 1000,
      cap: 1000,
      nextOffset: 1000,
    });
    expect(result.headings).toBe(1000);
    expect(result.text).toContain('**nextOffset:** 1000');
  });

  it('a last short page at limit 1000 returns the remainder with no continuation', async () => {
    const result = await page('has', { limit: 1000, offset: 400 });
    expect(result.keys).toHaveLength(57);
    expect(result.keys).toEqual(result.expected);
    expect(result.structured).not.toHaveProperty('nextOffset');
    expect(result.structured).not.toHaveProperty('truncated');
    expect(result.headings).toBe(57);
  });

  it('an offset at the end at limit 1000 returns no rows and the offset notice, on both surfaces', async () => {
    const result = await page('has', { limit: 1000, offset: 457 });
    expect(result.keys).toEqual([]);
    expect(result.structured).toMatchObject({
      totalCount: 457,
      offsetNotice:
        'offset 457 is at or past totalCount 457. Re-run with an offset below 457, or omit offset for the first page.',
    });
    expect(result.structured).not.toHaveProperty('nextOffset');
    expect(result.text).toContain('# 0 matches');
    expect(result.text).toContain('**Past the end:** offset 457 is at or past totalCount 457.');
  });

  it('an omitted limit returns a page of 10', async () => {
    const result = await page('has', {});
    expect(result.keys).toHaveLength(10);
    expect(result.keys).toEqual(result.expected);
    expect(result.structured).toMatchObject({ shown: 10, cap: 10, nextOffset: 10 });
  });

  it('rejects limit 0 and 1001 at the schema boundary, and accepts 1000', () => {
    for (const [limit, ok] of [
      [0, false],
      [1001, false],
      [1000, true],
    ] as const) {
      expect(browsercompatSearchFeatures.input.safeParse({ query: 'x', limit }).success).toBe(ok);
    }
  });
});

describe('browsercompat_search_features — format()', () => {
  it('renders one heading per result with identity, baseline, support summary', async () => {
    const { result } = await run({ query: 'css.selectors.has' });
    const blocks = browsercompatSearchFeatures.format?.(result);
    const text = (blocks?.[0] as { text: string } | undefined)?.text;
    expect(text).toContain(`# ${result.results.length} matches`);
    expect(text).toContain('bcd_key css.selectors.has');
    expect(text).toContain('**baseline_state:**');
    expect(text).toContain('**support_summary:**');
  });

  it('renders zero matches without throwing', async () => {
    const { result } = await run({ query: 'zzzznomatch12345' });
    const blocks = browsercompatSearchFeatures.format?.(result);
    const text = (blocks?.[0] as { text: string } | undefined)?.text;
    expect(text).toBe('# 0 matches');
  });
});

/** Join every content[] block, so a test reads the markdown surface a client like Claude Desktop shows. */
function contentText(response: Awaited<ReturnType<typeof runToolContract>>): string {
  return response.content.map((block) => (block as { text: string }).text).join('\n');
}

describe('browsercompat_search_features — offset paging', () => {
  it('pages "display" in css across every page to the end: 359 distinct rows equal to the full ranking', async () => {
    const full = (await getSearchService()).rank('display', { namespace: 'css' });
    expect(full).toHaveLength(359);

    const seen: string[] = [];
    const nextOffsets: (number | undefined)[] = [];
    for (let offset = 0; offset < 359; offset += 50) {
      const { ctx, result } = await run({ query: 'display', namespace: 'css', limit: 50, offset });
      const enrichment = getEnrichment(ctx);
      const remaining = 359 - offset - result.results.length;
      expect(enrichment.totalCount).toBe(359);
      expect(enrichment.shown).toBe(remaining > 0 ? result.results.length : undefined);
      expect(enrichment.truncated).toBe(remaining > 0 ? true : undefined);
      nextOffsets.push(enrichment.nextOffset as number | undefined);
      seen.push(...result.results.map((item) => item.bcd_key ?? item.baseline_id ?? ''));
    }

    expect(nextOffsets).toEqual([50, 100, 150, 200, 250, 300, 350, undefined]);
    expect(new Set(seen).size).toBe(359);
    expect(seen).toEqual(full.map((hit) => hit.row.bcd_key ?? hit.row.baseline_id));
  });

  it('the last page reports its own size and no truncation', async () => {
    const { ctx, result } = await run({
      query: 'display',
      namespace: 'css',
      limit: 50,
      offset: 350,
    });
    expect(result.results).toHaveLength(9);
    expect(getEnrichment(ctx)).toMatchObject({ totalCount: 359 });
    expect(getEnrichment(ctx).truncated).toBeUndefined();
    expect(getEnrichment(ctx).nextOffset).toBeUndefined();
  });

  it('pages the path_suffix ordering: the exact key leads page one, never repeats on page two', async () => {
    const first = await run({ query: 'element.animate', limit: 1 });
    expect(first.result.results[0]).toMatchObject({
      bcd_key: 'api.Element.animate',
      matched_on: 'path_suffix',
    });
    expect(getEnrichment(first.ctx).nextOffset).toBe(1);
    const second = await run({ query: 'element.animate', limit: 1, offset: 1 });
    expect(second.result.results).toHaveLength(1);
    expect(second.result.results[0]?.bcd_key).not.toBe('api.Element.animate');
    expect(second.result.results[0]?.matched_on).not.toBe('path_suffix');
  });

  it('an offset at or past the end returns no results and a notice naming totalCount', async () => {
    for (const offset of [359, 1000]) {
      const { ctx, result } = await run({ query: 'display', namespace: 'css', offset });
      expect(result.results).toEqual([]);
      const enrichment = getEnrichment(ctx);
      expect(enrichment.totalCount).toBe(359);
      expect(enrichment.offsetNotice).toBe(
        `offset ${offset} is at or past totalCount 359. Re-run with an offset below 359, or omit offset for the first page.`,
      );
      expect(enrichment.noMatchNotice).toBeUndefined();
      expect(enrichment.nextOffset).toBeUndefined();
      expect(enrichment.truncated).toBeUndefined();
    }
  });

  it('zero matches with an offset still gets the zero-hit notice, not the offset notice', async () => {
    const { ctx } = await run({ query: 'zzzznomatch12345', offset: 50 });
    expect(getEnrichment(ctx).noMatchNotice).toContain('zzzznomatch12345');
    expect(getEnrichment(ctx).offsetNotice).toBeUndefined();
  });

  it('renders nextOffset and the past-the-end notice in content[] as well as structuredContent', async () => {
    const paged = await runToolContract(browsercompatSearchFeatures, {
      query: 'display',
      namespace: 'css',
      limit: 50,
      offset: 50,
    });
    expect(paged.structuredContent).toMatchObject({ nextOffset: 100, totalCount: 359 });
    expect(contentText(paged)).toContain('**nextOffset:** 100');

    const past = await runToolContract(browsercompatSearchFeatures, {
      query: 'display',
      namespace: 'css',
      offset: 400,
    });
    expect(past.structuredContent).toMatchObject({ results: [], totalCount: 359 });
    expect(contentText(past)).toContain('# 0 matches');
    expect(contentText(past)).toContain('offset 400');
  });

  it('defaults offset to 0 and rejects a negative or non-integer offset at the schema boundary', () => {
    expect(browsercompatSearchFeatures.input.parse({ query: 'x' }).offset).toBe(0);
    expect(browsercompatSearchFeatures.input.safeParse({ query: 'x', offset: -1 }).success).toBe(
      false,
    );
    expect(browsercompatSearchFeatures.input.safeParse({ query: 'x', offset: 1.5 }).success).toBe(
      false,
    );
  });
});

describe('browsercompat_search_features — group and snapshot filters', () => {
  it('"has" in selectors at Baseline limited returns 3 rows', async () => {
    const { ctx, result } = await run({ query: 'has', group: 'selectors', baseline: 'limited' });
    expect(result.results).toHaveLength(3);
    for (const item of result.results) expect(item.baseline_state).toBe('limited');
    expect(getEnrichment(ctx).appliedFilters).toEqual({ group: 'selectors', baseline: 'limited' });
  });

  it('"array" in ecmascript-2023 returns 11 rows from 2 features', async () => {
    const { result } = await run({ query: 'array', snapshot: 'ecmascript-2023', limit: 50 });
    expect(result.results).toHaveLength(11);
    expect(new Set(result.results.map((item) => item.baseline_id))).toEqual(
      new Set(['array-by-copy', 'array-findlast']),
    );
  });

  it('group includes descendant groups: css reaches a feature tagged positioning', async () => {
    const { result } = await run({ query: 'sticky', group: 'css', limit: 50 });
    expect(result.results.map((item) => item.baseline_id)).toContain('sticky-positioning');
  });

  it('echoes both filters in appliedFilters and its content[] trailer', async () => {
    const response = await runToolContract(browsercompatSearchFeatures, {
      query: 'array',
      group: 'javascript',
      snapshot: 'ecmascript-2023',
    });
    expect(response.structuredContent).toMatchObject({
      appliedFilters: { group: 'javascript', snapshot: 'ecmascript-2023' },
    });
    expect(contentText(response)).toContain(
      '**Filters:** group javascript (and nested groups) · snapshot ecmascript-2023',
    );
  });

  it('a group id that is a feature id, not a group, fails with unknown_group on both surfaces', async () => {
    const ctx = createMockContext({ errors: browsercompatSearchFeatures.errors });
    const input = browsercompatSearchFeatures.input.parse({
      query: 'popover',
      group: 'popover',
    });
    await expect(browsercompatSearchFeatures.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'unknown_group',
        recovery: { hint: expect.stringContaining('browsercompat_list_reference') },
      },
    });

    const response = await runToolContract(browsercompatSearchFeatures, {
      query: 'popover',
      group: 'popover',
    });
    expect(response.isError).toBe(true);
    expect(contentText(response)).toContain('topic groups');
    expect(contentText(response)).toContain('reason unknown_group');
  });

  it('an unknown snapshot fails with unknown_snapshot naming the snapshots topic', async () => {
    const response = await runToolContract(browsercompatSearchFeatures, {
      query: 'array',
      snapshot: 'es2023',
    });
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toMatchObject({
      error: { data: { reason: 'unknown_snapshot' } },
    });
    expect(contentText(response)).toContain('topic snapshots');
  });

  it('reports the full count outside combined filters on both surfaces', async () => {
    const response = await runToolContract(browsercompatSearchFeatures, {
      query: 'fromAsync',
      namespace: 'css',
      group: 'selectors',
      snapshot: 'ecmascript-2023',
      baseline: 'limited',
      offset: 50,
      limit: 1,
    });
    const message =
      '8 matches outside namespace css, baseline limited, group selectors, snapshot ecmascript-2023.';
    expect(response.structuredContent).toMatchObject({
      results: [],
      totalCount: 0,
      noMatchNotice: expect.stringContaining(message),
    });
    expect(response.structuredContent).not.toHaveProperty('offsetNotice');
    expect(contentText(response)).toContain(message);
  });
});

describe('browsercompat_search_features — notations and tag-shaped queries', () => {
  it.each([
    ['ad-selection', 3],
    ['audio', 60],
    ['html-setters', 28],
    ['fetch', 76],
    ['popover', 27],
    ['service-workers', 7],
  ] as const)('pages through the entire exact membership for %s', async (query, count) => {
    const keys = new Set<string>();
    for (let offset = 0; offset < count; offset += 10) {
      const response = await runToolContract(browsercompatSearchFeatures, {
        query,
        offset,
        ...(query === 'service-workers' ? { baseline: 'limited' } : {}),
      });
      const { results } = browsercompatSearchFeatures.output.parse(response.structuredContent);
      const text = contentText(response);
      if (offset + 10 < count)
        expect(response.structuredContent).toHaveProperty('nextOffset', offset + 10);
      for (const row of results) {
        if (keys.size === count) {
          expect(row.matched_on).not.toBe('baseline_id');
          continue;
        }
        expect(row.matched_on).toBe('baseline_id');
        if (!row.bcd_key) throw new Error('Missing key');
        expect(text).toContain(`bcd_key ${row.bcd_key}`);
        if (query === 'service-workers') expect(row.baseline_state).toBe('limited');
        keys.add(row.bcd_key);
      }
      expect(text).toContain('**matched_on:** baseline_id');
    }
    expect(keys.size).toBe(count);
    if (query === 'fetch') expect(keys).toContain('api.Request.duplex');
  });

  it('retains the keyless Can I Use mapping and reports the canonical id', async () => {
    const response = await runToolContract(browsercompatSearchFeatures, {
      query: 'intersectionobserver-v2',
      limit: 1,
    });
    expect(response.structuredContent).toMatchObject({
      results: [{ baseline_id: 'intersection-observer-v2', matched_on: 'caniuse_id' }],
    });
    expect(contentText(response)).toContain('baseline_id intersection-observer-v2');
    expect(contentText(response)).toContain('**matched_on:** caniuse_id');
  });

  it.each([
    ['CSS-HAS', 'css.selectors.has', 'caniuse_id'],
    ['css-nesting', 'css.selectors.nesting', 'caniuse_id'],
    ['navigator.clipboard.writeText', 'api.Clipboard.writeText', 'path_suffix'],
    ['navigator.gpu.requestAdapter', 'api.GPU.requestAdapter', 'path_suffix'],
    ['display: grid;', 'css.properties.display.grid', 'path_suffix'],
    ['@media', 'css.at-rules.media', 'path_suffix'],
    ['@container (min-width: 400px)', 'css.at-rules.container', 'path_suffix'],
    [':focus', 'css.selectors.focus', 'path_suffix'],
    [':has(> img)', 'css.selectors.has', 'path_suffix'],
    ['::part(tab)', 'css.selectors.part', 'path_suffix'],
    ['::slotted(span)', 'css.selectors.slotted', 'path_suffix'],
    ['::cue(b)', 'css.selectors.cue.selector_argument', 'path_suffix'],
    [':before', 'css.selectors.before', 'path_suffix'],
    ['nesting', 'css.selectors.nesting', 'baseline_id'],
    ['popover', 'html.global_attributes.popover', 'baseline_id'],
    ['<dialog>', 'html.elements.dialog', 'name'],
    ['@starting-style', 'css.at-rules.starting-style', 'name'],
    ['api.ToggleEvent', 'api.ToggleEvent', 'bcd_key'],
  ])('leads with the named key for %s on both surfaces', async (query, bcd_key, matched_on) => {
    const response = await runToolContract(browsercompatSearchFeatures, { query, limit: 1 });
    expect(response.structuredContent).toMatchObject({ results: [{ bcd_key, matched_on }] });
    expect(contentText(response)).toContain(`bcd_key ${bcd_key}`);
    expect(contentText(response)).toContain(`**matched_on:** ${matched_on}`);
  });

  it('keeps reflection on the next page and first under the API filter', async () => {
    for (const filter of [{ offset: 1 }, { namespace: 'api' }]) {
      const { result } = await run({ query: 'popover', ...filter });
      expect(result.results[0]?.bcd_key).toBe('api.HTMLElement.popover');
    }
  });

  it('"element.animate" returns api.Element.animate first as path_suffix on both surfaces', async () => {
    const response = await runToolContract(browsercompatSearchFeatures, {
      query: 'element.animate',
      limit: 1,
    });
    expect(response.structuredContent).toMatchObject({
      results: [{ bcd_key: 'api.Element.animate', matched_on: 'path_suffix' }],
    });
    expect(contentText(response)).toContain('bcd_key api.Element.animate');
    expect(contentText(response)).toContain('**matched_on:** path_suffix');
  });

  it('"Array.prototype.at" returns the exact key instead of nothing', async () => {
    const { result } = await run({ query: 'Array.prototype.at' });
    expect(result.results[0]).toMatchObject({
      bcd_key: 'javascript.builtins.Array.at',
      matched_on: 'path_suffix',
    });
  });

  it('"<dialog>" returns the dialog feature instead of invalid_query', async () => {
    const { result } = await run({ query: '<dialog>' });
    expect(result.results[0]).toMatchObject({ baseline_id: 'dialog', matched_on: 'name' });
  });

  it('"<a>" returns results instead of invalid_query', async () => {
    const { result } = await run({ query: '<a>' });
    expect(result.results[0]).toMatchObject({ baseline_id: 'a', matched_on: 'name' });
  });

  it('"<>" still normalizes to nothing and fails with invalid_query', async () => {
    const ctx = createMockContext({ errors: browsercompatSearchFeatures.errors });
    const input = browsercompatSearchFeatures.input.parse({ query: '<>' });
    await expect(browsercompatSearchFeatures.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_query' },
    });
  });
});
