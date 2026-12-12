// Run with node --test tests/dashboard.test.cjs. No network or real customer data.
const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");
const source = readFileSync(require.resolve("../web/site.js"), "utf8");
const iso = day => new Date(Date.UTC(2026, 11, day)).toISOString().slice(0, 10);

function report(n, include = () => true) {
  const daily = [];
  for (let day = 1; day <= n; day++) {
    if (include(day)) daily.push({
      day: iso(day), model_id: "a", total_reviews: day, processed_reviews: day,
      tagged_reviews: 0, rating_sum: day * 4, rated_reviews: day, critical_reviews: 0
    });
  }
  return {start: iso(1), end: iso(n), daily, tag_daily: [], tags: [], status: {},
    models: [{model_id: "a", model_name: "Куртка"}]};
}

async function dashboard(initial) {
  const elements = {}, errors = [], calls = [];
  const get = id => elements[id] ??= {
    value: "", classList: {toggle() {}}, querySelector: () => get(id + "-button")
  };
  let response = initial;
  const ui = {
    URLSearchParams, console: {error: e => errors.push(e)}, location: {hash: ""},
    Blob, URL:{createObjectURL(blob){ui.csv=blob;return "blob:demo"}},
    setTimeout(){},
    document: {getElementById: get, querySelectorAll: () => [], addEventListener() {},
      body:{append(){}},createElement:()=>({click(){},remove(){}})},
    addEventListener() {}, setInterval(fn, ms) { ui.tick=fn; ui.interval=ms; },
    makeFilters({state, load, redraw}) {
      ui.filter = options => {
        Object.assign(state, options);
        redraw();
      };
      ui.change = data => {
        response = data;
        return load({start: data.start, end: data.end});
      };
      return {update() { ui.period = state.data.end; }};
    },
    async fetch(url) {
      calls.push(url);
      const data = response;
      return {ok: !data.fail, json: async () => data};
    }
  };
  ui.window = ui;
  vm.runInNewContext(source, ui);
  await new Promise(resolve => setImmediate(resolve));
  return {get, ui, calls, errors, respond: data => { response = data; }};
}

test("selected range replaces all KPI values, including periods shorter than 24 days", async () => {
  const {get, ui, errors} = await dashboard(report(90));
  for (const n of [12, ...Array.from({length: 25}, (_, i) => i + 1), 31, 92, 365]) {
    for (const data of [report(n), report(n, day => day === n), report(n, () => false)]) {
      await ui.change(data);
      assert.ifError(errors[0]);
      assert.equal(get("notice").hidden, true);
      assert.equal(ui.period, data.end);
      const total = data.daily.reduce((sum, item) => sum + item.total_reviews, 0);
      const number = get("metrics").innerHTML.match(/<strong>(.*?)<\/strong>/)[1];
      assert.equal(Number(number.replace(/\s/g, "")), total);
      assert.doesNotMatch(get("metrics").innerHTML, /NaN|Infinity/);
    }
  }
});

