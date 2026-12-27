"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const vm = require("node:vm");
const {constant, extract, inspectRepo, merge, read, verifyHtml} = require("../tools/dashboard_shared.cjs");

const root = path.resolve(__dirname,"..");
const pages = inspectRepo(root);
const sharedHash = "2c389df87761b5c73cc289dd818f9bfa4e071f261adf78df89246e56a2d9fcad";
const assetHash = "d8d46fc0678277a3e557e94fa32d5aba2c3f551c7f301c2713fa1fadb0a96bc8";
const archive = JSON.parse(read(path.join(root,"data/peaks_navd88.json")));
const forecast = JSON.parse(read(path.join(root,"data/future_flood_counts.json")));
const hour = 3600000;
const fixed = Date.parse("2026-11-01T05:30:00Z");
const iso = offset=>new Date(fixed+hour*offset).toISOString();
const noop = ()=>{};

for(const {file,hash,assets,site,agency} of pages){
  const name = path.relative(root,file);
  const html = read(file);
  const {local,thresholds} = verifyHtml(html);
  const config = local.get("configuration");
  const refresh = local.get("forecast-refresh");
  const policy = local.get("archive-policy");
  const model = local.get("forecast-source");
  const strict = !model.includes("fetchDashboardWaterForecast");
  function method(name){
    const found = html.match(new RegExp("^(?:async )?function "+name+"\\([^\\n]*\\)\\s*\\{.*?^}","ms"));
    assert(found, "Missing method " + name);
    return found[0];
  }

  test(name+" uses the reviewed dashboard and local dependencies",()=>{
    assert.equal(hash, sharedHash);
    assert.equal(assets, assetHash);
    assert.equal(constant(config,"FORECAST_WINDOW_HOURS"),strict?null:72);
    assert.equal(archive.site,site);
    assert.equal(archive.datum,"NAVD88");
    assert.deepEqual(archive.thresholdsNAVD88,thresholds.NAVD88);
    assert.deepEqual(constant(config,"FUTURE_FLOOD_PREDICTIONS"),forecast.scenarios);
    if(forecast.trendSource?.station) assert.equal(forecast.trendSource.station,site);
    assert(local.get("observation-label").includes(agency));
    assert.equal(local.get("archive-library").includes("individual-high-tides.js"),
      constant(config,"HISTORY_INDIVIDUAL_TIDES"));
  });

  test(name+" separates the hazard end from bulletin expiry",()=>{
    const alertBody={}, alertTitle={}, alertBanner={style:{}};
    const context=vm.createContext({
      Date,COASTAL_ALERT_PRIORITY:{watch:1},fmtESTFull:ms=>new Date(ms).toISOString(),
      coastalAlertExpiryTimer:null,clearTimeout:noop,setTimeout:noop,alertBody,alertTitle,alertBanner
    });
    for(const fn of ["currentCoastalAlerts","coastalAlertFromFeature","renderCoastalAlerts"]){
      vm.runInContext(method(fn),context);
    }
    const expires=new Date(Date.now()+hour).toISOString();
    const ends=new Date(Date.now()+4*hour).toISOString();
    const show=properties=>{
      context.lastCoastalAlerts=context.currentCoastalAlerts([{properties:{event:"Coastal Flood Watch",...properties}}]);
      context.renderCoastalAlerts(false);
      assert.equal(alertBanner.style.display,"block");
      return alertBody.textContent;
    };
    assert.equal(show({ends,expires}),"Ends: "+ends+" ET");
    assert.equal(context.lastCoastalAlerts[0].validUntil,Date.parse(expires));
    assert.equal(show({expires}),"Message expires: "+expires+" ET");
    assert.equal(show({ends:"unknown",expires}),"Message expires: "+expires+" ET");
    assert.equal(show({}),"End time unavailable");
  });

  test(name+" distinguishes cached high tides from a continuous observation series",()=>{
    const context=vm.createContext({});
    for(const fn of ["tsObservedDataset","buildTsLineLegendLabels"]) vm.runInContext(method(fn),context);
    const legend=cachedHighs=>{
      const ds=context.tsObservedDataset([1,null,2],{cachedHighs});
      const chart={data:{datasets:[ds]},isDatasetVisible:()=>true};
      const [item]=context.buildTsLineLegendLabels(chart);
      assert.equal(item.text,ds.label);
      assert.equal(ds.showLine,!cachedHighs);
      return item;
    };
    const live=legend(false),cached=legend(true);
    assert.equal(cached.legendKey,live.legendKey);
    assert.equal(cached.text,"Observed highs (cached)");
    assert.equal(cached.pointStyle,"circle");
    assert.equal(live.text,"Observed");
    assert.equal(live.pointStyle,"line");
  });

  test(name+" keeps exact stage boundaries and labels in every datum",()=>{
    const context=vm.createContext({
      THRESH:thresholds,document:{querySelectorAll:()=>[]},histUnitTh:{},
      minorBadge:{},moderateBadge:{},majorBadge:{},thMinorTxt:{},thModerTxt:{},thMajorTxt:{}
    });
    for(const fn of ["datumLabel","unitText","thresholdText","updateUnitsAndBadges",
      "doyFloodStageDisplayFt","doyStageLabel","compareFeet","stageNameFromDisplayFt"]){
      vm.runInContext(method(fn),context);
    }
    for(const [datum,levels] of Object.entries(thresholds)){
      context.DISPLAY_DATUM=datum;
      context.updateUnitsAndBadges();
      assert.equal(parseFloat(context.minorBadge.textContent),levels.minorLow);
      assert.equal(parseFloat(context.moderateBadge.textContent),levels.moderateLow);
      assert.equal(parseFloat(context.majorBadge.textContent.slice(2)),levels.majorLow);
      assert.equal(parseFloat(context.doyStageLabel().slice(2)),levels.minorLow);
      const names=["Below","Minor","Moderate","Major"];
      for(const [i,id] of ["thMinorTxt","thModerTxt","thMajorTxt"].entries()){
        const level=levels[names[i+1].toLowerCase()+"Low"];
        assert.equal(parseFloat(context[id].textContent),level);
        assert.equal(context.stageNameFromDisplayFt(level),names[i+1]);
        assert.equal(context.stageNameFromDisplayFt(level-0.00001),names[i]);
      }
    }
  });

  test(name+" preserves every local section during synchronization",()=>{
    const template = html.replace("<!doctype html>","<!DOCTYPE html>")
      .replace(local.get("configuration"),local.get("configuration").replace(site,"00000000"));
    const result = merge(template,html);
    assert.equal(result,html.replace("<!doctype html>","<!DOCTYPE html>"));
    assert.throws(()=>extract(html.replace("end-station:archive-policy","end-station:invalid")));
    assert.throws(()=>extract(html + local.get("configuration")));
    assert.throws(()=>verifyHtml(html.replace('data-ui-sha256="','data-ui-sha256="0')));
  });

  test(name+" rejects a history for a different gauge or datum",()=>{
    const context = vm.createContext({DEFAULT_GAUGE_ID:site, USGS_SITE:site, GAUGE_TYPE:agency});
    vm.runInContext(method("normalizePeaksJson"),context);
    for(const input of [{site:"00000000",datum:"NAVD88"},{site,datum:"MLLW"}]){
      assert.throws(()=>context.normalizePeaksJson(input),/different gauge|another station/);
    }
  });

  test(name+" rechecks outlook coverage on waking and drops an expired run",async()=>{
    let now = fixed, timer, delay;
    const provider = "ShorelySafe V41";
    const response = {provider,points:Array.from({length:144},(_,i)=>({t:iso(i),ft:3})),issuedTime:iso(-1)};
    const state = {pred72Mllw:[],petssIssuedTime:null};
    const context = vm.createContext({
      STATE:state, Date:class extends Date {static now(){return now;}},
      document:{visibilityState:"visible",getElementById:noop},refreshDashboard:noop,renderTimeseries:noop,
      FORECAST_HOUR_MS:hour,STONE_HARBOR_V41_HOUR_MS:hour,STONE_HARBOR_BLEND_PROVIDER:provider,
      STONE_HARBOR_V41_PROVIDER:provider,V41_FORECAST_PROVIDER:provider,
      fetchSharedStationForecast:async()=>response,fetchStoneHarborV41:async()=>response,
      fetchDashboardWaterForecast:async()=>response,
      setTimeout:(fn,ms)=>{timer=fn;delay=ms;return 1;},clearTimeout:noop,
      showDashboardForecastProvider:value=>{state.waterForecastProvider=value;}
    });
    vm.runInContext(refresh,context);
    await context.updateForecastTimeseries();
    assert.equal(state.pred72Mllw.length,144);
    assert.equal(delay,(strict?17:23)*hour+1);
    now = fixed + delay - (strict?1:2);
    context.resumeDashboard();
    assert.equal(state.pred72Mllw.length,144);
    now = fixed + delay;
    context.resumeDashboard();
    assert.equal(state.pred72Mllw.length,0);
    assert.equal(state.petssIssuedTime,null);
    timer();
    assert.equal(state.pred72Mllw.length,0);
  });

  if(policy.includes("let historyReady = false;")){
    test(name+" revalidates without downloading unchanged tides and retains the last good archive",async()=>{
      let now=fixed,requests=0;
      const error = new Error("offline");
      const data=[{t:iso(-2),ft:3}];
      const context = vm.createContext({
        Date:class extends Date {static now(){return now;}},
        HIGH_TIDES_NAVD:data, PEAKS_JSON_PATH_CANDIDATES:["tides"], PEAKS_JSON_URL:"tides",
        fetchWithTimeout:async()=>{requests++;return {ok:true,headers:{get:()=>"current"}};},
        readTideHistory:async()=>{throw new Error("Unchanged data was decoded");},
        pendingRefreshes:new Set(), historyReady:true, DOY_HISTORY_LOAD_STATE:"loaded",
        updateAlerts:noop,updateLiveAndAnnualCounts:noop,updateTimeseriesObservations:noop,
        updateForecastTimeseries:noop,updateSeaLevelTrends:noop,console:{warn:noop},
        STATE:{lastNavd:data[0],obs24Navd:data}
      });
      for(const fn of ["resolvePeaksJsonUrl","initJSONBackedHistory","runDashboardRefresh","refreshDashboard"]){
        vm.runInContext(method(fn),context);
      }
      context.initJSONBackedHistory.etag="current";
      context.initJSONBackedHistory.checkedAt=now;
      const tick = async()=>{
        context.refreshDashboard();
        context.refreshDashboard();
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(context.pendingRefreshes.size,0);
      };
      await tick();
      assert.equal(requests,0);
      now+=hour;
      await tick();
      assert.equal(requests,1);
      assert.equal(context.initJSONBackedHistory.checkedAt,now);
      now+=hour;
      context.fetchWithTimeout=async()=>{throw error;};
      await tick();
      assert.equal(context.DOY_HISTORY_LOAD_STATE,"loaded");
      context.resolvePeaksJsonUrl=async()=>({prepared:{HIGH_TIDES_NAVD:[{t:iso(-3),ft:2}]}});
      await context.initJSONBackedHistory();
      assert.equal(context.HIGH_TIDES_NAVD,data);
    });
  }
}
