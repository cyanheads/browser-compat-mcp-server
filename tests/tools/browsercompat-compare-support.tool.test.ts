/**
 * @fileoverview Tests for browsercompat_compare_support — the design's worked
 * `defaults` example (3 features, none clears), unchecked_targets reasons,
 * ambiguous/inconclusive/miss verdicts, feature-level judgment of multi-key
 * ids, target paging, error paths, and format() rendering.
 * @module tests/tools/browsercompat-compare-support.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { browsercompatCompareSupport } from '@/mcp-server/tools/definitions/browsercompat-compare-support.tool.js';

async function run(
  features: string[],
  targets: string,
  resolve = false,
  page: { target_offset?: number; target_limit?: number } = {},
) {
  const ctx = createMockContext({ errors: browsercompatCompareSupport.errors });
  const input = browsercompatCompareSupport.input.parse({ features, targets, resolve, ...page });
  return { ctx, result: await browsercompatCompareSupport.handler(input, ctx) };
}

/** Every page of a query at the default page size, following `nextOffset`. */
async function runAllPages(features: string[], targets: string) {
  const pages: Awaited<ReturnType<typeof run>>['result'][] = [];
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    const { ctx, result } = await run(features, targets, false, { target_offset: offset });
    pages.push(result);
    offset = getEnrichment(ctx).nextOffset as number | undefined;
  }
  return pages;
}

const tokenOf = (row: { agent: string; version_token: string }) =>
  `${row.agent} ${row.version_token}`;

describe('browsercompat_compare_support — worked example: defaults', () => {
  const FEATURES = [
    'css.selectors.has',
    'javascript.builtins.Array.fromAsync',
    'css.properties.anchor-name',
  ];

  it('maps 34 of 39 defaults tokens, with the 5 unmapped tokens in unchecked_targets', async () => {
    const pages = await runAllPages(FEATURES, 'defaults');
    expect(pages).toHaveLength(4);
    for (const page of pages) {
      expect(page).toMatchObject({
        query_echo: 'defaults',
        comparable_features: 3,
        targets_resolved_total: 34,
        evaluated_targets_total: 34,
        unchecked_targets_total: 5,
      });
    }
    const mapped = pages.flatMap((page) => page.targets_resolved);
    const unchecked = pages.flatMap((page) => page.unchecked_targets);
    expect(mapped).toHaveLength(34);
    expect(mapped.every((t) => t.evaluated)).toBe(true);
    expect(unchecked.map((t) => t.agent).sort()).toEqual(
      ['and_qq', 'and_uc', 'kaios', 'kaios', 'op_mini'].sort(),
    );
    expect(unchecked.every((t) => t.reason === 'no_bcd_browser')).toBe(true);
    // The first page covers ten query tokens: eight mapped, two unmapped.
    expect(pages[0]?.targets_resolved).toHaveLength(8);
    expect(pages[0]?.unchecked_targets.map((t) => t.agent)).toEqual(['and_qq', 'and_uc']);
  });

  it('reports coverage figures matching the real caniuse-derived percentages', async () => {
    const { result } = await run(FEATURES, 'defaults');
    expect(result.target_coverage_percent).toBeCloseTo(84.9438, 3);
    expect(result.unchecked_coverage_percent).toBeCloseTo(0.6718, 3);
  });

  it('0 of 3 features clears — css.selectors.has is inconclusive over the 5 unmapped tokens, the other two fail', async () => {
    const { result } = await run(FEATURES, 'defaults');
    expect(result.results.map((r) => r.verdict)).toEqual(['inconclusive', 'fails', 'fails']);
    expect(result.results[0]).toMatchObject({
      failing_total: 0,
      evaluated_total: 34,
      evaluated_coverage_percent: 84.9438,
      unchecked_total: 5,
      unchecked_coverage_percent: 0.6718,
    });
    expect(result.all_clear).toBe(false);
  });

  it('Array.fromAsync fails exactly on chrome 109, op_mob 80 (unsupported)', async () => {
    const pages = await runAllPages(FEATURES, 'defaults');
    expect(pages.map((page) => page.results[1]?.failing_total)).toEqual([2, 2, 2, 2]);
    expect(pages.map((page) => page.results[1]?.failing_targets.length)).toEqual([0, 1, 0, 1]);
    expect(pages.flatMap((page) => page.results[1]?.failing_targets ?? [])).toEqual([
      {
        agent: 'chrome',
        version_token: '109',
        bcd_browser: 'chrome',
        bcd_version: '109',
        verdict: 'unsupported',
        usage_percent: 0.5603,
      },
      {
        agent: 'op_mob',
        version_token: '80',
        bcd_browser: 'opera_android',
        bcd_version: '80',
        verdict: 'unsupported',
        usage_percent: 1.1586,
      },
    ]);
  });

  it('anchor-name additionally fails on ios_saf 18.5-18.7', async () => {
    const pages = await runAllPages(FEATURES, 'defaults');
    const failing = pages.flatMap((page) => page.results[2]?.failing_targets ?? []);
    expect(failing.map((t) => `${t.agent} ${t.version_token}`)).toEqual([
      'chrome 109',
      'ios_saf 18.5-18.7',
      'op_mob 80',
    ]);
    expect(failing.every((t) => t.verdict === 'unsupported')).toBe(true);
    expect(pages[0]?.results[2]).toMatchObject({ verdict: 'fails', failing_total: 3 });
  });

  it('conforms to the declared output schema on every page', async () => {
    for (const page of await runAllPages(FEATURES, 'defaults')) {
      expect(page).toEqual(expect.schemaMatching(browsercompatCompareSupport.output));
    }
  });
});

