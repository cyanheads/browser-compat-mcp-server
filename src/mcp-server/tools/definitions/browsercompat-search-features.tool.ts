/**
 * @fileoverview Ranked key searches and feature browsing by Baseline date and browser release.
 * @module mcp-server/tools/definitions/browsercompat-search-features
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getBaselineService } from '@/services/baseline/baseline-service.js';
import { getBcdService } from '@/services/bcd/bcd-service.js';
import {
  DataVersionSchema,
  getDataVersion,
  renderDataVersion,
} from '@/services/data-version/data-version-service.js';
import { additionReleases } from '@/services/search/addition-releases.js';
import { filterResults } from '@/services/search/filter-results.js';
import { getSearchService, tokenize } from '@/services/search/search-service.js';
import { markdownText } from '@/utils/markdown-text.js';
import { formatSupportSummary } from './compat-shapes.js';

const ReleaseSchema = z.object({
  browser_id: z.string().describe('Core browser id in browser-compat-data.'),
  version: z
    .string()
    .describe('Release version. A leading ≤ on an addition means at or before this release.'),
  release_date: z
    .string()
    .optional()
    .describe('Release date when recorded by browser-compat-data.'),
});

function releaseLabel(release: z.infer<typeof ReleaseSchema>): string {
  return `${release.browser_id} ${release.version}${release.release_date ? ` (${release.release_date})` : ''}`;
}

const ResultSchema = z.object({
  bcd_key: z
    .string()
    .optional()
    .describe(
      'Matched browser-compat-data key. When browsing, present only for a feature with exactly one declared key.',
    ),
  baseline_id: z.string().optional().describe('web-features id covering this entry.'),
  name: z.string().optional().describe('web-features display name.'),
  description: z
    .string()
    .optional()
    .describe('web-features description or, when absent, the normalized BCD key description.'),
  key_description: z
    .string()
    .optional()
    .describe('Normalized BCD key description when description gives different web-features text.'),
  baseline_state: z
    .enum(['widely', 'newly', 'limited', 'not_mapped'])
    .describe(
      'Baseline state of the feature when browsing or keyless, otherwise of the matched key.',
    ),
  since_date: z
    .string()
    .optional()
    .describe('Recorded newly available date, retaining any ≤ bound.'),
  high_date: z
    .string()
    .optional()
    .describe('Recorded widely available date, retaining any ≤ bound.'),
  added_in: z
    .array(ReleaseSchema.describe('One matching first support release.'))
    .optional()
    .describe('Selected releases where web-features first records support for this result.'),
  matched_on: z
    .enum([
      'bcd_key',
      'baseline_id',
      'caniuse_id',
      'name',
      'caniuse_title',
      'path_suffix',
      'path_segment',
      'description',
      'path_tokens',
      'filters',
    ])
    .describe(
      'baseline_id matches every declared key plus keys associated by tag, even when the row lists another owner. caniuse_id matches the same rows through a unique Can I Use alias. path_suffix matches code notation, including the longest dotted suffix or a leading CSS at-rule or pseudo selector. Only complete notation can resolve. description matches either description independently.',
    ),
  support_summary: z
    .string()
    .describe(
      'Core browser additions from web-features for browsing and keyless hits, otherwise per-key BCD support including (partial), (prefixed) or (flagged). ≤ marks an upper bound, — unlisted, unsupported, removed or preview-only, and ? unknown.',
    ),
  mdn_url: z.string().optional().describe('MDN reference page for this key.'),
});

export const browsercompatSearchFeatures = tool('browsercompat_search_features', {
  description:
    'Find ranked browser-compat-data keys by name, code, web-features id or Can I Use id, or omit query to browse one row per web feature by filter. Browsing uses feature dates and support, so later keys such as api.Request.duplex under fetch need a query. Pass a result key or id to browsercompat_get_feature for details.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },

  input: z.object({
    query: z
      .string()
      .max(100)
      .optional()
      .describe(
        'Name, keyword, web-features id, unique Can I Use id (css-has), or code such as "Array.prototype.at", "navigator.clipboard.writeText", "display: grid;", "@media", ":has(> img)" or "<dialog>". Omit or pass "" with at least one filter to browse features by descending Baseline date, undated last, then id.',
      ),
    date_from: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Inclusive YYYY-MM-DD start. Use the recorded high date for baseline widely, otherwise the low date. A ≤ bound matches its printed day.',
      ),
    date_to: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Inclusive YYYY-MM-DD end, using the same milestone as date_from. Neither date applies to limited or not_mapped.',
      ),
    added_in: z
      .string()
      .min(1)
      .max(500)
      .optional()
      .describe(
        'Self-contained browserslist query such as "safari 27.3". Match first support in any selected core release, including grouped versions. ≤ matches its printed version. Desktop and mobile are separate.',
      ),
    namespace: z
      .enum([
        'api',
        'css',
        'html',
        'http',
        'javascript',
        'manifests',
        'mathml',
        'mediatypes',
        'svg',
        'webassembly',
        'webdriver',
        'webextensions',
      ])
      .optional()
      .describe('Restrict results to one top-level browser-compat-data namespace.'),
    baseline: z
      .enum(['widely', 'newly', 'limited', 'not_mapped'])
      .optional()
      .describe('Restrict results to one Baseline state. not_mapped requires a query.'),
    group: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe(
        'Restrict results to features in one web-features group or any group nested under it, for example "selectors" or "css". Keys with no web-features mapping never match. Call browsercompat_list_reference with topic groups for valid ids.',
      ),
    snapshot: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe(
        'Restrict results to features in one ECMAScript snapshot, for example "ecmascript-2023". Call browsercompat_list_reference with topic snapshots for valid ids.',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(10)
      .describe(
        'Results to return on this page, 1 to 1000; the page holds that many, fewer only once the matches run out. When matches remain past this page, nextOffset continues.',
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Number of ranked matches to skip before returning results, for paging past limit. Pass the nextOffset from the previous response.',
      ),
  }),

  output: z.object({
    results: z
      .array(ResultSchema.describe('One matched key or feature.'))
      .describe(
        'Ranked query hits or features ordered by Baseline date. Empty on a miss or an exhausted page.',
      ),
  }),

  enrichment: {
    data_version: DataVersionSchema.describe('Vintage of each bundled dataset behind this answer.'),
    totalCount: z.number().describe('Matches across every page, before offset and limit apply.'),
    truncated: z.boolean().optional().describe('True when more matches remain past this page.'),
    shown: z.number().optional().describe('Number of results on this page.'),
    cap: z.number().optional().describe('The page size requested in limit.'),
    nextOffset: z
      .number()
      .optional()
      .describe('The offset of the next page. Present only while matches remain past this page.'),
    appliedFilters: z
      .object({
        namespace: z.string().optional().describe('Namespace filter the search applied.'),
        baseline: z.string().optional().describe('Baseline filter the search applied.'),
        group: z
          .string()
          .optional()
          .describe('web-features group filter the search applied, nested groups included.'),
        snapshot: z.string().optional().describe('ECMAScript snapshot filter the search applied.'),
        date_from: z.string().optional().describe('Inclusive start of the Baseline window.'),
        date_to: z.string().optional().describe('Inclusive end of the Baseline window.'),
        added_in: z
          .string()
          .optional()
          .describe('Original browserslist selection for first support.'),
      })
      .optional()
      .describe('Filters the server applied to this search.'),
    targets_resolved: z
      .array(
        ReleaseSchema.extend({
          agent: z.string().describe('Resolved browserslist agent.'),
          version_token: z.string().describe('Resolved browserslist version or range.'),
        }).describe('A selected core release and the token that selected it.'),
      )
      .optional()
      .describe('Every core BCD release selected by added_in, even on an empty page.'),
    unchecked_targets: z
      .array(
        z
          .object({
            agent: z.string().describe('Resolved browserslist agent.'),
            version_token: z.string().describe('Resolved browserslist version or range.'),
            reason: z.string().describe('Why this token could not select a core release.'),
          })
          .describe('One unusable target.'),
      )
      .optional()
      .describe('Targets outside core browsers, unmapped agents and versions absent from BCD.'),
    noMatchNotice: z.string().optional().describe('How to broaden a search that matched nothing.'),
    offsetNotice: z
      .string()
      .optional()
      .describe('Why a page came back empty although the search matched.'),
  },

  enrichmentTrailer: {
    data_version: { render: renderDataVersion },
    appliedFilters: {
      render: (filters) =>
        `**Filters:** ${[
          filters?.namespace === undefined
            ? undefined
            : `namespace ${markdownText(filters.namespace)}`,
          filters?.baseline === undefined
            ? undefined
            : `baseline ${markdownText(filters.baseline)}`,
          filters?.group === undefined
            ? undefined
            : `group ${markdownText(filters.group)} (and nested groups)`,
          filters?.snapshot === undefined
            ? undefined
            : `snapshot ${markdownText(filters.snapshot)}`,
          filters?.date_from && `date_from ${filters.date_from}`,
          filters?.date_to && `date_to ${filters.date_to}`,
          filters?.added_in && `added_in ${markdownText(filters.added_in)}`,
        ]
          .filter(Boolean)
          .join(' · ')}`,
    },
    targets_resolved: {
      render: (rows) =>
        `**targets_resolved:** ${rows?.map((row) => `${row.agent} ${row.version_token} → ${releaseLabel(row)}`).join(' · ')}`,
    },
    unchecked_targets: {
      render: (rows) =>
        `**unchecked_targets:** ${rows?.map((row) => `${row.agent} ${row.version_token} (${row.reason})`).join(' · ')}`,
    },
    noMatchNotice: { render: (value) => `**No matches:** ${markdownText(value ?? '')}` },
    offsetNotice: { render: (value) => `**Past the end:** ${markdownText(value ?? '')}` },
  },

  errors: [
    {
      reason: 'invalid_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A nonempty query has no tokens, or browsing lacks a filter or requests not_mapped.',
      recovery:
        'Pass a query such as "clipboard" for not_mapped. To browse instead, start a new search with only namespace "css".',
    },
    {
      reason: 'invalid_date_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A date is invalid or date_from exceeds date_to.',
      recovery: 'Use calendar dates in YYYY-MM-DD form with date_from at or before date_to.',
    },
    {
      reason: 'incompatible_baseline',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A date window is combined with limited or not_mapped.',
      recovery: 'Remove the dates, omit baseline, or select newly or widely.',
    },
    {
      reason: 'invalid_target_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'browserslist rejected added_in or it depends on local configuration.',
      recovery:
        'Use a self-contained browserslist query such as "safari 27.3". Call browsercompat_list_reference with topic browserslist_agents for agent ids.',
      thrownBy: 'service',
    },
    {
      reason: 'no_core_releases',
      code: JsonRpcErrorCode.ValidationError,
      when: 'added_in selected no recorded release of a Baseline core browser.',
      recovery: 'Select a known core release such as "safari 27.3" or "chrome 110".',
    },
    {
      reason: 'unknown_group',
      code: JsonRpcErrorCode.ValidationError,
      when: 'group names no web-features group in the bundled data.',
      recovery:
        'Call browsercompat_list_reference with topic groups for the valid group ids, then retry with one of them or without group.',
    },
    {
      reason: 'unknown_snapshot',
      code: JsonRpcErrorCode.ValidationError,
      when: 'snapshot names no ECMAScript snapshot in the bundled data.',
      recovery:
        'Call browsercompat_list_reference with topic snapshots for the valid snapshot ids, then retry with one of them or without snapshot.',
    },
  ],

  async handler(input, ctx) {
    const dataVersion = await getDataVersion();
    ctx.enrich({ data_version: dataVersion });

    const query = input.query ?? '';
    if (query && tokenize(query).length === 0) {
      throw ctx.fail('invalid_query', `"${input.query}" normalizes to zero searchable tokens.`);
    }
    const { date_from, date_to } = input;
    if (date_from || date_to) {
      if (
        [date_from, date_to].some(
          (day) => day !== undefined && (day.length !== 10 || !z.iso.date().safeParse(day).success),
        ) ||
        (date_from && date_to && date_from > date_to)
      ) {
        throw ctx.fail('invalid_date_range');
      }
      if (input.baseline === 'limited' || input.baseline === 'not_mapped') {
        throw ctx.fail('incompatible_baseline');
      }
    }

    const [bcd, baseline, search] = await Promise.all([
      getBcdService(),
      getBaselineService(),
      getSearchService(),
    ]);

    if (input.group !== undefined && !Object.hasOwn(baseline.groups, input.group)) {
      throw ctx.fail('unknown_group', `"${input.group}" is not a web-features group.`, {
        ...ctx.recoveryFor('unknown_group'),
      });
    }
    if (input.snapshot !== undefined && !Object.hasOwn(baseline.snapshots, input.snapshot)) {
      throw ctx.fail('unknown_snapshot', `"${input.snapshot}" is not an ECMAScript snapshot.`);
    }

    const filters = {
      ...(input.namespace === undefined ? {} : { namespace: input.namespace }),
      ...(input.baseline === undefined ? {} : { baseline: input.baseline }),
      ...(input.group === undefined ? {} : { group: input.group }),
      ...(input.snapshot === undefined ? {} : { snapshot: input.snapshot }),
      ...(date_from === undefined ? {} : { date_from }),
      ...(date_to === undefined ? {} : { date_to }),
      ...(input.added_in === undefined ? {} : { added_in: input.added_in }),
    };
    const hasFilters = Object.keys(filters).length > 0;
    if (!query && (!hasFilters || input.baseline === 'not_mapped')) {
      throw ctx.fail('invalid_query');
    }
    if (hasFilters) ctx.enrich({ appliedFilters: filters });

    const selection =
      input.added_in === undefined
        ? undefined
        : await additionReleases(input.added_in, baseline.coreBrowserIds, bcd);
    if (selection) {
      const { targets_resolved, unchecked_targets } = selection;
      if (!targets_resolved.length) {
        const detail = unchecked_targets
          .map((row) => `${row.agent} ${row.version_token} (${row.reason})`)
          .join(', ');
        throw ctx.fail(
          'no_core_releases',
          `No core releases selected by added_in${detail ? ` — ${detail}` : ''}.`,
        );
      }
      ctx.enrich({ targets_resolved, ...(unchecked_targets.length ? { unchecked_targets } : {}) });
    }
    const ranked = query ? search.rank(query, filters) : undefined;
    const hits = filterResults(baseline, ranked, filters, selection?.byRelease);
    ctx.enrich.total(hits.length);

    const results = hits.slice(input.offset, input.offset + input.limit).map((hit) => {
      const leaf =
        hit.matched_on === 'filters' || hit.row.bcd_key === undefined
          ? undefined
          : bcd.leaf(hit.row.bcd_key);
      const support =
        leaf === undefined
          ? baseline.coreBrowserIds
              .map((id) => `${bcd.browserName(id)} ${hit.support ? (hit.support[id] ?? '—') : '?'}`)
              .join(', ')
          : formatSupportSummary(bcd.supportRows(leaf, baseline.coreBrowserIds));
      return {
        ...(hit.row.bcd_key === undefined ? {} : { bcd_key: hit.row.bcd_key }),
        ...(hit.row.baseline_id === undefined ? {} : { baseline_id: hit.row.baseline_id }),
        ...(hit.row.name === undefined ? {} : { name: hit.row.name }),
        ...(hit.row.description === undefined ? {} : { description: hit.row.description }),
        ...(hit.row.key_description === undefined
          ? {}
          : { key_description: hit.row.key_description }),
        baseline_state: hit.row.baseline_state,
        matched_on: hit.matched_on,
        ...(hit.since_date === undefined ? {} : { since_date: hit.since_date }),
        ...(hit.high_date === undefined ? {} : { high_date: hit.high_date }),
        ...(hit.added_in === undefined ? {} : { added_in: hit.added_in }),
        support_summary:
          query && hit.row.bcd_key === undefined
            ? `No browser-compat-data keys for this entry. ${support}`
            : support,
        ...(hit.row.mdn_url === undefined ? {} : { mdn_url: hit.row.mdn_url }),
      };
    });

    const nextOffset = input.offset + results.length;
    if (results.length > 0 && hits.length > nextOffset) {
      ctx.enrich.truncated({ shown: results.length, cap: input.limit });
      ctx.enrich({ nextOffset });
    }

    if (hits.length === 0) {
      const outside = query && hasFilters ? search.rank(query, {}).length : 0;
      const active = Object.entries(filters)
        .map(([name, value]) => `${name} ${value}`)
        .join(', ');
      const guidance = !query
        ? `No feature matched ${active}. Broaden the filters or pass a query to search individual keys.`
        : outside > 0
          ? `${outside} ${outside === 1 ? 'match' : 'matches'} outside ${active}. Re-run without the listed filters to see the results.`
          : `No feature matched "${query}". Try a property or method name, or start a new search with only namespace "css". Call browsercompat_list_reference with topic groups for group ids.`;
      const noMatchNotice = selection
        ? `${guidance} Selected releases: ${selection.targets_resolved.map(releaseLabel).join(', ')}.`
        : guidance;
      ctx.enrich({ noMatchNotice });
    } else if (results.length === 0) {
      ctx.enrich({
        offsetNotice: `offset ${input.offset} is at or past totalCount ${hits.length}. Re-run with an offset below ${hits.length}, or omit offset for the first page.`,
      });
    }

    ctx.log.debug('Searched features', {
      query,
      matches: hits.length,
      offset: input.offset,
      shown: results.length,
    });
    return { results };
  },

  format: (result) => {
    const lines = [`# ${result.results.length} matches`];
    for (const item of result.results) {
      lines.push('');
      lines.push(`## ${markdownText(item.name ?? item.bcd_key ?? item.baseline_id ?? 'Match')}`);
      const identity = [
        item.bcd_key === undefined ? undefined : `bcd_key ${markdownText(item.bcd_key)}`,
        item.baseline_id === undefined
          ? undefined
          : `baseline_id ${markdownText(item.baseline_id)}`,
      ].filter(Boolean);
      if (identity.length > 0) lines.push(identity.join(' · '));
      lines.push(`**baseline_state:** ${item.baseline_state} · **matched_on:** ${item.matched_on}`);
      if (item.since_date) lines.push(`**since_date:** ${item.since_date}`);
      if (item.high_date) lines.push(`**high_date:** ${item.high_date}`);
      if (item.added_in) lines.push(`**added_in:** ${item.added_in.map(releaseLabel).join(', ')}`);
      lines.push(`**support_summary:** ${markdownText(item.support_summary)}`);
      if (item.description) lines.push(markdownText(item.description));
      if (item.key_description)
        lines.push(`**key_description:** ${markdownText(item.key_description)}`);
      if (item.mdn_url) lines.push(`MDN: ${markdownText(item.mdn_url)}`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
