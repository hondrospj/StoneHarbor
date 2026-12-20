#!/usr/bin/env node
"use strict";

// Run on an unpublished copy of the last successful Stone Harbor Pages site.
// The existing PETSS and tide generators own the calculations and validation.
const fs = require("node:fs/promises");
const path = require("node:path");
const {isDeepStrictEqual} = require("node:util");
const petss = require("./refresh_dashboard_petss");
const tides = require("./refresh_selected_high_tides");
const {createEngine} = require("./tide-cycle-events");

const config = tides.CONFIG.find(c => c.id === "flooddashboard--stone-harbor");
const [app] = petss.selectApps(config.id);
const engine = createEngine(config);
const metaPath = "data/petss_meta.json";
const day = 86400000;
// The published Nov 4 archive needs one extra step at initial commissioning.
// Never relax the 35-day review gate for other caches or skip an interval.
const seedHash = "1fa6807336420b86129da98be781c7b753d09881642264124cb43788431439f0";

function refreshTimes(cursor, hash, now) {
  const age = now - Date.parse(cursor);
  if (!Number.isFinite(age) || age < -300000) throw new Error("Invalid tide archive cursor.");
  if (age <= tides.LOOKBACK_DAYS * day) return [now];
  if (hash !== seedHash || age > 60 * day) throw new Error("History cursor requires a reviewed backfill.");
  return [Date.parse(cursor) + 30 * day, now];
}

function validateTides(files) {
  const cache = JSON.parse(files.get(tides.CACHE_PATH));
  engine.validateCache(cache);
  if (cache.lastProcessedISO !== cache.updateCursor || cache.lastProcessedISO !== cache.observedThrough ||
      cache.backup?.site !== config.backupSite || cache.backup.biasCorrectionFt !== 0.06400000000000006)
    throw new Error("Unexpected Stone Harbor tide cursor or backup calibration.");
  const hash = petss.sha256(files.get(tides.CACHE_PATH));
  const annual = JSON.parse(files.get(tides.ANNUAL_PATH));
  const future = JSON.parse(files.get(tides.FUTURE_PATH));
  if (annual.sourceSHA256 !== hash || future.sourceSHA256 !== hash)
    throw new Error("Annual counts and projections must belong to this archive.");
  const html = files.get("index.html").toString("utf8");
  const slots = [...html.matchAll(/^const FUTURE_FLOOD_PREDICTIONS = (.*);$/gm)];
  if (slots.length !== 1 || !future.scenarios?.Baseline?.length ||
      !isDeepStrictEqual(JSON.parse(slots[0][1]), future.scenarios))
    throw new Error("The embedded model does not match the tide projections.");
  return {cache, hash, scenarios:future.scenarios, ui:html.replace(slots[0][0], "")};
}

function validateForecastSeed(meta) {
  if (meta?.stid !== app.station || meta.datum !== app.datum)
    throw new Error("Wrong forecast station or datum.");
  return petss.runTime(meta.run_dir, meta.cycle);
}

async function refresh(site, now = Date.now()) {
  if (!(await fs.lstat(path.join(site, "data"))).isDirectory())
    throw new Error("Expected a staged Pages data directory.");
  const inputs = new Map();
  for (const name of new Set([...tides.INPUT_PATHS, ...petss.DATA_PATHS])) {
    const target = path.join(site, name);
    const stat = await fs.lstat(target).catch(error => {
      if (error.code !== "ENOENT" || tides.INPUT_PATHS.includes(name) || name === metaPath) throw error;
    });
    if (stat && !stat.isFile()) throw new Error("Expected a regular site file: " + name);
    if (tides.INPUT_PATHS.includes(name)) inputs.set(name, await fs.readFile(target));
  }
  const before = validateTides(inputs);
  const times = refreshTimes(before.cache.lastProcessedISO, before.hash, now);
  const existingMeta = JSON.parse(await fs.readFile(path.join(site, metaPath)));
  const previousRun = validateForecastSeed(existingMeta);
  const source = await petss.loadSource({apps:[app], now});
  if (petss.runTime(source.runDir, source.cycle) < previousRun)
    throw new Error("The new forecast would regress the published cycle.");
  const forecast = petss.buildPayloads(app, source.stations.get(app.station), source, {now, existingMeta});
  let cache = before.cache;
  for (const step of times) {
    const recent = await tides.fetchRecent(config, cache, {now:step});
    cache = await tides.updateCache(config, cache, recent, {now:step});
    console.log(JSON.stringify(cache.liveUpdate));
  }
  const history = await tides.rebuildPayloads(inputs, cache);
  const after = validateTides(history);
  const cycles = new Set(after.cache.events.map(engine.eventId));
  if (after.ui !== before.ui || cycles.size !== after.cache.events.length ||
      before.cache.events.some(event => !cycles.has(engine.eventId(event))))
    throw new Error("Unexpected UI change or loss of historical tides.");
  if (isDeepStrictEqual(before.scenarios, after.scenarios)) history.delete("index.html");
  // All checks precede writes. The calling workflow publishes only on success.
  const outputs = new Map([...forecast, ...history]);
  for (const [name, bytes] of outputs) await fs.writeFile(path.join(site, name), bytes);
  const meta = JSON.parse(forecast.get(metaPath));
  return {station:app.station, modelTime:meta.model_time_utc, validUntil:meta.forecast_valid_until_utc,
    observedThrough:cache.observedThrough, events:cache.events.length, files:[...outputs.keys()]};
}

module.exports = {refreshTimes, validateTides, validateForecastSeed, refresh};
if (require.main === module) {
  if (process.argv.length !== 3) throw new Error("Usage: node tools/refresh_stone_pages.js SITE");
  refresh(path.resolve(process.argv[2])).then(result => console.log(JSON.stringify(result)))
    .catch(error => { console.error(error); process.exitCode = 1; });
}
