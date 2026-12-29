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
const history = require("../assets/individual-high-tides");
const mirror = "data/dashboard_tides.json";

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

test("the compact Pages archive preserves every normalized tide and all history calculations", async () => {
  const original = await fs.readFile(path.join(__dirname, "..", tides.CACHE_PATH));
  const cache = JSON.parse(original);
  const wire = JSON.stringify(publication.packDashboardTides(cache));
  const actual = history.decodeDashboardTides(JSON.parse(wire));
  const expected = {...cache, events:history.normalizeCache(cache, {primaryAgency:"USGS"})};
  assert.ok(Buffer.byteLength(wire) < original.length / 4);
  assert.equal(actual.events.length, cache.events.length);
  assert.deepEqual(actual, expected);
  assert.ok(actual.events.some(e => e.timeUnknown && e.officialCrestOnly && e.t === null));

  const projections = JSON.parse(await fs.readFile(path.join(__dirname, "..", tides.PROJECTIONS_PATH)));
  const trend = projections.baseline?.trendFtPerYear ?? projections.observedTrendFtPerYear;
  assert.ok(Number.isFinite(trend));
  function statistics({events, coverage, monthlyCoverage, thresholdsNAVD88:threshold, lastCompletedWindowEnd, generatedAt}) {
    const years = Map.groupBy(events, event => event.y);
    return {
      ranked:[...events].reverse().sort((a,b) => b.ft - a.ft).map(event => event.cycleId),
      daily:history.dailyCounts(events, threshold.minorLow),
      totals:Array.from(years, ([year, rows]) => [year, history.yearCounts(rows, year, threshold)]),
      averages:history.monthlyAverages(events, monthlyCoverage, threshold, new Date(generatedAt), lastCompletedWindowEnd),
      forecast:history.annualForecast(events, coverage, monthlyCoverage, 2026, trend, threshold)
    };
  }
  const results = statistics(actual);
  assert.ok(results.forecast?.sourceHighTides > 0);
  assert.deepEqual(results, statistics(expected));

  const packedView = publication.packDashboardTides(cache, {display:true});
  const view = history.decodeDashboardTides(JSON.parse(JSON.stringify(packedView)));
  const columns = publication.packTideColumns(packedView);
  const columnBytes = JSON.stringify(columns);
  const deflate = require("node:zlib").gzipSync;
  assert.ok(deflate(columnBytes).length < deflate(JSON.stringify(packedView)).length / 2);
  assert.deepEqual(history.decodeDashboardTides(JSON.parse(columnBytes)), view);
  const displayed = {...expected, events:expected.events.filter(e => e.y >= 2000),
    coverage:expected.coverage.filter(r => r.year >= 2000),
    monthlyCoverage:expected.monthlyCoverage.filter(r => r.year >= 2000)};
  assert.deepEqual(view, displayed);
  assert.deepEqual(history.fitEvents(view.events), history.fitEvents(actual.events));
  const visibleStats = statistics(view);
  assert.deepEqual(visibleStats, statistics(displayed));
  assert.deepEqual(visibleStats.forecast, results.forecast);
  // A future backfill of eligible training records must never be discarded.
  const early = cache.events.find(e => e.y < 2000);
  const late = cache.events.find(e => e.y >= 2000);
  const backfill = {...cache, events:[{...early,modelEligible:true},late]};
  assert.deepEqual(publication.packDashboardTides(backfill, {display:true}), publication.packDashboardTides(backfill));
});

test("reject malformed dashboard history instead of silently dropping or inventing cycles", async () => {
  const cache = JSON.parse(await fs.readFile(path.join(__dirname, "..", tides.CACHE_PATH)));
  const rows = cache.events.slice(0,2);
  const data = publication.packDashboardTides({...cache, events:rows});
  const [first, second] = data.events;
  for (const changes of [
    {format:"v0"}, {count:3}, {site:"01411390"}, {datum:"MSL"}, {method:"daily_peaks"},
    {lastCompletedWindowEnd:"bad"}, {coverage:[]}, {monthlyCoverage:[{}]}, {profiles:[]},
    {profiles:[{...data.profiles[0], modelEligible:"false"}]},
    {events:[first,first]}, {events:[second,first]}, {events:[first,[]]},
    ...[[0,0.5],[1,null],[1,100],[2,-1],[3,null],[4,null],[5,first[6]],[6,"bad"]]
      .map(([column,value]) => ({events:[first.with(column,value), second]}))
  ]) assert.throws(() => history.decodeDashboardTides({...data, ...changes}), /Invalid Stone Harbor/);
  assert.throws(() => publication.packDashboardTides({...cache, events:[rows[0],rows[0]]}), /duplicate/);
});

