/**
 * @fileoverview Tests for the shared feature resolver: the fixed resolution
 * order (BCD key → web-features id → lowercased id → redirect → optional
 * search), verified against the real bundled datasets.
 * @module tests/services/baseline/feature-resolver.test
 */

import { describe, expect, it } from 'vitest';
import { resolveFeature } from '@/services/baseline/feature-resolver.js';
import { getSearchService } from '@/services/search/search-service.js';

const OPTS = { resolve: false, toolName: 'browsercompat_get_feature' };

describe('resolveFeature — exact BCD key (step 2)', () => {
  it('resolves an exact, case-sensitive BCD key', async () => {
    const result = await resolveFeature('css.selectors.has', OPTS);
    expect(result).toEqual({
      found: true,
      resolved_as: {
        input: 'css.selectors.has',
        bcd_key: 'css.selectors.has',
        baseline_id: 'has',
        resolved_via: 'bcd_key',
      },
    });
  });

  it('trims whitespace before resolving', async () => {
    const result = await resolveFeature('  css.selectors.has  ', OPTS);
    expect(result).toMatchObject({ found: true, resolved_as: { input: 'css.selectors.has' } });
  });
});

describe('resolveFeature — BCD case-sensitivity collisions (D5)', () => {
  it('api.Crypto and api.crypto both resolve to themselves as distinct leaves', async () => {
    const upper = await resolveFeature('api.Crypto', OPTS);
    const lower = await resolveFeature('api.crypto', OPTS);
    expect(upper).toMatchObject({ found: true, resolved_as: { bcd_key: 'api.Crypto' } });
    expect(lower).toMatchObject({ found: true, resolved_as: { bcd_key: 'api.crypto' } });
  });

  it('API.CRYPTO misses — BCD keys never case-fold', async () => {
    const result = await resolveFeature('API.CRYPTO', OPTS);
    expect(result.found).toBe(false);
  });
});

describe('resolveFeature — web-features id (step 3) and lowercased retry (step 4)', () => {
  it('resolves an exact web-features id to its single BCD key', async () => {
    const result = await resolveFeature('has', OPTS);
    expect(result).toEqual({
      found: true,
      resolved_as: {
        input: 'has',
        bcd_key: 'css.selectors.has',
        baseline_id: 'has',
        resolved_via: 'web_features_id',
      },
    });
  });

  it('retries a lowercased id and reports resolved_via web_features_id_normalized', async () => {
    const result = await resolveFeature('HAS', OPTS);
    expect(result).toEqual({
      found: true,
      resolved_as: {
        input: 'HAS',
        bcd_key: 'css.selectors.has',
        baseline_id: 'has',
        resolved_via: 'web_features_id_normalized',
      },
    });
  });

  it('a multi-key feature id resolves with bcd_key null and the full compat_keys list', async () => {
    const result = await resolveFeature('grid', OPTS);
    expect(result.found).toBe(true);
    if (!result.found) throw new Error('unreachable');
    expect(result.resolved_as.bcd_key).toBeNull();
    expect(result.resolved_as.baseline_id).toBe('grid');
    expect(result.compat_keys?.length).toBeGreaterThan(1);
  });

  it('intersection-observer-v2 (D26/no compat_features) resolves found: true with an empty compat_keys array', async () => {
    const result = await resolveFeature('intersection-observer-v2', OPTS);
    expect(result).toEqual({
      found: true,
      resolved_as: {
        input: 'intersection-observer-v2',
        bcd_key: null,
        baseline_id: 'intersection-observer-v2',
        resolved_via: 'web_features_id',
      },
      compat_keys: [],
    });
  });
});

describe('resolveFeature — redirect follow (step 5)', () => {
  it('keeps conflicting and unmapped ids, opt-in labels and normalized splits distinct', async () => {
    for (const id of ['notifications', 'streams', 'canvas']) {
      for (const input of [id, id.toUpperCase()]) {
        expect(await resolveFeature(input, OPTS)).toMatchObject({
          found: true,
          resolved_as: {
            baseline_id: id,
            resolved_via: input === id ? 'web_features_id' : 'web_features_id_normalized',
          },
        });
      }
    }
    expect(await resolveFeature('WEBXR', OPTS)).toMatchObject({ found: false });
    expect(await resolveFeature('webxr', { ...OPTS, resolve: true })).toMatchObject({
      found: true,
      resolved_as: { baseline_id: 'webxr-device', resolved_via: 'search' },
    });
    expect(await resolveFeature('TEXT-WRAP-STYLE', { ...OPTS, resolve: true })).toMatchObject({
      found: false,
      guidance: expect.stringContaining('text-wrap, text-wrap-balance, text-wrap-pretty'),
    });
  });

  it('follows a single-target moved entry and reports resolved_via redirect', async () => {
    const result = await resolveFeature('display-grid-lanes', OPTS);
    expect(result).toEqual({
      found: true,
      resolved_as: {
        input: 'display-grid-lanes',
        bcd_key: null,
        baseline_id: 'grid-lanes',
        resolved_via: 'redirect',
      },
      compat_keys: [
        'css.properties.display.grid-lanes',
        'css.properties.display.inline-grid-lanes',
        'css.properties.fit-tolerance',
        'css.properties.fit-tolerance.infinite',
        'css.properties.fit-tolerance.normal',
      ],
    });
  });

  it('a multi-target split entry misses with guidance naming every target', async () => {
    const result = await resolveFeature('text-wrap-style', OPTS);
    expect(result.found).toBe(false);
    if (result.found) throw new Error('unreachable');
    expect(result.guidance).toContain('text-wrap-style');
    expect(result.guidance).toContain('text-wrap, text-wrap-balance, text-wrap-pretty');
  });
});

