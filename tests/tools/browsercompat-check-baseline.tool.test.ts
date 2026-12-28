/**
 * @fileoverview Tests for browsercompat_check_baseline — the worked
 * `['has','array-fromasync','intersection-observer-v2','nope-xyz']` example, `all_widely_available`
 * semantics (D30), usage exclusion, and error/enrichment behavior.
 * @module tests/tools/browsercompat-check-baseline.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { browsercompatCheckBaseline } from '@/mcp-server/tools/definitions/browsercompat-check-baseline.tool.js';
import { browsercompatCompareSupport } from '@/mcp-server/tools/definitions/browsercompat-compare-support.tool.js';
import { formatOmittedFeatures } from '@/mcp-server/tools/definitions/compat-shapes.js';
import { getBaselineService } from '@/services/baseline/baseline-service.js';

/** Every text block of an assembled result, joined. */
function textOf(result: Awaited<ReturnType<typeof runToolContract>>): string {
  return result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
}

async function run(features: string[], resolve = false) {
  const ctx = createMockContext({ errors: browsercompatCheckBaseline.errors });
  const input = browsercompatCheckBaseline.input.parse({ features, resolve });
  return { ctx, result: await browsercompatCheckBaseline.handler(input, ctx) };
}

describe('browsercompat_check_baseline — worked example', () => {
  it('uses the mapped feature’s full usage data and leaves a constituent key unweighted', async () => {
    const { result } = await run([
      'css-nesting',
      'nesting',
      'css.selectors.nesting',
      'let',
      'const',
      'let-const',
    ]);
    const usage = result.results.map((r) => r.usage_percent_excluded);
    expect(usage[0]).toEqual(expect.any(Number));
    expect(usage[0]).toBe(usage[1]);
    expect(usage[2]).toBeUndefined();
    expect(usage[3]).toEqual(expect.any(Number));
    expect(usage.slice(3)).toEqual([usage[5], usage[5], usage[5]]);
  });

  it('reports found/no_compat_data/miss outcomes in input order, all_widely_available false', async () => {
    const { result } = await run([
      'has',
      'array-fromasync',
      'intersection-observer-v2',
      'nope-xyz',
    ]);
    expect(result.results.map((r) => [r.input, r.outcome])).toEqual([
      ['has', 'found'],
      ['array-fromasync', 'found'],
      ['intersection-observer-v2', 'no_compat_data'],
      ['nope-xyz', 'miss'],
    ]);
    expect(result.all_widely_available).toBe(false);
  });

  it('has: widely, limiting_browser firefox 121, deprecated/experimental false, usage excluded 1.5012%', async () => {
    const { result } = await run(['has']);
    const has = result.results[0];
    expect(has).toMatchObject({
      found: true,
      outcome: 'found',
      name: ':has()',
      baseline: { state: 'widely', since_date: '2023-12-19', high_date: '2026-06-19' },
      limiting_browser: { browser_id: 'firefox', name: 'Firefox', version: '121' },
      deprecated: false,
      experimental: false,
      usage_percent_prefixed: 0,
      usage_source:
        'Feature-level caniuse figure; reported for a BCD key only when it is the feature’s sole declared compat key. Percentage points of global traffic; untracked traffic is unknown.',
    });
    expect(has?.usage_percent_excluded).toBeCloseTo(1.5012, 3);
  });

  it('usage_source states the global population and unknown untracked traffic', async () => {
    const { result } = await run(['has']);
    expect(result.results[0]?.usage_source).toContain(
      'Percentage points of global traffic; untracked traffic is unknown.',
    );
  });

  it('intersection-observer-v2: limited, no compat_keys, usage still computed via caniuse mapping, no limiting_browser', async () => {
    const { result } = await run([
      'has',
      'array-fromasync',
      'intersection-observer-v2',
      'nope-xyz',
    ]);
    const ioV2 = result.results[2];
    expect(ioV2).toMatchObject({
      found: true,
      outcome: 'no_compat_data',
      baseline: { state: 'limited' },
      compat_keys: [],
    });
    expect(ioV2?.limiting_browser).toBeUndefined();
    expect(ioV2?.deprecated).toBeUndefined();
    expect(ioV2?.usage_percent_excluded).toBeGreaterThan(0);
  });

  it('nope-xyz: a miss carries guidance and no baseline/limiting_browser fields', async () => {
    const { result } = await run([
      'has',
      'array-fromasync',
      'intersection-observer-v2',
      'nope-xyz',
    ]);
    const miss = result.results[3];
    expect(miss).toEqual({
      input: 'nope-xyz',
      found: false,
      outcome: 'miss',
      resolved_as: null,
      guidance: expect.stringContaining('nope-xyz'),
    });
  });

  it('conforms to the declared output schema', async () => {
    const { result } = await run([
      'has',
      'array-fromasync',
      'intersection-observer-v2',
      'nope-xyz',
    ]);
    expect(result).toEqual(expect.schemaMatching(browsercompatCheckBaseline.output));
  });
});

