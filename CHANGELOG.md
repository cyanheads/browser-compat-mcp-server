# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.4.1](changelog/0.4.x/0.4.1.md) — 2026-12-28

Browse web features by Baseline date or browser release, then search individual keys to see which parts shipped later.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-12-20 · ⚠️ Breaking

Baseline checks can estimate excluded traffic for a regional audience, and feature misses identify exact matches callers can retry.

## [0.3.2](changelog/0.3.x/0.3.2.md) — 2026-11-27

Measure failing browser traffic by audience and compare Node.js targets.

## [0.3.1](changelog/0.3.x/0.3.1.md) — 2026-11-11

Grouped browserslist targets are judged at every release they span, usage exclusion counts only default unprefixed support and reports the prefix-recoverable share, and requested page sizes up to 1000 are honored.

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-10-26

Browser support evidence preserves uncertainty and qualifications, with a published workflow guide for project shipping decisions.

## [0.2.1](changelog/0.2.x/0.2.1.md) — 2026-10-15

Multi-key web-features ids are judged on web-features' feature-level support. compat_keys is bounded, failing rows report the support statement and a whole-query failing_ranges summary, batch tools serve up to a cap and report the rest as omitted_features, and search matches singular and plural forms.

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-09-30 · ⚠️ Breaking

browsercompat_compare_support pages its target rows ten query targets at a time and counts a target as evaluated only where compatibility data was read, so a feature clears only when every target in the query was evaluated. Support notes and descriptions are plain text, and browsercompat_get_feature lists direct subkeys.

## [0.1.5](changelog/0.1.x/0.1.5.md) — 2026-09-26

Framework 0.13.9 adoption with clearer argument recovery and guarded Docker telemetry installs.

## [0.1.4](changelog/0.1.x/0.1.4.md) — 2026-09-22

Search now matches dotted and property-value notation, filters by web-features group and ECMAScript snapshot, and pages by offset; resolve: true correctly handles a name spanning several BCD keys.

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-09-20

The public hosted instance at browser-compat.caseyjhand.com/mcp is now published in server.json remotes and documented in the README.

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-09-19

The Docker image builds again — the production stage's install step had lost its RUN instruction, so docker build failed to parse the Dockerfile and 0.1.1 shipped no image.

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-09-19

Five browsercompat_* tools answering browser support and Baseline questions offline from bundled @mdn/browser-compat-data, web-features, caniuse-lite, and browserslist — no API key, no network, and no verdict claimed for a target browser the data could not evaluate.
