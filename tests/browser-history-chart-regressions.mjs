import assert from 'node:assert/strict';
import {createHarness} from './dashboard-browser-harness.mjs';

async function run(name, options, test) {
  const harness = await createHarness(options);
  try {
    await harness.ready({settleMs:0});
    await test(harness.page);
    assert.deepEqual(harness.errors, []);
    console.log(`PASS ${name}`);
  } catch (error) {
    process.exitCode = 1;
    console.error(`FAIL ${name}`, error);
  } finally {
    await harness.close();
  }
}

async function observedSeries(page, kind) {
  return page.evaluate(kind => {
    const chart = Chart.getChart('doyCumChart');
    const index = chart.data.datasets.findIndex(dataset => dataset._kind === kind);
    const dataset = chart.data.datasets[index];
    return {
      year:dataset?._year,
      visible:index >= 0 && chart.isDatasetVisible(index),
      hasData:dataset?.data.some(Number.isFinite) || false,
      note:document.querySelector('#doyRangeNote').textContent
    };
  }, kind);
}

await run('past forecast observations use independent chart visibility', {now:'2026-11-22T13:00:00Z'}, async page => {
  await page.locator('#doyForecastToggle').click();
  await page.locator('#doyBulkActions [data-doy-preset=none]').click();
  assert.equal((await observedSeries(page, 'current')).visible, false);
  // A draw plugin must not paint a hidden year after Chart.js skips that dataset.
  const hiddenDraws = await page.evaluate(() => {
    const chart = Chart.getChart('doyCumChart');
    const index = chart.data.datasets.findIndex(ds => ds._kind === 'current');
    const controller = chart.getDatasetMeta(index).controller;
    let calls = 0;
    const draw = controller.draw;
    controller.draw = () => { calls++; };
    try { chart.draw(); } finally { controller.draw = draw; }
    return calls;
  });
  assert.equal(hiddenDraws, 0);
  await page.locator('[data-doy-mode=past]').click();
  const shown = await observedSeries(page, 'current');
  assert.equal(shown.hasData, true);
  assert.equal(shown.visible, true);
  assert.match(shown.note, /2026 observed in red/);

  const observedLegend = page.locator('#shorelyLegend-doyCumChart').getByRole('button', {name:'2026 Observed', exact:true});
  await observedLegend.click();
  const hidden = await observedSeries(page, 'current');
  assert.equal(hidden.visible, false);
  assert.doesNotMatch(hidden.note, /observed in red/);
  await page.locator('[data-doy-mode=years]').click();
  assert.equal((await observedSeries(page, 'current')).visible, false);
  await page.locator('[data-doy-mode=past]').click();
  assert.equal((await observedSeries(page, 'current')).visible, false);
  await observedLegend.click();
  assert.equal((await observedSeries(page, 'current')).visible, true);
});

await run('prior forecast year shows its historical observations by default', {now:'2027-01-10T13:00:00Z'}, async page => {
  await page.locator('[data-doy-mode=past]').click();
  await page.locator('#doyYearTable [data-doy-year="2026"]').click();
  const prior = await observedSeries(page, 'pastObserved');
  assert.equal(prior.year, 2026);
  assert.equal(prior.hasData, true);
  assert.equal(prior.visible, true);
  assert.doesNotMatch(prior.note, /2027 observed in red/);
});

await run('monthly tooltip total follows the visible stages', {now:'2026-11-22T13:00:00Z'}, async page => {
  const result = () => page.evaluate(() => {
    const chart = Chart.getChart('monthAvgChart');
    const index = chart.$monthAvgTotals.findIndex((total, month) =>
      Number.isFinite(total) && total.toFixed(1) !== chart.data.datasets[0].data[month].toFixed(1)
    );
    const visible = chart.data.datasets.flatMap((dataset, datasetIndex) =>
      chart.isDatasetVisible(datasetIndex) ? [{datasetIndex, index}] : []
    );
    chart.tooltip.setActiveElements(visible, {x:0,y:0});
    chart.update('none');
    const total = visible.length === chart.data.datasets.length
      ? chart.$monthAvgTotals[index]
      : visible.reduce((sum, {datasetIndex}) => sum + chart.data.datasets[datasetIndex].data[index], 0);
    return {footer:chart.tooltip.footer, expected:`Total: ${total.toFixed(1)}`};
  });
  const stages = page.locator('#monthViewSeg');
  await stages.getByRole('button', {name:'Minor', exact:true}).click();
  const minor = await result();
  assert.deepEqual(minor.footer, [minor.expected]);

  await page.locator('#shorelyLegend-monthAvgChart').getByRole('button', {name:'Average Moderate', exact:true}).click();
  const mixed = await result();
  assert.deepEqual(mixed.footer, [mixed.expected]);

  await stages.getByRole('button', {name:'Total', exact:true}).click();
  const all = await result();
  assert.deepEqual(all.footer, [all.expected]);
});

