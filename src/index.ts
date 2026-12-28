#!/usr/bin/env node
/**
 * @fileoverview browser-compat-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { browsercompatCheckBaseline } from './mcp-server/tools/definitions/browsercompat-check-baseline.tool.js';
import { browsercompatCompareSupport } from './mcp-server/tools/definitions/browsercompat-compare-support.tool.js';
import { browsercompatGetFeature } from './mcp-server/tools/definitions/browsercompat-get-feature.tool.js';
import { browsercompatListReference } from './mcp-server/tools/definitions/browsercompat-list-reference.tool.js';
import { browsercompatSearchFeatures } from './mcp-server/tools/definitions/browsercompat-search-features.tool.js';
import { getBaselineService } from './services/baseline/baseline-service.js';
import { getBcdService } from './services/bcd/bcd-service.js';
import { getDataVersion } from './services/data-version/data-version-service.js';
import { getSearchService } from './services/search/search-service.js';
import { getTargetsService } from './services/targets/targets-service.js';

await createApp({
  name: 'browser-compat-mcp-server',
  title: 'browser-compat-mcp-server',
  cacheHints: {
    'tools/list': { ttlMs: 3_600_000, cacheScope: 'public' },
    'server/discover': { ttlMs: 3_600_000, cacheScope: 'public' },
  },
  tools: [
    browsercompatListReference,
    browsercompatGetFeature,
    browsercompatCheckBaseline,
    browsercompatSearchFeatures,
    browsercompatCompareSupport,
  ],
  resources: [],
  prompts: [],
  skills: 'skills',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  instructions:
    'Browser support and Baseline status from bundled MDN browser-compat-data, web-features and caniuse data. Lookups work offline without an API key or rate limit. Start at browsercompat_search_features when the key is unknown. Supply a query to inspect individual keys or use filters alone to browse whole features by Baseline date, browser release, group or snapshot. browsercompat_get_feature returns the full record. browsercompat_check_baseline checks up to 20 features per call. Feature inputs accept a BCD key (css.selectors.has), a web-features ID (has) or a mapped caniuse ID (css-has). Check resolved_as for the match. Unresolved features return found: false. A multi-key ID such as grid uses web-features’ own release per Baseline core browser for the feature as a whole. Search for the ID to check the versions of its individual compat_keys. browsercompat_compare_support requires an explicit browserslist query. Verdicts, coverage and totals cover the entire query on every call. Page target rows with target_limit (default 10, maximum 1000) and pass nextOffset as target_offset. A feature clears only when every target was evaluated and supports it. A known failure yields fails even when another target is unchecked. Unchecked targets without a known failure make a comparison inconclusive. browsercompat_list_reference lists namespaces, browser IDs, browserslist agents, Baseline states, groups and snapshots. Check data_version on each result because the snapshot may lag recent releases.',
  // Keyless public reference data — serve the full inventory without an auth gate.
  landing: { requireAuth: false },

  setup(core) {
    // Start the dataset loads without awaiting, so a hosted container warms
    // during boot while stdio startup stays instant. The first tool call awaits
    // the same promises.
    Promise.all([
      getBcdService(),
      getBaselineService(),
      getTargetsService(),
      getSearchService(),
      getDataVersion(),
    ]).catch((error: unknown) => {
      core.logger.error(
        'Dataset warm-up failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    });
  },
});
