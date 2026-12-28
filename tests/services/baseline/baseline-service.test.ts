/**
 * @fileoverview Tests for the Baseline service — the `by_compat_key` index,
 * the four reported Baseline states, redirect targets, and per-feature
 * caniuse/discouraged lookups. Runs against the real bundled `web-features`
 * snapshot.
 * @module tests/services/baseline/baseline-service.test
 */

import { describe, expect, it } from 'vitest';
import { BaselineService, getBaselineService } from '@/services/baseline/baseline-service.js';
import type { WebFeatureStatus } from '@/services/baseline/types.js';

describe('BaselineService — identity and lookups', () => {
  it('has() is true for a feature, a moved entry, and a split entry alike', async () => {
    const baseline = await getBaselineService();
    expect(baseline.has('has')).toBe(true);
    expect(baseline.has('display-grid-lanes')).toBe(true); // kind: moved
    expect(baseline.has('text-wrap-style')).toBe(true); // kind: split
    expect(baseline.has('not-a-real-feature-id')).toBe(false);
  });

  it('feature() returns undefined for a redirect entry, defined for a real feature', async () => {
    const baseline = await getBaselineService();
    expect(baseline.feature('has')).toBeDefined();
    expect(baseline.feature('display-grid-lanes')).toBeUndefined();
  });

  it('redirectTargets() reads a single moved target and a multi-target split in order', async () => {
    const baseline = await getBaselineService();
    expect(baseline.redirectTargets('display-grid-lanes')).toEqual(['grid-lanes']);
    expect(baseline.redirectTargets('text-wrap-style')).toEqual([
      'text-wrap',
      'text-wrap-balance',
      'text-wrap-pretty',
    ]);
  });

  it('redirectTargets() is empty for a real feature', async () => {
    const baseline = await getBaselineService();
    expect(baseline.redirectTargets('has')).toEqual([]);
  });
});

describe('BaselineService#keyOwner / baselineForKey — the by_compat_key authority (D13)', () => {
  it('keyOwner finds the single feature that owns a BCD key', async () => {
    const baseline = await getBaselineService();
    const owner = baseline.keyOwner('css.selectors.has');
    expect(owner?.featureId).toBe('has');
  });

  it('baselineForKey reports not_mapped for a key with no by_compat_key entry (D14)', async () => {
    const baseline = await getBaselineService();
    expect(baseline.baselineForKey('webextensions.api.action.ColorArray')).toEqual({
      state: 'not_mapped',
    });
  });

  it('baselineForKey resolves widely with the crossed dates for :has()', async () => {
    const baseline = await getBaselineService();
    expect(baseline.baselineForKey('css.selectors.has')).toEqual({
      state: 'widely',
      since_date: '2023-12-19',
      high_date: '2026-06-19',
    });
  });

  it('grid: the per-key Baseline can diverge in its dates from the feature-level rollup (D13)', async () => {
    const baseline = await getBaselineService();
    const rollup = baseline.baselineForFeature('grid');
    expect(rollup).toEqual({ state: 'widely', since_date: '2017-10-17', high_date: '2020-04-17' });

    const keys = baseline.compatKeys('grid');
    expect(keys.length).toBeGreaterThan(1);
    // At least one owned key must NOT share the rollup's high_date — proving
    // baselineForKey is never substituted with the feature-level rollup.
    const diverges = keys.some(
      (key) => baseline.baselineForKey(key).high_date !== rollup?.high_date,
    );
    expect(diverges).toBe(true);
  });

  it('passes a ≤-prefixed date through verbatim with date_is_upper_bound', async () => {
    // Verified against the installed web-features snapshot: two features carry
    // a ≤-prefixed baseline_low_date (≤2020-03-24, ≤2018-10-02).
    const baseline = await getBaselineService();
    const withUpperBound = Object.entries(baseline.features).find(
      ([, entry]) => entry.kind === 'feature' && entry.status.baseline_low_date?.startsWith('≤'),
    );
    expect(withUpperBound).toBeDefined();
    const [id] = withUpperBound as [string, unknown];
    const info = baseline.baselineForFeature(id);
    expect(info?.date_is_upper_bound).toBe(true);
    expect(info?.since_date?.startsWith('≤')).toBe(true);
  });
});