describe('browsercompat_check_baseline — all_widely_available (D30)', () => {
  it('is true only when every entry resolves and reports widely', async () => {
    const { result } = await run(['has']);
    expect(result.all_widely_available).toBe(true);
  });

  it('a single miss forces it false even when everything else is widely', async () => {
    const { result } = await run(['has', 'nope-xyz']);
    expect(result.all_widely_available).toBe(false);
  });

  it('a non-widely (limited) result forces it false', async () => {
    const { result } = await run(['intersection-observer-v2']);
    expect(result.all_widely_available).toBe(false);
  });

  it('deprecation/discouragement ride alongside the boolean without feeding it — the field answers Baseline only', async () => {
    const baselineService = await (
      await import('@/services/baseline/baseline-service.js')
    ).getBaselineService();
    const discouragedEntry = Object.entries(baselineService.features).find(
      ([, entry]) => entry.kind === 'feature' && entry.discouraged,
    );
    expect(discouragedEntry).toBeDefined();
    const [discouragedId] = discouragedEntry as [string, unknown];
    const { result } = await run([discouragedId, 'has']);
    const discouragedResult = result.results[0];
    // The discouraged flag is reported per result regardless of its own
    // Baseline state, and never forces all_widely_available false by itself —
    // only a non-widely baseline or a miss does that.
    expect(discouragedResult?.discouraged).toBeDefined();
    if (discouragedResult?.baseline?.state !== 'widely') {
      expect(result.all_widely_available).toBe(false);
    }
  });
});