await run('mobile historic dates follow Eastern time across UTC New Year', {
  viewport:{width:390,height:844}, now:'2027-01-01T02:30:00Z'
}, async page => {
  assert.equal(await page.locator('#fromDate').inputValue(), '2026-01-01');
  assert.equal(await page.locator('#toDate').inputValue(), '2026-12-31');
});

await run('slow history installs both legends and the annual tooltip shows just the live total', {
  now:'2026-12-31T17:00:00Z', localDelays:{'data/peaks_navd88.json':2800,'data/dashboard_tides.json':2800,'data/dashboard_tides_v2.json':2800}
}, async page => {
  const result = await page.evaluate(() => {
    const c = Chart.getChart('annualChart');
    const index = c.data.labels.map(String).indexOf('2026');
    const all = c.data.datasets.map((_, datasetIndex) => ({index, datasetIndex}));
    c.tooltip.setActiveElements(all, {x:0, y:0});
    c.update('none');
    return {
      title:c.tooltip.title, footer:c.tooltip.footer, body:c.tooltip.body.flatMap(b=>b.lines),
      total:HIGH_TIDES_NAVD.filter(e=>e.y===2026 && e.ft>=THRESH.NAVD88.minorLow).length,
      note:document.querySelector('#doyMeta').textContent,
      monthly:document.querySelector('#monthAvgMeta').textContent,
      sea:document.querySelector('#seaLevelMeta').textContent
    };
  });
  assert.deepEqual(result.title,['2026']);
  assert.deepEqual(result.footer,[`Total floods: ${result.total}`]);
  assert.deepEqual(result.body,[]);
  assert.doesNotMatch(result.note,/archive through/i);
  assert.equal(result.monthly,'');
  assert.doesNotMatch(result.sea,/monthly means/i);
  for(const id of ['annualChart','monthAvgChart']){
    assert.equal(await page.locator(`#shorelyLegend-${id} button`).count(),3);
    assert.equal(await page.evaluate(id=>Chart.getChart(id).options.plugins.legend.display,id),false);
  }
});

await run('annual hover, legend pairs and narrow year picker use the same flood counts', {
  viewport:{width:1280,height:940}, now:'2026-12-29T18:00:00Z'
}, async page=>{
  const chart=page.locator('#annualChart');
  const legend=page.locator('#shorelyLegend-annualChart button');
  const choose=stage=>page.locator('#annualViewSeg [data-val="'+stage+'"]').click();
  const hover=async (name,indices)=>{
    const point=await page.evaluate(indices=>{
      const c=annualChart, index=c.data.labels.length-1;
      const count=indices.reduce((sum,i)=>sum+c.data.datasets[i].data[index],0);
      return {x:c.scales.x.getPixelForValue(index),
        y:(c.chartArea.top+c.chartArea.bottom)/2, year:String(c.data.labels[index]), count};
    },indices);
    await chart.hover({position:{x:point.x,y:point.y}});
    const text=name+': '+point.count;
    await page.waitForFunction(({text,year})=>{
      const t=annualChart.tooltip;
      return t.opacity>0 && t.title[0]===year && t.footer.join(' ')===text;
    },{text,year:point.year});
    assert.equal(await page.locator('#annualCountLabel').textContent(),name);
  };
  await hover('Total floods',[0,1,2]);
  for(const [i,name] of ['Minor','Moderate','Major'].entries()){
    await choose(name.toLowerCase());
    await hover(name+' floods',[i]);
  }
  for(const [hide,name,indices] of [
    [0,'Moderate and major floods',[1,2]],
    [1,'Minor and major floods',[0,2]],
    [2,'Minor and moderate floods',[0,1]]
  ]){
    await choose('total');
    await legend.nth(hide).click();
    await hover(name,indices);
  }
  await page.locator('#annualPredictionToggle').click();
  await page.evaluate(()=>{
    const c=annualChart, index=c.data.labels.length-1;
    c.tooltip.setActiveElements([0,1].map(datasetIndex=>({index,datasetIndex})),c.getDatasetMeta(0).data[index]);
  });
  for(const width of [390,280,320,768,1280]){
    await page.setViewportSize({width,height:960});
    await page.waitForFunction(()=>Math.abs(annualChart.width-annualChart.canvas.parentElement.clientWidth)<2);
    const check=await page.evaluate(()=>{
      const c=annualChart, result=[], open=c.tooltip;
      // An already-open tooltip must fit before any fresh touch or pointer event.
      result.push(open.opacity>0 && open.x>=-1 && open.x+open.width<=c.width+1 &&
        open.y>=-1 && open.y+open.height<=c.height+1 &&
        open.footer.join(' ').startsWith('Minor and moderate floods: '));
      for(const index of [0,c.data.labels.length-1]){
        const target=c.getDatasetMeta(0).data[index];
        c.tooltip.setActiveElements([0,1].map(datasetIndex=>({index,datasetIndex})),target);
        const t=c.tooltip;
        result.push(t.x>=-1 && t.x+t.width<=c.width+1 && t.y>=-1 && t.y+t.height<=c.height+1 &&
          t.options.footerFont.size>=17 && t.footer.join(' ').startsWith('Minor and moderate floods: '));
      }
      for(const el of document.querySelectorAll('#annualAcc .annualReadout, #annualAcc .segBtn, #shorelyLegend-annualChart button')){
        result.push(el.scrollWidth<=el.clientWidth+1);
      }
      return result;
    });
    assert.ok(check.every(Boolean),'labels must fit at '+width+' px');
  }
});

