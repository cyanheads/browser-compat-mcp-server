/**
 * @fileoverview Assembled support, lookup, and rendering regressions against the bundled data.
 * @module tests/tools/support-contracts.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { browsercompatCheckBaseline } from '@/mcp-server/tools/definitions/browsercompat-check-baseline.tool.js';
import { browsercompatCompareSupport } from '@/mcp-server/tools/definitions/browsercompat-compare-support.tool.js';
import { browsercompatGetFeature } from '@/mcp-server/tools/definitions/browsercompat-get-feature.tool.js';
import { browsercompatSearchFeatures } from '@/mcp-server/tools/definitions/browsercompat-search-features.tool.js';
import { getBaselineService } from '@/services/baseline/baseline-service.js';
import { getBcdService } from '@/services/bcd/bcd-service.js';

describe('support contract regressions', () => {
  it.each([
    { tool: browsercompatSearchFeatures, input: { query: 'has' } },
    { tool: browsercompatGetFeature, input: { feature: 'has' } },
    { tool: browsercompatCheckBaseline, input: { features: ['has'] } },
    { tool: browsercompatCompareSupport, input: { features: ['has'], targets: 'defaults' } },
  ])('#56 treats unused form fields as omitted on $tool.name', async ({ tool, input }) => {
    const control = await runToolContract(tool, input);
    expect(control.isError).not.toBe(true);
    const form = Object.fromEntries(Object.keys(tool.input.shape).map((name) => [name, '']));
    const response = await runToolContract(tool, { ...form, ...input });
    expect(response.isError).not.toBe(true);
    expect(response.structuredContent).toEqual(control.structuredContent);
    expect(response.content).toEqual(control.content);
  });

  it('#8 retains feature discouragement without inventing multi-key status', async () => {
    const key = await runToolContract(browsercompatGetFeature, { feature: 'api.MutationEvent' });
    const output = browsercompatGetFeature.output.parse(key.structuredContent);
    expect(output.discouraged?.according_to).toHaveLength(2);
    expect(output.status?.discouraged).toEqual(output.discouraged);
    expect(output.baseline).toEqual({ state: 'limited' });
    const result = await runToolContract(browsercompatGetFeature, { feature: 'webvr' });
    expect(result.isError).not.toBe(true);
    const advisory = (await getBaselineService()).discouraged('webvr');
    expect(advisory).toBeDefined();
    expect(result.structuredContent).toHaveProperty('discouraged', advisory);
    expect(result.structuredContent).not.toHaveProperty('status');
    const text = result.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    expect(text.match(/\*\*Discouraged:\*\*/g)).toHaveLength(1);
    for (const url of advisory?.according_to ?? []) expect(text).toContain(url);
  });

  it.each([
    ['mutation-events', 'mutation-events'],
    ['api.MutationEvent', 'mutation-events'],
    ['webvr', 'webvr'],
    ['ad-selection', 'ad-selection'],
    ['accessor-methods', 'accessor-methods'],
    ['document-colors', 'document-colors'],
  ])('#53 preserves the complete advisory once for %s', async (feature, id) => {
    const raw = (await getBaselineService()).feature(id)?.discouraged;
    if (!raw) throw new Error(`Missing advisory for ${id}`);
    const { reason_html: _html, ...expected } = raw;
    const detail = await runToolContract(browsercompatGetFeature, { feature });
    const batch = await runToolContract(browsercompatCheckBaseline, { features: [feature] });
    expect(detail.structuredContent).toHaveProperty('discouraged', expected);
    expect(batch.structuredContent).toHaveProperty('results.0.discouraged', expected);
    if (feature === 'api.MutationEvent') {
      expect(detail.structuredContent).toHaveProperty('status.discouraged', expected);
    }
    for (const result of [detail, batch]) {
      const text = result.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
      expect(text.match(/\*\*Discouraged:\*\*/g)).toHaveLength(1);
      expect(text).toContain(expected.according_to.map((url) => `<${url}>`).join(', '));
      if (expected.alternatives) expect(text).toContain(expected.alternatives.join(', '));
      else expect(text).not.toContain('alternatives:');
      if (expected.removal_date) expect(text).toContain(`removal_date: ${expected.removal_date}`);
      else expect(text).not.toContain('removal_date:');
    }
  });

  it.each([
    ['popover', '2025-01-27', '2027-07-27'],
    ['scroll-driven-animations', '2026-10-27', '2029-04-27'],
    ['css.types.abs', '2025-06-26', '2027-12-26'],
    ['clipboard-supports', '2025-03-31', '2027-09-30'],
  ])(
    '#62 labels the conditional estimate for %s',
    async (feature, since_date, expected_high_date) => {
      const detail = await runToolContract(browsercompatGetFeature, { feature });
      const batch = await runToolContract(browsercompatCheckBaseline, { features: [feature] });
      const expected = { state: 'newly', since_date, expected_high_date };
      expect(detail.structuredContent).toHaveProperty('baseline', expected);
      expect(batch.structuredContent).toHaveProperty('results.0.baseline', expected);
      expect(batch.structuredContent).toHaveProperty('all_widely_available', false);
      for (const result of [detail, batch]) {
        const text = result.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
        expect(text).toContain(`expected_high_date ${expected_high_date}`);
        expect(text).toMatch(/estimate.*continued support.*Firefox ESR/);
      }
    },
  );

  it.each(['has', 'api.AudioContext.setSinkId', 'webextensions.api.action.ColorArray', 'nope-xyz'])(
    'omits projections and discouragement for %s on both tools',
    async (feature) => {
      for (const response of [
        await runToolContract(browsercompatGetFeature, { feature }),
        await runToolContract(browsercompatCheckBaseline, { features: [feature] }),
      ]) {
        expect(response.isError).not.toBe(true);
        expect(JSON.stringify(response.structuredContent)).not.toMatch(
          /expected_high_date|discouraged/,
        );
        expect(JSON.stringify(response.content)).not.toMatch(/expected_high_date|Discouraged:/);
      }
    },
  );

  it('#11 retains unavailable support metadata on both consumption paths', async () => {
    const result = await runToolContract(browsercompatGetFeature, {
      feature: 'api.AudioParam.automationRate',
    });
    const output = browsercompatGetFeature.output.parse(result.structuredContent);
    const row = output.support?.find((item) => item.browser_id === 'firefox');
    expect(row).toMatchObject({ verdict: 'unsupported', impl_url: ['https://bugzil.la/1504984'] });
    expect(row).not.toHaveProperty('version_added');
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining('https://bugzil.la/1504984') }),
      ]),
    );
  });

  it('#13 omits parent usage from a child key and keeps sole-key/feature usage', async () => {
    const child = await runToolContract(browsercompatCheckBaseline, {
      features: ['api.AudioContext.setSinkId'],
    });
    const output = browsercompatCheckBaseline.output.parse(child.structuredContent);
    expect(output.results[0]).not.toHaveProperty('usage_percent_excluded');
    expect(output.results[0]).not.toHaveProperty('usage_source');
    expect(child.structuredContent).not.toHaveProperty('attribution');
    expect(JSON.stringify(child.content)).not.toContain('usage_percent_excluded');
    const other = await runToolContract(browsercompatCheckBaseline, {
      features: ['has', 'css.selectors.has', 'web-audio', 'intersection-observer-v2'],
    });
    const rows = browsercompatCheckBaseline.output.parse(other.structuredContent).results;
    expect(rows[0]?.usage_percent_excluded).toBe(rows[1]?.usage_percent_excluded);
    for (const row of rows) expect(row.usage_percent_excluded).toBeTypeOf('number');
    expect(other.structuredContent).toHaveProperty('attribution');
  });

  it.each(['api.CanvasRenderingContext2D.filter', 'api.Navigator.share'])(
    '#14 omits a misleading requirement for %s in both tools',
    async (feature) => {
      for (const result of [
        await runToolContract(browsercompatGetFeature, { feature }),
        await runToolContract(browsercompatCheckBaseline, { features: [feature] }),
      ]) {
        expect(result.isError).not.toBe(true);
        expect(JSON.stringify(result.structuredContent)).not.toContain('limiting_browser');
        expect(JSON.stringify(result.content)).not.toContain('Limiting browser');
      }
    },
  );

  it('#16 pages every direct callable child once, excluding grandchildren', async () => {
    const bcd = await getBcdService();
    const expected = [...bcd.entries()]
      .map(([key]) => key)
      .filter((key) => key.startsWith('api.Element.') && key.split('.').length === 3);
    expect(expected.length).toBeGreaterThan(200);
    const keys: string[] = [];
    for (let offset = 0; offset < expected.length; offset += 100) {
      const result = await runToolContract(browsercompatGetFeature, {
        feature: 'api.Element',
        subkeys_offset: offset,
      });
      const page = browsercompatGetFeature.output.parse(result.structuredContent).subkeys;
      expect(page).toBeDefined();
      if (!page) throw new Error('api.Element must expose direct children');
      expect(page.total).toBe(expected.length);
      expect(page.keys).toEqual(expected.slice(offset, offset + 100));
      expect(page.truncated).toBe(offset + 100 < expected.length);
      expect(page.next_offset).toBe(offset + 100 < expected.length ? offset + 100 : undefined);
      const text = result.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      expect(text).toContain('browsercompat_check_baseline');
      for (const key of page.keys) {
        expect(bcd.leaf(key)).toBeDefined();
        expect(text).toContain(key);
      }
      keys.push(...page.keys);
    }
    expect(keys).toEqual(expected);
  });

  it('#9 keeps literal element names plain in structured output and visible in Markdown', async () => {
    const results = [
      await runToolContract(browsercompatGetFeature, { feature: 'dialog' }),
      await runToolContract(browsercompatCheckBaseline, { features: ['dialog'] }),
      await runToolContract(browsercompatCompareSupport, {
        features: ['dialog'],
        targets: 'chrome 100',
      }),
      await runToolContract(browsercompatSearchFeatures, { query: '<dialog>', limit: 1 }),
    ];
    for (const result of results) {
      expect(result.isError).not.toBe(true);
      expect(JSON.stringify(result.structuredContent)).toContain('<dialog>');
      const text = result.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      expect(text).not.toContain('<dialog>');
      expect(text).toContain('&lt;dialog&gt;');
    }
  });

  it('#9 normalizes actual BCD note markup and preserves link destinations', async () => {
    const result = await runToolContract(browsercompatGetFeature, {
      feature: 'api.Animation.playState',
    });
    const output = browsercompatGetFeature.output.parse(result.structuredContent);
    const notes = output.support?.find((row) => row.browser_id === 'firefox')?.notes?.join(' ');
    expect(notes).toBeDefined();
    expect(notes).not.toMatch(/<\/?(?:code|a)\b/);
    expect(notes).toContain('https://developer.mozilla.org/docs/Web/API/Animation/pending');
    expect(JSON.stringify(result.content)).toContain(
      'https://developer.mozilla.org/docs/Web/API/Animation/pending',
    );
  });
});