describe('browsercompat_check_baseline — enrichment', () => {
  const noticeSchema = z.object({ usageNotice: z.string() });

  it.each([
    [undefined, undefined],
    [' cn ', 'CN'],
    ['Alt-As', 'alt-as'],
  ])(
    'selects and weights the same audience in a usable comparison for %s',
    async (usage_region, region) => {
      const comparable = ['popover', 'api.AudioContext.setSinkId', 'Scroll-driven animations'];
      const response = await runToolContract(browsercompatCheckBaseline, {
        features: [...comparable, 'color-contrast', 'navigator-modelcontext', 'http2', 'nope-xyz'],
        usage_region,
        resolve: true,
      });
      const suggestion = {
        features: comparable,
        targets: region ? `> 0% in ${region}` : '> 0%',
        usage_region: region,
        resolve: true,
      };
      const { usageNotice: notice } = noticeSchema.parse(response.structuredContent);
      expect(textOf(response)).toContain(notice);
      expect(notice).toContain('color-contrast');
      expect(notice).toContain('navigator-modelcontext');
      expect(notice).not.toMatch(/http2|nope-xyz/);
      expect(notice).toContain('browsercompat_compare_support');
      expect(notice).toContain('failing_coverage_percent');
      expect(notice).toContain('unchecked_coverage_percent');
      expect(notice).toContain('Untracked traffic remains unknown');
      const args = notice.slice(notice.indexOf('{'), notice.lastIndexOf('}') + 1);
      expect(args).toBe(JSON.stringify(suggestion));
      const retry = await runToolContract(browsercompatCompareSupport, JSON.parse(args));
      expect(retry.structuredContent).toHaveProperty('comparable_features', 3);
      if (region === 'CN')
        expect(retry.structuredContent).toHaveProperty('results.0.failing_coverage_percent', 6.648);
    },
  );

  it.each([
    {
      features: ['color-contrast', 'navigator-modelcontext'],
      usage_region: undefined,
      reason: 'no browser-compat-data keys',
    },
    { features: ['popover', 'has'], usage_region: 'cx', reason: 'no measurements for CX' },
  ])(
    'explains missing data without an unusable retry for $features',
    async ({ features, usage_region, reason }) => {
      const response = await runToolContract(browsercompatCheckBaseline, {
        features,
        usage_region,
      });
      const { usageNotice: notice } = noticeSchema.parse(response.structuredContent);
      expect(notice).toContain(reason);
      for (const feature of features) expect(notice).toContain(feature);
      expect(textOf(response)).toContain(notice);
      expect(textOf(response)).not.toContain('browsercompat_compare_support');
    },
  );

  it('preserves measured zeroes and excludes misses and omitted entries from usage guidance', async () => {
    const { result, output, text } = await contract([
      'opacity',
      'http2',
      'nope-xyz',
      ...Array<string>(17).fill('has'),
      'popover',
    ]);
    expect(output.results[0]?.usage_percent_excluded).toBe(0);
    expect(output.results[1]?.usage_percent_excluded).toBe(0.1769);
    expect(output.omitted_features).toEqual(['popover']);
    expect(result.structuredContent).not.toHaveProperty('usageNotice');
    expect(text).toContain('**usage_percent_excluded:** 0%');
    expect(text).not.toContain('browsercompat_compare_support');
  });

  it('suggests only the evaluated keys with missing usage at the batch limit', async () => {
    const keys = Array<string>(20).fill('api.AudioContext.setSinkId');
    const { result, text } = await contract([...keys, 'popover']);
    const { usageNotice } = noticeSchema.parse(result.structuredContent);
    expect(usageNotice).toContain(JSON.stringify({ features: keys, targets: '> 0%' }));
    expect(usageNotice).not.toContain('popover');
    expect(text).toContain(usageNotice);
  });
  it('always echoes data_version and totalCount', async () => {
    const { ctx, result } = await run(['has', 'intersection-observer-v2']);
    expect(getEnrichment(ctx).data_version).toMatchObject({ bcd: '8.1.14' });
    expect(getEnrichment(ctx).totalCount).toBe(2);
    expect(result.results).toHaveLength(2);
  });

  it('attribution is populated only when a result carries a usage figure', async () => {
    const { ctx } = await run(['nope-xyz']);
    expect(getEnrichment(ctx).attribution).toBeUndefined();
  });

  it('populates attribution when any result carries usage_percent_excluded', async () => {
    const { ctx } = await run(['has']);
    expect(getEnrichment(ctx).attribution).toMatch(/caniuse\.com/);
  });

  it('unresolvedNotice names the unresolved entries and the resolution count', async () => {
    const { ctx } = await run(['has', 'nope-xyz', 'also-fake']);
    const notice = getEnrichment(ctx).unresolvedNotice as string | undefined;
    expect(notice).toContain('2 of 3');
    expect(notice).toContain('nope-xyz');
    expect(notice).toContain('also-fake');
  });

  it('unresolvedNotice is absent when everything resolves', async () => {
    const { ctx } = await run(['has']);
    expect(getEnrichment(ctx).unresolvedNotice).toBeUndefined();
  });
});

