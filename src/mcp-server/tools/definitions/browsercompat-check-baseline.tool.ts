/**
 * @fileoverview Tool answering ship-or-not across up to 20 web features at
 * once: Baseline state and date, the limiting browser, deprecation and
 * discouragement flags, and the traffic share each feature excludes.
 * @module mcp-server/tools/definitions/browsercompat-check-baseline
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { markdown } from '@cyanheads/mcp-ts-core/utils';
import { getBaselineService } from '@/services/baseline/baseline-service.js';
import { resolveFeature } from '@/services/baseline/feature-resolver.js';
import { getBcdService } from '@/services/bcd/bcd-service.js';
import {
  DataVersionSchema,
  getDataVersion,
  renderDataVersion,
} from '@/services/data-version/data-version-service.js';
import {
  CANIUSE_ATTRIBUTION,
  getTargetsService,
  usageAudience,
} from '@/services/targets/targets-service.js';
import { markdownText } from '@/utils/markdown-text.js';
import {
  BaselineSchema,
  batchCompatKeys,
  DiscouragedSchema,
  FEATURES_MAX,
  FEATURES_PER_CALL,
  formatBaselineLine,
  formatBatchCompatKeys,
  formatDiscouraged,
  formatLimitingBrowser,
  formatOmittedFeatures,
  LimitingBrowserSchema,
  ResolvedAsSchema,
  UNKNOWN_REGION,
  UsageRegionSchema,
} from './compat-shapes.js';

/** A BCD key segment spelled with a vendor prefix, such as `-webkit-text-stroke`. */
const VENDOR_PREFIXED_SEGMENT = /^-(?:webkit|moz|ms|o)-/;

/**
 * True when the feature owns at least one compat key and every one names a
 * vendor-prefixed identifier: the feature is spelled with the prefix, so
 * caniuse's prefix-required support is support for it as written.
 */
function spelledWithPrefix(compatKeys: string[]): boolean {
  return (
    compatKeys.length > 0 &&
    compatKeys.every((key) =>
      key.split('.').some((segment) => VENDOR_PREFIXED_SEGMENT.test(segment)),
    )
  );
}

const ResultSchema = z.object({
  input: z.string().describe('The feature string as the caller sent it.'),
  found: z.boolean().describe('True when the feature string resolved to a tracked entry.'),
  outcome: z
    .enum(['found', 'no_compat_data', 'miss'])
    .describe(
      'found when Baseline data was returned, no_compat_data when the entry owns no browser-compat-data keys, miss when nothing matched.',
    ),
  resolved_as: ResolvedAsSchema.nullable().describe(
    'How the feature string was matched, or null on a miss.',
  ),
  name: z.string().optional().describe('web-features display name for the feature.'),
  baseline: BaselineSchema.optional().describe('Baseline state, dates and conditional estimate.'),
  limiting_browser: LimitingBrowserSchema.optional().describe(
    'Among the Baseline core browsers, the one whose required release is newest by release date. For a single key, present only when every core browser has full, unprefixed, unflagged support at a resolvable added release; for an id spanning more than one key, read from web-features’ feature-level support for the feature as a whole and present only when it lists all seven core browsers.',
  ),
  deprecated: z
    .boolean()
    .optional()
    .describe(
      'True when browser-compat-data marks the key deprecated. Absent for keys that record no status and for ids spanning more than one key.',
    ),
  experimental: z
    .boolean()
    .optional()
    .describe(
      'True when browser-compat-data marks the key experimental. Absent under the same conditions as deprecated.',
    ),
  discouraged: DiscouragedSchema.optional().describe(
    'Present when web-features records that the feature is discouraged.',
  ),
  usage_percent_excluded: z
    .number()
    .optional()
    .describe(
      'Feature-level percentage points of traffic globally or in usage_region excluded: browser versions where caniuse records no support that works by default, so partial, prefix-required, flag-gated, and unknown support all count as excluded. For a feature whose compat keys all name a vendor-prefixed identifier, such as -webkit-text-stroke, prefix-required support counts as supported. A resolved BCD key receives the figure only when it is the feature’s sole declared compat key. Absent without caniuse data — never zero in that case.',
    ),
  usage_percent_prefixed: z
    .number()
    .optional()
    .describe(
      'Of usage_percent_excluded, the percentage points of traffic globally or in usage_region where the feature works only with a vendor prefix; writing the prefixed form recovers this share. Present whenever usage_percent_excluded is, and never larger.',
    ),
  usage_source: z
    .string()
    .optional()
    .describe(
      'What usage_percent_excluded and usage_percent_prefixed are shares of. Present whenever those figures are.',
    ),
  compat_keys: z
    .array(z.string())
    .optional()
    .describe(
      'Present when the web-features id spans more than one browser-compat-data key, or as an empty list when it owns none: its first 10 keys in declaration order, with compat_keys_total counting all of them. Call browsercompat_get_feature with the id for the rest and its feature-level support per core browser, or with one of these keys for per-browser data. Call browsercompat_search_features with resolved_as.baseline_id as query for per-key Baseline states and support summaries. Filter by baseline and follow nextOffset as offset while matched_on is baseline_id.',
    ),
  compat_keys_total: z
    .number()
    .int()
    .optional()
    .describe('Every browser-compat-data key the id owns. Present with compat_keys.'),
  guidance: z.string().optional().describe('What to do next when the feature did not resolve.'),
});

