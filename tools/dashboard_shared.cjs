#!/usr/bin/env node
"use strict";

// Preserve each publisher's station settings, approved forecast source and
// archive adapter while keeping the client inline for single-file publishers.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SLOTS = [
  "metadata", "observation-label", "archive-library", "forecast-source",
  "forecast-refresh", "archive-policy", "configuration"
];
const SLOT = /(<!--|\/\*) station:([\w-]+) (-->|\*\/)([\s\S]*?)\1 end-station:\2 \3/g;
const ASSETS = [
  "chart-license.txt", "chart.umd.js", "fonts/inter-4.1-OFL.txt", "fonts/inter-4.1-latin.woff2", "fonts/inter-4.1-dashboard.woff2",
  ...["LICENSE.txt", "dist/leaflet.js", "dist/leaflet.js.map", "dist/leaflet.css",
    "dist/images/layers.png", "dist/images/layers-2x.png", "dist/images/marker-icon.png",
    "dist/images/marker-icon-2x.png", "dist/images/marker-shadow.png"]
    .map(file=>"vendor/leaflet@1.9.4/" + file)
].sort();
const sha = bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
const read = file=>fs.readFileSync(file, "utf8").replace(/\r\n/g,"\n");
function extract(html){
  const local = new Map();
  const markers = html.match(/(?:<!--|\/\*) (?:end-)?station:/g) || [];
  assert.equal(markers.length, SLOTS.length * 2, "Unbalanced or extra station markers");
  const shared = html.replace(SLOT, (section, start, key, end)=>{
    assert(!local.has(key), "Duplicate station slot " + key);
    assert.equal(start + end, local.size < 3 ? "<!---->" : "/**/", "Invalid delimiters for " + key);
    local.set(key, section);
    return "{{" + key + "}}";
  });
  assert.deepEqual([...local.keys()], SLOTS, "Unexpected dashboard slot names or order");
  return {shared, local, hash:sha(shared)};
}

function constant(source,name){
  assert(/^[A-Z][A-Z_0-9]*$/.test(name));
  const assignments = [...source.matchAll(new RegExp("^const " + name + " = ([\\s\\S]*?);$", "gm"))];
  assert.equal(assignments.length,1,"Expected one assignment for "+name);
  return JSON.parse(assignments[0][1]);
}

function verifyHtml(html){
  const page = extract(html);
  const config = page.local.get("configuration");
  const town = constant(config, "TOWN_DISPLAY_NAME");
  const site = constant(config, "DEFAULT_GAUGE_ID");
  const agency = constant(config, "GAUGE_TYPE");
  const offsets = constant(config,"OFFSET_FROM_MLLW");
  const thresholds = constant(config,"THRESH");
  const gauges = constant(config,"GAUGES");
  const selected = gauges.filter(g=>String(g.id)===site && g.agency===agency);
  assert.equal(selected.length,1,"The primary gauge must appear once on the gauge map");
  assert(selected.every(g=>Number.isFinite(g.lat) && Number.isFinite(g.lon)));
  assert.deepEqual(Object.keys(offsets).sort(),["MHHW","MLLW","MSL","NAVD88"]);
  for(const [datum,offset] of Object.entries(offsets)){
    let last = -Infinity;
    for(const stage of ["minorLow", "moderateLow", "majorLow"]){
      const value = thresholds[datum][stage];
      assert(Number.isFinite(value) && value > last,"Invalid stage boundary for "+datum);
      assert(Math.abs(value - offset - thresholds.MLLW[stage]) < 1e-8, "Datum mismatch for "+datum);
      last = value;
    }
  }
  const forecast = page.local.get("forecast-source");
  if(forecast.includes("const DASHBOARD_V41_STATION = ")){
    const model = constant(forecast,"DASHBOARD_V41_STATION");
    assert.equal(model.gauge, site);
    assert.equal(model.agency, agency);
    assert(Math.abs(model.feedMllwOffset + offsets.NAVD88) < 1e-8);
  }
  const style = html.match(/data-ui-sha256="([0-9a-f]{64})">([\s\S]*?)<\/style>/);
  assert(style && sha(style[2]) === style[1], "Stylesheet digest mismatch");
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const inline = scripts.filter(match=>!/\bsrc=/.test(match[1]));
  const runtime = inline.filter(match=>!match[1].includes('id="stone-harbor-legacy-redirect"'));
  assert.equal(runtime.length,4, "Missing application, controls, tutorial or export script");
  // Verify syntax without executing code or contacting a public service.
  for(const script of inline) new vm.Script(script[2]);
  return {...page,town,site,agency,thresholds};
}

function merge(source, target){
  const template = extract(source);
  const {local} = extract(target);
  const output = source.replace(SLOT,(_,open,key)=>local.get(key));
  const merged = verifyHtml(output);
  assert.equal(merged.hash,template.hash,"Shared content changed during rendering");
  assert.deepEqual(merged.local,local,"Publisher content changed during rendering");
  return output;
}

function assetsHash(root){
  return sha(ASSETS.map(file=>{
    const location = path.resolve(root,"assets",file);
    const binary = /\.(png|woff2)$/.test(file) || file.includes("/dist/");
    return file + ":" + sha(binary ? fs.readFileSync(location) : read(location));
  }).join("\n"));
}

function inspectRepo(root){
  const files = ["index.html","pages/index.html"].filter(file=>fs.existsSync(path.resolve(root,file)));
  assert(files.includes("index.html"), "No dashboard at " + root);
  const assets = assetsHash(root);
  return files.map(file=>{
    const html = read(path.resolve(root,file));
    const {town,site,agency,hash} = verifyHtml(html);
    for(const ext of ["js","css"]){
      const asset = path.resolve(root,"assets/vendor/leaflet@1.9.4/dist/leaflet."+ext);
      const sri = crypto.createHash("sha256").update(fs.readFileSync(asset)).digest("base64");
      assert(html.includes("sha256-"+sri), "Leaflet integrity mismatch for "+ext);
    }
    return {file:path.resolve(root,file),town,site,agency,hash,assets};
  });
}

function main(args){
  if(args[0] === "--render" && args.length === 4){
    const [,source,local,out] = args;
    const html = merge(read(source),read(local));
    fs.writeFileSync(out,html,{flag:"wx"});
    console.log("Wrote a new dashboard to " + out);
    return;
  }
  if(args.length && (args[0] !== "--compare" || args.length < 2)){
    throw new Error("Usage: node tools/dashboard_shared.cjs [--compare REPO ... | --render SOURCE LOCAL NEW_OUTPUT]");
  }
  const roots = [path.resolve(__dirname,".."),...args.slice(1).map(dir=>path.resolve(dir))];
  const pages = [...new Set(roots)].flatMap(inspectRepo);
  for(const page of pages){
    assert.equal(page.hash,pages[0].hash,"Shared dashboard differs at "+page.file);
    assert.equal(page.assets,pages[0].assets,"Dashboard assets differ at "+page.file);
    console.log(page.town, page.agency, page.site, page.file);
  }
  console.log("Shared dashboard SHA-256",pages[0].hash);
  console.log("Shared assets SHA-256",pages[0].assets);
}

module.exports = {extract,constant,verifyHtml,inspectRepo,merge,read,sha};
if(require.main === module) main(process.argv.slice(2));
