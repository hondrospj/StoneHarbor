"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const pages = require("../tools/refresh_stone_pages");
const tides = require("../tools/refresh_selected_high_tides");
const petss = require("../tools/refresh_dashboard_petss");
const publication = require("../tools/stone_pages_site");

const day = 86400000;
const cursor = "2026-11-04T05:12:00Z";
const seedHash = "1fa6807336420b86129da98be781c7b753d09881642264124cb43788431439f0";
const meta = {stid:"8535581", datum:"MLLW", run_dir:"petss.20261104", cycle:"t00z"};

function fixture() {
  const config = tides.CONFIG.find(c => c.town === "stone-harbor");
  const cache = Buffer.from(JSON.stringify({
    site:config.primarySite, parameterCd:config.parameter, datum:"NAVD88", clockStation:config.clockStation,
    thresholdsNAVD88:config.thresholds, countUnit:"individual-high-tide", method:"individual_high_tides_v3",
    lastProcessedISO:cursor, updateCursor:cursor, observedThrough:cursor, events:[], coverage:[], monthlyCoverage:[],
    backup:{site:config.backupSite, biasCorrectionFt:0.06400000000000006}
  }));
  const sourceSHA256 = petss.sha256(cache);
  const scenarios = {Baseline:[{year:2026}]};
  return new Map([
    [tides.CACHE_PATH, cache],
    [tides.ANNUAL_PATH, JSON.stringify({sourceSHA256})],
    [tides.FUTURE_PATH, JSON.stringify({sourceSHA256, scenarios})],
    [tides.PROJECTIONS_PATH, "{}"],
    ["index.html", "Dashboard\nconst FUTURE_FLOOD_PREDICTIONS = " + JSON.stringify(scenarios) + ";\n"],
    ["data/petss_meta.json", JSON.stringify(meta)]
  ]);
}

test("only the reviewed Pages archive can take the two-step backfill", () => {
  const start = Date.parse(cursor);
  assert.deepEqual(pages.refreshTimes(cursor, seedHash, start + 47*day), [start + 30*day, start + 47*day]);
  assert.deepEqual(pages.refreshTimes(cursor, "another", start + day), [start + day]);
  assert.throws(() => pages.refreshTimes(cursor, "another", start + 47*day), /backfill/);
  assert.throws(() => pages.refreshTimes(cursor, seedHash, start + 61*day), /backfill/);
  assert.throws(() => pages.refreshTimes(cursor, seedHash, start - day), /cursor/);
});

test("both count tables and exactly one embedded projection must match", () => {
  const files = fixture();
  assert.equal(pages.validateTides(files).ui, "Dashboard\n\n");
  for (const name of [tides.ANNUAL_PATH, tides.FUTURE_PATH]) {
    assert.throws(() => pages.validateTides(new Map(files).set(name, "{}")), /archive/);
  }
  const html = files.get("index.html");
  for (const bad of [html + html, html.replace("2026", "2027"), "no model"])
    assert.throws(() => pages.validateTides(new Map(files).set("index.html", bad)), /embedded/);
});

test("wrong forecast stations or vertical datums fail closed", () => {
  assert.equal(pages.validateForecastSeed(meta), Date.parse("2026-11-04T00:00:00Z"));
  assert.throws(() => pages.validateForecastSeed({...meta, stid:"8531680"}), /station/);
  assert.throws(() => pages.validateForecastSeed({...meta, datum:"NAVD88"}), /datum/);
});

test("no writes if the available forecast cycle regresses", async t => {
  const site = await fs.mkdtemp(path.join(os.tmpdir(), "stone-pages-test-"));
  t.after(() => fs.rm(site, {recursive:true, force:true}));
  await fs.mkdir(path.join(site, "data"));
  const files = fixture();
  for (const [name, bytes] of files) await fs.writeFile(path.join(site, name), bytes);
  t.mock.method(petss, "loadSource", async ({apps}) => {
    assert.deepEqual(apps.map(app => app.station), ["8535581"]);
    return {runDir:"petss.20261103", cycle:"t18z"};
  });
  await assert.rejects(pages.refresh(site, Date.parse(cursor)), /regress/);
  for (const [name, bytes] of files) assert.deepEqual(await fs.readFile(path.join(site, name)), Buffer.from(bytes));
  await assert.rejects(fs.stat(path.join(site, "data/petss_forecast.json")), {code:"ENOENT"});
});

test("Pages contains only the reviewed UI and public files, with a narrow write-back list", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "stone-pages-site-"));
  t.after(() => fs.rm(temp, {recursive:true, force:true}));
  const site = path.join(temp, "site");
  await publication.stage(site);
  for (const directory of ["pages", "data"]) await fs.mkdir(path.join(temp, directory));
  const html = await fs.readFile(path.join(site, "index.html"), "utf8");
  assert.ok(html.includes('<link rel="canonical" href="https://hondrospj.github.io/StoneHarbor/">'));
  assert.doesNotMatch(html, /location\.replace\s*\(|stone-harbor-legacy-redirect|http-equiv=["']refresh/i);
  const saved = await publication.save(site, temp);
  assert.deepEqual(saved.sort(), [...petss.DATA_PATHS, tides.CACHE_PATH, tides.ANNUAL_PATH,
    tides.FUTURE_PATH, "pages/index.html"].sort());
  assert.deepEqual(await fs.readFile(path.join(temp, "pages/index.html")),
    await fs.readFile(path.join(__dirname, "../pages/index.html")));
  await fs.writeFile(path.join(site, "tools.js"), "private implementation");
  await assert.rejects(publication.save(site, temp), /Unexpected Pages artifact/);
});

test("live verification retries a stale hash and rejects a persistent mismatch", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "stone-pages-hashes-"));
  t.after(() => fs.rm(temp, {recursive:true, force:true}));
  const site = path.join(temp, "site");
  await publication.stage(site);
  let indexCalls = 0;
  const fetchImpl = async url => {
    const name = new URL(url).pathname.replace(/^\/StoneHarbor\//, "");
    if (!name && ++indexCalls === 1) return new Response("stale");
    return new Response(await fs.readFile(path.join(site, name || "index.html")));
  };
  await publication.verify(site, {fetchImpl, attempts:2, retryMs:0});
  assert.equal(indexCalls, 2);
  indexCalls = 0;
  await assert.rejects(publication.verify(site, {fetchImpl, attempts:1}), /verification failed: \//);
  await fs.appendFile(path.join(site, "index.html"), "unreviewed changes");
  await assert.rejects(publication.save(site, temp), /reviewed Stone Harbor UI/);
});
