#!/usr/bin/env node
"use strict";

// Pages serves the reviewed V41-only dashboard from pages/index.html.
// The development and Cup A Joe entry point is separate.
const fs = require("node:fs/promises");
const path = require("node:path");
const {isDeepStrictEqual} = require("node:util");
const {setTimeout:delay} = require("node:timers/promises");
const {sha256, DATA_PATHS:forecast} = require("./refresh_dashboard_petss");
const tides = require("./refresh_selected_high_tides");
const history = require("../assets/individual-high-tides");
const {validateTides} = require("./refresh_stone_pages");
const repo = path.resolve(__dirname, "..");
const origin = "https://hondrospj.github.io/StoneHarbor/";
// Pin the complete reviewed Pages UI, excluding only the generated projection assignment.
const reviewedUI = "90d4a77676ef23ddaddf5e89b6a954349a52bd6e03fec33e34ec320f9e428245";
const generated = [...forecast, ...tides.DATA_PATHS];
const mirror = "data/dashboard_tides.json";
const columns = "data/dashboard_tides_v2.json";
const monthly = "data/dashboard_monthly.json";
const derived = [mirror, columns, monthly];
const directories = [
  "assets",
  "data",
  "assets/fonts",
  "assets/vendor",
  "assets/vendor/leaflet@1.9.4",
  "assets/vendor/leaflet@1.9.4/dist",
  "assets/vendor/leaflet@1.9.4/dist/images"
];
const vendorFiles = [
  "assets/fonts/inter-4.1-latin.woff2",
  "assets/fonts/inter-4.1-dashboard.woff2",
  "assets/fonts/inter-4.1-OFL.txt",
  "assets/vendor/leaflet@1.9.4/LICENSE.txt",
  "assets/vendor/leaflet@1.9.4/dist/images/layers-2x.png",
  "assets/vendor/leaflet@1.9.4/dist/images/layers.png",
  "assets/vendor/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  "assets/vendor/leaflet@1.9.4/dist/images/marker-icon.png",
  "assets/vendor/leaflet@1.9.4/dist/images/marker-shadow.png",
  "assets/vendor/leaflet@1.9.4/dist/leaflet.css",
  "assets/vendor/leaflet@1.9.4/dist/leaflet.js",
  "assets/vendor/leaflet@1.9.4/dist/leaflet.js.map"
];
const files = [
  ...vendorFiles,
  ...generated, ...derived, "assets/chart.umd.js", "assets/chart-license.txt", "assets/individual-high-tides.js", "assets/shorelysafe",
  tides.PROJECTIONS_PATH, "data/experimental_petss_guidance.json", "data/fresh_primary_audit.json",
  "data/gauge_pipeline_v2.json", "data/high_tide_provenance.json", "data/official_thresholds.json",
  "data/sealevel.json"
];
const tracked = name => name === "index.html" ? "pages/index.html" : name;

// The archive remains authoritative. Normalize and sort at publication instead
// of repeating that work in every browser. Repeated attribution/quality fields
// share a profile, and timestamps use offsets from the event's local date
// interpreted at UTC midnight. No time-zone conversion or level rounding here.
function packDashboardTides(cache, {display = false} = {}) {
  const {events, ...metadata} = cache;
  let normalized = history.normalizeCache(cache, {primaryAgency:"USGS"});
  if (events.length !== normalized.length || !events.length)
    throw new Error("Refusing to omit invalid or duplicate tide cycles from the dashboard.");
  // The dashboard starts at 2000. Keep the source archive and all inputs to
  // historical forecasts intact. If an earlier eligible observation ever enters
  // the archive, retain the full series rather than shorten its training period.
  if (display && !normalized.some(event => event.y < 2000 && event.modelEligible !== false)) {
    normalized = normalized.filter(event => event.y >= 2000);
    metadata.coverage = metadata.coverage.filter(row => row.year >= 2000);
    metadata.monthlyCoverage = metadata.monthlyCoverage.filter(row => row.year >= 2000);
  }
  const profiles = [], indices = new Map();
  const rows = normalized.map(event => {
    const {t, ft, localDate, y, m, d, crest, windowStart, windowEnd, cycleId, ...profile} = event;
    const key = JSON.stringify(profile);
    if (!indices.has(key)) indices.set(key, profiles.push(profile) - 1);
    const day = Date.parse(localDate);
    const seconds = date => date == null ? null : (Date.parse(date) - day) / 1000;
    const row = [day / 86400000, ft, indices.get(key), t == null ? null : Date.parse(t) - day,
      seconds(crest), seconds(windowStart), seconds(windowEnd)];
    if (cycleId !== cache.clockStation + "@" + crest) row.push(cycleId);
    return row;
  });
  const packed = {...metadata, format:history.DASHBOARD_FORMAT, profiles, count:rows.length, events:rows};
  if (!isDeepStrictEqual(history.decodeDashboardTides(packed), {...metadata, events:normalized}))
    throw new Error("Dashboard tide conversion changed a normalized history field.");
  return packed;
}

