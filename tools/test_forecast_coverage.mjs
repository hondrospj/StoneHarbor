import fs from 'node:fs';import vm from 'node:vm';import assert from 'node:assert/strict';
const files=process.argv.slice(2);
if(!files.length){
  files.push(new URL('../index.html',import.meta.url));
  const pages=new URL('../pages/index.html',import.meta.url);
  if(fs.existsSync(pages))files.push(pages);
}
const results=[];let checks=0;
for(const file of files){
 const source=fs.readFileSync(file,'utf8');
 function extract(name){const start=[...source.matchAll(new RegExp('function\\s+'+name+'\\s*\\(','g'))].at(-1)?.index;assert(start!=null,name);for(let end=source.indexOf('}',start);end>=0;end=source.indexOf('}',end+1)){const c=source.slice(start,end+1);try{new vm.Script('('+c+')');return c;}catch{}}throw Error(name)}
 const base=Date.parse('2026-10-21T00:00:00Z'),H=3600000;
 class FixedDate extends Date{static now(){return base;}}
 const node=()=>({textContent:'',innerHTML:'',querySelector:()=>null});
 const ctx={console,Date:FixedDate,fmtOutlookTime:new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',timeZoneName:'short'}),THRESH:{MLLW:{minorLow:6,moderateLow:7,majorLow:8}},DISPLAY_DATUM:'MLLW',STATE:{},f48MinorHrsEl:node(),f48ModerHrsEl:node(),f48MajorHrsEl:node(),f48ListEl:node(),f48MetaEl:node(),toDisplayFtFromMllw:x=>x,unitText:()=> 'ft MLLW',fmtNiceDate:x=>x,fmtESTTime:x=>x};vm.createContext(ctx);
 ctx.FORECAST_WINDOW_HOURS=JSON.parse(source.match(/^const FORECAST_WINDOW_HOURS = (.*);$/m)[1]);
 assert.equal(ctx.FORECAST_WINDOW_HOURS,84);
 if(source.includes('function petssForecastEndMs('))vm.runInContext(extract('petssForecastEndMs'),ctx);
 for(const f of ['compareFeet','formatFloodWindow','stageNameFromDisplayFt','stageColorVar','interpFtAtMs','isoFromMs','stageRank','splitIntervalByFloodThresholds','buildExactFloodAccounting','updateFloodOutlook48'])vm.runInContext(extract(f),ctx);
 let n=0;const check=(label,f)=>{f();checks++;n++;};
 const pts=rows=>rows.map(([h,ftDisplay])=>({ms:base+h*H,ftDisplay}));
 let a=ctx.buildExactFloodAccounting(pts([[0,5],[1,9],[2,5]]),base,base+2*H);
 check('threshold crossing integrates exact exclusive hours',()=>{assert.equal(a.coveredMs,2*H);assert.equal(a.minorMs,.5*H);assert.equal(a.moderateMs,.5*H);assert.equal(a.majorMs,.5*H);assert.equal(a.segments.length,1)});
 a=ctx.buildExactFloodAccounting(pts([[0,9],[1,9],[10,9],[11,9]]),base,base+84*H);
 check('missing nine-hour bracket contributes no forecast hours',()=>{assert.equal(a.coveredMs,2*H);assert.equal(a.majorMs,2*H)});
 check('flood periods separated by unknown support remain separate',()=>assert.equal(a.segments.length,2));
 ctx.STATE.pred72Mllw=[{t:new Date(base-4*H).toISOString(),ft:9},{t:new Date(base-H).toISOString(),ft:9}];ctx.updateFloodOutlook48();
 check('expired forecast is unavailable, never all-clear or zero flood hours',()=>{assert.equal(ctx.f48MajorHrsEl.textContent,'—');assert.match(ctx.f48ListEl.innerHTML,/Forecast unavailable/);assert.doesNotMatch(ctx.f48ListEl.innerHTML,/flooding free/)});
 ctx.STATE.pred72Mllw=[{t:new Date(base).toISOString(),ft:5},{t:new Date(base+H).toISOString(),ft:5},{t:new Date(base+84*H).toISOString(),ft:5}];ctx.updateFloodOutlook48();
 check('partial quiet forecast explicitly leaves missing hours unknown',()=>{assert.match(ctx.f48ListEl.innerHTML,/1.0 of 84.0 forecast hours/);assert.match(ctx.f48ListEl.innerHTML,/remaining hours are unknown/);assert.doesNotMatch(ctx.f48ListEl.innerHTML,/Next 84 hours stay flooding free/)});
 ctx.STATE.pred72Mllw=Array.from({length:85},(_,i)=>({t:new Date(base+i*H).toISOString(),ft:5}));ctx.updateFloodOutlook48();
 check('complete quiet forecast retains existing all-clear behavior',()=>{assert.match(ctx.f48ListEl.innerHTML,/No flood periods forecast/);assert.doesNotMatch(ctx.f48ListEl.innerHTML,/unknown|Partial forecast/)});
 if(source.includes('STATE.waterForecastProvider')){
  check('outlook keeps the selected provider and issuance without repeating details below the chart',()=>{
   const label=node();
   ctx.document={getElementById:id=>id==='forecastProvider'?label:null};
   vm.runInContext(extract('showDashboardForecastProvider'),ctx);
   ctx.STATE.petssIssuedTime=new Date(base).toISOString();
   for(const provider of ['ShorelySafe V41','ShorelySafe V41 + GEFS','NOAA PETSS fallback']){
    ctx.showDashboardForecastProvider(provider);ctx.updateFloodOutlook48();
    assert.equal(ctx.STATE.waterForecastProvider,provider);
    assert.equal(label.textContent,provider.startsWith('ShorelySafe') ? '' : provider);
    assert.equal(Date.parse(ctx.STATE.petssIssuedTime),base);
    assert.equal(ctx.f48MetaEl.textContent,'');
    assert.match(ctx.f48ListEl.innerHTML,/No flood periods forecast/);
   }
  });
 }
 ctx.STATE.pred72Mllw=Array.from({length:144},(_,i)=>({t:new Date(base+(i-11)*H).toISOString(),ft:9}));
 ctx.updateFloodOutlook48();
 check('a run issued twelve hours ago counts only the supported future interval',()=>{
   assert.equal(ctx.f48MajorHrsEl.textContent,'84.0');
   assert.doesNotMatch(ctx.f48ListEl.innerHTML,/Partial forecast|unknown/);
 });
 ctx.STATE.pred72Mllw=[{t:new Date(base).toISOString(),ft:9},{t:new Date(base+H).toISOString(),ft:9},{t:new Date(base+84*H).toISOString(),ft:9}];ctx.updateFloodOutlook48();
 check('partial flood totals labelled as available periods only',()=>{assert.equal(ctx.f48MajorHrsEl.textContent,'1.0');assert.match(ctx.f48ListEl.innerHTML,/Partial forecast coverage/)});
 const field=name=>JSON.parse(source.match(new RegExp('^const '+name+' = (.*);$', 'm'))[1]);
 ctx.THRESH=field('THRESH');
 ctx.OFFSET_FROM_MLLW=field('OFFSET_FROM_MLLW');
 for(const name of ['datumToDatum','toDisplayFtFromMllw','toDisplayFtFromNavd','colorForFtDisplay','classifyByNavd']){
   vm.runInContext(extract(name),ctx);
 }
 for(const datum of field('DATUMS')){
   ctx.DISPLAY_DATUM=datum;
   const thresholds=ctx.THRESH[datum];
   for(const stage of ['Minor','Moderate','Major']){
     const name=stage.toLowerCase(), key=name+'Low';
     const t=thresholds[key];
     const ft=ctx.toDisplayFtFromMllw(ctx.THRESH.MLLW[key]);
     const observed=ctx.toDisplayFtFromNavd(ctx.THRESH.NAVD88[key]);
     check('exact stage boundary '+datum+' '+name,()=>{
       assert(Math.abs(ft-t)<1e-10);
       assert.equal(ctx.stageNameFromDisplayFt(ft),stage);
       assert.equal(ctx.stageNameFromDisplayFt(observed),stage);
       assert.notEqual(ctx.stageNameFromDisplayFt(ft-1e-6),stage);
       assert.equal(ctx.colorForFtDisplay(ft),ctx.colorForFtDisplay(t));
       assert.equal(ctx.classifyByNavd(ctx.datumToDatum(ft,datum,'NAVD88')).short,stage);
       assert.equal(ctx.buildExactFloodAccounting(pts([[0,ft],[1,ft]]),base,base+H)[name+'Ms'],H);
     });
     if(stage==='Minor')continue;
     check('crest exactly touches '+name+' with no time above it',()=>{
       const result=ctx.buildExactFloodAccounting(pts([[0,ft-.2],[1,ft],[2,ft-.2]]),base,base+2*H);
       assert.equal(result.segments[0].peakStage,stage);
       assert.equal(result[name+'Ms'],0);
     });
   }
 }
 check('window labels include end date across midnight and distinguish repeated local hours',()=>{
   const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
   ctx.fmtNiceDate=iso=>day.format(new Date(iso));
   const start=Date.parse('2026-12-26T04:15:00Z'),fall=Date.parse('2026-11-01T05:15:00Z');
   const midnight=ctx.formatFloodWindow(start,start+H);
   assert(midnight.includes(day.format(start)) && midnight.includes(day.format(start+H)));
   assert.match(ctx.formatFloodWindow(fall,fall+H),/EDT.+EST/);
 });
 check('restoring a suspended page clears past-due forecasts before requesting new data',()=>{
   const calls=[];
   const resume=vm.createContext({
     Date:FixedDate, document:{visibilityState:'visible'}, V41_FORECAST_PROVIDER:'test', FORECAST_HOUR_MS:H,
     STONE_HARBOR_V41_PROVIDER:'test',STONE_HARBOR_V41_HOUR_MS:H,
     STATE:{waterForecastProvider:'test',petssIssuedTime:new Date(base-24*H-1).toISOString(),pred72Mllw:[{t:new Date(base+100*H).toISOString()}]},
     forecastExpiryTimer:1, clearTimeout(){}, clearWaterForecast(){calls.push('clear');},
     renderTimeseries(){calls.push('render');}, refreshDashboard(){calls.push('request');}
   });
   vm.runInContext(extract('resumeDashboard'),resume);
   resume.resumeDashboard();
   assert.deepEqual(calls,['clear','render','request']);
   calls.length=0;
   resume.STATE.petssIssuedTime=new Date(base-12*H).toISOString();
   resume.STATE.pred72Mllw=Array.from({length:144},(_,i)=>({t:new Date(base+(i-11)*H).toISOString()}));
   resume.resumeDashboard();
   assert.deepEqual(calls,['render','request']);
   calls.length=0;
   if(source.includes('function consistentV41(')){
     resume.STATE.pred72Mllw.pop();
     resume.resumeDashboard();
     assert.deepEqual(calls,['clear','render','request']);
     calls.length=0;
   }
   resume.document.visibilityState='hidden';
   resume.resumeDashboard();
   assert.deepEqual(calls,[]);
 });

 results.push({source:file,checks:n,passed:true});
}
console.log(JSON.stringify({files:results,totalChecks:checks,passed:true},null,2));
