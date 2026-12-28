/**
 * @fileoverview Compare-support contracts for Node.js and targets newer than the bundled BCD data.
 * @module tests/tools/browsercompat-target-versions.contract.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { browsercompatCompareSupport } from '@/mcp-server/tools/definitions/browsercompat-compare-support.tool.js';
import { getTargetsService } from '@/services/targets/targets-service.js';

const ARRAY_FROM_ASYNC = 'javascript.builtins.Array.fromAsync';

async function compare(
  features: string[],
  targets: string,
  page?: { target_limit: number; target_offset: number },
) {
  const response = await runToolContract(browsercompatCompareSupport, {
    features,
    targets,
    ...page,
  });
  expect(response.isError).not.toBe(true);
  return {
    output: browsercompatCompareSupport.output.parse(response.structuredContent),
    text: response.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n'),
  };
}

afterEach(() => vi.restoreAllMocks());

describe('browsercompat_compare_support — Node.js targets', () => {
  it.each([
    ['22.0.0', 'clears', 0],
    ['21.0.0', 'fails', 1],
  ])(
    'judges the BCD key on Node %s with verdict %s and zero usage',
    async (version, verdict, failing) => {
      const { output, text } = await compare([ARRAY_FROM_ASYNC], `node ${version}`);
      expect(output.target_coverage_percent).toBe(0);
      expect(output.unchecked_coverage_percent).toBe(0);
      expect(output.results[0]).toMatchObject({
        verdict,
        support_source: 'bcd_key',
        evaluated_total: 1,
        failing_total: failing,
        unchecked_total: 0,
      });
      expect(output.targets_resolved[0]).toMatchObject({
        agent: 'node',
        version_token: version,
        bcd_browser: 'nodejs',
        bcd_version: version,
        evaluated: true,
      });
      expect(text).toContain(`**${verdict}**`);
      const row = text
        .split('\n')
        .find((line) => line.startsWith(`| node ${version} | nodejs ${version} `));
      expect(row).toMatch(/\(index \d+\) \| yes \|$/);
      expect(text).toContain('0%');
    },
  );

  it('a web-features comparison leaves Node unevaluated and supplies compat keys', async () => {
    const { output, text } = await compare(['popover'], 'node 22.0.0');
    expect(output.results[0]).toMatchObject({
      verdict: 'inconclusive',
      support_source: 'web_features_feature',
      compat_keys: expect.arrayContaining(['api.HTMLElement.showPopover']),
      unchecked_targets: [
        {
          agent: 'node',
          version_token: '22.0.0',
          reason: 'no_feature_level_data',
          usage_percent: 0,
        },
      ],
    });
    expect(text).toContain('| node 22.0.0 | no_feature_level_data |');
    expect(text).toContain('api.HTMLElement.showPopover');
  });

  it('preserves Chrome coverage and evaluates supported Node on a mixed query', async () => {
    const chrome = await compare([ARRAY_FROM_ASYNC], 'chrome 150');
    const mixed = await compare([ARRAY_FROM_ASYNC], 'chrome 150, node 22.0.0');
    expect(mixed.output).toMatchObject({
      evaluated_targets_total: 2,
      unchecked_targets_total: 0,
      target_coverage_percent: chrome.output.target_coverage_percent,
      all_clear: true,
    });
    expect(mixed.output.targets_resolved[0]).toEqual(chrome.output.targets_resolved[0]);
    expect(mixed.text).toContain('**clears**');
    expect(mixed.text).toContain('| node 22.0.0 | nodejs 22.0.0');
  });

  it('a regional Node-only failure still has zero usage in the selected region', async () => {
    const response = await runToolContract(browsercompatCompareSupport, {
      features: [ARRAY_FROM_ASYNC],
      targets: 'node 21.0.0',
      usage_region: 'CN',
    });
    expect(response.isError).not.toBe(true);
    expect(response.structuredContent).toMatchObject({
      usage_region: 'CN',
      target_coverage_percent: 0,
      results: [{ verdict: 'fails', failing_coverage_percent: 0 }],
    });
    expect(response.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('0% of traffic in CN'),
    });
  });

  it('reports newer maintained Node releases as unknown, and floors in-range gaps', async () => {
    const { output, text } = await compare([ARRAY_FROM_ASYNC], 'maintained node versions');
    expect(
      output.targets_resolved.map(({ version_token, bcd_version }) => [version_token, bcd_version]),
    ).toEqual([
      ['24.24.0', '24.11.0'],
      ['22.24.0', '22.3.0'],
    ]);
    expect(output.unchecked_targets).toEqual([
      { agent: 'node', version_token: '26.15.0', reason: 'unknown_version', usage_percent: 0 },
    ]);
    expect(output.results[0]?.verdict).toBe('inconclusive');
    expect(text).toContain('| node 26.15.0 | unknown_version |');
    expect(text).toContain('| node 24.24.0 | nodejs 24.11.0');
  });
});

describe('browsercompat_compare_support — target versions beyond BCD', () => {
  it('a future-only mapped query returns an ordinary inconclusive result', async () => {
    const { output, text } = await compare([ARRAY_FROM_ASYNC], 'node 26.13.0');
    expect(output).toMatchObject({
      targets_resolved: [],
      targets_resolved_total: 0,
      evaluated_targets_total: 0,
      unchecked_targets_total: 1,
      all_clear: false,
      results: [{ verdict: 'inconclusive' }],
    });
    expect(text).toContain('| node 26.13.0 | unknown_version |');
    expect(text).toContain('**inconclusive**');
  });

  it.each([
    ['150', 'inconclusive'],
    ['109', 'fails'],
  ])(
    'keeps the whole-query verdict with a grouped future token beside Chrome %s',
    async (chrome, verdict) => {
      const service = await getTargetsService();
      // Inject only browserslist's token list: today's caniuse does not include a future Samsung release.
      vi.spyOn(service, 'queryTokens').mockReturnValue([`chrome ${chrome}`, 'samsung 20-999']);
      const features = [ARRAY_FROM_ASYNC];
      const first = await compare(features, `chrome ${chrome}, samsung 20-999`, {
        target_limit: 1,
        target_offset: 0,
      });
      const second = await compare(features, `chrome ${chrome}, samsung 20-999`, {
        target_limit: 1,
        target_offset: 1,
      });
      const past = await compare(features, `chrome ${chrome}, samsung 20-999`, {
        target_limit: 1,
        target_offset: 2,
      });
      for (const page of [first, second, past]) {
        expect(page.output).toMatchObject({
          targets_resolved_total: 1,
          evaluated_targets_total: 1,
          unchecked_targets_total: 1,
          results: [{ verdict, evaluated_total: 1, unchecked_total: 1 }],
        });
        expect(page.text).toContain(`**${verdict}**`);
      }
      expect(first.output.targets_resolved).toHaveLength(1);
      expect(first.output.unchecked_targets).toEqual([]);
      expect(second.output.targets_resolved).toEqual([]);
      expect(second.output.unchecked_targets).toEqual([
        { agent: 'samsung', version_token: '20-999', reason: 'unknown_version', usage_percent: 0 },
      ]);
      expect(second.text).toContain('| samsung 20-999 | unknown_version |');
      expect(past.output).toMatchObject({ targets_resolved: [], unchecked_targets: [] });
      expect(past.text).not.toContain('| samsung 20-999 | unknown_version |');
    },
  );
});

describe('browsercompat_compare_support — Browserslist queries', () => {
  it('maps an Electron major to its Chrome release', async () => {
    const { output, text } = await compare([ARRAY_FROM_ASYNC], 'electron 30');
    expect(output.targets_resolved).toMatchObject([{ agent: 'chrome', version_token: '124' }]);
    expect(text).toContain('| chrome 124 | chrome 124');
  });

  it.each([
    ['since 2024-02-30', 'invalid_target_query', 'self-contained'],
    ['last 0 versions', 'no_targets_resolved', 'browserslist_agents'],
    ['last 0 chrome versions', 'no_targets_resolved', 'browserslist_agents'],
    ['node 999', 'invalid_target_query', 'self-contained'],
    ['node >= 999', 'no_targets_resolved', 'browserslist_agents'],
    ['op_mini all', 'no_targets_resolved', 'browserslist_agents'],
  ])('preserves the error and recovery for %s', async (targets, reason, hint) => {
    const response = await runToolContract(browsercompatCompareSupport, {
      features: [ARRAY_FROM_ASYNC],
      targets,
    });
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toMatchObject({
      error: { data: { reason, recovery: { hint: expect.stringContaining(hint) } } },
    });
    expect(response.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining(reason),
    });
    expect(response.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining(hint),
    });
  });
});