test("content filters keep the service tag out of topic coverage, criticism and CSV denominators", async () => {
  const data=report(1);
  data.tags=[{tag_name:"Размер",sentiment:"negative"}];
  data.tag_daily=[{day:iso(1),model_id:"a",tag_name:"Размер",tag_count:199}];
  Object.assign(data.daily[0],{
    total_reviews:1356,tagged_reviews:502,processed_reviews:1356,critical_reviews:199,
    rating_sum:6261,rated_reviews:1356,empty_reviews:837,empty_rating_sum:4185,
    empty_rated_reviews:837,empty_processed_reviews:837,untagged_text_reviews:17,
    untagged_text_rating_sum:51,untagged_text_rated_reviews:17
  });
  const {ui,get,errors}=await dashboard(data);
  const metrics=()=>get("metrics").innerHTML;
  const csv=async()=>{
    assert.equal(get("download-summary").disabled,false);
    get("download-summary").onclick();
    return (await ui.csv.text()).split("\r\n")[1].slice(1,-1).split('";"');
  };
  for(const scope of ["all","text"]){
    ui.filter({scope});
    assert.match(metrics(),/<strong>502<\/strong>/);
    assert.match(metrics(),/96,7% от отзывов с текстом/);
    assert.match(metrics(),/37% от всех отзывов/);
    assert.match(metrics(),/39,6% от размеченных/);
    assert.deepEqual((await csv()).slice(5,12),["199","502",scope==="text"?"519":"1356","39,6414","519","837","17"]);
  }
  assert.match(metrics(),/<strong>519<\/strong>/);
  assert.match(metrics(),/<strong>4,00<\/strong>/);
  ui.filter({scope:"empty",tag:new Set(),view:"tags"});
  assert.equal(get("catalog-view").hidden,true);
  assert.equal(get("tag-filter").hidden,true);
  assert.equal(get("leaders").hidden,true);
  assert.match(metrics(),/<strong>837<\/strong>/);
  assert.match(metrics(),/<strong>5,00<\/strong>/);
  assert.doesNotMatch(metrics(),/критикой/);
  assert.deepEqual((await csv()).slice(3),["Без текста","837","1356","61,7257","5,00"]);
  ui.filter({scope:"untagged"});
  assert.match(metrics(),/<strong>17<\/strong>/);
  assert.match(metrics(),/<strong>3,00<\/strong>/);
  assert.deepEqual((await csv()).slice(3),["Текст без тегов","17","519","3,2755","3,00"]);
  for(const [key,n] of Object.entries({all:1356,text:519,empty:837,untagged:17})){
    assert.equal(Number(get("count-"+key).textContent.replace(/\s/g,"")),n);
  }
  Object.assign(data.daily[0],{total_reviews:1361,processed_reviews:1356,empty_reviews:839});
  await ui.change(data);
  assert.equal(get("count-untagged").textContent,"17");
  ui.filter({scope:"text",tag:null,view:"metrics"});
  assert.match(get("processing").textContent,/3 из 522/);
  assert.equal(get("tag-filter").hidden,false);
  assert.ifError(errors[0]);
});

test("model bars use all tagged reviews as the base, keep zero tags and exclude out-of-range days", async () => {
  const data = report(1);
  data.models.push({model_id:"b",model_name:"Другая модель"});
  data.daily = [
    {...data.daily[0],total_reviews:40,processed_reviews:39,tagged_reviews:12,
      rating_sum:167,rated_reviews:40,critical_reviews:3},
    {...data.daily[0],day:iso(2),total_reviews:1000},
    {...data.daily[0],model_id:"b"}
  ];
  data.tags = [{tag_name:"Размер",sentiment:"negative"},{tag_name:"Качество",sentiment:"positive"}];
  data.tag_daily = [
    {day:iso(1),model_id:"a",tag_name:"Размер",tag_count:3},
    {day:iso(2),model_id:"a",tag_name:"Размер",tag_count:999}
  ];
  const {get,ui,errors} = await dashboard(data);
  ui.filter({view:"tags"});
  const grid = get("tag-grid").innerHTML;
  assert.match(grid,/За что критикуют/);
  assert.match(grid,/За что хвалят/);
  assert.match(grid,/Куртка · Размер · 3 из 12 \(25%\)/);
  assert.match(grid,/Куртка · Качество · 0 из 12 \(0%\)/);
  assert.match(grid,/Другая модель · Размер · 0 из 0 \(—\)/);
  ui.filter({tag:new Set(["Размер"]),model:new Set(["a"])});
  const filtered = get("tag-grid").innerHTML;
  assert.doesNotMatch(filtered,/Качество|Другая модель/);
  assert.match(filtered,/Куртка · Размер · 3 из 12 \(25%\)/);
  assert.match(get("metrics").innerHTML,/<strong>40<\/strong>/);
  assert.match(get("metrics").innerHTML,/30% от всех отзывов/);
  assert.match(get("metrics").innerHTML,/<strong>4,18<\/strong>/);
  assert.match(get("processing").textContent,/1 из 40/);
  ui.filter({tag:new Set()});
  assert.match(get("metrics").innerHTML,/<strong>40<\/strong>/);
  assert.match(get("tag-grid").innerHTML,/Выберите теги/);
  assert.equal(get("download-summary").disabled,true);
  assert.ifError(errors[0]);
});