describe('browsercompat_check_baseline — limiting_browser for multi-key ids (#26) and ≤ bounds (#30)', () => {
  it('grid: Edge 16 from web-features’ feature-level support, compat_keys retained, no feature_support', async () => {
    const result = await runToolContract(browsercompatCheckBaseline, { features: ['grid'] });
    expect(result.isError).not.toBe(true);
    const [grid] = browsercompatCheckBaseline.output.parse(result.structuredContent).results;
    expect(grid?.limiting_browser).toStrictEqual({
      browser_id: 'edge',
      name: 'Edge',
      version: '16',
    });
    expect(grid?.compat_keys).toHaveLength(10);
    expect(grid?.compat_keys_total).toBe(83);
    // Checked on the raw structuredContent: the output parse would strip an undeclared field.
    expect(result.structuredContent).not.toHaveProperty('results.0.feature_support');
    const text = textOf(result);
    expect(text.split('\n')).toContain(
      '**Limiting browser:** Edge (edge) 16 — web-features lists every core browser for the feature as a whole',
    );
    expect(text).not.toContain('feature_support');
  });

  it('a zero-key id has no limiting_browser', async () => {
    const { result } = await run(['http2']);
    expect(result.results[0]).toMatchObject({ outcome: 'no_compat_data', compat_keys: [] });
    expect(result.results[0]).not.toHaveProperty('limiting_browser');
  });

  it('api.FileSystem keeps Edge’s ≤18 bound on both surfaces', async () => {
    const result = await runToolContract(browsercompatCheckBaseline, {
      features: ['api.FileSystem', 'css.selectors.has'],
    });
    const [fileSystem, has] = browsercompatCheckBaseline.output.parse(
      result.structuredContent,
    ).results;
    expect(fileSystem?.limiting_browser).toEqual({
      browser_id: 'edge',
      name: 'Edge',
      version: '18',
      version_is_upper_bound: true,
    });
    expect(has?.limiting_browser).not.toHaveProperty('version_is_upper_bound');
    const text = textOf(result);
    expect(text).toContain(
      '**Limiting browser:** Edge (edge) 18 · version_is_upper_bound true — full support in every core browser',
    );
    expect(text).toContain(
      '**Limiting browser:** Firefox (firefox) 121 — full support in every core browser',
    );
  });

  it('a multi-key id whose feature-level limiting release is ≤ keeps the bound', async () => {
    const result = await runToolContract(browsercompatCheckBaseline, {
      features: ['opacity-svg'],
    });
    expect(
      browsercompatCheckBaseline.output.parse(result.structuredContent).results[0]
        ?.limiting_browser,
    ).toEqual({
      browser_id: 'safari',
      name: 'Safari',
      version: '13.1',
      version_is_upper_bound: true,
    });
    expect(textOf(result).split('\n')).toContain(
      '**Limiting browser:** Safari (safari) 13.1 · version_is_upper_bound true — web-features lists every core browser for the feature as a whole',
    );
  });
});

describe('browsercompat_check_baseline — resolve: true', () => {
  it('resolves an unambiguous punctuated alias per-entry', async () => {
    const { result } = await run([':has()'], true);
    expect(result.results[0]).toMatchObject({
      found: true,
      resolved_as: { resolved_via: 'search' },
    });
  });

  it('a multi-key feature name reports the feature-level Baseline and its compat_keys', async () => {
    const { result } = await run(['Container queries (size)', 'Cascade layers'], true);
    const baseline = await getBaselineService();
    const [containers, layers] = result.results;
    expect(containers).toMatchObject({
      found: true,
      outcome: 'found',
      resolved_as: { bcd_key: null, baseline_id: 'container-queries', resolved_via: 'search' },
      baseline: baseline.baselineForFeature('container-queries'),
    });
    expect(containers?.compat_keys).toHaveLength(10);
    expect(containers?.compat_keys_total).toBe(13);
    expect(containers?.limiting_browser).toEqual({
      browser_id: 'firefox',
      name: 'Firefox',
      version: '110',
    });
    expect(layers).toMatchObject({
      resolved_as: { baseline_id: 'cascade-layers' },
      baseline: baseline.baselineForFeature('cascade-layers'),
    });
    expect(layers?.compat_keys).toHaveLength(8);
  });
});

describe('browsercompat_check_baseline — schema and error boundaries', () => {
  it('rejects an empty features array at the schema boundary', () => {
    expect(browsercompatCheckBaseline.input.safeParse({ features: [] }).success).toBe(false);
  });

  it('rejects an array over the 100-entry ceiling at the schema boundary', () => {
    expect(
      browsercompatCheckBaseline.input.safeParse({ features: Array(101).fill('has') }).success,
    ).toBe(false);
    for (const length of [21, 100]) {
      expect(
        browsercompatCheckBaseline.input.safeParse({ features: Array(length).fill('has') }).success,
      ).toBe(true);
    }
  });

  it('rejects an empty and an over-200-character entry at the schema boundary', () => {
    expect(browsercompatCheckBaseline.input.safeParse({ features: ['has', ''] }).success).toBe(
      false,
    );
    expect(
      browsercompatCheckBaseline.input.safeParse({ features: ['a'.repeat(201)] }).success,
    ).toBe(false);
    expect(
      browsercompatCheckBaseline.input.safeParse({ features: ['a'.repeat(200)] }).success,
    ).toBe(true);
  });

  it('throws invalid_feature_input for a whitespace-only entry and names that case in the hint', async () => {
    const ctx = createMockContext({ errors: browsercompatCheckBaseline.errors });
    const input = browsercompatCheckBaseline.input.parse({ features: ['has', '  '] });
    await expect(browsercompatCheckBaseline.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'invalid_feature_input',
        recovery: { hint: expect.stringContaining('whitespace-only') },
      },
    });
  });
});

