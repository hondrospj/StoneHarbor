import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash} from 'node:crypto';

// Exercise the dashboard's actual station parser with an in-memory, invented cycle.
export function checkForecastInput(source, check) {
  const constant = name => JSON.parse(source.match(new RegExp('^const '+name+' = (.*);$', 'm'))[1]);
  const shared = source.includes('const V41_FORECAST_PROVIDER =');
  const start = source.indexOf(shared ? 'const V41_FORECAST_PROVIDER =' : 'const STONE_HARBOR_V41_PROVIDER =');
  // Forecast validity is independent of the number of hours on screen.
  const pages = source.includes('function consistentV41(');
  const lifetime = pages ? 18 : 24;
  const end = source.indexOf('async function fetchIV(', start);
  assert(start >= 0 && end > start);
  const context = vm.createContext({URL,OFFSET_FROM_MLLW:constant('OFFSET_FROM_MLLW')});
  vm.runInContext(source.slice(start, end), context);
  const hour=3600000, issue=Date.parse('2026-10-21T06:00:00Z');
  const t = lead => new Date(issue+lead*hour).toISOString();
  const values = [0,-1.25,2.75];
  const hours=144;
  const read = (change=()=>{}, now=issue+hour, alter=()=>{}) => {
    const points = Array.from({length:hours}, (_,i) => {
      const fcst=values[i%values.length];
      return {t:t(i+1),fcst,source_twl10p:fcst-1,source_twl90p:fcst+2,twl:9};
    });
    change(points);
    if(context.parseSharedV41){
      const spec = constant('DASHBOARD_V41_STATION');
      const feed = {
        schema_version:1, source:'ShorelySafe v41', model_version:'v41', forecast_statistic:'ensemble_mean',
        datum:'MLLW', units:'ft', model_time_utc:t(0), generated_utc:t(0),
        stations:{[spec.key]:{
          station_id:spec.key, gauge_id:spec.gauge, gauge_agency:spec.agency, navd88_to_mllw_ft:spec.feedMllwOffset,
          physical_paths:103, datum:'MLLW', forecast_hours:hours, model_time_utc:t(0), through_utc:t(hours), points
        }}
      };
      alter(feed,feed.stations[spec.key]);
      return context.parseSharedV41(feed,now);
    }
    const manifest = {
      issue_utc:t(0), status:'passed', experimental:true, weather_paths:103, forecast_hours:hours,
      mapForecast:{sourceType:'SHORELYSAFE_V41_WEIGHTED_ECMWF_103_PATHS',stationId:'8535581',
        usgsGaugeId:'01411360',mapDatum:'NAVD88',sourceCycleUtc:t(0),issuedUtc:t(0),
        sourceDatum:'MLLW',weatherPaths:103,experimental:true}
    };
    const level = v => typeof v === 'number' ? v + context.OFFSET_FROM_MLLW.NAVD88 : v;
    const lines = ['issue_utc,valid_time_utc,lead_hours,weighted_mean_ft_NAVD88,weighted_p10_ft_NAVD88,weighted_p90_ft_NAVD88'];
    points.forEach((p,i) => lines.push([t(0),p?.t,i+1,level(p?.fcst),level(p?.source_twl10p),level(p?.source_twl90p)].join(',')));
    const csv = lines.join('\n');
    const sha256 = createHash('sha256').update(csv).digest('hex');
    manifest.files = {'latest.csv':{sha256}};
    manifest.mapForecast.sourceCsvSha256 = sha256;
    alter(manifest,manifest.mapForecast);
    return context.parseStoneHarborV41(manifest,csv,now);
  };
  const run = read();
  check('issued forecasts retain zero, signed levels, timestamps and both bounds',()=>{
    assert.equal(run.issuedTime,t(0));
    assert.equal(run.points.length,hours);
    for(const [i,p] of run.points.entries()){
      const ft=values[i%values.length];
      assert.deepEqual([p.t,p.ft,p.minFt,p.maxFt],[t(i+1),ft,ft-1,ft+2]);
    }
  });
  check('the run expires immediately beyond the configured age limit',()=>{
    assert.equal(read(undefined,issue+lifetime*hour).points.length,hours);
    assert.throws(()=>read(undefined,issue+lifetime*hour+1));
  });
  if(!shared)check('both Stone Harbor sources reject foreign stations and incorrect map datums',()=>{
    for (const alter of [
      (_,map)=>{map.stationId='8536110';}, (_,map)=>{map.usgsGaugeId='01411355';},
      (_,map)=>{map.mapDatum='MLLW';}, m=>{m.weather_paths=124;},
    ])assert.throws(()=>read(undefined,undefined,alter),/station, datum, or issue/);
  });
  // Pages uses a pure V41 feed. The separate root deployment accepts a blend.
  if(pages)check('Stone Harbor Pages rejects missing or contradictory V41 metadata',()=>{
    for (const alter of [
      m=>{delete m.files['latest.csv'];}, (_,map)=>{delete map.sourceCsvSha256;},
      (_,map)=>{delete map.issuedUtc;}, (_,map)=>{map.issuedUtc=t(-1);},
      (_,map)=>{delete map.sourceDatum;}, (_,map)=>{map.weatherPaths=102;},
      (_,map)=>{map.experimental=false;}, m=>{m.replay=true;}
    ])assert.throws(()=>read(undefined,undefined,alter),/station, datum, or issue/);
  });
  if(shared)check('reject replays, mixed cycles, corrupt family weights and invalid build times',()=>{
    for(const alter of [
      f=>{f.replay=true;}, f=>{f.variant='alternate';},
      f=>{f.v41_family_weights={ifs:0.4,eps:0.3,aifs:0.2,aifs_ens:0.1};},
      f=>{f.family_paths={ifs:1,eps:51,aifs:1,aifs_ens:50};},
      f=>{f.family_issues_utc={ifs:t(0),eps:t(0),aifs:t(-6),aifs_ens:t(0)};},
      f=>{delete f.generated_utc;}, f=>{f.generated_utc=t(-1);}, f=>{f.generated_utc=t(2);},
      (_,station)=>{station.issued_crest_hold=true;}
    ])assert.throws(()=>read(undefined,undefined,alter),/station, datum, or issue/);
  });
  check('malformed levels fail the run without being converted to zero',()=>{
    for (const field of ['fcst','source_twl10p','source_twl90p']){
      for (const bad of [null,undefined,[],{},true,'',NaN,Infinity,1000]){
        assert.throws(()=>read(rows=>{rows[1][field]=bad}));
      }
    }
  });
  check('invalid rows, clocks, bounds, horizon, old and future runs are refused',()=>{
    for(const bad of [null,undefined,[],42,'bad'])assert.throws(()=>read(rows=>{rows[1]=bad}));
    assert.throws(()=>read(rows=>{rows[1].t='bad date'}));
    assert.throws(()=>read(rows=>{rows[1].source_twl10p=4}));
    assert.throws(()=>read(rows=>rows.pop()));
    for(const now of [issue-1,issue+24*hour+1])assert.throws(()=>read(undefined,now));
  });
}
