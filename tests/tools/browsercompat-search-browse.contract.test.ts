/**
 * @fileoverview Feature browsing, Baseline windows and release additions on both MCP surfaces.
 * @module tests/tools/browsercompat-search-browse.contract.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { browsercompatSearchFeatures as search } from '@/mcp-server/tools/definitions/browsercompat-search-features.tool.js';

async function call(input: Record<string, unknown>) {
  const response = await runToolContract(search, input);
  const text = response.content.map((block) => ('text' in block ? block.text : '')).join('\n');
  return { data: response.structuredContent, text };
}

describe('search by feature and release', () => {
  it('keeps ranked key results under ancestor groups and distinguishes their Baseline from the feature', async () => {
    const { data, text } = await call({ query: 'duplex', group: 'fetch' });
    expect(data).toMatchObject({
      results: [{ bcd_key: 'api.Request.duplex', baseline_id: 'fetch', baseline_state: 'newly' }],
    });
    expect(text).toContain('bcd_key api.Request.duplex');
    expect(text).toContain('**baseline_state:** newly');
    const arrays = await call({ query: 'array', snapshot: 'ecmascript-2023', group: 'javascript' });
    expect(arrays.data).toMatchObject({ totalCount: 11, nextOffset: 10 });
    expect(arrays.text).toContain('**11 total**');
  });

  it('browses by feature in descending low-date order with inclusive dates and paging', async () => {
    const input = { baseline: 'newly', date_from: '2026-10-01' };
    const first = await call(input);
    expect(first.data).toMatchObject({ totalCount: 36, nextOffset: 10, appliedFilters: input });
    expect(first.text).toContain('**36 total**');
    expect(first.text).toContain('date_from 2026-10-01');
    const ids = [];
    for (const offset of [0, 10, 20, 30]) {
      const { data, text } = await call({ ...input, query: '', offset });
      const { results } = search.output.parse(data);
      ids.push(...results.map((x) => x.baseline_id));
      expect(text).toContain('**matched_on:** filters');
      expect(text).toContain('**since_date:**');
    }
    expect(new Set(ids).size).toBe(36);
    expect(ids.slice(0, 3)).toEqual(['attr', 'closewatcher', 'dialog-closedby']);
    expect(ids.at(-1)).toBe('scroll-driven-animations');
    const past = await call({ ...input, offset: 36 });
    expect(past.data).toMatchObject({ results: [], offsetNotice: expect.stringContaining('36') });
    expect(past.text).toContain('Past the end');
  });

  it('browses snapshots once per feature and returns a key only for the sole-key case', async () => {
    const { data, text } = await call({ snapshot: 'ecmascript-2023' });
    expect(data).toMatchObject({
      results: [
        {
          baseline_id: 'array-by-copy',
          since_date: '2023-07-04',
          high_date: '2026-01-04',
          support_summary: expect.stringContaining('Chrome 110'),
        },
        { baseline_id: 'array-findlast' },
        { baseline_id: 'hashbang-comments', bcd_key: 'javascript.grammar.hashbang_comments' },
      ],
    });
    expect(text).toContain('Chrome 110');
    expect(text).toContain('**high_date:** 2026-01-04');
    expect(text.match(/bcd_key /g)).toHaveLength(1);
    const filters = {
      group: 'javascript',
      baseline: 'widely',
      snapshot: 'ecmascript-2023',
      namespace: 'javascript',
      date_from: '2026-01-04',
      date_to: '2026-01-04',
      added_in: 'chrome 110',
    };
    const narrowed = await call(filters);
    expect(narrowed.data).toMatchObject({
      totalCount: 1,
      appliedFilters: filters,
      results: [{ baseline_id: 'array-by-copy' }],
    });
    expect(narrowed.text).toContain('added_in chrome 110');
    expect((await call({ ...filters, query: 'array' })).data).toMatchObject({ totalCount: 7 });
  });

  it('preserves upper bounds on the printed date and release', async () => {
    const { data, text } = await call({
      date_from: '2018-10-02',
      date_to: '2018-10-02',
      added_in: 'edge 18',
    });
    expect(data).toMatchObject({
      results: [
        { baseline_id: 'meter' },
        {
          baseline_id: 'output',
          since_date: '≤2018-10-02',
          high_date: '≤2021-04-02',
          added_in: [{ browser_id: 'edge', version: '≤18' }],
        },
        { baseline_id: 'overflow-wrap' },
        { baseline_id: 'promise-finally' },
        { baseline_id: 'tabindex' },
      ],
    });
    expect(text).toContain('≤2018-10-02');
    expect(text).toContain('≤2021-04-02');
    expect(text).toContain('edge ≤18');
  });

  it('uses the key’s own dates and support even when its feature shipped years earlier', async () => {
    const filters = { added_in: 'safari 27.3' };
    const release = { browser_id: 'safari', version: '27.3', release_date: '2026-12-14' };
    const browse = await call(filters);
    expect(browse.data).toMatchObject({
      totalCount: 40,
      targets_resolved: [release],
      nextOffset: 10,
    });
    expect(browse.text).toContain('safari 27.3 (2026-12-14)');
    const { data, text } = await call({
      ...filters,
      query: 'duplex',
      date_from: '2026-12-14',
      date_to: '2026-12-14',
    });
    expect(data).toMatchObject({
      results: [{ bcd_key: 'api.Request.duplex', since_date: '2026-12-14', added_in: [release] }],
    });
    expect(text).toContain('**added_in:** safari 27.3 (2026-12-14)');
    expect((await call({ ...filters, group: 'fetch', limit: 1000 })).text).not.toContain(
      'baseline_id fetch\n',
    );
    const exhausted = await call({ ...filters, offset: 41 });
    expect(exhausted.data).toMatchObject({ results: [], targets_resolved: [release] });
    expect(exhausted.text).toContain('2026-12-14');
  });

  it('explains a zero-addition release with its date on both surfaces', async () => {
    const { data, text } = await call({ added_in: 'safari 27.1' });
    expect(data).toMatchObject({
      results: [],
      targets_resolved: [{ release_date: '2026-10-23' }],
      noMatchNotice: expect.stringContaining('2026-10-23'),
    });
    expect(text).toContain('2026-10-23');
    expect(text).toContain('No matches');
    expect(text).not.toContain('outside');
  });

  it('expands grouped versions, keeps resolved Android tokens separate and reports unusable targets', async () => {
    const { data, text } = await call({
      added_in: 'and_chr 130, ios_saf 18.5-18.7, ie 11, safari TP, op_mini all, safari 7.1',
    });
    expect(data).toMatchObject({
      targets_resolved: [
        { agent: 'and_chr', version_token: '159', browser_id: 'chrome_android', version: '159' },
        { agent: 'ios_saf', version_token: '18.5-18.7', version: '18.5' },
        {
          agent: 'ios_saf',
          version_token: '18.5-18.7',
          version: '18.6',
          release_date: '2025-07-29',
        },
      ],
      unchecked_targets: expect.arrayContaining([
        expect.objectContaining({ agent: 'ie', reason: 'non_core_browser' }),
        expect.objectContaining({ agent: 'op_mini', reason: 'no_bcd_browser' }),
        expect.objectContaining({
          agent: 'safari',
          version_token: 'TP',
          reason: 'unknown_version',
        }),
        expect.objectContaining({
          agent: 'safari',
          version_token: '7.1',
          reason: 'unknown_version',
        }),
      ]),
    });
    for (const value of [
      'safari_ios 18.6',
      '2025-07-29',
      'and_chr 159',
      'chrome_android 159',
      'non_core_browser',
      'unknown_version',
      'no_bcd_browser',
    ])
      expect(text).toContain(value);
    expect(text).toContain('baseline_id ext-texture-compression-rgtc');
    expect(text).toContain('baseline_id sanitizer');
  });

  it.each([
    [{}, 'invalid_query', 'namespace'],
    [{ query: '  ', group: 'css' }, 'invalid_query', 'namespace'],
    [{ query: '!!!', group: 'css' }, 'invalid_query', 'namespace'],
    [{ baseline: 'not_mapped' }, 'invalid_query', 'not_mapped'],
    [{ date_from: '2026-02-29' }, 'invalid_date_range', 'YYYY-MM-DD'],
    [{ date_to: '2026-06-31' }, 'invalid_date_range', 'YYYY-MM-DD'],
    [{ date_to: '2026-01-01', date_from: '2026-01-02' }, 'invalid_date_range', 'YYYY-MM-DD'],
    [{ date_to: '2026-01-01', baseline: 'limited' }, 'incompatible_baseline', 'widely'],
    [
      { query: 'a', date_to: '2026-01-01', baseline: 'not_mapped' },
      'incompatible_baseline',
      'widely',
    ],
    [{ added_in: 'extends browserslist-config-example' }, 'invalid_target_query', 'self-contained'],
    [{ added_in: 'not dead' }, 'invalid_target_query', 'self-contained'],
    ...['ie 11', 'op_mini all', 'safari TP', 'safari 7.1', 'ios_saf 8.1-8.4', 'chrome > 999'].map(
      (added_in) => [{ added_in }, 'no_core_releases', 'safari 27.3'] as const,
    ),
  ] as const)('rejects %j with recovery', async (input, reason, hint) => {
    const { data, text } = await call(input);
    expect(data).toMatchObject({
      error: { data: { reason, recovery: { hint: expect.stringContaining(hint) } } },
    });
    expect(text).toContain(reason);
    expect(text).toContain(hint);
  });

  it('gives a usable not_mapped query and a standalone browse alternative', async () => {
    const baseline = 'not_mapped';
    const invalid = await call({ baseline });
    expect(invalid.data).toMatchObject({
      error: {
        data: { reason: 'invalid_query', recovery: { hint: expect.stringContaining('clipboard') } },
      },
    });
    expect(invalid.text).toContain('clipboard');
    const keys = await call({ query: 'clipboard', baseline });
    expect(keys.data).toMatchObject({ totalCount: 11 });
    expect(keys.text).toContain('**baseline_state:** not_mapped');
    const miss = await call({ query: 'zzzqqqxx', baseline });
    expect(miss.data).toMatchObject({ noMatchNotice: expect.stringContaining('only namespace') });
    expect(miss.text).toContain('only namespace');
    const browse = await call({ namespace: 'css' });
    expect(browse.text).toContain('**matched_on:** filters');
  });

  it('preserves the keyless disclosure when filtering a ranked feature on its own status', async () => {
    const { data, text } = await call({
      query: 'http2',
      date_to: '2015-09-30',
      added_in: 'safari 9',
    });
    expect(data).toMatchObject({
      results: [
        {
          baseline_id: 'http2',
          since_date: '2015-09-30',
          added_in: [{ browser_id: 'safari', version: '9' }],
          support_summary: expect.stringContaining(
            'No browser-compat-data keys for this entry. Chrome 41',
          ),
        },
      ],
    });
    expect(text).toContain('No browser-compat-data keys for this entry. Chrome 41');
    expect(text).not.toContain('bcd_key ');
    const unmapped = await call({ query: 'a', baseline: 'not_mapped', added_in: 'defaults' });
    expect(unmapped.data).toMatchObject({ results: [], totalCount: 0 });
    expect(unmapped.text).toContain('outside baseline not_mapped, added_in defaults');
  });

  it('counts additions anywhere in a release range and only on the selected platform', async () => {
    const range = await call({ added_in: 'safari 27.1-27.3', limit: 1000 });
    expect(range.data).toMatchObject({ totalCount: 42 });
    expect(range.text).toContain('baseline_id grid-lanes');
    expect(range.text).toContain('**added_in:** safari 27.2');
    const chrome = await call({ added_in: 'chrome 110', limit: 1000 });
    expect(chrome.text).toContain('baseline_id app-launch-handler');
    for (const row of search.output.parse(chrome.data).results) {
      expect(row.added_in).toMatchObject([{ browser_id: 'chrome', version: '110' }]);
    }
    const ios = await call({ added_in: 'ios_saf 15.0-15.1', limit: 1000 });
    expect(ios.text).toContain('baseline_id navigation-timing');
    expect(ios.text).toContain('**added_in:** safari_ios 15.1');
    expect(ios.data).toMatchObject({ targets_resolved: [{ version: '15' }, { version: '15.1' }] });
    const unknown = await call({ added_in: 'unreleased versions' });
    expect(unknown.data).toMatchObject({
      targets_resolved: expect.arrayContaining([
        { agent: 'safari', version_token: '27.4', browser_id: 'safari', version: '27.4' },
      ]),
    });
    expect(unknown.text).toContain('safari 27.4 → safari 27.4');
  });

  it('uses any declared namespace and places undated features last', async () => {
    const { data, text } = await call({ namespace: 'css', limit: 1000 });
    const { results } = search.output.parse(data);
    expect(results.length).toBeGreaterThan(300);
    expect(results.some((row) => row.baseline_id === 'anchor-positioning')).toBe(true);
    expect(text).toContain('baseline_id anchor-positioning');
    expect(results.at(-1)).not.toHaveProperty('since_date');
    const firstUndated = results.findIndex((row) => row.since_date === undefined);
    expect(firstUndated).toBeGreaterThan(0);
    expect(results.slice(firstUndated).every((row) => row.since_date === undefined)).toBe(true);
    const bounded = await call({ namespace: 'css', date_to: '2028-02-29', limit: 1000 });
    expect(search.output.parse(bounded.data).results).toEqual(results.slice(0, firstUndated));
  });
});
