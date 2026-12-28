/**
 * @fileoverview Resolve a browserslist selection to distinct, dated core-browser releases.
 * @module services/search/addition-releases
 */

import type { BcdService } from '@/services/bcd/bcd-service.js';
import { getTargetsService } from '@/services/targets/targets-service.js';

/** First support as printed by web-features, with the corresponding BCD release date. */
export interface Addition {
  browser_id: string;
  release_date?: string;
  version: string;
}

/** A target's compatibility floor can precede the actual token. Only count releases inside it. */
export async function additionReleases(query: string, core: readonly string[], bcd: BcdService) {
  const targets = await getTargetsService();
  const { resolved, unchecked } = await targets.resolveTargets(targets.queryTokens(query));
  const unchecked_targets: { agent: string; version_token: string; reason: string }[] =
    unchecked.map(({ agent, version_token, reason }) => ({ agent, version_token, reason }));
  const targets_resolved: (Addition & { agent: string; version_token: string })[] = [];
  const byRelease = new Map<string, Addition>();
  for (const { agent, version_token, bcd_browser: browser_id, span } of resolved) {
    if (!core.includes(browser_id)) {
      unchecked_targets.push({ agent, version_token, reason: 'non_core_browser' });
      continue;
    }
    const lower = version_token.split('-', 1)[0];
    const before = targets_resolved.length;
    for (const { index, version } of span) {
      if (version === null) continue;
      if (
        index === span[0]?.index &&
        lower !== version &&
        lower !== `${version}.0` &&
        `${lower}.0` !== version
      )
        continue;
      const date = bcd.releaseDate(browser_id, version);
      const release = {
        browser_id,
        version,
        ...(date === undefined ? {} : { release_date: date }),
      };
      targets_resolved.push({ agent, version_token, ...release });
      byRelease.set(`${browser_id} ${version}`, release);
    }
    if (before === targets_resolved.length) {
      unchecked_targets.push({ agent, version_token, reason: 'unknown_version' });
    }
  }
  return { targets_resolved, unchecked_targets, byRelease };
}
