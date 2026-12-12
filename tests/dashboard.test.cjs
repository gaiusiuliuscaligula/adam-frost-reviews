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
    document: {getElementById: get, querySelectorAll: () => [], addEventListener() {}},
    addEventListener() {}, setInterval() {},
    makeFilters({state, load}) {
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