describe('browsercompat_compare_support — verdicts', () => {
  it('clears when every resolved target is supported', async () => {
    const { result } = await run(['css.selectors.has'], 'chrome 120');
    expect(result.results[0]).toMatchObject({ verdict: 'clears', failing_targets: [] });
    expect(result.all_clear).toBe(true);
  });

  it('miss: an unresolvable feature carries no failing_targets and guidance', async () => {
    const { result } = await run(['nope-xyz'], 'chrome 120');
    expect(result.results[0]).toEqual({
      input: 'nope-xyz',
      found: false,
      resolved_as: null,
      verdict: 'miss',
      failing_targets: [],
      guidance: expect.stringContaining('nope-xyz'),
    });
    expect(result.all_clear).toBe(false);
  });

  it('ambiguous with an empty compat_keys list (no_compat_data feature) still reports ambiguous, not a crash', async () => {
    const { result } = await run(['intersection-observer-v2'], 'defaults');
    expect(result.results[0]).toMatchObject({ verdict: 'ambiguous', compat_keys: [] });
    expect(result.results[0]?.guidance).toContain('browsercompat_check_baseline');
  });

  it('inconclusive: an unknown verdict for a resolved target moves it to unchecked_targets (D12)', async () => {
    // webextensions leaves omit several BCD browsers entirely from `support`.
    const { result } = await run(['webextensions.api.action.ColorArray'], 'ie 11, chrome 88');
    const item = result.results[0];
    expect(item?.verdict).toBe('inconclusive');
    expect(result.unchecked_targets).toContainEqual(
      expect.objectContaining({ agent: 'ie', version_token: '11', reason: 'no_bcd_data' }),
    );
  });
});

