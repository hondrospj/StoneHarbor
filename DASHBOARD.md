# Coastal flood dashboard

The public client runs directly from `index.html`. Serve the repository root over HTTP for local testing. The archive, fonts, charts and map scripts load from the same site. The selected station’s live readings, forecast, alert feed and map tiles use their configured external services.

```sh
python3 -m http.server 8080 --bind 127.0.0.1
```

## Shared client

The HTML, styles, chart controls, observation handling, filters, tutorial and exports ship together so a single-file publisher can update the page. Seven named `station:` sections preserve publisher metadata, the gauge label, the archive library, forecast source, forecast refresh policy, archive processing and local configuration. Keep those sections with the municipality they serve. In particular, a station’s datum offsets, model, historical coverage, ranking basis and source data must stay together.

Use a current Node.js LTS version from the repository root. The first three commands need no external packages. The export test needs Playwright and an installed headless browser. It intercepts all requests and uses the local archive.

```sh
node tools/dashboard_shared.cjs
node --test tests/dashboard-shared.test.cjs
node tools/test_forecast_coverage.mjs
node tests/dashboard-exports.cjs
```

The export test accepts `DASHBOARD_PLAYWRIGHT_MODULE`, `DASHBOARD_BROWSER_ENGINE` and `DASHBOARD_BROWSER_EXECUTABLE`. The default engine is headless Chromium. It checks downloads at 1440 and 320 CSS pixels, including PNG decoding, CSV contents, matching historical records beyond the table limit and an empty selection.

Set `DASHBOARD_INDEX_ONLY=1` to test a legacy page whose publisher replaces only its HTML. The test intercepts every request locally and verifies the pinned chart and map fallback, rendered gauge markers, and all downloads. On a full installation the local copies load first. Only an index-only deployment at `cupajoe.live` can use the Chart.js fallback after the local library fails. The map can retry its pinned Leaflet files separately.

## Updating several municipalities

Compare any number of sibling checkouts from this repository. The checker compares the shared client and local copies of Chart.js, Inter and Leaflet. It also checks script syntax, the primary station, map entry, flood thresholds and datum conversions. A repository with a separate `pages/index.html` gets both files checked.

```sh
node tools/dashboard_shared.cjs --compare ../OtherDashboard ../AnotherDashboard
```

To apply a reviewed client to this station, render a candidate into a new file. The first input supplies the shared code. The second supplies the local sections. Existing output paths are refused.

```sh
node tools/dashboard_shared.cjs --render ../OtherDashboard/index.html index.html candidate.html
```

Review the diff and the local data sources before adopting the candidate. Keep shared assets and their licenses together. After reviewing intentional changes, update the shared digests in `tests/dashboard-shared.test.cjs` across the participating sites and rerun the checks. Never copy another municipality’s `data/` directory. Where a separate Pages site has a reviewed UI digest, review that candidate independently and retain its own forecast and archive policy.

## Exports and data gaps

Chart CSV and PNG downloads reflect the chosen datum, ranges and visible series. Historical CSV uses all records that match the filters, including rows beyond the on-screen cap. The ranking basis distinguishes daily maxima, individual tides and distinct recorded crests. Date-only records keep an empty timestamp. A reported crest time can be present separately.

Stale readings and cached high tides are labeled. Missing daily minima stay blank. Reopening a suspended page rechecks forecast validity. A failed archive refresh keeps the most recent usable history, while an initial archive outage leaves historical exports unavailable until a successful retry.
