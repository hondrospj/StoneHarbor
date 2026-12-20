#!/usr/bin/env node
"use strict";

// Only the public assets and data from 20f8fec4 plus the reviewed forecast-note
// index from 789b05f8 without its obsolete redirect belong on Pages. Keep the development index separate.
const fs = require("node:fs/promises");
const path = require("node:path");
const {setTimeout:delay} = require("node:timers/promises");
const {sha256, DATA_PATHS:forecast} = require("./refresh_dashboard_petss");
const tides = require("./refresh_selected_high_tides");
const {validateTides} = require("./refresh_stone_pages");
const repo = path.resolve(__dirname, "..");
const origin = "https://hondrospj.github.io/StoneHarbor/";
const reviewedUI = "777ad4cf9abba572fb8fb448586fbf2ead6cd9d1c92e6444357e92728aee3977";
const generated = [...forecast, ...tides.DATA_PATHS];
const files = [
  ...generated, "assets/individual-high-tides.js", "assets/shorelysafe",
  tides.PROJECTIONS_PATH, "data/experimental_petss_guidance.json", "data/fresh_primary_audit.json",
  "data/gauge_pipeline_v2.json", "data/high_tide_provenance.json", "data/official_thresholds.json",
  "data/sealevel.json"
];
const tracked = name => name === "index.html" ? "pages/index.html" : name;

async function validateSite(site) {
  const expected = new Set(["assets", "data", ...files]);
  for (const name of await fs.readdir(site, {recursive:true})) {
    if (!expected.delete(name)) throw new Error("Unexpected Pages artifact entry: " + name);
    const stat = await fs.lstat(path.join(site, name));
    const directory = name === "assets" || name === "data";
    if (directory ? !stat.isDirectory() : !stat.isFile())
      throw new Error("Unexpected Pages file type: " + name);
  }
  if (expected.size) throw new Error("Missing Pages content: " + [...expected].join(", "));
  const inputs = new Map();
  for (const name of tides.INPUT_PATHS) inputs.set(name, await fs.readFile(path.join(site, name)));
  if (sha256(validateTides(inputs).ui) !== reviewedUI)
    throw new Error("The reviewed Stone Harbor UI changed outside the embedded projections.");
}

async function stage(site, source = repo) {
  await fs.mkdir(site);
  for (const folder of ["assets", "data"]) await fs.mkdir(path.join(site, folder));
  for (const name of files) {
    const input = path.join(source, tracked(name));
    if (!(await fs.lstat(input)).isFile()) throw new Error("Expected regular source: " + tracked(name));
    await fs.copyFile(input, path.join(site, name));
  }
  await validateSite(site);
}

async function save(site, source = repo) {
  await validateSite(site);
  for (const name of generated) await fs.copyFile(path.join(site, name), path.join(source, tracked(name)));
  return generated.map(tracked);
}

async function verify(site, {fetchImpl = fetch, attempts = 10, retryMs = 15000} = {}) {
  await validateSite(site);
  const pending = new Map();
  for (const name of files) pending.set(name, sha256(await fs.readFile(path.join(site, name))));
  pending.set("", pending.get("index.html"));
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

module.exports = {files, stage, save, verify};
if (require.main === module) {
  const [command, site] = process.argv.slice(2);
  if (!site || !["stage", "save", "verify"].includes(command))
    throw new Error("Usage: node tools/stone_pages_site.js stage|save|verify SITE");
  ({stage, save, verify})[command](path.resolve(site)).then(result => {
    if (command === "save") console.log(result.join("\n"));
    if (command === "verify") console.log("Verified the live dashboard and all " + files.length + " public file hashes.");
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