describe('browsercompat_compare_support — a grouped token is judged at every release it spans (#38)', () => {
  /** Both surfaces of one assembled call: the parsed output and the format() text. */
  async function contract(features: string[], targets: string) {
    const result = await runToolContract(browsercompatCompareSupport, { features, targets });
    expect(result.isError).not.toBe(true);
    const text = result.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
    return {
      output: browsercompatCompareSupport.output.parse(result.structuredContent),
      lines: (text[0] ?? '').split('\n'),
    };
  }
  const failingLines = (lines: string[]) =>
    lines.filter((line) => line.startsWith('  - fails on '));

  it('ios_saf 15.0-15.1 fails both RTCStats keys BCD records removed in 15.1, at that release', async () => {
    /** BCD safari_ios for both keys: version_added 11, version_removed 15.1, version_last 15. */
    const features = [
      'api.RTCStatsReport.type_inbound-rtp.framesDecoded',
      'api.RTCStatsReport.type_outbound-rtp.framesEncoded',
    ];
    const { output, lines } = await contract(features, 'ios_saf 15.1');
    expect(output.all_clear).toBe(false);
    expect(output.results.map((item) => item.verdict)).toEqual(['fails', 'fails']);
    const row = {
      agent: 'ios_saf',
      version_token: '15.0-15.1',
      bcd_browser: 'safari_ios',
      bcd_version: '15.1',
      verdict: 'removed',
      version_added: '11',
      version_removed: '15.1',
      version_last: '15',
      usage_percent: 0.0094,
    };
    for (const item of output.results) {
      expect(item).toMatchObject({ failing_total: 1, evaluated_total: 1, unchecked_total: 0 });
      expect(item.failing_targets).toEqual([row]);
      expect(item.failing_ranges).toEqual([
        {
          agent: 'ios_saf',
          newest: '15.0-15.1',
          oldest: '15.0-15.1',
          count: 1,
          verdict: 'removed',
          usage_percent: 0.0094,
        },
      ]);
    }
    expect(failingLines(lines)).toEqual(
      Array(2).fill(
        '  - fails on ios_saf 15.0-15.1 → safari_ios 15.1 (removed) · version_added 11 · version_removed 15.1 · version_last 15 · 0.0094% usage',
      ),
    );
    // The mapping row keeps the lower endpoint's release and gains no field.
    expect(output.targets_resolved).toEqual([
      {
        agent: 'ios_saf',
        version_token: '15.0-15.1',
        bcd_browser: 'safari_ios',
        bcd_version: '15',
        bcd_release_index: 22,
        evaluated: true,
      },
    ]);
    expect(lines).toContain('| ios_saf 15.0-15.1 | safari_ios 15 (index 22) | yes |');
  });

  it('a token already failing at its lower endpoint keeps that row: anchor-name on ios_saf 18.5-18.7 is unsupported at 18.5', async () => {
    const { output, lines } = await contract(['css.properties.anchor-name'], 'ios_saf 18.5');
    expect(output.results[0]?.failing_targets).toEqual([
      {
        agent: 'ios_saf',
        version_token: '18.5-18.7',
        bcd_browser: 'safari_ios',
        bcd_version: '18.5',
        verdict: 'unsupported',
        usage_percent: 1.7355,
      },
    ]);
    expect(failingLines(lines)).toEqual([
      '  - fails on ios_saf 18.5-18.7 → safari_ios 18.5 (unsupported) · 1.7355% usage',
    ]);
    expect(output.targets_resolved).toEqual([
      expect.objectContaining({ version_token: '18.5-18.7', bcd_version: '18.5' }),
    ]);
  });

  it('single-version tokens and the next grouped token are judged as before', async () => {
    const { output, lines } = await contract(
      ['api.RTCStatsReport.type_inbound-rtp.framesDecoded'],
      'safari 15.1, ios_saf 15.2, ios_saf 14.0',
    );
    expect(
      output.results[0]?.failing_targets.map((row) => [tokenOf(row), row.bcd_version]),
    ).toEqual([
      ['ios_saf 15.2-15.3', '15.2'],
      ['safari 15.1', '15.1'],
    ]);
    expect(failingLines(lines)).toEqual([
      '  - fails on ios_saf 15.2-15.3 → safari_ios 15.2 (removed) · version_added 11 · version_removed 15.1 · version_last 15 · 0.0054% usage',
      '  - fails on safari 15.1 → safari 15.1 (removed) · version_added 11 · version_removed 15.1 · version_last 15 · 0% usage',
    ]);
  });
});