describe('BaselineService — expected wide availability', () => {
  const project = (status: WebFeatureStatus) =>
    new BaselineService(
      {
        sample: {
          kind: 'feature',
          name: 'Sample',
          description: '',
          description_html: '',
          spec: [],
          status,
        },
      },
      {},
      {},
      {},
    ).baselineForFeature('sample');

  it('clamps bounded month ends in leap and ordinary years, without promoting the state', () => {
    for (const [since_date, expected_high_date] of [
      ['≤2025-08-31', '≤2028-02-29'],
      ['≤2020-08-31', '≤2023-02-28'],
    ] as const) {
      expect(project({ baseline: 'low', baseline_low_date: since_date })).toStrictEqual({
        state: 'newly',
        since_date,
        expected_high_date,
        date_is_upper_bound: true,
      });
    }
    expect(project({ baseline: 'low' })).toStrictEqual({ state: 'newly' });
    expect(project({ baseline: false, baseline_low_date: '2020-01-01' })).not.toHaveProperty(
      'expected_high_date',
    );
  });

  it('reproduces every recorded high date from the feature or key’s own low date', async () => {
    const baseline = await getBaselineService();
    let checked = 0;
    const mismatches: string[] = [];
    for (const [id, feature] of Object.entries(baseline.features)) {
      if (feature.kind !== 'feature') continue;
      for (const [name, status] of Object.entries({
        [id]: feature.status,
        ...feature.status.by_compat_key,
      })) {
        if (status.baseline_high_date === undefined) continue;
        checked++;
        const estimate = project({ ...status, baseline: 'low' });
        if (estimate?.expected_high_date !== status.baseline_high_date) mismatches.push(name);
      }
    }
    expect(checked).toBe(9854);
    expect(mismatches).toEqual([]);
  });
});

describe('BaselineService#compatKeys / caniuseIds / discouraged', () => {
  it('does not alias a split or a case-folded collision, even after another declaration', async () => {
    const feature = (await getBaselineService()).feature('has');
    if (!feature) throw new Error('Missing has feature');
    const service = new BaselineService(
      {
        a: { ...feature, caniuse: ['shared', 'old', 'unique', 'Unique'] },
        b: { ...feature, caniuse: ['SHARED'] },
        c: { ...feature, caniuse: ['shared'] },
        old: { kind: 'split', redirect_targets: ['a', 'b'] },
      },
      {},
      {},
      {},
    );
    expect(service.caniuseTarget('SHARED')).toBeUndefined();
    expect(service.caniuseTarget('old')).toBeUndefined();
    expect(service.caniuseTarget('UnIqUe')).toBe('a');
    expect(service.caniuseTarget('constructor')).toBeUndefined();
  });

  it('compatKeys returns a single-entry array for a single-key feature', async () => {
    const baseline = await getBaselineService();
    expect(baseline.compatKeys('has')).toEqual(['css.selectors.has']);
  });

  it('compatKeys returns an empty array for features that own no BCD keys', async () => {
    const baseline = await getBaselineService();
    expect(baseline.compatKeys('intersection-observer-v2')).toEqual([]);
  });

  it('caniuseIds returns the feature’s caniuse[] array', async () => {
    const baseline = await getBaselineService();
    expect(baseline.caniuseIds('has')).toEqual(['css-has']);
  });

  it('caniuseIds is empty for a feature with no caniuse mapping', async () => {
    const baseline = await getBaselineService();
    const withoutCaniuse = Object.entries(baseline.features).find(
      ([, entry]) => entry.kind === 'feature' && !entry.caniuse,
    );
    expect(withoutCaniuse).toBeDefined();
    const [id] = withoutCaniuse as [string, unknown];
    expect(baseline.caniuseIds(id)).toEqual([]);
  });

  it('discouraged reports reason and according_to for a discouraged feature', async () => {
    const baseline = await getBaselineService();
    const discouragedEntry = Object.entries(baseline.features).find(
      ([, entry]) => entry.kind === 'feature' && entry.discouraged,
    );
    expect(discouragedEntry).toBeDefined();
    const [id] = discouragedEntry as [string, unknown];
    const result = baseline.discouraged(id);
    expect(result).toBeDefined();
    expect(typeof result?.reason).toBe('string');
    expect(Array.isArray(result?.according_to)).toBe(true);
  });

  it('discouraged is undefined for a feature web-features does not flag', async () => {
    const baseline = await getBaselineService();
    expect(baseline.discouraged('has')).toBeUndefined();
  });
});