describe('resolveFeature — miss (step 7)', () => {
  it('a completely unknown string misses with guidance naming the namespace count', async () => {
    const result = await resolveFeature('nope-xyz', OPTS);
    expect(result.found).toBe(false);
    if (result.found) throw new Error('unreachable');
    expect(result.guidance).toContain('nope-xyz');
    expect(result.guidance).toContain('12 top-level namespaces');
  });

  it('empty and over-length strings are the caller’s responsibility, not the resolver’s — trimming alone does not throw', async () => {
    const result = await resolveFeature('', OPTS);
    expect(result.found).toBe(false);
  });
});

describe('resolveFeature — resolve: true search fallback (step 6, D6)', () => {
  it.each([
    'navigator.clipboard.type_text-html',
    'navigator.clipboard.clipboardchange_event',
    'Element: animate;',
  ])('does not infer a property or method from %s', async (input) => {
    expect(await resolveFeature(input, { ...OPTS, resolve: true })).toMatchObject({ found: false });
  });

  it('resolves an unambiguous top hit — ":has()" (tier 2, single row)', async () => {
    const result = await resolveFeature(':has()', { ...OPTS, resolve: true });
    expect(result).toEqual({
      found: true,
      resolved_as: {
        input: ':has()',
        bcd_key: 'css.selectors.has',
        baseline_id: 'has',
        resolved_via: 'search',
      },
    });
  });

  it.each([
    ['Container queries (size)', 'container-queries', 13],
    ['Cascade layers', 'cascade-layers', 8],
  ])(
    'resolves "%s" through its feature: every tier 2 row carries one baseline_id',
    async (name, id, keyCount) => {
      const result = await resolveFeature(name, { ...OPTS, resolve: true });
      expect(result).toMatchObject({
        found: true,
        resolved_as: { input: name, bcd_key: null, baseline_id: id, resolved_via: 'search' },
      });
      if (!result.found) throw new Error('unreachable');
      expect(result.compat_keys).toHaveLength(keyCount);
    },
  );

  it.each([
    ['Array.prototype.at', 'javascript.builtins.Array.at'],
    ['String.prototype.replaceAll', 'javascript.builtins.String.replaceAll'],
    ['Element.prototype.animate', 'api.Element.animate'],
    ['element.animate', 'api.Element.animate'],
    ['display grid', 'css.properties.display.grid'],
    ['display: grid', 'css.properties.display.grid'],
    ['Array.prototype.at()', 'javascript.builtins.Array.at'],
    ['Object.setPrototypeOf', 'javascript.builtins.Object.setPrototypeOf'],
    ['position: sticky', 'css.properties.position.sticky'],
  ])('resolves the path_suffix notation "%s" to exactly %s', async (input, key) => {
    const result = await resolveFeature(input, { ...OPTS, resolve: true });
    expect(result).toMatchObject({
      found: true,
      resolved_as: { input, bcd_key: key, resolved_via: 'search' },
    });
    if (!result.found) throw new Error('unreachable');
    expect(result.compat_keys).toBeUndefined();
  });

  it.each([
    ['window.external', 'external', 'api.Window.external'],
    ['import defer', 'import-defer', 'javascript.statements.import.defer'],
    ['navigator.install()', 'navigator-install', 'api.Navigator.install'],
  ])(
    'resolves the feature named exactly "%s" to %s, not the suffix key %s it does not own',
    async (name, id) => {
      const result = await resolveFeature(name, { ...OPTS, resolve: true });
      expect(result).toMatchObject({
        found: true,
        resolved_as: { input: name, baseline_id: id, resolved_via: 'search' },
      });
    },
  );

  it('a suffix shared by keys of two features (referrer-policy and svg) is a miss', async () => {
    const result = await resolveFeature('referrerpolicy.unsafe-url', { ...OPTS, resolve: true });
    expect(result.found).toBe(false);
  });

  it('a top hit below tier 2 is a miss — "container query" tops out at tier 3, as "container queries" does', async () => {
    const search = await getSearchService();
    for (const query of ['container query', 'container queries']) {
      expect(search.rank(query, {})[0]?.tier).toBe(3);
      const result = await resolveFeature(query, { ...OPTS, resolve: true });
      expect(result.found).toBe(false);
    }
  });

  it('resolve: false never falls back to search, even for an unambiguous name', async () => {
    const result = await resolveFeature(':has()', OPTS);
    expect(result.found).toBe(false);
  });

  it('a tier-1/2 exact match still wins over resolve: true search when both apply', async () => {
    // "has" matches the web-features id directly (step 3) before search ever runs.
    const result = await resolveFeature('has', { ...OPTS, resolve: true });
    expect(result).toMatchObject({ resolved_as: { resolved_via: 'web_features_id' } });
  });
});