test("column transport preserves irregular intervals, subminute readings and nonstandard IDs", async () => {
  const cache = JSON.parse(await fs.readFile(path.join(__dirname, "..", tides.CACHE_PATH)));
  const rows = cache.events.filter(e=>e.t && e.crest).slice(0,4);
  const packed = publication.packDashboardTides({...cache,events:rows});
  packed.events[1][3] += 1234;
  packed.events[1][5] -= 1;
  packed.events[2].push("alternate-id");
  const compact = publication.packTideColumns(packed);
  assert.equal(compact.events.minutes,false);
  assert.deepEqual(history.decodeDashboardTides(compact),history.decodeDashboardTides(packed));
  for (const mutate of [
    c => c.days.pop(), c => c.observed[0]=false, c => c.crests[1]=0.25,
    c => c.feet[0]=null, c => c.profiles[2]=-1, c => c.minutes="true",
    c => c.windows.shift(), c => c.windows.push(c.windows[0])
  ]) {
    const bad=structuredClone(compact);
    mutate(bad.events);
    assert.throws(()=>history.decodeDashboardTides(bad),/Invalid Stone Harbor/);
  }
});

test("monthly delivery matches the dashboard calculation for every eligible month", async () => {
  const vm = require("node:vm");
  const source = JSON.parse(await fs.readFile(path.join(__dirname,"../data/sealevel.json")));
  const html = await fs.readFile(path.join(__dirname,"../pages/index.html"),"utf8");
  const js = html.slice(html.indexOf("function dashboardGaugeNumber("),html.indexOf("function dashboardNoaaTimeIsValid(")) +
    html.slice(html.indexOf("function seaLevelNumber("),html.indexOf("function seaLevelBaseline("));
  const compact = publication.packMonthlySeaLevel(source);
  const result = input=>vm.runInNewContext(js+
    "\nJSON.stringify(validSeaLevelMonths(normalizeSeaLevelJson(data)).map(r=>[r.month,r.ft,r.days]))",
    {data:input,USGS_SITE:"01411360"});
  assert.equal(result(source),result(compact));
  assert.equal(compact.count,compact.monthly.length);
  assert.ok(compact.count>300 && !compact.daily);
  const makeDays = (month,n)=>Array.from({length:n},(_,i)=>({
    date:"2025-"+month+"-"+String(i+1).padStart(2,"0"),ft:i/100
  }));
  const partial = {...source,monthly:[],daily:[
    ...makeDays("01",13), ...makeDays("01",1), ...makeDays("02",14)
  ]};
  assert.deepEqual(publication.packMonthlySeaLevel(partial).monthly.map(m=>m.month),["2025-02"]);
  assert.throws(()=>publication.packMonthlySeaLevel({...source,datum:"MSL"}),/source/);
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
  const packed = await fs.readFile(path.join(site, mirror));
  assert.equal(JSON.parse(packed).format, history.DASHBOARD_FORMAT);
  const archive = JSON.parse(await fs.readFile(path.join(site, tides.CACHE_PATH)));
  assert.deepEqual(JSON.parse(packed), JSON.parse(JSON.stringify(publication.packDashboardTides(archive, {display:true}))));
  await fs.writeFile(path.join(site, mirror), "stale before save");
  for (const directory of ["pages", "data"]) await fs.mkdir(path.join(temp, directory));
  const html = await fs.readFile(path.join(site, "index.html"), "utf8");
  assert.ok(html.includes('<link rel="canonical" href="https://hondrospj.github.io/StoneHarbor/">'));
  assert.doesNotMatch(html, /location\.replace\s*\(|stone-harbor-legacy-redirect|http-equiv=["']refresh/i);
  const saved = await publication.save(site, temp);
  assert.deepEqual(await fs.readFile(path.join(site, mirror)), packed);
  await assert.rejects(fs.stat(path.join(temp, mirror)), {code:"ENOENT"});
  assert.deepEqual(saved.sort(), [...petss.DATA_PATHS, tides.CACHE_PATH, tides.ANNUAL_PATH,
    tides.FUTURE_PATH, "pages/index.html"].sort());
  assert.deepEqual(await fs.readFile(path.join(temp, "pages/index.html")),
    await fs.readFile(path.join(__dirname, "../pages/index.html")));
  // A verified projection can change without approving an unrelated UI edit.
  await fs.writeFile(path.join(site, "index.html"), html + "<!-- unreviewed change -->");
  await assert.rejects(publication.save(site, temp), /reviewed Stone Harbor UI/);
  assert.equal(await fs.readFile(path.join(temp, "pages/index.html"), "utf8"), html);
  await fs.writeFile(path.join(site, "index.html"), html);
  await fs.writeFile(path.join(site, "tools.js"), "private implementation");
  await assert.rejects(publication.save(site, temp), /Unexpected Pages artifact/);
});

test("live verification retries a stale hash and rejects a persistent mismatch", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "stone-pages-hashes-"));
  t.after(() => fs.rm(temp, {recursive:true, force:true}));
  const site = path.join(temp, "site");
  await publication.stage(site);
  const output = await publication.packageSite(site);
  const original = await fs.readFile(path.join(site, "index.html"),"utf8");
  const delivered = await fs.readFile(path.join(output, "index.html"),"utf8");
  const slot = /^const FUTURE_FLOOD_PREDICTIONS = (.*);$/m;
  assert.equal(delivered.replace(slot,""), original.replace(slot,""));
  const scenarios = JSON.parse(original.match(slot)[1]), compact = JSON.parse(delivered.match(slot)[1]);
  assert.deepEqual(Object.keys(compact),Object.keys(scenarios));
  assert.ok(delivered.length < original.length);
  for(const [name,rows] of Object.entries(scenarios)){
    assert.deepEqual(compact[name].map(r=>r.year),rows.map(r=>r.year));
    rows.forEach((r,i)=>{
      for(const stage of ["minor","moderate","major","total"]){
        for(const field of ["Mean","P05","P95"])assert.equal(compact[name][i][stage+field],r[stage+field]);
      }
    });
  }
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(output,tides.FUTURE_PATH))).scenarios,scenarios);
  delete scenarios.Baseline[0].minorP05;
  assert.throws(()=>publication.chartIndex({html:original,scenarios}),/Invalid projection/);
  let indexCalls = 0, mirrorCalls = 0;
  const fetchImpl = async url => {
    const name = new URL(url).pathname.replace(/^\/StoneHarbor\//, "");
    if (!name && ++indexCalls === 1) return new Response("stale");
    if (name === mirror && ++mirrorCalls === 1) return new Response("stale");
    return new Response(await fs.readFile(path.join(output, name || "index.html")));
  };
  await publication.verify(site, {fetchImpl, attempts:2, retryMs:0});
  assert.equal(indexCalls, 2);
  assert.equal(mirrorCalls, 2);
  const seen = new Set();
  const check = async url => {
    seen.add(new URL(url).pathname.slice("/StoneHarbor/".length));
    return fetchImpl(url);
  };
  await publication.verifyUnchanged(site, {fetchImpl:check, attempts:1});
  assert.deepEqual(seen, new Set(publication.files.filter(name=>name!=="index.html")));
  mirrorCalls = 0;
  await assert.rejects(publication.verifyUnchanged(site, {fetchImpl:check, attempts:1}), /dashboard_tides/);
  indexCalls = 0;
  await assert.rejects(publication.verify(site, {fetchImpl, attempts:1}), /verification failed: \//);
  await fs.writeFile(path.join(site, mirror), "{}");
  await assert.rejects(publication.verify(site, {fetchImpl, attempts:1}), /mirror does not match/);
  await fs.appendFile(path.join(site, "index.html"), "unreviewed changes");
  await assert.rejects(publication.save(site, temp), /reviewed Stone Harbor UI/);
});

