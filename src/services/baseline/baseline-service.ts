/**
 * @fileoverview Baseline service — the web-features feature map, the
 * `by_compat_key` index that is the authority for per-key Baseline state, each
 * feature's own core-browser `status.support`, the redirect map for moved and
 * split entries, groups, and snapshots.
 * @module services/baseline/baseline-service
 */

import type {
  BaselineInfo,
  BaselineState,
  DiscouragedInfo,
  FeatureSupportRow,
  RawBaseline,
  WebFeature,
  WebFeatureEntry,
  WebFeatureGroup,
  WebFeatureSnapshot,
  WebFeatureStatus,
} from './types.js';

/** Map a raw web-features baseline value onto the reported state word. */
function stateFor(raw: RawBaseline): Exclude<BaselineState, 'not_mapped'> {
  if (raw === 'high') return 'widely';
  if (raw === 'low') return 'newly';
  return 'limited';
}

/** Project the 30-month threshold in UTC, clamping overflow to the target month's last day. */
function expectedHighDate(low: string): string {
  const bound = low.startsWith('≤') ? '≤' : '';
  const date = new Date(low.slice(bound.length));
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + 30);
  if (date.getUTCDate() !== day) date.setUTCDate(0);
  return `${bound}${date.toISOString().slice(0, 10)}`;
}

/** Build the reported Baseline shape from a status block, preserving `≤` dates verbatim. */
function baselineFrom(status: WebFeatureStatus): BaselineInfo {
  const low = status.baseline_low_date;
  const high = status.baseline_high_date;
  const isUpperBound = Boolean(low?.startsWith('≤')) || Boolean(high?.startsWith('≤'));
  return {
    state: stateFor(status.baseline),
    ...(low === undefined ? {} : { since_date: low }),
    ...(high === undefined ? {} : { high_date: high }),
    ...(status.baseline === 'low' && low !== undefined
      ? { expected_high_date: expectedHighDate(low) }
      : {}),
    ...(isUpperBound ? { date_is_upper_bound: true } : {}),
  };
}

/**
 * In-memory index over the bundled web-features snapshot. Immutable and
 * process-global.
 */
export class BaselineService {
  readonly features: Record<string, WebFeatureEntry>;
  readonly groups: Record<string, WebFeatureGroup>;
  readonly snapshots: Record<string, WebFeatureSnapshot>;
  readonly coreBrowserIds: readonly string[];

  private readonly owners: Map<string, { featureId: string; status: WebFeatureStatus }>;
  /** A null target records a collision, even if a third declaration follows. */
  private readonly caniuseTargets = new Map<string, string | null>();

  constructor(
    features: Record<string, WebFeatureEntry>,
    groups: Record<string, WebFeatureGroup>,
    snapshots: Record<string, WebFeatureSnapshot>,
    browsers: Record<string, unknown>,
  ) {
    this.features = features;
    this.groups = groups;
    this.snapshots = snapshots;
    this.coreBrowserIds = Object.keys(browsers).sort();

    this.owners = new Map();
    for (const [featureId, entry] of Object.entries(features)) {
      if (entry.kind !== 'feature') continue;
      for (const alias of entry.caniuse ?? []) {
        const id = alias.toLowerCase();
        if (this.has(id)) continue;
        const prior = this.caniuseTargets.get(id);
        this.caniuseTargets.set(id, prior === undefined || prior === featureId ? featureId : null);
      }
      const byCompatKey = entry.status.by_compat_key;
      if (!byCompatKey) continue;
      for (const [key, status] of Object.entries(byCompatKey)) {
        this.owners.set(key, { featureId, status });
      }
    }
  }

  /** True when the id names a web-features entry of any kind. */
  has(id: string): boolean {
    return Object.hasOwn(this.features, id);
  }

  /** The web-features entry for an id, or `undefined`. */
  entry(id: string): WebFeatureEntry | undefined {
    return this.features[id];
  }