describe('browsercompat_check_baseline — format()', () => {
  it('renders the all_widely_available line and one section per result', async () => {
    const { result } = await run([
      'has',
      'array-fromasync',
      'intersection-observer-v2',
      'nope-xyz',
    ]);
    const blocks = browsercompatCheckBaseline.format?.(result);
    const text = (blocks?.[0] as { text: string } | undefined)?.text;
    expect(text).toContain('# Baseline check — 4 features');
    expect(text).toContain('**all_widely_available:** false');
    expect(text).toContain('## :has()');
    expect(text).toContain('**usage_percent_excluded:**');
    expect(text).toContain('**usage_percent_prefixed:**');
    expect(text).toContain('## Intersection observer visibility tracking');
    expect(text).toContain('none — this entry owns no browser-compat-data keys');
    expect(text).toContain('## nope-xyz');
  });
});

/** Parse an assembled result through the production output schema, with its text. */
async function contract(features: string[]) {
  const result = await runToolContract(browsercompatCheckBaseline, { features });
  expect(result.isError).not.toBe(true);
  return {
    result,
    output: browsercompatCheckBaseline.output.parse(result.structuredContent),
    text: textOf(result),
  };
}

const serializedBytes = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  Buffer.byteLength(
    JSON.stringify({ content: result.content, structuredContent: result.structuredContent }),
  );

describe('browsercompat_check_baseline — compat_keys per result (#25)', () => {
  it('grid carries its first 10 keys with total 83 and a pointer naming the resolved id; promise carries all 10', async () => {
    const baseline = await getBaselineService();
    // "Grid" resolves to the id "grid"; the pointer must name the id, not the input.
    const { output, text } = await contract(['Grid', 'promise']);
    const [grid, promise] = output.results;
    const gridKeys = baseline.compatKeys('grid').slice(0, 10);
    const promiseKeys = baseline.compatKeys('promise');
    expect(grid?.resolved_as?.baseline_id).toBe('grid');
    expect(grid?.compat_keys).toEqual(gridKeys);
    expect(grid?.compat_keys_total).toBe(83);
    expect(promiseKeys).toHaveLength(10);
    expect(promise?.compat_keys).toEqual(promiseKeys);
    expect(promise?.compat_keys_total).toBe(10);
    const lines = text.split('\n');
    expect(lines).toContain(
      `**compat_keys:** 10 of 83: ${gridKeys.join(', ')} — call browsercompat_get_feature with grid for all 83`,
    );
    expect(lines).toContain(`**compat_keys:** 10 of 10: ${promiseKeys.join(', ')}`);
  });

  it('a repeated entry keeps its own result with the same slice, and 20 × svg stays under 40,000 bytes', async () => {
    const { output, result } = await contract(Array(20).fill('svg'));
    expect(output.results).toHaveLength(20);
    for (const item of output.results) {
      expect(item.compat_keys).toHaveLength(10);
      expect(item.compat_keys_total).toBe(615);
    }
    expect(serializedBytes(result)).toBeLessThanOrEqual(40_000);
  });

  it('a zero-key id carries an empty list with total 0; a single key carries neither field', async () => {
    const { output, result } = await contract(['http2', 'has', 'css.selectors.has']);
    expect(output.results[0]).toMatchObject({ compat_keys: [], compat_keys_total: 0 });
    for (const index of [1, 2]) {
      expect(result.structuredContent).not.toHaveProperty(`results.${index}.compat_keys`);
      expect(result.structuredContent).not.toHaveProperty(`results.${index}.compat_keys_total`);
    }
  });
});