describe('browsercompat_compare_support — every token unchecked, none unmapped', () => {
  it('a single mapped agent with an unresolvable version is an ordinary response, not an error', async () => {
    const { result } = await run(['css.selectors.has'], 'safari TP');
    expect(result.query_echo).toBe('safari TP');
    expect(result.targets_resolved).toEqual([]);
    expect(result.unchecked_targets).toEqual([
      expect.objectContaining({ agent: 'safari', version_token: 'TP', reason: 'unknown_version' }),
    ]);
  });

  it('every feature is inconclusive when no target was evaluated — never a vacuous clears', async () => {
    const { result } = await run(['css.selectors.has', 'nope-xyz', 'grid', 'http2'], 'safari TP');
    expect(result.results.map((r) => r.verdict)).toEqual([
      'inconclusive',
      'miss',
      'inconclusive',
      'ambiguous',
    ]);
    expect(result.results[0]?.failing_targets).toEqual([]);
    expect(result.results[2]).toMatchObject({
      support_source: 'web_features_feature',
      evaluated_total: 0,
      failing_targets: [],
    });
    expect(result.all_clear).toBe(false);
    expect(result.target_coverage_percent).toBe(0);
  });

  it('a mix of unmapped agent and unresolvable version keeps both per-token reasons', async () => {
    const { result } = await run(['css.selectors.has'], 'safari TP, op_mini all');
    expect(
      result.unchecked_targets.map((t) => `${t.agent} ${t.version_token} ${t.reason}`).sort(),
    ).toEqual(['op_mini all no_bcd_browser', 'safari TP unknown_version']);
    expect(result.results[0]?.verdict).toBe('inconclusive');
    expect(result.all_clear).toBe(false);
  });

  it('conforms to the declared output schema', async () => {
    const { result } = await run(['css.selectors.has'], 'safari TP');
    expect(result).toEqual(expect.schemaMatching(browsercompatCompareSupport.output));
  });

  it('uncheckedNotice still names the agents that went unevaluated', async () => {
    const { ctx } = await run(['css.selectors.has'], 'safari TP');
    expect(getEnrichment(ctx).uncheckedNotice).toContain('safari');
  });
});

describe('browsercompat_compare_support — resolve: true', () => {
  it('resolves an unambiguous punctuated alias per-entry', async () => {
    const { result } = await run([':has()'], 'chrome 120', true);
    expect(result.results[0]).toMatchObject({
      found: true,
      resolved_as: { resolved_via: 'search' },
    });
  });

  it('a multi-key feature name is judged on its feature-level support, with compat_keys', async () => {
    const { result } = await run(['Container queries (size)'], 'chrome 120', true);
    expect(result.results[0]).toMatchObject({
      found: true,
      verdict: 'clears',
      support_source: 'web_features_feature',
      resolved_as: { bcd_key: null, baseline_id: 'container-queries', resolved_via: 'search' },
      failing_targets: [],
    });
    expect(result.results[0]?.compat_keys).toHaveLength(10);
    expect(result.results[0]?.compat_keys_total).toBe(13);
    expect(result.all_clear).toBe(true);
  });

  it('a path_suffix notation gets a real verdict against its exact key', async () => {
    const { result } = await run(['display: grid'], 'chrome 120', true);
    expect(result.results[0]).toMatchObject({
      found: true,
      verdict: 'clears',
      resolved_as: { bcd_key: 'css.properties.display.grid', resolved_via: 'search' },
    });
  });
});