test("main dashboard uses only V41 and clears expired forecasts even if other providers are available", async () => {
  const vm = require("node:vm");
  const {webcrypto} = require("node:crypto");
  const html = await fs.readFile(path.join(__dirname, "../pages/index.html"), "utf8");
  const load = name => html.match(new RegExp("^(?:async )?function " + name + "\\([^\\n]*\\)\\s*\\{[\\s\\S]*?^}", "m"))[0];
  const label = {};
  const requests = [];
  const origin = "https://hondrospj.github.io/North-Wildwood-floodmapper/data/v41/";
  const issue = "2026-12-23T06:00:00Z";
  const start = Date.parse(issue);
  const hour = 3600000;
  const csv = ["issue_utc,valid_time_utc,lead_hours,weighted_mean_ft_NAVD88,weighted_p10_ft_NAVD88,weighted_p90_ft_NAVD88",
    ...Array.from({length:144}, (_, i) => [issue, new Date(start + (i+1)*hour).toISOString(), i+1, 2, 1, 3].join(","))
  ].join("\n");
  const manifest = {
    status:"passed", experimental:true, weather_paths:103, issue_utc:issue, forecast_hours:144,
    mapForecast:{sourceType:"SHORELYSAFE_V41_WEIGHTED_ECMWF_103_PATHS", stationId:"8535581",
      sourceCsvSha256:petss.sha256(csv), sourceDatum:"MLLW", experimental:true, weatherPaths:103,
      issuedUtc:new Date(start+8*hour).toISOString(),
      usgsGaugeId:"01411360", mapDatum:"NAVD88", sourceCycleUtc:issue},
    files:{"latest.csv":{sha256:petss.sha256(csv), bytes:Buffer.byteLength(csv)}}
  };
  let now = start + 9*hour, expire;
  const context = vm.createContext({
    URL, TextDecoder, crypto:webcrypto, location:{hostname:"hondrospj.github.io"},
    Date:class extends Date { static now(){return now;} },
    STATE:{}, OFFSET_FROM_MLLW:{NAVD88:-2.66}, console:{warn(){}},
    setTimeout(action, delay){ assert.equal(delay, 9*hour + 1); expire = action; return 1; },
    clearTimeout(){ expire = null; },
    renderTimeseries(){}, document:{getElementById:()=>label},
    async fetchWithTimeout(url) {
      const address = url.split("?")[0];
      requests.push(address);
      return new Response(address.endsWith(".csv") ? csv : JSON.stringify(manifest));
    }
  });
  const functions = ["clearExpiredWaterForecast", "consistentV41", "parseStoneHarborV41", "fetchStoneHarborV41", "showDashboardForecastProvider", "updateForecastTimeseries"];
  vm.runInContext(["let forecastExpiryTimer;", ...html.match(/^const STONE_HARBOR_V41_.*$/gm), ...functions.map(load)].join("\n"), context);
  const state = context.STATE;
  await context.updateForecastTimeseries();
  assert.equal(label.textContent, "");
  assert.equal(state.pred72Mllw.length, 144);
  assert.deepEqual(JSON.parse(JSON.stringify(state.pred72Mllw[0])), {
    t:"2026-12-23T07:00:00.000Z", ft:4.66, minFt:3.66, maxFt:5.66
  });

  for (const update of [
    m => m.variant="geps20", m => m.mapForecast.variant="geps20",
    m => m.mapForecast.replay=true, m => m.mapForecast.issued_crest_hold={},
    m => m.mapForecast.weatherPaths=124, m => m.mapForecast.physical_paths=124,
    m => m.mapForecast.sourceCsvSha256="0".repeat(64), m => m.mapForecast.sourceDatum="wrong",
    m => m.mapForecast.issuedUtc=new Date(start+10*hour).toISOString(),
    m => m.mapForecast.family_weights={ifs:.25, eps:.25, aifs:.25, geps:.25},
    m => m.family_weights={ifs:.1, eps:.4, aifs:.25, aifs_ens:.25}
  ]) {
    const candidate = structuredClone(manifest);
    update(candidate);
    assert.throws(() => context.parseStoneHarborV41(candidate, csv, now), /failed its station/);
  }

  // A torn release keeps a fresh V41 forecast, never a blended or expired one.
  manifest.files["latest.csv"].sha256 = "mismatch";
  await context.updateForecastTimeseries();
  assert.equal(state.pred72Mllw.length, 144);
  state.waterForecastProvider = "ShorelySafe V41 + GEFS";
  await context.updateForecastTimeseries();
  assert.equal(state.pred72Mllw.length, 0);
  manifest.files["latest.csv"].sha256 = petss.sha256(csv);
  await context.updateForecastTimeseries();
  assert.equal(state.pred72Mllw.length, 144);
  now = start + 18*hour + 1;
  expire();
  assert.equal(state.pred72Mllw.length, 0);
  assert.equal(label.textContent, "Forecast unavailable");
  await context.updateForecastTimeseries();
  assert.equal(state.pred72Mllw.length, 0);
  assert.equal(label.textContent, "Forecast unavailable");
  assert.deepEqual(requests, [
    ...Array(3).fill([origin+"latest.json", origin+"latest.csv"]).flat(),
    origin+"latest.json", origin+"latest.json"
  ]);
  assert.doesNotMatch(html, /GEFS|GEPS|fetchPETSSForecast|petss_forecast\.json/i);
});