// Retain the original mirror for cached clients. The smaller one preserves
// full precision, nonstandard windows, untimed crests and custom cycle IDs.
function packTideColumns(packed) {
  const {events:rows, ...meta} = packed;
  // Use whole minutes only when all timestamps are exact multiples. A single
  // higher-resolution reading switches the column back to native precision.
  const minutes = rows.every(r=>(r[3]===null || r[3]%60000===0) && (r[4]===null || r[4]%60===0));
  const events = {minutes, days:[], feet:[], profiles:[], observed:[], crests:[], windows:[]};
  let previousDay = 0, previousCrest = 0;
  rows.forEach((row,i) => {
    const [day,ft,profile,ms,crest,start,end] = row;
    events.days.push(day-previousDay);
    previousDay = day;
    events.feet.push(ft);
    events.profiles.push(profile);
    events.observed.push(ms === null ? null : (ms-(crest??0)*1000)/(minutes ? 60000 : 1));
    const absolute = (day*86400 + crest)/(minutes ? 60 : 1);
    events.crests.push(crest === null ? null : absolute-previousCrest);
    if (crest !== null) previousCrest = absolute;
    if (row.length > 7 || start !== history.windowMidpoint(row,rows[i+1]) ||
        end !== history.windowMidpoint(row,rows[i-1])) events.windows.push([i,...row.slice(5)]);
  });
  const result = {...meta, format:history.COLUMN_FORMAT, events};
  if (!isDeepStrictEqual(history.decodeDashboardTides(JSON.parse(JSON.stringify(result))), history.decodeDashboardTides(packed)))
    throw new Error("Tide columns changed an observation, date, window or source.");
  return result;
}

// Match validSeaLevelMonths in the client. Daily records stay public in
// sealevel.json, but a normal visit needs only the checked monthly values.
function packMonthlySeaLevel(source) {
  const {station, datum, updated_utc, daily, monthly} = source;
  if (station !== "01411360" || datum !== "NAVD88" || !Array.isArray(daily) || !Array.isArray(monthly))
    throw new Error("Unexpected Stone Harbor sea level source.");
  const days = new Set(), byMonth = new Map();
  for (const {date, ft} of daily) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "2000-01-01" || days.has(date) ||
        !Number.isFinite(ft) || Math.abs(ft)>=100 || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0,10) !== date) continue;
    days.add(date);
    const month = date.slice(0,7);
    const row = byMonth.get(month) || {sum:0, count:0};
    row.sum += ft;
    row.count++;
    byMonth.set(month,row);
  }
  const result = new Map();
  for (const row of monthly) {
    if (row.month < "2000-01") continue;
    if (result.has(row.month)) throw new Error("Duplicate monthly mean");
    result.set(row.month,row);
  }
  for (const [month, {sum,count}] of byMonth) {
    const row = result.get(month), ft = sum / count;
    if (!row || row.days !== count || !Number.isFinite(row.ft) || Math.abs(row.ft-ft)>0.000051)
      result.set(month,{month,ft,days:count});
  }
  const values = [...result.values()].filter(r=>Number.isInteger(r.days) && r.days>=14 && r.days<=31 &&
    Number.isFinite(r.ft) && Math.abs(r.ft)<100).sort((a,b)=>a.month.localeCompare(b.month));
  if (!values.length) throw new Error("No eligible monthly sea levels.");
  return {station,datum,updated_utc,count:values.length,monthly:values};
}

async function validateSite(site, mode) {
  const expected = new Set([...directories, ...files]);
  if (mode === "stage") for (const name of derived) expected.delete(name);
  for (const name of await fs.readdir(site, {recursive:true})) {
    if (!expected.delete(name)) throw new Error("Unexpected Pages artifact entry: " + name);
    const stat = await fs.lstat(path.join(site, name));
    const directory = directories.includes(name);
    if (directory ? !stat.isDirectory() : !stat.isFile())
      throw new Error("Unexpected Pages file type: " + name);
  }
  if (expected.size) throw new Error("Missing Pages content: " + [...expected].join(", "));
  const inputs = new Map();
  for (const name of tides.INPUT_PATHS) inputs.set(name, await fs.readFile(path.join(site, name)));
  const {cache, ui, scenarios} = validateTides(inputs);
  if (sha256(ui) !== reviewedUI)
    throw new Error("The reviewed Stone Harbor UI changed outside the embedded projections.");
  const packed = packDashboardTides(cache, {display:true});
  const sea = JSON.parse(await fs.readFile(path.join(site, "data/sealevel.json"), "utf8"));
  for (const [name, content] of [[mirror,packed],[columns,packTideColumns(packed)],[monthly,packMonthlySeaLevel(sea)]]) {
    const bytes = Buffer.from(JSON.stringify(content));
    const target = path.join(site, name);
    if (mode === "stage") await fs.writeFile(target, bytes, {flag:"wx"});
    if (mode === "save") await fs.writeFile(target, bytes);
    if (!bytes.equals(await fs.readFile(target)))
      throw new Error("The dashboard mirror does not match the validated archive: " + name);
  }
  return {html:inputs.get("index.html").toString("utf8"), scenarios};
}