await run('an open tab rolls over in Eastern time without needing a new tide file', {
  viewport:{width:390,height:900}, now:'2027-01-01T04:58:00Z', clock:true
}, async page=>{
  const picker=page.locator('#annualYearPicker');
  await picker.selectOption('2025');
  await page.locator('#annualViewSeg [data-val="minor"]').click();
  await page.locator('#shorelyLegend-annualChart button').first().click();
  assert.ok(await picker.isHidden());
  await page.locator('#annualViewSeg [data-val="total"]').click();
  assert.equal(await picker.inputValue(),'2025');
  await page.locator('#annualPredictionToggle').click();
  await page.waitForFunction(()=>annualPredictionLookup.has(2027) && !pendingRefreshes.size);
  await page.evaluate(()=>{window.originalEvents=HIGH_TIDES_NAVD;});
  await page.clock.fastForward(300001);
  await page.waitForFunction(()=>!pendingRefreshes.size);
  assert.equal(await page.locator('#fromDate').inputValue(),'2027-01-01');
  assert.equal(await page.locator('#toDate').inputValue(),'2027-01-01');
  assert.equal(await picker.inputValue(),'2025');
  assert.deepEqual(await page.evaluate(()=>[
    HIGH_TIDES_NAVD===window.originalEvents,annualPredictionLookup.has(2027),
    annualPredictionLookup.has(2028),DOY_CONTROL_YEARS.at(-1)
  ]),[true,false,true,2027]);
  await page.locator('#annualPredictionToggle').click();
  const read=()=>page.evaluate(()=>{
    const c=annualChart,index=c.data.labels.length-1;
    const active=c.data.datasets.map((_,datasetIndex)=>({index,datasetIndex}));
    c.tooltip.setActiveElements(active,c.getDatasetMeta(0).data[index]);
    const cell=document.querySelector('[data-doy-year="2027"]');
    return [c.tooltip.title[0],c.tooltip.footer.join(' '),cell.title,cell.querySelector('.doyYearValue').textContent];
  });
  assert.deepEqual(await read(),['2027','No observations','No observations','—']);
  // The first accepted tide is below the flood threshold. Now the zero is known.
  await page.evaluate(()=>{
    HIGH_TIDES_NAVD=[{...HIGH_TIDES_NAVD[0],localDate:'2027-01-01',y:2027,m:1,d:1,
      t:'2027-01-01T05:00:00Z',ft:1,cycleId:'test-first-tide'},...HIGH_TIDES_NAVD];
    HISTORY_COMPLETED_THROUGH='2027-01-01T05:02:00Z';
    buildAnnualArrays();renderAnnual();refreshDOYFromHistory();
  });
  assert.deepEqual(await read(),['2027','Total floods: 0','0 floods','0']);
});

await run('only automatic date ranges follow Eastern midnight after resuming', {
  viewport:{width:390,height:900},now:'2026-12-28T23:59:00Z',clock:true
}, async page=>{
  const range=()=>page.evaluate(()=>[fromDateEl.value,toDateEl.value]);
  const resume=async iso=>{
    await page.clock.setSystemTime(new Date(iso));
    await page.evaluate(()=>resumeDashboard());
    await page.waitForFunction(()=>!pendingRefreshes.size);
  };
  await resume('2026-12-29T00:02:00Z');
  assert.deepEqual(await range(),['2026-01-01','2026-12-28']);
  await resume('2026-12-29T05:02:00Z');
  assert.deepEqual(await range(),['2026-01-01','2026-12-29']);
  await page.locator('#fromDate').fill('2024-04-09');
  await resume('2026-12-30T05:02:00Z');
  assert.deepEqual(await range(),['2024-04-09','2026-12-29']);
  await page.locator('#resetBtn').click();
  await resume('2026-12-31T05:02:00Z');
  assert.deepEqual(await range(),['','']);
  await page.locator('#historyThisYear').click();
  await resume('2027-01-01T05:02:00Z');
  assert.deepEqual(await range(),['2027-01-01','2027-01-01']);
  await page.locator('#historyAllDates').click();
  await resume('2027-01-02T05:02:00Z');
  assert.deepEqual(await range(),['','']);
});