describe('BaselineService#featureSupport / featureSupportRows — status.support (#26)', () => {
  it('featureSupport returns the feature-level status.support verbatim', async () => {
    const baseline = await getBaselineService();
    expect(baseline.featureSupport('grid')).toEqual({
      chrome: '57',
      chrome_android: '57',
      edge: '16',
      firefox: '52',
      firefox_android: '52',
      safari: '10.1',
      safari_ios: '10.3',
    });
    expect(baseline.featureSupport('display-contents')).toEqual({});
  });

  it('featureSupport is undefined for a redirect entry and an unknown id', async () => {
    const baseline = await getBaselineService();
    expect(baseline.featureSupport('display-grid-lanes')).toBeUndefined();
    expect(baseline.featureSupport('not-a-real-feature-id')).toBeUndefined();
  });

  it('featureSupportRows has one row per core browser, in core order, with ≤ bounds split out', async () => {
    const baseline = await getBaselineService();
    expect(baseline.featureSupportRows('paint-order')).toEqual([
      { browser_id: 'chrome', supported: true, version: '123' },
      { browser_id: 'chrome_android', supported: true, version: '123' },
      { browser_id: 'edge', supported: true, version: '123' },
      { browser_id: 'firefox', supported: true, version: '66', version_is_upper_bound: true },
      {
        browser_id: 'firefox_android',
        supported: true,
        version: '66',
        version_is_upper_bound: true,
      },
      { browser_id: 'safari', supported: true, version: '12', version_is_upper_bound: true },
      { browser_id: 'safari_ios', supported: true, version: '12', version_is_upper_bound: true },
    ]);
  });

  it('an unlisted core browser is a supported: false row with no version', async () => {
    const baseline = await getBaselineService();
    const unlisted = (browser_id: string) => ({ browser_id, supported: false });
    expect(baseline.featureSupportRows('customizable-select')).toStrictEqual([
      { browser_id: 'chrome', supported: true, version: '135' },
      { browser_id: 'chrome_android', supported: true, version: '135' },
      { browser_id: 'edge', supported: true, version: '135' },
      unlisted('firefox'),
      unlisted('firefox_android'),
      { browser_id: 'safari', supported: true, version: '27' },
      { browser_id: 'safari_ios', supported: true, version: '27' },
    ]);
    expect(baseline.featureSupportRows('display-contents')).toStrictEqual(
      baseline.coreBrowserIds.map(unlisted),
    );
    expect(baseline.coreBrowserIds).toHaveLength(7);
    expect(baseline.featureSupportRows('display-grid-lanes')).toBeUndefined();
  });
});

describe('BaselineService — groups, snapshots, core browsers', () => {
  it('exposes 107 groups and 11 ECMAScript snapshots', async () => {
    const baseline = await getBaselineService();
    expect(Object.keys(baseline.groups)).toHaveLength(107);
    expect(Object.keys(baseline.snapshots)).toHaveLength(11);
  });

  it('coreBrowserIds is the 7-browser Baseline core set', async () => {
    const baseline = await getBaselineService();
    expect([...baseline.coreBrowserIds]).toEqual([
      'chrome',
      'chrome_android',
      'edge',
      'firefox',
      'firefox_android',
      'safari',
      'safari_ios',
    ]);
  });
});
