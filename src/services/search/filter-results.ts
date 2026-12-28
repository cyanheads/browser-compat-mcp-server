/**
 * @fileoverview Feature browsing and date/release filters shared with ranked key searches.
 * @module services/search/filter-results
 */

import type { BaselineService } from '@/services/baseline/baseline-service.js';
import type { WebFeatureStatus } from '@/services/baseline/types.js';
import type { Addition } from './addition-releases.js';
import { groupsFor } from './feature-groups.js';
import type { IndexRow, MatchedOn, SearchFilters, SearchHit } from './types.js';

interface Candidate {
  matched_on: MatchedOn | 'filters';
  row: Pick<
    IndexRow,
    | 'baseline_state'
    | 'baseline_id'
    | 'bcd_key'
    | 'name'
    | 'description'
    | 'key_description'
    | 'mdn_url'
  >;
}

/** A feature may span several namespaces. No one of its keys stands for the others. */
function browse(baseline: BaselineService, filters: SearchFilters): Candidate[] {
  const rows: Candidate[] = [];
  for (const [id, feature] of Object.entries(baseline.features)) {
    if (feature.kind !== 'feature') continue;
    const keys = feature.compat_features;
    if (filters.namespace && !keys?.some((key) => key.startsWith(`${filters.namespace}.`)))
      continue;
    if (filters.group && !groupsFor(baseline, feature).includes(filters.group)) continue;
    if (filters.snapshot && !feature.snapshot?.includes(filters.snapshot)) continue;
    const info = baseline.baselineForFeature(id);
    if (!info || (filters.baseline && info.state !== filters.baseline)) continue;
    rows.push({
      matched_on: 'filters',
      row: {
        baseline_id: id,
        baseline_state: info.state,
        name: feature.name,
        description: feature.description,
        ...(keys?.length === 1 ? { bcd_key: keys[0] } : {}),
      },
    });
  }
  return rows;
}

function additions(status: WebFeatureStatus | undefined, releases: ReadonlyMap<string, Addition>) {
  const matches: Addition[] = [];
  for (const [browser, version] of Object.entries(status?.support ?? {})) {
    const release = releases.get(`${browser} ${version.replace(/^≤/, '')}`);
    if (release) matches.push({ ...release, version });
  }
  return matches;
}

/** Preserve query order. Without a query, sort features by the selected Baseline milestone. */
export function filterResults(
  baseline: BaselineService,
  ranked: SearchHit[] | undefined,
  filters: SearchFilters & { date_from?: string; date_to?: string },
  releases?: ReadonlyMap<string, Addition>,
) {
  const candidates = ranked ?? browse(baseline, filters);
  const hits = [];
  for (const { row, matched_on } of candidates) {
    const key = matched_on === 'filters' ? undefined : row.bcd_key;
    const status =
      key !== undefined
        ? baseline.keyOwner(key)?.status
        : row.baseline_id === undefined
          ? undefined
          : baseline.feature(row.baseline_id)?.status;
    const since_date = status?.baseline_low_date;
    const high_date = status?.baseline_high_date;
    const date = (filters.baseline === 'widely' ? high_date : since_date)?.replace(/^≤/, '');
    if (filters.date_from && (!date || date < filters.date_from)) continue;
    if (filters.date_to && (!date || date > filters.date_to)) continue;
    const added_in = releases && additions(status, releases);
    if (added_in?.length === 0) continue;
    hits.push({ row, matched_on, date, since_date, high_date, added_in, support: status?.support });
  }
  if (!ranked) {
    hits.sort(
      (a, b) =>
        (b.date ?? '').localeCompare(a.date ?? '') ||
        (a.row.baseline_id ?? '').localeCompare(b.row.baseline_id ?? ''),
    );
  }
  return hits;
}
