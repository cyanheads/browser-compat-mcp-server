/**
 * @fileoverview All feature consumers expose the resolver's next step on both surfaces.
 * @module tests/tools/resolve-guidance.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { browsercompatCheckBaseline } from '@/mcp-server/tools/definitions/browsercompat-check-baseline.tool.js';
import { browsercompatCompareSupport } from '@/mcp-server/tools/definitions/browsercompat-compare-support.tool.js';
import { browsercompatGetFeature } from '@/mcp-server/tools/definitions/browsercompat-get-feature.tool.js';

function contentText(response: Awaited<ReturnType<typeof runToolContract>>): string {
  return response.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

describe('feature miss guidance', () => {
  it.each([
    ['CSS-HAS', 'has', 'css.selectors.has'],
    ['css-nesting', 'nesting', null],
    ['intersectionobserver-v2', 'intersection-observer-v2', null],
    ['let', 'let-const', null],
    ['const', 'let-const', null],
  ] as const)(
    'reports the mapped feature and Can I Use origin for %s without opt-in',
    async (feature, baseline_id, bcd_key) => {
      const found = {
        found: true,
        resolved_as: { input: feature, baseline_id, bcd_key, resolved_via: 'caniuse_id' },
      };
      const features = [feature];
      const single = await runToolContract(browsercompatGetFeature, { feature });
      const baseline = await runToolContract(browsercompatCheckBaseline, { features });
      const compare = await runToolContract(browsercompatCompareSupport, {
        features,
        targets: 'chrome 120',
      });
      expect(single.structuredContent).toMatchObject(found);
      for (const response of [baseline, compare])
        expect(response.structuredContent).toMatchObject({ results: [found] });
      for (const response of [single, baseline, compare]) {
        const text = contentText(response);
        expect(text).toContain('via caniuse_id');
        expect(text).toContain(`baseline_id ${baseline_id}`);
        expect(text).toContain(`bcd_key ${bcd_key ?? 'none'}`);
      }
    },
  );

  it.each([
    ['navigator.clipboard.writeText', 'api.Clipboard.writeText'],
    ['navigator.gpu.requestAdapter', 'api.GPU.requestAdapter'],
    ['display: grid;', 'css.properties.display.grid'],
    ['@media', 'css.at-rules.media'],
    [':focus', 'css.selectors.focus'],
    ['@starting-style', 'starting-style'],
    [':has(> img)', null],
    ['::part(tab)', null],
    ['::slotted(span)', null],
    ['::cue(b)', null],
    ['::part()', 'css.selectors.part'],
    ['::cue()', 'css.selectors.cue.selector_argument'],
    [':before', 'css.selectors.before'],
    [':focus + button', null],
    [':nth-child(2n of .a)', null],
    ['@container (min-width: 400px)', null],
    ['@media (prefers-reduced-motion: reduce)', null],
    ['document.clipboard.writeText', null],
    ['invalid.Clipboard.writeText', null],
    ['css.Clipboard.writeText', null],
    [':class', null],
    ['::focus', null],
    [':marker', null],
    [':has()', 'css.selectors.has'],
    ['display: grid', 'css.properties.display.grid'],
    ['Container queries (size)', 'container-queries'],
    ['window.external', 'external'],
    ['CSS nesting', 'nesting'],
    [' ELEMENT.prototype.Animate() ', 'api.Element.animate'],
    ['referrerpolicy.unsafe-url', null],
    ['container query', null],
    ['unknown-xyz', null],
  ] as const)('only suggests a usable retry for %s', async (feature, target) => {
    const guidance = target
      ? expect.stringContaining(`matches ${target}.`)
      : expect.stringContaining('browsercompat_search_features');
    const miss = { found: false, resolved_as: null, guidance };
    const features = [feature];
    const single = await runToolContract(browsercompatGetFeature, { feature });
    const baseline = await runToolContract(browsercompatCheckBaseline, {
      features,
      resolve: false,
    });
    const compare = await runToolContract(browsercompatCompareSupport, {
      features,
      targets: 'chrome 120',
    });
    expect(single.structuredContent).toMatchObject(miss);
    for (const response of [baseline, compare]) {
      expect(response.structuredContent).toMatchObject({ results: [miss] });
    }
    for (const response of [single, baseline, compare]) {
      const text = contentText(response);
      expect(text).toEqual(guidance);
      for (const surface of [text, JSON.stringify(response.structuredContent)]) {
        expect(surface.includes('resolve: true')).toBe(target !== null);
      }
    }
    const retry = await runToolContract(browsercompatGetFeature, { feature, resolve: true });
    expect(retry.structuredContent).toMatchObject({
      found: target !== null,
      resolved_as: target
        ? { [target.includes('.') ? 'bcd_key' : 'baseline_id']: target, resolved_via: 'search' }
        : null,
    });
  });

  it('points to individual guidance in a mixed batch', async () => {
    const response = await runToolContract(browsercompatCheckBaseline, {
      features: ['has', ':has()', 'text-wrap-style', 'unknown-xyz'],
    });
    const text = contentText(response);
    expect(text).toContain('3 of 4 entries did not resolve');
    expect(text).toContain('See the guidance for each entry.');
    expect(text).toContain('was split into');
  });
});