// Keep the complete, validated model in Git and the public download. Inline
// only the numeric fields used by the annual and year-to-date charts/exports.
function chartIndex({html, scenarios}) {
  const projection = {};
  for (const [name, rows] of Object.entries(scenarios)) {
    if (!Array.isArray(rows) || !rows.length) throw new Error("Missing projection rows.");
    projection[name] = rows.map(row => {
      const view = {year:row.year};
      if (!Number.isInteger(row.year)) throw new Error("Invalid projection year.");
      for (const key of ["minor","moderate","major","total"]) {
        const mean = row[key+"Mean"], low = row[key+"P05"], high = row[key+"P95"];
        if (!Number.isFinite(mean) || mean < 0 || !Number.isInteger(low) || !Number.isInteger(high) || low < 0 || low > high)
          throw new Error("Invalid projection for " + name + " " + row.year + " " + key);
        view[key+"Mean"] = mean;
        view[key+"P05"] = low;
        view[key+"P95"] = high;
      }
      return view;
    });
  }
  return Buffer.from(html.replace(/^const FUTURE_FLOOD_PREDICTIONS = .*;$/m,
    () => "const FUTURE_FLOOD_PREDICTIONS = " + JSON.stringify(projection) + ";"));
}

// Use a separate output directory so a compact page can never be committed
// in place of the full model or used as input to a scheduled refresh.
async function packageSite(site) {
  const page = chartIndex(await validateSite(site, "package"));
  const output = site + "-public";
  await fs.mkdir(output);
  for (const folder of directories) await fs.mkdir(path.join(output, folder));
  for (const name of files) {
    const dest = path.join(output, name);
    if (name === "index.html") await fs.writeFile(dest, page, {flag:"wx"});
    else await fs.copyFile(path.join(site, name), dest);
  }
  return output;
}

async function stage(site, source = repo) {
  await fs.mkdir(site);
  for (const folder of directories) await fs.mkdir(path.join(site, folder));
  for (const name of files) {
    if (derived.includes(name)) continue;
    const input = path.join(source, tracked(name));
    if (!(await fs.lstat(input)).isFile()) throw new Error("Expected regular source: " + tracked(name));
    await fs.copyFile(input, path.join(site, name));
  }
  await validateSite(site, "stage");
}

async function save(site, source = repo) {
  await validateSite(site, "save");
  for (const name of generated) await fs.copyFile(path.join(site, name), path.join(source, tracked(name)));
  return generated.map(tracked);
}

// A manual display release may change only the reviewed HTML. Check every
// other file against Pages first, then verify the full site after deployment.
async function verifyUnchanged(site, options) {
  return verifyFiles(site, files.filter(name => name !== "index.html"), options);
}

async function verify(site, options) {
  return verifyFiles(site, [...files, ""], options);
}

async function verifyFiles(site, names, {fetchImpl = fetch, attempts = 10, retryMs = 15000} = {}) {
  const page = chartIndex(await validateSite(site, "verify"));
  const pending = new Map();
  for (const name of names) {
    const bytes = !name || name === "index.html" ? page : await fs.readFile(path.join(site, name));
    pending.set(name, sha256(bytes));
  }
  for (let i = 0; i < attempts; i++) {
    const release = Date.now() + "-" + i;
    await Promise.all([...pending].map(async ([name, expected]) => {
      try {
        const response = await fetchImpl(origin + name + "?verify=" + release,
          {redirect:"error", cache:"no-store", signal:AbortSignal.timeout(30000)});
        if (!response.ok) throw new Error("HTTP " + response.status);
        if (sha256(Buffer.from(await response.arrayBuffer())) !== expected) throw new Error("SHA-256 differs");
        pending.delete(name);
      } catch (error) { console.warn("Pages check " + (i+1), name || "/", error.message); }
    }));
    if (!pending.size) return;
    if (i + 1 < attempts) await delay(retryMs);
  }
  throw new Error("Pages verification failed: " + [...pending.keys()].map(name => name || "/").join(", "));
}

module.exports = {files, stage, save, packageSite, chartIndex, verify, verifyUnchanged, packDashboardTides, packTideColumns, packMonthlySeaLevel};
if (require.main === module) {
  const [command, site] = process.argv.slice(2);
  if (!site || !["stage", "save", "package", "verify", "verify-unchanged"].includes(command))
    throw new Error("Usage: node tools/stone_pages_site.js stage|save|package|verify|verify-unchanged SITE");
  ({stage, save, "package":packageSite, verify, "verify-unchanged":verifyUnchanged})[command](path.resolve(site)).then(result => {
    if (command === "save") console.log(result.join("\n"));
    if (command === "verify") console.log("Verified the live dashboard and all " + files.length + " public file hashes.");
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
