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
  now:'2026-12-31T17:00:00Z', localDelays:{'data/peaks_navd88.json':2800,'data/dashboard_tides.json':2800}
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
  assert.deepEqual(result.footer,[`Total: ${result.total} floods`]);
  assert.deepEqual(result.body,[]);
  assert.doesNotMatch(result.note,/archive through/i);
  assert.equal(result.monthly,'');
  assert.doesNotMatch(result.sea,/monthly means/i);
  for(const id of ['annualChart','monthAvgChart']){
    assert.equal(await page.locator(`#shorelyLegend-${id} button`).count(),3);
    assert.equal(await page.evaluate(id=>Chart.getChart(id).options.plugins.legend.display,id),false);
  }
});