describe('browsercompat_check_baseline — regional audiences (#51)', () => {
  it.each([
    [' cn ', 'CN', 15.4456, 94.3],
    ['US', 'US', 0.7386, 96.2],
    ['Alt-As', 'alt-as', 2.3115, 98.2],
  ] as const)(
    'weights has in %j and credits only the tracked share',
    async (input, region, excluded, tracked) => {
      const result = await runToolContract(browsercompatCheckBaseline, {
        features: ['css.selectors.has'],
        usage_region: input,
      });
      const audience = `traffic in ${region}`;
      expect(result.structuredContent).toMatchObject({
        usage_region: region,
        all_widely_available: true,
        results: [
          {
            baseline: { state: 'widely' },
            usage_percent_excluded: excluded,
            usage_percent_prefixed: 0,
            usage_source: expect.stringContaining(audience),
          },
        ],
        attribution: expect.stringContaining(`tracks ~${tracked}% of ${audience}`),
      });
      const text = textOf(result);
      expect(text).toContain(`**usage_region:** ${region}`);
      expect(text).toContain(`**usage_percent_excluded:** ${excluded}%`);
      expect(text).toContain(`**usage_percent_prefixed:** 0%`);
      expect(text).toContain(`Percentage points of ${audience}`);
      expect(text).toContain(`tracks \\~${tracked}% of ${audience}`);
      expect(text).toContain('untracked and unknown');
      expect(text).not.toContain('global traffic');
    },
  );

  it('keeps prefix, feature scope and batch rules under regional weighting', async () => {
    const result = await runToolContract(browsercompatCheckBaseline, {
      features: [
        'user-select',
        'text-stroke-fill',
        'css.properties.user-select',
        ...Array<string>(17).fill('nesting'),
        'has',
      ],
      usage_region: 'CN',
    });
    const output = browsercompatCheckBaseline.output.parse(result.structuredContent);
    expect(output.omitted_features).toEqual(['has']);
    expect(output.results[0]).toMatchObject({
      usage_percent_excluded: 19.8665,
      usage_percent_prefixed: 19.8665,
    });
    expect(output.results[1]).toMatchObject({
      usage_percent_excluded: 4.818,
      usage_percent_prefixed: 0,
    });
    expect(output.results[2]).not.toHaveProperty('usage_percent_excluded');
    expect(output.results[19]?.usage_percent_excluded).toBe(20.9459);
    expect(textOf(result)).toContain('**usage_percent_prefixed:** 19.8665%');
    expect(textOf(result)).toContain('**usage_percent_excluded:** 4.818%');
  });

  it('keeps Baseline but omits usage for a bundled region with no measured traffic', async () => {
    const result = await runToolContract(browsercompatCheckBaseline, {
      features: ['has'],
      usage_region: 'cx',
    });
    expect(result.structuredContent).toMatchObject({
      usage_region: 'CX',
      all_widely_available: true,
      results: [{ baseline: { state: 'widely' } }],
    });
    expect(result.structuredContent).not.toHaveProperty('results.0.usage_percent_excluded');
    expect(result.structuredContent).not.toHaveProperty('results.0.usage_percent_prefixed');
    expect(result.structuredContent).not.toHaveProperty('results.0.usage_source');
    expect(result.structuredContent).not.toHaveProperty('attribution');
    expect(textOf(result)).toContain('**usage_region:** CX');
    expect(textOf(result)).not.toContain('usage_percent_');
    expect(textOf(result)).not.toContain('Usage data');
  });

  it('echoes the region without attribution when no figure applies', async () => {
    const result = await runToolContract(browsercompatCheckBaseline, {
      features: ['css.properties.user-select', 'nope-xyz'],
      usage_region: ' cn ',
    });
    expect(result.structuredContent).toHaveProperty('usage_region', 'CN');
    expect(result.structuredContent).not.toHaveProperty('attribution');
    expect(textOf(result)).toContain('**usage_region:** CN');
    expect(textOf(result)).not.toContain('Usage data');
    expect(textOf(result)).not.toContain('usage_percent_');
  });

  it.each([' ', 'USA', 'ZZ', 'alt-xx'])(
    'rejects region %j even without a usage figure',
    async (usage_region) => {
      const result = await runToolContract(browsercompatCheckBaseline, {
        features: ['nope-xyz'],
        usage_region,
      });
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'unknown_region', recovery: { hint: expect.stringContaining('alt-as') } },
        },
      });
      expect(textOf(result)).toContain('(reason unknown_region)');
      expect(textOf(result)).toContain('alt-as');
    },
  );

  it('omitting the region keeps global weights and wording, with no audience field', async () => {
    const { result, output, text } = await contract(['has']);
    expect(result.structuredContent).not.toHaveProperty('usage_region');
    expect(output.results[0]?.usage_percent_excluded).toBe(1.5012);
    expect(text).toContain('Percentage points of global traffic');
    expect(text).not.toContain('usage_region');
  });
});