  /** The entry for an id when it is a real feature rather than a redirect. */
  feature(id: string): WebFeature | undefined {
    const entry = this.features[id];
    return entry && entry.kind === 'feature' ? entry : undefined;
  }

  /** Targets of a moved or split entry, in declaration order. */
  redirectTargets(id: string): string[] {
    const entry = this.features[id];
    if (!entry || entry.kind === 'feature') return [];
    if (entry.redirect_targets) return [...entry.redirect_targets];
    return entry.redirect_target ? [entry.redirect_target] : [];
  }

  /** The feature that owns a BCD key in `by_compat_key`, the authority for Baseline. */
  keyOwner(bcdKey: string): { featureId: string; status: WebFeatureStatus } | undefined {
    return this.owners.get(bcdKey);
  }

  /** Baseline reported for one BCD key — `not_mapped` when web-features owns no entry. */
  baselineForKey(bcdKey: string): BaselineInfo {
    const owner = this.owners.get(bcdKey);
    if (!owner) return { state: 'not_mapped' };
    return baselineFrom(owner.status);
  }

  /** Baseline rolled up for one feature id, when the id names a real feature. */
  baselineForFeature(id: string): BaselineInfo | undefined {
    const feature = this.feature(id);
    return feature ? baselineFrom(feature.status) : undefined;
  }

  /**
   * web-features' feature-level `status.support` — the core-browser releases
   * feature-level Baseline is computed from — when the id names a real feature.
   */
  featureSupport(id: string): Record<string, string> | undefined {
    const feature = this.feature(id);
    return feature ? { ...feature.status.support } : undefined;
  }

  /** `featureSupport` as one row per core browser, in core order, with `≤` split into a flag. */
  featureSupportRows(id: string): FeatureSupportRow[] | undefined {
    const support = this.featureSupport(id);
    if (!support) return undefined;
    return this.coreBrowserIds.map((browserId) => {
      const listed = support[browserId];
      if (listed === undefined) return { browser_id: browserId, supported: false };
      const isUpperBound = listed.startsWith('≤');
      return {
        browser_id: browserId,
        supported: true,
        version: isUpperBound ? listed.slice(1) : listed,
        ...(isUpperBound ? { version_is_upper_bound: true } : {}),
      };
    });
  }

  /** The BCD keys a feature owns, in declaration order. */
  compatKeys(id: string): string[] {
    return [...(this.feature(id)?.compat_features ?? [])];
  }

  /** caniuse feature ids a web feature maps onto, in declaration order. */
  caniuseIds(id: string): string[] {
    return [...(this.feature(id)?.caniuse ?? [])];
  }

  /** Resolve only unique Can I Use ids that leave every web-features id, move and split intact. */
  caniuseTarget(id: string): string | undefined {
    return this.caniuseTargets.get(id.toLowerCase()) ?? undefined;
  }

  /** Why a feature is discouraged, when web-features says so. */
  discouraged(id: string): DiscouragedInfo | undefined {
    const discouraged = this.feature(id)?.discouraged;
    if (!discouraged) return undefined;
    const { reason, according_to, alternatives, removal_date } = discouraged;
    return {
      reason,
      according_to: [...according_to],
      ...(alternatives === undefined ? {} : { alternatives: [...alternatives] }),
      ...(removal_date === undefined ? {} : { removal_date }),
    };
  }
}

let servicePromise: Promise<BaselineService> | undefined;

/** Load and index the bundled web-features snapshot exactly once per process. */
async function loadBaselineService(): Promise<BaselineService> {
  const imported = await import('web-features');
  return new BaselineService(
    imported.features as unknown as Record<string, WebFeatureEntry>,
    imported.groups as unknown as Record<string, WebFeatureGroup>,
    imported.snapshots as unknown as Record<string, WebFeatureSnapshot>,
    imported.browsers as unknown as Record<string, unknown>,
  );
}

/** Promise-memoized accessor — the first caller pays the load, everyone else awaits it. */
export function getBaselineService(): Promise<BaselineService> {
  servicePromise ??= loadBaselineService();
  return servicePromise;
}
