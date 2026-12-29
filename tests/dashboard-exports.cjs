// Run with node tests/dashboard-exports.cjs using a local Playwright installation.
// Optional DASHBOARD_PLAYWRIGHT_MODULE, DASHBOARD_BROWSER_ENGINE and
// DASHBOARD_BROWSER_EXECUTABLE select a specific headless browser build.
// Set DASHBOARD_INDEX_ONLY=1 to simulate a legacy publication with no chart, map or font files.
// All requests are intercepted. Real archive files are served from this checkout.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const root = path.resolve(process.env.DASHBOARD_ROOT || path.join(__dirname, '..'));
const engine = process.env.DASHBOARD_BROWSER_ENGINE || 'chromium';
const indexOnly = process.env.DASHBOARD_INDEX_ONLY === '1';
const origin = indexOnly ? 'https://cupajoe.live' : 'https://dashboard.invalid';
const chartFallback = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.js';
const leafletFallback = 'https://unpkg.com/leaflet@1.9.4/dist/';
const now = '2026-11-22T13:00:00.000Z';
const charts = ['tsChart', 'doyCumChart', 'annualChart', 'seaLevelChart', 'monthAvgChart'];

// Include zero and negative water levels. None of these fixtures enter the app build.
const readings = Array.from({length:97}, (_, i) => ({
  t:new Date(Date.parse(now) - (96-i)*900000).toISOString(),
  ft:Number(Math.sin(i*Math.PI/24).toFixed(3))
}));