test("automatic refresh reconciles retired tags, keeps explicit filters and clears partial data warning", async () => {
  function data(names,waiting=0) {
    const base=report(1);
    base.tags=names.map(tag_name=>({tag_name,sentiment:"positive"}));
    Object.assign(base.daily[0],{total_reviews:5,processed_reviews:5-waiting,tagged_reviews:1});
    base.tag_daily=names.map(tag_name=>({day:iso(1),model_id:"a",tag_name,tag_count:1}));
    return base;
  }
  const {get,ui,respond,errors}=await dashboard(data(["Размер","Цвет"]));
  assert.equal(ui.interval,600000);
  const tick=async names=>{
    respond(names);
    ui.tick();
    await new Promise(resolve=>setImmediate(resolve));
    assert.ifError(errors[0]);
  };
  ui.filter({view:"tags"});
  await tick(data(["Размер","Цвет","Крой"],4));
  assert.match(get("tag-grid").innerHTML,/Крой/);
  assert.equal(get("processing").hidden,false);
  assert.match(get("processing").textContent,/4 из 5.*неполные/);
  ui.filter({tag:new Set(["Размер","Цвет"])});
  await tick(data(["Размер","Крой","Капюшон"]));
  assert.match(get("tag-grid").innerHTML,/Размер/);
  assert.doesNotMatch(get("tag-grid").innerHTML,/Цвет|Крой|Капюшон/);
  assert.equal(get("filter-update").hidden,false);
  assert.equal(get("processing").hidden,true);
  await tick(data(["Цвет","Крой"]));
  assert.match(get("filter-update").textContent,/все теги/);
  assert.match(get("tag-grid").innerHTML,/Крой/);
  assert.equal(get("download-summary").disabled,false);
  ui.filter({tag:new Set()});
  await tick(data(["Крой","Капюшон"]));
  assert.equal(get("filter-update").hidden,true);
  assert.match(get("tag-grid").innerHTML,/Выберите теги/);
  assert.equal(get("download-summary").disabled,true);
});

test("filter opened before a dictionary refresh keeps search and edits, and picks up new choices", () => {
  const elements={};
  const get=id=>elements[id]??={
    value:"",classList:{toggle(){}},style:{},setAttribute(){},focus(){},addEventListener(){},
    querySelector:()=>get(id+"-span"),getBoundingClientRect:()=>({left:10,bottom:100}),
    showModal(){this.open=true},close(){this.open=false}
  };
  const ui={document:{getElementById:get},addEventListener(){},innerWidth:1200,innerHeight:760};
  ui.window=ui;
  vm.runInNewContext(readFileSync(require.resolve("../web/filters.js"),"utf8"),ui);
  const tags=(...names)=>names.map(tag_name=>({tag_name,sentiment:"positive"}));
  const state={data:{...report(1),tags:tags("Посадка","Цвет")},model:null,tag:null};
  const menu=ui.makeFilters({state,ico:()=>"",esc:String,norm:s=>s.toLowerCase(),redraw(){}});
  get("tag-filter").onclick();
  get("af-find").value="По";
  get("af-find").oninput();
  state.data.tags=tags("Посадка","Цвет","Пошив");
  menu.update();
  assert.equal(get("af-find").value,"По");
  assert.match(get("af-options").innerHTML,/Пошив/);
  assert.doesNotMatch(get("af-options").innerHTML,/Цвет/);
  assert.equal(get("af-sel").textContent,"3 из 3");
  get("af-options").onclick({target:{dataset:{only:"Пошив"}}});
  state.data.tags=tags("Длина","Пошив");
  menu.update();
  assert.doesNotMatch(get("af-options").innerHTML,/Посадка/);
  assert.equal(get("af-sel").textContent,"1 из 2");
  get("af-set").onclick();
  assert.deepEqual([...state.tag],["Пошив"]);
});

test("failed fetch or render keeps the period and totals consistent, retry uses the chosen dates", async () => {
  const {get, ui, respond, calls} = await dashboard(report(90));
  for (const bad of [{fail: true}, {daily: null}]) {
    const before = get("metrics").innerHTML;
    await ui.change({...report(12), ...bad});
    assert.equal(get("notice").hidden, false);
    assert.equal(ui.period, iso(90));
    assert.equal(get("metrics").innerHTML, before);
    respond(report(12));
    await get("notice").querySelector("button").onclick();
    assert.equal(calls.at(-1), "/api/dashboard?start=2026-12-01&end=2026-12-12");
    assert.equal(get("notice").hidden, true);
    assert.equal(ui.period, iso(12));
    assert.match(get("metrics").innerHTML, /<strong>78<\/strong>/);
    await ui.change(report(90));
  }
});