describe('browsercompat_compare_support — errors', () => {
  it('invalid_target_query forwards the browserslist message verbatim', async () => {
    const ctx = createMockContext({ errors: browsercompatCompareSupport.errors });
    const input = browsercompatCompareSupport.input.parse({
      features: ['has'],
      targets: 'Xyz 1',
    });
    await expect(browsercompatCompareSupport.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_target_query' },
      message: expect.stringContaining('Unknown browser Xyz'),
    });
  });

  it('a negation-only query is rejected as invalid_target_query', async () => {
    const ctx = createMockContext({ errors: browsercompatCompareSupport.errors });
    const input = browsercompatCompareSupport.input.parse({
      features: ['has'],
      targets: 'not dead',
    });
    await expect(browsercompatCompareSupport.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_target_query' },
    });
  });

  it('no_targets_resolved names the unmapped agents when every token maps to one', async () => {
    const ctx = createMockContext({ errors: browsercompatCompareSupport.errors });
    const input = browsercompatCompareSupport.input.parse({
      features: ['has'],
      targets: 'op_mini all',
    });
    await expect(browsercompatCompareSupport.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'no_targets_resolved' },
      message: expect.stringContaining('no browser-compat-data counterpart: op_mini'),
    });
  });

  it('no_targets_resolved says the query matched nothing when browserslist yields no tokens', async () => {
    const ctx = createMockContext({ errors: browsercompatCompareSupport.errors });
    const input = browsercompatCompareSupport.input.parse({
      features: ['has'],
      targets: '> 100%',
    });
    await expect(browsercompatCompareSupport.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'no_targets_resolved' },
      message: expect.stringContaining('matched no browser versions'),
    });
  });

  it('invalid_feature_input fires for a whitespace-only entry and names that case in the hint', async () => {
    const ctx = createMockContext({ errors: browsercompatCompareSupport.errors });
    const input = browsercompatCompareSupport.input.parse({
      features: ['has', ' '],
      targets: 'chrome 120',
    });
    await expect(browsercompatCompareSupport.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'invalid_feature_input',
        recovery: { hint: expect.stringContaining('whitespace-only') },
      },
    });
  });

  it('rejects an empty targets string at the schema boundary (min(1))', () => {
    expect(
      browsercompatCompareSupport.input.safeParse({ features: ['has'], targets: '' }).success,
    ).toBe(false);
  });

  it('rejects an over-500-character targets query at the schema boundary', () => {
    expect(
      browsercompatCompareSupport.input.safeParse({
        features: ['has'],
        targets: 'a'.repeat(501),
      }).success,
    ).toBe(false);
    expect(
      browsercompatCompareSupport.input.safeParse({
        features: ['has'],
        targets: 'a'.repeat(500),
      }).success,
    ).toBe(true);
  });

  it('rejects an empty and an over-200-character entry at the schema boundary', () => {
    expect(
      browsercompatCompareSupport.input.safeParse({ features: ['has', ''], targets: 'defaults' })
        .success,
    ).toBe(false);
    expect(
      browsercompatCompareSupport.input.safeParse({
        features: ['a'.repeat(201)],
        targets: 'defaults',
      }).success,
    ).toBe(false);
    expect(
      browsercompatCompareSupport.input.safeParse({
        features: ['a'.repeat(200)],
        targets: 'defaults',
      }).success,
    ).toBe(true);
  });
});

describe('browsercompat_compare_support — enrichment', () => {
  it('always echoes data_version, attribution, and the page arithmetic, with totalCount counting query targets', async () => {
    const { ctx } = await run(['has', 'grid', 'nope-xyz'], 'chrome 120, chrome 109');
    expect(getEnrichment(ctx).data_version).toMatchObject({ bcd: '8.1.11' });
    expect(getEnrichment(ctx).attribution).toMatch(/caniuse\.com/);
    expect(getEnrichment(ctx)).toMatchObject({
      totalCount: 2,
      shown: 2,
      cap: 10,
      truncated: false,
    });
    expect(getEnrichment(ctx).nextOffset).toBeUndefined();
    expect(getEnrichment(ctx).offsetNotice).toBeUndefined();
  });

  it('a page short of the query carries truncated and the next offset', async () => {
    const { ctx, result } = await run(['has'], 'defaults', false, {
      target_offset: 30,
      target_limit: 3,
    });
    expect(getEnrichment(ctx)).toMatchObject({
      totalCount: 39,
      shown: 3,
      cap: 3,
      truncated: true,
      nextOffset: 33,
    });
    expect(result.targets_resolved.map((t) => `${t.agent} ${t.version_token}`)).toEqual([
      'op_mob 80',
      'opera 140',
    ]);
    expect(result.unchecked_targets.map(tokenOf)).toEqual(['op_mini all']);
  });

  it('an offset past the end sets offsetNotice and no continuation', async () => {
    const { ctx, result } = await run(['has'], 'defaults', false, { target_offset: 40 });
    expect(getEnrichment(ctx)).toMatchObject({ totalCount: 39, shown: 0, truncated: false });
    expect(getEnrichment(ctx).nextOffset).toBeUndefined();
    expect(getEnrichment(ctx).offsetNotice).toContain('target_offset below 39');
    expect(result.targets_resolved).toEqual([]);
    expect(result.results[0]).toMatchObject({ verdict: 'inconclusive', evaluated_total: 34 });
  });

  it('uncheckedNotice names the agents and combined usage share when targets go unchecked', async () => {
    const { ctx } = await run(['has'], 'defaults');
    const notice = getEnrichment(ctx).uncheckedNotice as string | undefined;
    expect(notice).toContain('5 of 39 target versions were not evaluated');
    expect(notice).toContain('(and_qq, and_uc, kaios, op_mini)');
    expect(notice).toContain('0.6718% of global traffic');
  });

  it('uncheckedNotice is absent when every target resolves cleanly', async () => {
    const { ctx } = await run(['has'], 'chrome 120');
    expect(getEnrichment(ctx).uncheckedNotice).toBeUndefined();
  });
});