describe('browsercompat_check_baseline — usage counts only default, unprefixed, enabled support (#39)', () => {
  // Figures measured on caniuse-lite 1.0.30001835 and web-features 3.51.0.
  const features = [
    'user-select',
    'backdrop-filter',
    'css.properties.backdrop-filter',
    'text-stroke-fill',
    'has',
  ];

  it('excludes prefix-required support, except where every compat key is a prefixed name', async () => {
    const { output, text } = await contract(features);
    const excluded = [16.229, 1.9233, 1.9233, 0.1688, 1.5012];
    expect(output.results.map((item) => item.usage_percent_excluded)).toEqual(excluded);
    const lines = text.split('\n');
    for (const value of excluded) expect(lines).toContain(`**usage_percent_excluded:** ${value}%`);
  });

  it('usage_percent_prefixed carries the share the -webkit- form recovers, rendered after the excluded figure', async () => {
    const { output, text } = await contract(features);
    const prefixed = [16.229, 1.5879, 1.5879, 0, 0];
    expect(output.results.map((item) => item.usage_percent_prefixed)).toEqual(prefixed);
    for (const [excluded, share] of [
      [16.229, 16.229],
      [1.9233, 1.5879],
      [0.1688, 0],
      [1.5012, 0],
    ]) {
      expect(text).toContain(
        `**usage_percent_excluded:** ${excluded}%\n**usage_percent_prefixed:** ${share}%`,
      );
    }
  });

  it('css.properties.user-select is not its feature’s sole key, so it carries no usage field', async () => {
    const { result, output, text } = await contract(['css.properties.user-select']);
    for (const field of ['usage_percent_excluded', 'usage_percent_prefixed', 'usage_source']) {
      expect(output.results[0]).not.toHaveProperty(field);
    }
    expect(result.structuredContent).not.toHaveProperty('attribution');
    expect(text).not.toContain('usage_');
  });
});

describe('browsercompat_check_baseline — features past the per-call cap (#29)', () => {
  it('21 entries evaluate the first 20 and return entry 21 in omitted_features; all_widely_available is false', async () => {
    const features = [...Array(20).fill('has'), 'grid'];
    const { output, text } = await contract(features);
    expect(output.results).toHaveLength(20);
    expect(output.results.every((item) => item.baseline?.state === 'widely')).toBe(true);
    expect(output.omitted_features).toEqual(['grid']);
    expect(output.all_widely_available).toBe(false);
    expect(text.split('\n')).toContain(formatOmittedFeatures(['grid']));
  });

  it('100 entries succeed with 80 omitted, verbatim and in input order', async () => {
    const features = Array.from({ length: 100 }, (_, index) =>
      index < 20 ? 'has' : index % 2 === 0 ? ` grid-${index} ` : `css.selectors.has`,
    );
    const { output } = await contract(features);
    expect(output.results).toHaveLength(20);
    expect(output.omitted_features).toEqual(features.slice(20));
  });

  it('repeats count toward the 20, and entries resolving to one feature are evaluated separately', async () => {
    const { output } = await contract([
      ...Array(19).fill('has'),
      'css.selectors.has',
      'has',
      ' has',
    ]);
    expect(output.results.map((item) => item.resolved_as?.baseline_id)).toEqual(
      Array(20).fill('has'),
    );
    expect(output.results[19]?.input).toBe('css.selectors.has');
    expect(output.omitted_features).toEqual(['has', ' has']);
    expect(output.all_widely_available).toBe(false);
  });

  it('20 or fewer entries return no omitted_features and the same answer as before', async () => {
    const { output, result } = await contract(Array(20).fill('has'));
    expect(result.structuredContent).not.toHaveProperty('omitted_features');
    expect(output.results).toHaveLength(20);
    expect(output.all_widely_available).toBe(true);
  });

  it('a malformed entry past position 20 still rejects the call', async () => {
    const base = Array(30).fill('has');
    const long = [...base.slice(0, 25), 'a'.repeat(201), ...base.slice(25)];
    expect(browsercompatCheckBaseline.input.safeParse({ features: long }).success).toBe(false);
    const blank = runToolContract(browsercompatCheckBaseline, {
      features: [...base.slice(0, 25), '   ', ...base.slice(25)],
    });
    expect(await blank).toMatchObject({
      isError: true,
      structuredContent: { error: { data: { reason: 'invalid_feature_input' } } },
    });
  });
});
