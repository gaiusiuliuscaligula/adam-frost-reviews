// Run with node --test tests/trends.test.cjs. Exercise the unmodified browser script in memory.
const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");
const source = readFileSync(require.resolve("../web/trends.js"), "utf8");

function trend() {
  const elements = {};
  const get = selector => elements[selector] ??= {
    clientWidth:0, querySelector:get,querySelectorAll:()=>[],focus(){}
  };
  const ui = {
    document:{getElementById:get,addEventListener(){}},
    addEventListener(){},
    ResizeObserver:class {observe(){} disconnect(){}}
  };
  ui.window = ui;
  vm.runInNewContext(source,ui);
  return {get,render:ui.TrendUI.render};
}

function sample() {
  const modelIds = Array.from({length:7}, (_,i)=>String(i+1));
  const tagNames = ["Тепло","Размер","Длина","Пошив","Фасон","Цвет","Капюшон"];
  const models = modelIds.map(id=>({model_id:id,model_name:"Куртка "+id}));
  const tags = tagNames.map((name,i)=>({tag_name:name,sentiment:i===1||i===2?"negative":"positive"}));
  const daily = [], tag_daily = [];
  for (const id of modelIds) {
    const add = (day,d,positive,negative) => {
      daily.push({day,model_id:id,tagged_reviews:d});
      if(positive)tag_daily.push({day,model_id:id,tag_name:"Тепло",tag_count:positive});
      if(negative)tag_daily.push({day,model_id:id,tag_name:"Размер",tag_count:negative});
    };
    add("2026-12-29",100,100,100);
    add("2026-12-30",18,12,5);
    add("2027-01-03",2,1,1);
    add("2027-01-07",0,0,0);
    add("2027-01-14",4,2,0);
    add("2027-01-15",100,100,100);
    tag_daily.push({day:"2026-12-30",model_id:id,tag_name:"Длина",tag_count:1});
  }
  return {modelIds,tagNames,data:{models,tags,daily,tag_daily,start:"2026-12-30",end:"2027-01-14"}};
}

test("Monday weeks clip at both limits, distinguish gaps from zero and use summed denominators", () => {
  const {get,render} = trend();
  render(sample());
  assert.match(get("trend").innerHTML,/Тег «Размер» по моделям/);
  const table = get(".tr-table").innerHTML;
  assert.match(table,/30 дек 2026 – 3 янв 2027/);
  assert.match(table,/11–14 янв 2027/);
  assert.equal(table.match(/Неполная неделя/g).length,2);
  assert.match(table,/<strong>30%<\/strong>\s*<span>6 из 20/);
  assert.match(table,/<strong>—<\/strong>\s*<span>Нет разметки/);
  assert.match(table,/<strong>0%<\/strong>\s*<span>0 из 4/);
  assert.match(get(".tr-legend").innerHTML,/<strong>25%<\/strong>\s*<small>6 из 24/);
});

test("service filters compare weekly volumes per model even with no thematic tags selected",()=>{
  const {get,render}=trend();
  const {data}=sample();
  data.daily=[
    {day:"2026-12-30",model_id:"1",total_reviews:80,empty_reviews:50,untagged_text_reviews:1},
    {day:"2027-01-03",model_id:"1",total_reviews:20,empty_reviews:10,untagged_text_reviews:1},
    {day:"2027-01-08",model_id:"1",total_reviews:3,empty_reviews:3,untagged_text_reviews:0},
    {day:"2027-01-14",model_id:"1",total_reviews:10,empty_reviews:0,untagged_text_reviews:0}
  ];
  const shared={data,modelIds:["1"],tagNames:[],reset:true};
  render({...shared,volume:{scope:"empty",title:"Без текста",base:"всех отзывов"}});
  assert.doesNotMatch(get("trend").innerHTML,/Сравнить теги|data-tr-anchor/);
  assert.match(get(".tr-table").innerHTML,/<strong>60<\/strong>\s*<span>Доля 60%/);
  assert.match(get(".tr-table").innerHTML,/<strong>3<\/strong>\s*<span>Доля 100%/);
  render({...shared,volume:{scope:"untagged",title:"Текст без тегов",base:"отзывов с текстом"}});
  assert.match(get(".tr-table").innerHTML,/<strong>2<\/strong>\s*<span>Доля 5%/);
  assert.match(get(".tr-table").innerHTML,/<strong>—<\/strong>\s*<span>Нет текстов/);
  assert.match(get(".tr-table").innerHTML,/<strong>0<\/strong>\s*<span>Доля 0%/);
  render({...sample(),reset:true});
  assert.match(get("trend").innerHTML,/Тег «Размер» по моделям/);
});

test("all selected lines can be shown and common filters change the mode without changing the base", () => {
  const {get,render} = trend();
  const inputs = sample();
  const count = () => get(".tr-legend").innerHTML.match(/class="tr-label"/g).length;
  render(inputs);
  assert.equal(count(),5);
  get("[data-together]").onclick();
  assert.equal(count(),7);
  assert.match(get(".tr-table").innerHTML,/Куртка 7/);
  render({...inputs,reset:true,modelIds:["7"]});
  assert.match(get("trend").innerHTML,/Модель «Куртка 7» по тегам/);
  get("[data-together]").onclick();
  assert.equal(count(),7);
  assert.match(get(".tr-table").innerHTML,/Капюшон/);
  render({...inputs,reset:true,modelIds:["7"],tagNames:inputs.tagNames.slice(0,6),explicitTags:true});
  assert.equal(count(),6);
  render({...inputs,reset:true,modelIds:inputs.modelIds.slice(0,6),explicitModels:true});
  assert.equal(count(),6);
  render({...inputs,reset:true,tagNames:["Размер"],modelIds:["1","7"]});
  assert.equal(count(),2);
  assert.match(get(".tr-table").innerHTML,/<strong>30%<\/strong>\s*<span>6 из 20/);
  render({...inputs,reset:true,focusTag:"Тепло",focusModel:"7"});
  assert.match(get("trend").innerHTML,/Тег «Тепло» по моделям/);
  assert.match(get(".tr-legend").innerHTML,/aria-pressed="true" title="Выделить линию · Куртка 7"/);
});