describe('browsercompat_compare_support — format()', () => {
  it('renders the clears-count heading, per-feature verdicts, the evaluated table, and the unchecked table', async () => {
    const { result } = await run(
      ['css.selectors.has', 'javascript.builtins.Array.fromAsync', 'css.properties.anchor-name'],
      'defaults',
    );
    const blocks = browsercompatCompareSupport.format?.(result);
    const text = (blocks?.[0] as { text: string } | undefined)?.text;
    expect(text).toContain('# 0 of 3 features clears `defaults`');
    expect(text).toContain(
      'Evaluated for every compared feature: 34 of 39 target versions (84.9438% of global traffic) · not evaluated: 5 (0.6718%)',
    );
    expect(text).toContain(
      'Compared 3 of 3 features · 34 of 39 target versions map to a browser-compat-data release',
    );
    expect(text).toContain('**all_clear:** false');
    expect(text).toContain('**inconclusive**');
    expect(text).toContain('**fails**');
    expect(text).toContain('## Targets mapped to a release — 8 of 34 on this page');
    expect(text).toContain('## Not evaluated for every compared feature — 2 of 5 on this page');
    expect(text).toContain('no_bcd_browser');
    expect(text).not.toContain('## Targets evaluated');
  });

  it('renders a clean sweep with every target evaluated and nothing unchecked', async () => {
    const { result } = await run(['has'], 'chrome 120');
    const blocks = browsercompatCompareSupport.format?.(result);
    const text = (blocks?.[0] as { text: string } | undefined)?.text;
    expect(text).toContain('# 1 of 1 features clears `chrome 120`');
    expect(text).toContain(
      '  - evaluated on 1 of 1 target versions (0.2226% of global traffic) · failing 0 (0%) · not evaluated 0 (0%)',
    );
    expect(text).toContain('Every target version was evaluated for every compared feature.');
  });

  it('renders the no-target-evaluated case with the per-token reason, not an empty table', async () => {
    const { result } = await run(['css.selectors.has'], 'safari TP');
    const blocks = browsercompatCompareSupport.format?.(result);
    const text = (blocks?.[0] as { text: string } | undefined)?.text;
    expect(text).toContain('# 0 of 1 features clears `safari TP`');
    expect(text).toContain('**inconclusive**');
    expect(text).toContain('## Targets mapped to a release — 0 of 0 on this page');
    expect(text).toContain('No target version maps to a browser-compat-data release.');
    expect(text).toContain('Evaluated for every compared feature: 0 of 1 target versions');
    expect(text).toContain('| safari TP | unknown_version |');
  });

  it('renders support_source on every compared result, and compat_keys on a feature-level one', async () => {
    const { result } = await run(['grid', 'css.selectors.has'], 'defaults');
    const blocks = browsercompatCompareSupport.format?.(result);
    const lines = ((blocks?.[0] as { text: string } | undefined)?.text ?? '').split('\n');
    expect(lines.filter((line) => line.startsWith('  - support_source: '))).toEqual([
      '  - support_source: web_features_feature — web-features’ release per Baseline core browser for the feature as a whole',
      '  - support_source: bcd_key',
    ]);
    expect(lines.filter((line) => line.startsWith('  - compat_keys: '))).toEqual([
      `  - compat_keys: 10 of 83: ${result.results[0]?.compat_keys?.join(', ')} — call browsercompat_get_feature with grid for all 83`,
    ]);
    expect(lines).toContain(
      '  - not evaluated on android 157 (no_feature_level_data, 0.0246% usage)',
    );
  });
});
