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
const reviewedUI = "a193cca0da6d7deb5f8b9917a3805fd11e1ff3b3f19703489e5f9a1c2edc8d54";
const generated = [...forecast, ...tides.DATA_PATHS];
const mirror = "data/dashboard_tides.json";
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
  ...generated, mirror, "assets/chart.umd.js", "assets/chart-license.txt", "assets/individual-high-tides.js", "assets/shorelysafe",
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

async function validateSite(site, mode) {
  const expected = new Set([...directories, ...files]);
  if (mode === "stage") expected.delete(mirror);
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
  const {cache, ui} = validateTides(inputs);
  if (sha256(ui) !== reviewedUI)
    throw new Error("The reviewed Stone Harbor UI changed outside the embedded projections.");
  const bytes = Buffer.from(JSON.stringify(packDashboardTides(cache, {display:true})));
  const target = path.join(site, mirror);
  if (mode === "stage") await fs.writeFile(target, bytes, {flag:"wx"});
  if (mode === "save") await fs.writeFile(target, bytes);
  if (!bytes.equals(await fs.readFile(target)))
    throw new Error("The dashboard tide mirror does not match the validated archive.");
}

async function stage(site, source = repo) {
  await fs.mkdir(site);
  for (const folder of directories) await fs.mkdir(path.join(site, folder));
  for (const name of files) {
    if (name === mirror) continue;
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
  await validateSite(site, "verify");
  const pending = new Map();
  for (const name of names) pending.set(name, sha256(await fs.readFile(path.join(site, name || "index.html"))));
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

module.exports = {files, stage, save, verify, verifyUnchanged, packDashboardTides};
if (require.main === module) {
  const [command, site] = process.argv.slice(2);
  if (!site || !["stage", "save", "verify", "verify-unchanged"].includes(command))
    throw new Error("Usage: node tools/stone_pages_site.js stage|save|verify|verify-unchanged SITE");
  ({stage, save, verify, "verify-unchanged":verifyUnchanged})[command](path.resolve(site)).then(result => {
    if (command === "save") console.log(result.join("\n"));
    if (command === "verify") console.log("Verified the live dashboard and all " + files.length + " public file hashes.");
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
