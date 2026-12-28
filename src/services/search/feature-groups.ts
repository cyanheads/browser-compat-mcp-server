/**
 * @fileoverview Shared group expansion for ranked keys and feature browsing.
 * @module services/search/feature-groups
 */

import type { BaselineService } from '@/services/baseline/baseline-service.js';
import type { WebFeature } from '@/services/baseline/types.js';

/** Include every ancestor so a parent filter reaches its descendants. */
export function groupsFor(baseline: BaselineService, feature: WebFeature | undefined): string[] {
  const expanded = new Set<string>();
  for (const start of feature?.group ?? []) {
    let id: string | undefined = start;
    while (id !== undefined && !expanded.has(id)) {
      expanded.add(id);
      id = baseline.groups[id]?.parent;
    }
  }
  return [...expanded];
}