export const browsercompatCheckBaseline = tool('browsercompat_check_baseline', {
  description:
    'Check whether web features are safe to ship: Baseline state and dates with a conditional estimate of wide availability for newly available features, the browser and version that limits support, whether the feature is deprecated or discouraged, and the percentage points of traffic that requiring it would exclude, globally or in usage_region. Evaluates up to 20 BCD keys, web-features ids or unique Can I Use ids per call; up to 100 may be sent, and entries past the 20th come back unevaluated in omitted_features for the next call.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },

  input: z.object({
    features: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(FEATURES_MAX)
      .describe(
        'Entries to check, each a browser-compat-data key such as css.selectors.has, a web-features id such as has, or a unique Can I Use id such as css-has, 1 to 200 characters. Web-features ids take precedence. Can I Use aliases resolve to the whole mapped feature. The first 20 are evaluated per call; up to 100 are accepted, and entries past the 20th are returned unevaluated in omitted_features. More than 100 entries, or an empty or longer entry anywhere in the list, is rejected against this schema; a whitespace-only entry anywhere returns invalid_feature_input. Call browsercompat_search_features first for any entry whose key you do not already know.',
      ),
    usage_region: z
      .string()
      .optional()
      .describe(
        'Audience for excluded and prefix-required traffic. Use a bundled country code such as CN or an alt-xx code such as alt-as. The default is global traffic. This does not change Baseline status.',
      ),
    resolve: z
      .boolean()
      .default(false)
      .describe(
        'When true, an entry that is neither a key nor an id falls back to the search index, such as "Container queries (size)" or "Element.prototype.animate". Its best exact matches are accepted only when they name one feature: a single key resolves to that key, several keys of one web-features feature resolve to the feature with its feature-level Baseline and compat_keys, and matches spanning two features are a miss. Off by default so a typo returns a miss you can correct. If an exact match would resolve the entry, the miss suggests it and how to retry.',
      ),
  }),

  output: z.object({
    usage_region: UsageRegionSchema,
    results: z
      .array(ResultSchema.describe('One result per evaluated entry, in input order.'))
      .describe(
        'One result per evaluated entry — the first 20. A miss is a result, not a failure.',
      ),
    omitted_features: z
      .array(z.string())
      .optional()
      .describe(
        'Entries past the first 20, verbatim and in input order, that were not evaluated. Present only when the call sent more than 20; pass them as features in the next call.',
      ),
    all_widely_available: z
      .boolean()
      .describe(
        'True only when every entry resolved and reports Baseline widely. A single miss, or any entry in omitted_features, forces false. Deprecation and discouragement do not enter this answer.',
      ),
  }),

  enrichment: {
    data_version: DataVersionSchema.describe('Vintage of each bundled dataset behind this answer.'),
    totalCount: z.number().describe('Number of results returned.'),
    attribution: z
      .string()
      .optional()
      .describe('Required attribution for the caniuse-derived usage figures in this response.'),
    unresolvedNotice: z
      .string()
      .optional()
      .describe('Names the entries that did not resolve and how to find the right key.'),
    usageNotice: z
      .string()
      .optional()
      .describe(
        'Resolved entries without an exclusion figure and how to compare them where possible.',
      ),
  },

  enrichmentTrailer: {
    data_version: { render: renderDataVersion },
    attribution: { render: (value) => `**Usage data:** ${markdownText(value ?? '')}` },
    unresolvedNotice: { render: (value) => `**Unresolved:** ${markdownText(value ?? '')}` },
    usageNotice: {
      render: (value) =>
        `**Usage:** ${markdown()
          .inlineCode(value ?? '')
          .build()}`,
    },
  },

  errors: [
    UNKNOWN_REGION,
    {
      reason: 'invalid_feature_input',
      code: JsonRpcErrorCode.ValidationError,
      when: 'An entry in features is whitespace-only, including an entry past the 20th. An empty or over-200-character entry is rejected against the input schema instead.',
      recovery:
        'Replace the whitespace-only entry with a BCD key such as css.selectors.has, a web-features id such as has or a Can I Use id such as css-has; use browsercompat_search_features to find one.',
    },
  ],

  async handler(input, ctx) {
    const dataVersion = await getDataVersion();
    ctx.enrich({ data_version: dataVersion });

    if (input.features.some((entry) => entry.trim().length === 0)) {
      throw ctx.fail(
        'invalid_feature_input',
        'One or more entries in features are whitespace-only.',
        { ...ctx.recoveryFor('invalid_feature_input') },
      );
    }

    const [bcd, baseline, targets] = await Promise.all([
      getBcdService(),
      getBaselineService(),
      getTargetsService(),
    ]);

    const regionalUsage = targets.regionalUsage(input.usage_region);
    const usageSource = `Feature-level caniuse figure; reported for a BCD key only when it is the feature’s sole declared compat key. Percentage points of ${usageAudience(regionalUsage?.region)}; untracked traffic is unknown.`;
    const evaluated = input.features.slice(0, FEATURES_PER_CALL);
    const omitted = input.features.slice(FEATURES_PER_CALL);
    const results: z.infer<typeof ResultSchema>[] = [];
    const unresolved: string[] = [];
    const comparable: string[] = [];
    const noKeys: string[] = [];
    let anyUsage = false;

    for (const entry of evaluated) {
      const query = entry.trim();
      const resolution = await resolveFeature(query, {
        resolve: input.resolve,
        toolName: 'browsercompat_check_baseline',
      });
      if (!resolution.found) {
        unresolved.push(query);
        results.push({
          input: entry,
          found: false,
          outcome: 'miss',
          resolved_as: null,
          guidance: resolution.guidance,
        });
        continue;
      }

      const resolvedAs = resolution.resolved_as;
      const key = resolvedAs.bcd_key;
      const featureId = resolvedAs.baseline_id;
      const feature = featureId === null ? undefined : baseline.feature(featureId);
      const leaf = key === null ? undefined : bcd.leaf(key);
      const compatKeys = resolution.compat_keys;

      const baselineInfo =
        key !== null
          ? baseline.baselineForKey(key)
          : featureId !== null
            ? baseline.baselineForFeature(featureId)
            : undefined;
      /** An id spanning several keys is answered from web-features' own feature-level support. */
      const featureLevel =
        featureId !== null && (compatKeys?.length ?? 0) > 0
          ? baseline.featureSupport(featureId)
          : undefined;
      const limiting =
        leaf !== undefined
          ? bcd.limitingBrowser(leaf, baseline.coreBrowserIds)
          : featureLevel !== undefined
            ? bcd.featureLimitingBrowser(featureLevel, baseline.coreBrowserIds)
            : undefined;
      const discouraged = featureId === null ? undefined : baseline.discouraged(featureId);
      const featureKeys = featureId === null ? [] : baseline.compatKeys(featureId);
      const usageMatches = key === null || (featureKeys.length === 1 && featureKeys[0] === key);
      const usage =
        featureId === null || !usageMatches
          ? undefined
          : targets.excludedUsage(baseline.caniuseIds(featureId), {
              spelledWithPrefix: spelledWithPrefix(featureKeys),
              ...(regionalUsage && { cells: regionalUsage.cells }),
            });
      const noCompatData = key === null && (compatKeys?.length ?? 0) === 0;
      if (usage !== undefined) anyUsage = true;
      else if (noCompatData) noKeys.push(entry);
      else comparable.push(entry);

      results.push({
        input: entry,
        found: true,
        outcome: noCompatData ? 'no_compat_data' : 'found',
        resolved_as: resolvedAs,
        ...(feature?.name === undefined ? {} : { name: feature.name }),
        ...(baselineInfo === undefined ? {} : { baseline: baselineInfo }),
        ...(limiting === undefined ? {} : { limiting_browser: limiting }),
        ...(leaf?.status === undefined
          ? {}
          : { deprecated: leaf.status.deprecated, experimental: leaf.status.experimental }),
        ...(discouraged === undefined ? {} : { discouraged }),
        ...(usage === undefined
          ? {}
          : {
              usage_percent_excluded: usage.excludedPercent,
              usage_percent_prefixed: usage.prefixedPercent,
              usage_source: usageSource,
            }),
        ...(compatKeys === undefined ? {} : batchCompatKeys(compatKeys)),
      });
    }

    ctx.enrich.total(results.length);
    if (anyUsage) ctx.enrich({ attribution: regionalUsage?.attribution ?? CANIUSE_ATTRIBUTION });
    if (comparable.length || noKeys.length) {
      const parts = ['No caniuse exclusion figure.'];
      if (regionalUsage?.cells.length === 0) {
        parts.push(
          `There are no measurements for ${regionalUsage.region} for ${JSON.stringify([...comparable, ...noKeys])}.`,
        );
      } else {
        if (noKeys.length) {
          parts.push(`${JSON.stringify(noKeys)} have no browser-compat-data keys to compare.`);
        }
        if (comparable.length) {
          const args = {
            features: comparable,
            targets: regionalUsage ? `> 0% in ${regionalUsage.region}` : '> 0%',
            usage_region: regionalUsage?.region,
            ...(input.resolve && { resolve: true }),
          };
          parts.push(
            `For a separate estimate, call browsercompat_compare_support with ${JSON.stringify(args)}. For each result, failing_coverage_percent is known failing traffic and unchecked_coverage_percent is unknown among selected targets. Untracked traffic remains unknown.`,
          );
        }
      }
      ctx.enrich({ usageNotice: parts.join(' ') });
    }
    if (unresolved.length > 0) {
      ctx.enrich({
        unresolvedNotice: `${unresolved.length} of ${results.length} entries did not resolve: ${unresolved.join(', ')}. See the guidance for each entry.`,
      });
    }

    const allWidelyAvailable =
      omitted.length === 0 &&
      results.every((result) => result.outcome !== 'miss' && result.baseline?.state === 'widely');

    ctx.log.debug('Checked Baseline', {
      requested: input.features.length,
      omitted: omitted.length,
      unresolved: unresolved.length,
    });

    return {
      results,
      ...(regionalUsage && { usage_region: regionalUsage.region }),
      ...(omitted.length === 0 ? {} : { omitted_features: omitted }),
      all_widely_available: allWidelyAvailable,
    };
  },

  format: (result) => {
    const lines = [`# Baseline check — ${result.results.length} features`];
    lines.push(`**all_widely_available:** ${result.all_widely_available}`);
    if (result.usage_region) lines.push(`**usage_region:** ${result.usage_region}`);
    for (const item of result.results) {
      lines.push('');
      lines.push(`## ${markdownText(item.name ?? item.input)}`);
      lines.push(
        `**input:** ${markdownText(item.input)} · **found:** ${item.found} · **outcome:** ${item.outcome}`,
      );
      if (item.resolved_as) {
        lines.push(
          `**Resolved:** "${markdownText(item.resolved_as.input)}" → bcd_key ${markdownText(item.resolved_as.bcd_key ?? 'none')} · baseline_id ${markdownText(item.resolved_as.baseline_id ?? 'none')} · via ${item.resolved_as.resolved_via}`,
        );
      }
      if (item.baseline) lines.push(formatBaselineLine(item.baseline));
      if (item.limiting_browser) {
        lines.push(
          formatLimitingBrowser(
            item.limiting_browser,
            item.resolved_as?.bcd_key === null ? 'feature' : 'key',
          ),
        );
      }
      if (item.deprecated !== undefined) lines.push(`**deprecated:** ${item.deprecated}`);
      if (item.experimental !== undefined) lines.push(`**experimental:** ${item.experimental}`);
      if (item.discouraged) lines.push(formatDiscouraged(item.discouraged));
      if (item.usage_percent_excluded !== undefined) {
        lines.push(`**usage_percent_excluded:** ${item.usage_percent_excluded}%`);
      }
      if (item.usage_percent_prefixed !== undefined) {
        lines.push(`**usage_percent_prefixed:** ${item.usage_percent_prefixed}%`);
      }
      if (item.usage_source !== undefined)
        lines.push(`**usage_source:** ${markdownText(item.usage_source)}`);
      if (item.compat_keys) {
        lines.push(
          `**compat_keys:** ${formatBatchCompatKeys(item.compat_keys, item.compat_keys_total ?? item.compat_keys.length, item.resolved_as?.baseline_id ?? item.input)}`,
        );
      }
      if (item.guidance) lines.push(markdownText(item.guidance));
    }
    if (result.omitted_features) lines.push('', formatOmittedFeatures(result.omitted_features));
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
