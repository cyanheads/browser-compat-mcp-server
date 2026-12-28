---
name: browser-compat-guide
description: Assess concrete web code against a project's browser target policy with browsercompat_* tools. Use for shipping decisions, choosing between feature-level and subfeature evidence, or diagnosing historical browser failures and support qualifiers.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.3"
---

## Scope

Use this guide when reviewing the browser requirements of code being written or changed. The server supplies bundled compatibility evidence; it does not run the application, test a polyfill, or fetch the prose behind an MDN or specification link. Use the returned links when the decision depends on behavior beyond the compatibility record.

## Identifiers

`browsercompat_search_features` yields BCD keys for individual APIs, attributes, values, and other subfeatures, and web-features ids for broader capabilities. Keep BCD key casing exactly as returned: `api.Crypto` and `api.crypto` are different entries.

A feature ID such as `grid` answers for the capability as a whole. To check which parts lag, search for the canonical `resolved_as.baseline_id`. Page with `nextOffset` as `offset` while `matched_on` is `baseline_id`. Add `baseline: "limited"` to isolate limited keys. A shared key can display a different owner. Inspect the relevant key with `browsercompat_get_feature` before deciding whether the code needs a fallback.

Linter reports often use caniuse IDs. Check the resolved feature before relying on the answer. `css-has` maps to `has`, but `notifications` and `streams` already name web-features entries and keep those meanings. Search can recognize the outer rule in `@media (prefers-reduced-motion: reduce)`. Check the media feature itself before concluding that the condition works.

## Gates

1. Establish the project's browser target policy before making a project shipping claim. Baseline describes general availability across its core browsers; it does not replace the project's explicit targets. If the policy is unknown, report the available evidence and leave the project verdict unresolved.
2. Match the evidence to the code's behavior before accepting a feature-level answer. When a multi-key id cannot answer for the required browser or subfeature, inspect its keys and compare the relevant BCD key. Keep the target policy intact; excluding unchecked browsers to obtain a pass changes the question.
3. Separate lack of evidence from evidence of no support. A miss asks for identifier discovery; `not_mapped` means no Baseline mapping; `no_compat_data` means no per-browser compatibility record; an unchecked target remains unresolved. None alone proves that the browser cannot run the feature. When a search names matches outside the active filters, drop those filters to inspect them. If the query has no matches anywhere, try the property, method, or element name on its own.
4. Assess deprecation and discouragement separately from availability. `all_widely_available` ignores both. A removal date may be planned. Check each suggested replacement against the same targets and confirm it covers the behavior the code uses.
5. For an older target, inspect the statement behind its verdict before recommending a prefix, flag, or fallback. A current-browser support row can select a different statement from the one relevant to that historical release. Preserve partial-support qualifiers and version bounds when describing the result.
6. Complete the requested feature set before giving an aggregate decision: entries in `omitted_features` still need another call. Use whole-query verdicts and failure totals for the decision; page target rows only when their individual evidence is needed.
7. Carry the snapshot date or dataset versions into conclusions about recent browser changes. When the returned snapshot cannot establish a recent release's behavior, verify current primary evidence before giving a definitive answer.

## Core chain

Read the code to identify the exact API, property value, attribute, or subfeature it requires. Search for that behavior, inspect the candidate record, and confirm that its identifier describes the dependency. Compare those identifiers against the project's explicit browser policy. Report supported behavior, demonstrated failures, and unresolved coverage separately, with the returned evidence for each.

## Workflows

### Review a change for shipping

Use `browsercompat_check_baseline` for availability and advisories, then `browsercompat_compare_support` for the project’s targets. Read `failing_coverage_percent` for the traffic a failure affects and `failing_ranges` for the affected versions. For a regional audience, pass the same `usage_region` to both calls. Baseline’s `usage_percent_excluded` covers the full tracked audience, while `failing_coverage_percent` counts only failures among the selected targets. A fallback needs its own compatibility assessment.

When a figure is missing, follow `usageNotice` where it gives a comparison. For traffic in China, `targets: "> 0% in CN"` selects locally used versions and `usage_region: "CN"` weights them. Keep failures, unchecked targets and untracked traffic separate. Leave the cost unknown for an audience with no measurements.

### Find what changed

For a release inventory, omit `query` and pass `added_in`, for example `safari 27.3`. Check the resolved versions, especially on Android. A `≤` version is an upper bound. For a specific change inside an older feature, repeat the search with a query. `fetch` predates `api.Request.duplex`, so browsing the release alone misses that key.

For dates, choose the milestone first. `baseline: "widely"` with `date_from` filters on recorded wide availability. Other dated searches use the start of Baseline support. Treat `expected_high_date` as a planning estimate until the feature reaches `widely`.

### Diagnose a historical browser failure

Compare the exact failing browser version and the BCD key for the failing behavior. Inspect the failing row's support statement, then use `browsercompat_get_feature` to read the browser's main row and `other_statements`, including notes and links. An earlier prefixed or flagged implementation may be there even when the main row describes clean support in the newest release. If the verdict is unknown, preserve that uncertainty rather than inferring an exact release from a bound.

### Express the target policy

Pass a self-contained browserslist expression. Use explicit browser versions for a reproduction and the project's actual expression for a shipping review. A comma or `or` forms a union (`chrome 100, firefox 100`); `and` intersects selections (`last 2 versions and > 0.5%`). Do not turn a union into an intersection to reduce failures. `defaults` is a browserslist policy, not a way to load the project's configuration.

For Node.js, compare the specific BCD key. Node contributes zero to browser traffic, even when the feature fails there. A version beyond the newest recorded release stays unchecked, and a feature-level Baseline record alone cannot establish Node support.

Resolve configuration packages and custom usage statistics in the project's own environment before calling this server; it cannot read the caller's project configuration. Preserve the resulting browser/version targets when expressing them explicitly. Follow the tool's current query validation and recovery guidance.