async function fixture(route) {
  const url = new URL(route.request().url());
  const q = url.searchParams;
  const send = json => route.fulfill({json, headers:{'access-control-allow-origin':'*'}});
  if(indexOnly && (url.href===chartFallback || url.href===leafletFallback+'leaflet.css' || url.href===leafletFallback+'leaflet.js')) {
    const chart=url.href===chartFallback;
    const file=chart ? 'assets/chart.umd.js' : 'assets/vendor/leaflet@1.9.4/dist/'+path.basename(url.pathname);
    // Some archives finish before the replacement script loads.
    if(chart) await new Promise(done=>setTimeout(done,500));
    return route.fulfill({path:path.join(root,file),headers:{'access-control-allow-origin':'*'}});
  }
  if(url.origin === origin) {
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if(indexOnly && /^assets\/(?:chart\.umd\.js|fonts\/|vendor\/)/.test(name))return route.fulfill({status:404,body:''});
    if(/^(index\.html|(?:assets|data)\/[\w./@-]+)$/.test(name) && !name.includes('..')) {
      const file = path.join(root,name);
      if(fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({path:file});
    }
  }
  if(url.hostname === 'api.waterdata.usgs.gov') {
    return send({features:readings.map(row=>({properties:{
      monitoring_location_id:q.get('monitoring_location_id'), parameter_code:q.get('parameter_code'),
      time:row.t, value:row.ft, unit_of_measure:'ft'
    }})),links:[]});
  }
  if(url.hostname === 'api.tidesandcurrents.noaa.gov' && q.get('product') === 'water_level') {
    return send({metadata:{id:q.get('station')},data:readings.map(row=>({
      t:row.t.slice(0,16).replace('T',' '), v:String(row.ft)
    }))});
  }
  return route.fulfill({status:503,contentType:'application/json',body:'{}'});
}

function parseCsv(bytes) {
  const input = bytes.toString('utf8');
  assert.ok(input.startsWith('\uFEFF') && input.endsWith('\r\n'), 'expected UTF-8 BOM and CRLF');
  const rows = [];
  let quoted = false, cell = '', row = [];
  for(let i=1; i<input.length; i++) {
    const c = input[i];
    if(c === '"' && quoted && input[i+1] === '"') {cell+='"'; i++;}
    else if(c === '"') quoted=!quoted;
    else if(c === ',' && !quoted) {row.push(cell); cell='';}
    else if(c === '\r' && !quoted && input[i+1] === '\n') {
      row.push(cell); rows.push(row); row=[]; cell=''; i++;
    } else cell+=c;
  }
  assert.ok(!quoted && !row.length && !cell && rows.length>1);
  assert.equal(new Set(rows[0]).size,rows[0].length,'duplicate column');
  assert.ok(rows.every(r=>r.length===rows[0].length),'malformed CSV rows');
  assert.ok(!rows.some(r=>r.some(v=>/^(?:undefined|null|NaN|Infinity|\[object Object\])$/.test(v))));
  return rows;
}

async function assertPng(page,bytes,chart) {
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  // Expect one physical pixel density in pixels per metre, before image data.
  const density=[];
  let imageData=false;
  for(let i=8;i<bytes.length;) {
    const n=bytes.readUInt32BE(i);
    const type=bytes.toString('ascii',i+4,i+8);
    assert.ok(i+12+n<=bytes.length,'truncated PNG chunk');
    if(type==='pHYs') {
      assert.equal(imageData,false,'pHYs must precede the first IDAT');
      assert.equal(n,9);
      density.push([bytes.readUInt32BE(i+8),bytes.readUInt32BE(i+12),bytes[i+16]]);
    }
    if(type==='IDAT') imageData=true;
    i+=12+n;
  }
  assert.deepEqual(density,[[15748,15748,1]],'PNG must encode 400 DPI on both axes');
  const result = await page.evaluate(async ({encoded,chart})=>{
    const img = new Image();
    img.src='data:image/png;base64,'+encoded;
    await img.decode();
    if(!chart) return {width:img.width,height:img.height};
    const canvas=document.createElement('canvas');
    canvas.width=img.width; canvas.height=img.height;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(img,0,0);
    const pixels=ctx.getImageData(80,344,3680,1560).data;
    let nonblank=0;
    for(let i=0;i<pixels.length;i+=44) {
      if(pixels[i+3]!==255) throw Error('transparent plot');
      if(pixels[i]>75 || pixels[i+1]>90 || pixels[i+2]>110) nonblank++;
    }
    return {width:img.width,height:img.height,nonblank};
  },{encoded:bytes.toString('base64'),chart});
  assert.ok(result.width>0 && result.height>0,'empty image');
  if(chart) {
    assert.equal(result.width,3840);
    assert.ok(result.height>=2120 && result.nonblank>100,'missing chart pixels');
  }
}

async function run(browser,mobile) {
  const viewport=mobile ? {width:320,height:640} : {width:1440,height:900};
  const context=await browser.newContext({
    acceptDownloads:true, viewport, timezoneId:'America/New_York',
    isMobile:mobile && engine!=='firefox', hasTouch:mobile, deviceScaleFactor:mobile?2:1
  });
  try {
    // Hold the real forecast request until observations have rendered. This
    // fixture rejects forecast requests, so settling must re-enable export.
    let release, releaseHistory, rejectHistory=false;
    const historyGate=new Promise(done=>{releaseHistory=done;});
    const forecastGate=new Promise(done=>{release=done;});
    await context.route('**/*',async route=>{
      if(/v41|gefs/i.test(new URL(route.request().url()).pathname)) await forecastGate;
      if(/\/(?:peaks_navd88|dashboard_tides(?:_v2)?)\.json$/.test(new URL(route.request().url()).pathname)){
        await historyGate;
        if(rejectHistory) return route.fulfill({status:503,body:'{}'});
      }
      return fixture(route);
    });
    const page=await context.newPage();
    const errors=[],files=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('download',d=>files.push(d.suggestedFilename()));
    await page.clock.setFixedTime(new Date(now));
    await page.goto(origin,{waitUntil:'domcontentloaded'});
    const click=control=>mobile?control.tap():control.click();
    const trigger=id=>page.locator('#dashboardExport-'+id+' .chart-export-trigger');
    const button=(id,fmt)=>page.locator('#dashboardExport-'+id+' [data-export-format='+fmt+']');
    const waterButton=trigger('tsChart');
    const liveButton=trigger('liveConditionsCard');
    try{
      await page.waitForFunction(()=>window.Chart?.getChart('tsChart')?.data.datasets[0]?.data.some(Number.isFinite));
      assert.equal(await waterButton.isDisabled(),true,'A missing forecast cannot be exported while loading');
      assert.ok(await liveButton.isDisabled());
      assert.match(await page.locator('#dashboardExport-tsChart [role=status]').innerText(),/Loading/);
      const toggle=page.locator('#tsAnnualForecastToggle');
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-pressed'),'false');
      assert.equal(await waterButton.isDisabled(),false,'Explicit observations-only view remains downloadable');
      assert.ok(await liveButton.isDisabled(),'The live outlook still requires a forecast');
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-pressed'),'true');
      assert.equal(await waterButton.isDisabled(),true,'Restoring the pending forecast must restore the guard');
      assert.equal(files.length,0);
    }finally{release();}
    // Annual forecast controls can build an interim chart from fallback
    // years alone. No linked export may run until the archive settles.
    const archiveButtons=page.locator(['annualChart','monthAvgChart','doyCumChart','historicTable']
      .map(id=>'#dashboardExport-'+id+' .chart-export-trigger').join(','));
    const archiveDisabled=()=>archiveButtons.evaluateAll(buttons=>buttons.map(b=>b.disabled));
    const annualForecast=page.locator('#annualPredictionToggle');
    const annualModerate=page.locator('#annualViewSeg [data-val=moderate]');
    try{
      await annualForecast.click();
      await annualModerate.click();
      await page.locator('#monthViewSeg [data-val=major]').click();
      await page.locator('#histLimit').selectOption('25');
      await page.locator('#applyBtn').click();
      assert.equal(await page.evaluate(()=>!!window.dashboardExportRows),false);
      assert.equal(await annualModerate.getAttribute('aria-pressed'),'true');
      assert.deepEqual(await archiveDisabled(),Array(4).fill(true));
      assert.match(await page.locator('#dashboardExport-annualChart [role=status]').innerText(),/Loading/);
      await page.locator('#histLimit').selectOption('10');
      await annualForecast.click();
      assert.deepEqual(await archiveDisabled(),Array(4).fill(true));
      assert.equal(files.length,0);
    }finally{releaseHistory();}
    await page.waitForFunction(()=>['tsChart','liveConditionsCard'].every(id=>
      document.querySelector('#dashboardExport-'+id+' .chart-export-trigger')?.disabled===false));
    await page.waitForFunction(ids=>window.dashboardExportRows?.length &&
      ids.every(id=>window.Chart?.getChart(id)?.data.datasets.some(ds=>ds.data.some(Number.isFinite))),charts);
    await page.waitForFunction(()=>!document.querySelector('#dashboardExport-annualChart .chart-export-trigger').disabled);
    assert.deepEqual(await archiveDisabled(),Array(4).fill(false));
    assert.deepEqual(await page.evaluate(()=>['annualChart','monthAvgChart'].map(id=>{
      const chart=Chart.getChart(id);
      return [0,1,2].map(i=>chart.isDatasetVisible(i));
    })),[[false,true,false],[false,false,true]],'Filters chosen before history loaded must survive rendering');
    await page.locator('#annualViewSeg [data-val=total]').click();
    await page.locator('#monthViewSeg [data-val=total]').click();
    await page.evaluate(()=>window.scrollTo(0,0));
    if(mobile){
      const targets=await page.evaluate(()=>[...document.querySelectorAll('#datumSelect,#annualYearPicker,.historicControls input,.historicControls select')]
        .filter(el=>el.getBoundingClientRect().width>0)
        .map(el=>[el.id,el.getBoundingClientRect().height,parseFloat(getComputedStyle(el).fontSize)]));
      assert.ok(targets.length>=7);
      for(const [name,height,size] of targets)assert.ok(height>=44 && size>=16,'Small touch control '+name);
    }
    if(indexOnly){
      await page.locator('#gaugeMap').scrollIntoViewIfNeeded();
      await page.locator('#gaugeMap .gaugePin.isSelected').waitFor();
      const resources=await page.evaluate(()=>({
        scripts:[...document.scripts].map(s=>s.src),css:[...document.styleSheets].map(s=>s.href),
        charts:window.Chart.version, map:window.L.version, markers:document.querySelectorAll('.gaugePin').length,
        status:document.getElementById('chartStatus').hidden
      }));
      assert.equal(resources.charts,'4.4.1');
      assert.equal(resources.map,'1.9.4');
      assert.ok(resources.status && resources.markers>10);
      assert.ok(resources.scripts.includes(chartFallback) && resources.scripts.includes(leafletFallback+'leaflet.js'));
      assert.ok(resources.css.includes(leafletFallback+'leaflet.css'));
      await page.evaluate(()=>window.scrollTo(0,0));
    }else{
      assert.equal(await page.locator('script[src*="cdn.jsdelivr.net/npm/chart.js"]').count(),0);
    }
    const [town,station]=await page.evaluate(()=>[TOWN_DISPLAY_NAME,DEFAULT_GAUGE_ID]);
    assert.equal(await page.locator('.dashboardExport .chart-export-trigger').count(),7);
    assert.equal(await page.locator('.dashboardExport [data-export-format][aria-label]').count(),14);
    assert.doesNotMatch(await page.locator('body').innerText(),/Shorely\s*Safe|seasonally adjusted sea level|144-hour run|flooding high tides|400 DPI/i);
    for(const id of [...charts,'historicTable','liveConditionsCard']) {
      const expected=charts.includes(id)?'Export chart':id==='historicTable'?'Export tides':'Export summary';
      assert.equal((await trigger(id).textContent()).trim(),expected);
      assert.equal(await trigger(id).getAttribute('aria-expanded'),'false');
      for(const fmt of ['csv','png']) {
        assert.equal(await button(id,fmt).count(),1);
        assert.ok(await button(id,fmt).isHidden());
      }
    }
    await click(waterButton);
    assert.equal(await waterButton.getAttribute('aria-expanded'),'true');
    assert.equal(await button('tsChart','png').innerText(),'PNG');
    assert.equal(await button('tsChart','csv').innerText(),'CSV');
    const layout=await page.evaluate(async()=>{
      await document.fonts.ready;
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      const boxes={};
      for(const [key,selector] of Object.entries({
        heading:'#brandName',reading:'#curFt',liveHeading:'.liveConditionsCard h2',
        ranges:'.todayRange',outlook:'#f48List',stages:'.stages',major:'#majorBadge',
        summary:'.liveConditionsCard .dashboardExport',forecast:'#tsAnnualForecastToggle',
        water:'#tsChart',csv:'#dashboardExport-tsChart [data-export-format=csv]',
        png:'#dashboardExport-tsChart [data-export-format=png]',cumulative:'#doyCumChart',
        annual:'#annualChart',sea:'#seaLevelChart',monthly:'#monthAvgChart',
        history:'.historicTableWrap',historyTrigger:'#dashboardExport-historicTable .chart-export-trigger'
      })) {
        const rect=document.querySelector(selector)?.getBoundingClientRect();
        if(rect?.width && rect.height) {
          boxes[key]=[rect.x+scrollX,rect.y+scrollY,rect.width,rect.height].map(Math.round);
        }
      }
      return {width:innerWidth,height:innerHeight,scale:devicePixelRatio,
        pageWidth:document.documentElement.scrollWidth,boxes};
    });
    console.log('DASHBOARD_LAYOUT '+JSON.stringify({town,engine,mobile,...layout}));
    assert.ok(layout.boxes.heading && layout.boxes.water && layout.boxes.csv && layout.boxes.png);
    assert.ok(layout.pageWidth<=layout.width+1,'page overflow');
    await button('tsChart','csv').press('Escape');
    assert.equal(await waterButton.getAttribute('aria-expanded'),'false');
    assert.ok(await button('tsChart','csv').isHidden() && await button('tsChart','png').isHidden());
    // Canvas label collisions do not change the document's scroll width.
    const dates=await page.evaluate(()=>{
      const chart=Chart.getChart('tsChart'), x=chart.options.scales.x;
      const saved={min:x.min, max:x.max};
      const labels=chart.data.labels.slice();
      try {
        x.min=Date.parse('2026-12-25T20:00:00Z');
        x.max=Date.parse('2027-01-01T12:00:00Z');
        chart.update('none');
        const ticks=chart.scales.x.getLabelItems();
        let end=-Infinity, gap=Infinity;
        for(const {font,label,options} of ticks){
          const ctx=chart.ctx;
          ctx.save();
          ctx.font=font.string;
          const half=ctx.measureText(label).width/2;
          ctx.restore();
          const center=options.translation[0];
          gap=Math.min(gap,center-half-end);
          end=center+half;
        }
        return {count:ticks.length, gap, intact:labels.length===chart.data.labels.length &&
          labels.every((v,i)=>v===chart.data.labels[i])};
      } finally {
        for(const key of ['min','max']){
          if(saved[key]===undefined) delete chart.options.scales.x[key];
          else chart.options.scales.x[key]=saved[key];
        }
        chart.update('none');
      }
    });
    assert.ok(dates.intact && dates.count >= (mobile ? 3 : 7) && dates.gap >= 4,
      'Water chart date spacing '+JSON.stringify(dates));
    // A queued chart relayout can run between the press and release of a legend item.
    if(!mobile){
      const label=page.locator('#shorelyLegend-tsChart [data-shorely-legend-key="Observed"] .shorelyLegendText');
      const visible=()=>page.evaluate(()=>Chart.getChart('tsChart').isDatasetVisible(0));
      assert.equal(await visible(),true);
      const {x,y}=await label.evaluate(el=>{
        el.scrollIntoView({block:'center',behavior:'instant'});
        const rect=el.getBoundingClientRect();
        return {x:rect.left+rect.width/2,y:rect.top+rect.height/2};
      });
      await page.mouse.move(x,y);
      await page.mouse.down();
      try {
        await page.evaluate(()=>{
          Chart.getChart('tsChart').update('none');
          return new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
        });
      } finally { await page.mouse.up(); }
      assert.equal(await visible(),false,'Legend click was lost during a chart refresh');
      await label.click();
      assert.equal(await visible(),true,'Legend did not restore the observed series');
    }
    async function openExport(id,fmt) {
      const control=trigger(id);
      await control.scrollIntoViewIfNeeded();
      const box=await control.boundingBox();
      assert.ok(box && box.width>=44 && box.height>=44 && box.x>=0 && box.x+box.width<=viewport.width+1);
      await click(control);
      assert.equal(await control.getAttribute('aria-expanded'),'true');
      const target=button(id,fmt);
      await target.waitFor();
      assert.ok(await target.isEnabled());
      return target;
    }
    async function save(id,fmt='csv') {
      const target=await openExport(id,fmt);
      await target.scrollIntoViewIfNeeded();
      const rect=await target.boundingBox();
      assert.ok(rect && rect.width>=44 && rect.height>=44 && rect.x>=0 && rect.x+rect.width<=viewport.width+1);
      const [file]=await Promise.all([page.waitForEvent('download',{timeout:8000}), click(target)]);
      assert.equal(await file.failure(),null);
      assert.equal(await trigger(id).getAttribute('aria-expanded'),'false');
      assert.ok(await target.isHidden());
      const name=file.suggestedFilename();
      assert.ok(name.startsWith(town.toLowerCase().replace(/[^a-z0-9]+/g,'-')+'-'));
      assert.ok(name.endsWith('Z.'+fmt) && !/[\\/:*?"<>|]/.test(name));
      const bytes=fs.readFileSync(await file.path());
      await file.delete();
      if(fmt==='png') return assertPng(page,bytes,charts.includes(id));
      assert.doesNotMatch(bytes.toString('utf8'),/Shorely\s*Safe|seasonally adjusted sea level|144-hour run|flooding high tides|400 DPI/i);
      const rows=parseCsv(bytes);
      assert.ok(rows.slice(1).every(r=>r[0]===town && r[1].includes(station) && r[2]===now));
      return rows;
    }
    // Verify the default charts without modifying their legend selection or zoom.
    const state=()=>page.evaluate(ids=>ids.map(id=>{
      const c=Chart.getChart(id);
      return [id,c.scales.x.min,c.scales.x.max,...c.data.datasets.map((_,i)=>c.isDatasetVisible(i))];
    }),charts);
    const before=await state();
    const summary=await save('liveConditionsCard');
    await save('liveConditionsCard','png');
    assert.equal(summary[1][3],await page.textContent('#curLabel'));
    assert.equal(Number(summary[1][4]),Number(await page.textContent('#curFt')));
    assert.ok(summary[1][6],'missing observation time');
    const periods=summary.filter(r=>/ flood outlook$/.test(r[3])).map(r=>r[6]);
    const horizon=await page.evaluate(()=>FORECAST_WINDOW_HOURS);
    assert.equal(periods.length,3);
    for(const period of periods){
      assert.equal(horizon,84);
      assert.equal(period,'Next 84 hours');
    }
    for(const id of charts) {
      const csv=await save(id);
      const count=await page.evaluate(id=>Chart.getChart(id).data.labels.length,id);
      assert.equal(csv.length,count+1,id+' missing samples');
      if(id==='annualChart') {
        assert.deepEqual(csv[0].slice(-4),['Minor floods','Moderate floods','Major floods','Total floods']);
        const column=csv[0].indexOf('Source');
        assert.ok(column>=0);
        assert.ok(csv.slice(1).every(r=>!/^(stoneHarbor|atlanticCity)$/i.test(r[column])),'internal source label leaked');
      }
      await save(id,'png');
    }
    assert.deepEqual(await state(),before);
    assert.equal(await page.evaluate(()=>Object.keys(Chart.instances).length),charts.length);
    await click(page.locator('#shorelyLegend-annualChart button').first());
    const pair=await save('annualChart');
    assert.deepEqual(pair[0].slice(-3),['Moderate floods','Major floods','Moderate and major floods']);
    for(const row of pair.slice(1)){
      if(row.at(-1)!=='')assert.equal(+row.at(-1),Number(row.at(-3))+Number(row.at(-2)));
    }
    await save('annualChart','png');
    await click(page.locator('#annualViewSeg [data-val="minor"]'));
    assert.equal((await save('annualChart'))[0].at(-1),'Minor floods');
    await click(page.locator('#annualViewSeg [data-val="total"]'));
    await page.locator('#datumSelect').selectOption('NAVD88');
    const ts=await save('tsChart');
    assert.ok(ts[0].some(h=>h.includes('ft NAVD88')));
    assert.ok(ts.slice(1).some(r=>r.some(v=>/^-\d/.test(v))),'negative levels must remain numeric');
    await click(page.locator('#monthViewSeg [data-val=major]'));
    const monthly=await save('monthAvgChart');
    assert.ok(monthly[0].some(h=>h.includes('Major')));
    assert.ok(monthly[0].every(h=>!/Minor|Moderate/.test(h)));
    await click(page.locator('#historyAllDates'));
    const history=await page.evaluate(()=>({
      basis:HISTORY_RANKING_LABEL,
      count:dashboardExportRows.length,
      untimed:dashboardExportRows.filter(r=>r.kind==='Daily Peak' || r.manual ||
        r.timeUnknown || r.officialCrestOnly || r.officialCrestOverride).length,
      reported:dashboardExportRows.flatMap((r,i)=>r.officialCrestReportedTime
        ? [[i,String(r.officialCrestReportedTime)]] : [])
    }));
    const full=await save('historicTable');
    assert.equal(full.length,history.count+1);
    assert.equal(full[0][10],'Ranking basis');
    assert.ok(full.slice(1).every(r=>r[10]===history.basis));
    assert.equal(full.slice(1).filter(r=>!r[4]).length,history.untimed,'synthetic time exported');
    for(const [index,reported] of history.reported) {
      assert.equal(full[index+1][4],'');
      assert.equal(full[index+1][9].replace(':',''),reported.replace(':',''));
    }
    await page.evaluate(()=>{
      document.getElementById('fromDate').value='2026-01-01';
      document.getElementById('toDate').value='2026-12-31';
      document.getElementById('histLimit').value='10';
    });
    await click(page.locator('#applyBtn'));
    const archived=await save('historicTable');
    await save('historicTable','png');
    const matched=await page.evaluate(()=>dashboardExportRows.length);
    assert.ok(matched>10);
    assert.equal(archived.length,matched+1);
    assert.equal(archived[0][6],'Peak (ft NAVD88)');
    assert.ok(archived.slice(1).every(row=>row[3].startsWith('2026-')));
    const prior=files.length;
    await page.locator('#minElev').fill('99');
    await click(page.locator('#applyBtn'));
    await click(await openExport('historicTable','csv'));
    await page.locator('#dashboardExport-historicTable [role=status][data-error]').waitFor();
    assert.equal(files.length,prior,'empty filter produced a download');
    // A settled failure must not leave usable fallback forecasts locked,
    // or expose unavailable historical matches as if they had loaded.
    if(!mobile){
      rejectHistory=true;
      await page.reload({waitUntil:'domcontentloaded'});
      await page.waitForFunction(()=>/unavailable/i.test(document.getElementById('histMeta').textContent));
      await page.waitForFunction(()=>window.Chart?.getChart('tsChart'));
      await annualForecast.click();
      await annualModerate.click();
      assert.deepEqual(await archiveDisabled(),Array(4).fill(false));
      const fallback=await save('annualChart');
      assert.ok(fallback[0].some(h=>h.includes('Moderate')));
      assert.ok(fallback[0].every(h=>!/Minor|Major/.test(h)));
      assert.ok(fallback.some(row=>row.some(value=>/^Forecast ·/.test(value))));
      assert.equal(await page.evaluate(()=>dashboardHistoryReady()),false);
      const failures=files.length;
      await click(await openExport('historicTable','csv'));
      await page.locator('#dashboardExport-historicTable [role=status][data-error]').waitFor();
      assert.equal(files.length,failures,'Unavailable history must not export a fabricated record');
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',town,engine,viewport.width,files.length,'downloads');
  } finally {
    await context.close();
  }
}

async function main() {
  const moduleName = process.env.DASHBOARD_PLAYWRIGHT_MODULE || 'playwright';
  const playwright = moduleName.endsWith('.mjs')
    ? await import(pathToFileURL(path.resolve(moduleName)).href)
    : require(moduleName);
  const options={headless:true};
  if(process.env.DASHBOARD_BROWSER_EXECUTABLE) options.executablePath=process.env.DASHBOARD_BROWSER_EXECUTABLE;
  const browser=await playwright[engine].launch(options);
  try {
    for(const mobile of [false,true]) await run(browser,mobile);
  } finally {
    await browser.close();
  }
}
main().catch(error=>{console.error(error); process.exitCode=1;});
