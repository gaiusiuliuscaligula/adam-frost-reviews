"use strict";
(() => {
const $ = id => document.getElementById(id);
const names = {summary:"Аналитика отзывов",trend:"Динамика по неделям",reply:"Автоответы"};
const icons = {
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  trend:'M3 4v16h18M6 15l5-6 4 3 6-8',
  reply:'M21 11.5a9 9 0 0 1-13 8L3 21l1.4-5A9 9 0 1 1 21 11.5ZM8 10h8M8 14h5',
  logout:'M9 3H4v18h5M9 12h12m-5-5 5 5-5 5',
  calendar:'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18M8 14h1m3 0h1m3 0h1m-9 3h1m3 0h1',
  box:'M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  tag:'M3 4a1 1 0 0 1 1-1h8l9 9a1.5 1.5 0 0 1 0 2l-7 7a1.5 1.5 0 0 1-2 0l-9-9ZM8 7a1 1 0 1 0 0 2 1 1 0 1 0 0-2',
  down:'m6 9 6 6 6-6',right:'m9 6 6 6-6 6',left:'m15 6-6 6 6 6',close:'m6 6 12 12M6 18 18 6',
  download:'M12 3v12m-5-5 5 5 5-5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  reset:'M4 10a8 8 0 1 1 2 8M4 4v6h6',
  star:'m12 2 3 6.5 7 1-5 5 1 7-6-3.5-6 3.5 1-7-5-5 7-1Z',
  up:'M7 11v10H3V11h4l4-5V3a3 3 0 0 1 3 3v4h5a2 2 0 0 1 2 2.5l-1.6 6.8A2.2 2.2 0 0 1 17 21H7',
  warning:'M10.3 4a2 2 0 0 1 3.4 0L22 19a1.5 1.5 0 0 1-1.5 2h-17A1.5 1.5 0 0 1 2 19ZM12 9v5m0 3v.1',
  focus:'M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3m-8 0H5a2 2 0 0 1-2-2v-3M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
  sort:'m8 20V4L4 8m12-4v16l4-4',
  info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.3'
};
const ico = name => `<svg class="af-i" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.85"><path d="${icons[name]}"/></svg>`;
document.querySelectorAll("[data-ico]").forEach(x=>x.outerHTML=ico(x.dataset.ico));
const esc = value => String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const nf = new Intl.NumberFormat('ru-RU');
const num = value=>nf.format(value);
const dec = (v,k=1)=>v.toLocaleString("ru-RU",{maximumFractionDigits:k});
const pct = (n,d)=>d?dec(100*n/d)+"%":"—";
const rating = new Intl.NumberFormat("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2});
const avg = m=>m.rated?rating.format(m.stars/m.rated):"—";
const norm = v=>v.trim().toLowerCase().replaceAll("ё","е");
const overallTag = name=>/^остальн|^прочие/i.test(name);
const state = {tab:"summary",data:null,model:null,tag:null,scope:"all",custom:false,page:0,size:10,sort:"total",asc:false,
  busy:false,version:0,last:0,summary:null,view:"metrics",modelOffset:0,filterUpdate:""};
let modal;
const scopeNames={all:"Все отзывы",text:"С текстом",empty:"Без текста",untagged:"Текст без тегов"};
const breakdown=()=>state.scope==="empty"||state.scope==="untagged";
const scopeBase=m=>state.scope==="empty"?m.all:m.text;
const scopeRatio=m=>scopeBase(m)?m.total/scopeBase(m):null;
const scopeDenominator=()=>state.scope==="empty"?"всех отзывов":"отзывов с текстом";
const initial={total:0,tagged:0,processed:0,stars:0,rated:0,critical:0,all:0,text:0,empty:0,untagged:0};
const fields=Object.keys(initial);
const counters=()=>({...initial});
const plus = (a,b)=>{for(const key of fields)a[key]+=b[key]};
const selected = (key,name)=>state[key]===null||state[key].has(name);
function measures(r){
  // The four filter counts always describe the full period and chosen models.
  const empty=r.empty_reviews??0, text=r.total_reviews-empty;
  const untagged=r.untagged_text_reviews??0;
  const counts={all:r.total_reviews,text,empty,untagged};
  const total=counts[state.scope];
  if(breakdown()){
    const prefix=state.scope==="empty"?"empty":"untagged_text";
    return {...counts,total,tagged:0,critical:0,processed:state.scope==="empty"?(r.empty_processed_reviews??empty):untagged,
      stars:r[prefix+"_rating_sum"]??0,rated:r[prefix+"_rated_reviews"]??0};
  }
  const onlyText=state.scope==="text";
  return {...counts,total,tagged:r.tagged_reviews,critical:r.critical_reviews,
    processed:r.processed_reviews-(onlyText?r.empty_processed_reviews??empty:0),
    stars:r.rating_sum-(onlyText?r.empty_rating_sum??0:0),rated:r.rated_reviews-(onlyText?r.empty_rated_reviews??0:0)};
}
function aggregate(){
  const data=state.data, models=new Map(), byDay=new Map(), all={...counters(),counts:new Map()};
  const tags=data.tags.filter(t=>selected("tag",t.tag_name));
  for(const m of data.models)if(selected("model",m.model_id))models.set(m.model_id,{...m,...counters(),counts:new Map()});
  for(const r of data.daily){
    const m=models.get(r.model_id);
    if(!m||r.day<data.start||r.day>data.end)continue;
    if(!byDay.has(r.day))byDay.set(r.day,counters());
    const v=measures(r);
    plus(m,v);plus(all,v);plus(byDay.get(r.day),v);
  }
  if(!breakdown())for(const r of data.tag_daily){
    const m=models.get(r.model_id);
    if(!m||!selected("tag",r.tag_name)||r.day<data.start||r.day>data.end)continue;
    for(const item of [all,m])item.counts.set(r.tag_name,(item.counts.get(r.tag_name)||0)+r.tag_count);
  }
  return {all,models,tags,byDay};
}
function ranked(base,sentiment){
  return state.summary.tags.filter(t=>t.sentiment===sentiment).map(t=>({...t,n:base.counts.get(t.tag_name)||0}))
    .sort((a,b)=>b.n-a.n||a.tag_name.localeCompare(b.tag_name,"ru"));
}
function specific(base,sentiment){
  const list=ranked(base,sentiment).filter(t=>t.n);
  return list.find(t=>!overallTag(t.tag_name))||list[0];
}
function series(byDay){
  const start=Date.parse(state.data.start), end=Date.parse(state.data.end);
  const days=1+(end-start)/86400000;
  const groups=Array.from({length:Math.min(24,days)},counters);
  // Each day has its own point in a short range. Longer ranges share up to 24 points.
  for(const [key,v] of byDay){
    const offset=(Date.parse(key)-start)/86400000;
    if(offset>=0&&offset<days)plus(groups[Math.floor(offset*groups.length/days)],v);
  }
  return groups;
}
function spark(values,key){
  const present=values.filter(v=>v!=null);
  if(present.length<2)return "";
  const max=Math.max(...present),min=Math.min(...present);
  const coords=values.map((v,i)=>v==null?null:[(98*i/(values.length-1)+1).toFixed(1),(32-28*(v-min)/(max-min||1)).toFixed(1)]);
  let line="",area="";
  coords.forEach((p,i)=>{
    if(!p)return;
    line+=(coords[i-1]?"L":"M")+p;
    area+=(coords[i-1]?"L":"M"+p[0]+",38L")+p;
    if(!coords[i+1])area+="L"+p[0]+",38Z";
  });
  return `<svg viewBox="0 0 100 38" class="spark" aria-hidden="true"><defs><linearGradient id="fill${key}" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><path fill="url(#fill${key})" d="${area}"/><path stroke="currentColor" fill="none" stroke-linejoin="round" stroke-linecap="round" stroke-width="2" d="${line}"/></svg>`;
}
function metrics(){
  const {all:m,byDay,models}=state.summary, groups=series(byDay);
  const score=["star","Средняя оценка",avg(m),`Всего оценок · ${num(m.rated)}`,v=>v.rated?v.stars/v.rated:null,"#d58a13"];
  const items=breakdown()?[
    ["tag",scopeNames[state.scope],num(m.total),state.scope==="empty"?"Служебный тег, без оценки тональности":"Обработаны без подходящей темы",v=>v.total,"#4f46e5"],
    ["grid","Доля от "+scopeDenominator(),pct(m.total,scopeBase(m)),`${num(m.total)} из ${num(scopeBase(m))}`,scopeRatio,"#098c75"],
    score
  ]:[
    ["reply",scopeNames[state.scope],num(m.total),state.scope==="all"?`С текстом ${num(m.text)} · Без текста ${num(m.empty)}`:"Есть отзыв, плюсы или минусы",v=>v.total,"#4f46e5"],
    ["tag","С тематическими тегами",num(m.tagged),`<b>${pct(m.tagged,m.text)} от отзывов с текстом</b><br>${pct(m.tagged,m.all)} от всех отзывов`,v=>v.tagged,"#098c75"],
    ["warning","Отзывы с критикой",num(m.critical),`${pct(m.critical,m.tagged)} от размеченных`,v=>v.critical,"#e65365"],
    score
  ];
  $("metrics").classList.toggle("af-breakdown",breakdown());
  $("metrics").innerHTML=items.map(([icon,title,value,sub,get,color],i)=>`<article class="af-panel af-kpi" style="--k:${color}">
    <div class="af-label"><span>${ico(icon)}</span>${title}</div><div class="af-value"><strong>${value}</strong>${spark(groups.map(get),i)}</div>
    <div class="af-note">${sub}</div></article>`).join("");
  // Prefer actionable tags and require a meaningful denominator for the comparison.
  const issues=ranked(m,"negative").filter(t=>!overallTag(t.tag_name)&&t.n>0);
  const focus=issues[0], tip=$("spotlight");
  const list=focus?[...models.values()].filter(x=>x.tagged>=20&&(x.counts.get(focus.tag_name)||0)>=3)
    .sort((a,b)=>b.counts.get(focus.tag_name)/b.tagged-a.counts.get(focus.tag_name)/a.tagged):[];
  const hit=list[0];
  tip.hidden=!hit;
  if(hit){
    const hits=hit.counts.get(focus.tag_name);
    const compare=models.size>1&&hits/hit.tagged>focus.n/m.tagged+0.005;
    tip.innerHTML=`<span class="af-target">${ico("focus")}</span><div><strong>${compare?esc(hit.model_name):"Частая жалоба"}</strong> · «${esc(focus.tag_name)}» ${compare?`в ${num(hits)} из ${num(hit.tagged)} размеченных отзывов <b>(${pct(hits,hit.tagged)})</b>. По всей выборке ${pct(focus.n,m.tagged)}.`:`в ${num(focus.n)} из ${num(m.tagged)} размеченных отзывов <b>(${pct(focus.n,m.tagged)})</b>.`}</div><button class="af-link" data-plot="${esc(focus.tag_name)}" data-focus-model="${compare?esc(hit.model_id):""}">Динамика ${ico("right")}</button>`;
  }
}
function panel(base,sentiment,limit=5){
  const neg=sentiment==="negative", list=ranked(base,sentiment);
  const visible=limit?list.filter(t=>t.n>0).slice(0,limit):list;
  const title=neg?"За что критикуют":"За что хвалят";
  const bars=visible.map(t=>`<button class="af-bar" data-plot="${esc(t.tag_name)}" data-focus-model="${esc(base.model_id||"")}" title="${esc(t.description||t.tag_name)} · Показать динамику">
    <span class="af-bar-label">${esc(t.tag_name)}</span><span class="af-bar-rail"><span style="width:${base.tagged?100*t.n/base.tagged:0}%"></span></span><span class="af-bar-count">${num(t.n)}</span><b>${pct(t.n,base.tagged)}</b></button>`).join("");
  return `<article class="af-panel af-rank ${sentiment}"><div class="af-section"><h2><span class="af-thumb">${ico("up")}</span>${title}</h2>
    ${limit&&list.length?`<button class="af-link" data-show="${sentiment}">Все теги · ${list.length} ${ico("right")}</button>`:""}</div>
    ${bars?`<div class="af-rank-hint">Отзывы с тегом и доля среди размеченных</div><div class="af-bars">${bars}</div>`:`<p class="af-empty">${list.length?"Нет отзывов с этими тегами":"Нет выбранных тегов этой группы"}</p>`}
    </article>`;
}

function tableColumns(){
  const base=[["model_name","Модель"],["total",scopeNames[state.scope]]];
  if(breakdown())return [...base,["base",state.scope==="empty"?"Все отзывы":"С текстом"],["share","Доля"],["score","Оценка"]];
  return [...base,["tagged","С тегами"],["coverage",state.scope==="text"?"Охват текста":"Охват"],["score","Оценка"],["crit","С критикой"]];
}
const gridSize=()=>window.innerWidth<700?1:window.innerWidth<1060?2:3;
function groupedBars(filtered){
  const target=$("tag-grid");
  if(!filtered.length||!state.summary.tags.length){
    target.innerHTML=`<p class="af-empty">${filtered.length?"Выберите теги в фильтре":$("catalog-q").value?"Модели не найдены":"Выберите модели в фильтре"}</p>`;
    return;
  }
  const size=gridSize(),len=filtered.length;
  const start=state.modelOffset=Math.floor(Math.min(len-1,Math.max(0,state.modelOffset))/size)*size;
  const models=filtered.slice(start,start+size);
  const pager=len>size?`<div class="af-grid-pager">
    <button class="af-icon-btn" data-offset="-1" aria-label="Предыдущие модели" ${start?"":"disabled"}>${ico("left")}</button>
    <span>${num(start+1)}${models.length>1?"–"+num(start+models.length):""} из ${num(len)}</span>
    <button class="af-icon-btn" data-offset="1" aria-label="Следующие модели" ${start+size>=len?"disabled":""}>${ico("right")}</button>
  </div>`:"";
  const heads=models.map(m=>`<th scope="col"><button data-model="${esc(m.model_id)}">${esc(m.model_name)} ${ico("right")}</button>
    <small>Размечено ${num(m.tagged)} из ${num(m.total)} · ${pct(m.tagged,m.total)}</small></th>`).join("");
  const sections=["negative","positive"].map(sentiment=>{
    const rows=ranked(state.summary.all,sentiment).map(t=>{
      const cells=models.map(m=>{
        const n=m.counts.get(t.tag_name)||0,share=pct(n,m.tagged);
        const label=`${m.model_name} · ${t.tag_name} · ${num(n)} из ${num(m.tagged)} (${share}) · Показать динамику`;
        return `<td><button aria-label="${esc(label)}" title="${esc(label)}" data-plot="${esc(t.tag_name)}" data-focus-model="${esc(m.model_id)}">
          <span class="af-bar-rail"><span style="width:${m.tagged?100*n/m.tagged:0}%"></span></span>
          <span class="af-bar-count">${num(n)}</span><b>${share}</b></button></td>`;
      }).join("");
      return `<tr><th scope="row">${esc(t.tag_name)}</th>${cells}</tr>`;
    }).join("");
    return rows?`<tbody class="${sentiment}"><tr><th scope="rowgroup" colspan="${models.length+1}">${sentiment==="negative"?"За что критикуют":"За что хвалят"}</th></tr>${rows}</tbody>`:"";
  }).join("");
  const scroll=target.querySelector(".af-grid-scroll")?.scrollTop||0;
  target.innerHTML=`<div class="af-grid-hint"><span>Число отзывов с тегом и доля среди всех размеченных отзывов модели</span>${pager}</div>
    <div class="af-grid-scroll" role="region" aria-label="Теги по моделям" tabindex="0">
      <table><thead><tr><th scope="col">Тег</th>${heads}</tr></thead>${sections}</table></div>`;
  target.querySelector(".af-grid-scroll").scrollTop=scroll;
}
function table(){
  const {models}=state.summary, query=norm($("catalog-q").value);
  const filtered=[...models.values()].filter(m=>norm(m.model_name+" "+m.model_id).includes(query));
  const get=(m,k)=>k==="base"?scopeBase(m):k==="share"?scopeRatio(m)??-1:k==="coverage"?(m.total?m.tagged/m.total:-1):k==="score"?(m.rated?m.stars/m.rated:-1):k==="crit"?(m.tagged?m.critical/m.tagged:-1):m[k];
  const nameSort=(a,b)=>a.model_name.localeCompare(b.model_name,"ru",{numeric:true});
  filtered.sort((a,b)=>(state.asc?1:-1)*(state.sort==="model_name"?nameSort(a,b):get(a,state.sort)-get(b,state.sort))||nameSort(a,b));
  const len=filtered.length,pages=Math.ceil(len/state.size);
  state.page=Math.min(state.page,Math.max(0,pages-1));
  const ix=state.page*state.size;
  $("catalog-count").textContent=len;
  const grouped=state.view==="tags"&&!breakdown();
  $("catalog-view").hidden=breakdown();
  $("model-table").hidden=$("pages").hidden=grouped;
  $("tag-grid").hidden=!grouped;
  document.querySelectorAll("[data-view]").forEach(b=>b.setAttribute("aria-pressed",String(state.view===b.dataset.view)));
  if(grouped)return groupedBars(filtered);
  const head=tableColumns().map(([k,label])=>`<th aria-sort="${state.sort===k?(state.asc?"ascending":"descending"):"none"}"><button data-sort="${k}">${label} ${state.sort===k?(state.asc?"↑":"↓"):ico("sort")}</button></th>`).join("");
  const rows=filtered.slice(ix,ix+state.size).map(m=>{
    if(breakdown())return `<tr data-week-model="${esc(m.model_id)}">
      <td><button class="model-main" data-week-model="${esc(m.model_id)}"><span class="af-product">${ico("box")}</span>${esc(m.model_name)}</button></td>
      <td data-label="${scopeNames[state.scope]}">${num(m.total)}</td>
      <td data-label="${state.scope==="empty"?"Все отзывы":"С текстом"}">${num(scopeBase(m))}</td>
      <td data-label="Доля">${pct(m.total,scopeBase(m))}</td>
      <td data-label="Оценка"><span class="af-score">${ico("star")}${avg(m)}</span></td>
      <td>${ico("trend")}</td></tr>`;
    const issue=specific(m,"negative");
    return `<tr data-model="${esc(m.model_id)}">
      <td><button class="model-main" data-model="${esc(m.model_id)}"><span class="af-product">${ico("box")}</span>${esc(m.model_name)}</button></td>
      <td data-label="${scopeNames[state.scope]}">${num(m.total)}</td><td data-label="С тегами">${num(m.tagged)}</td>
      <td data-label="Охват">${pct(m.tagged,m.total)}</td><td data-label="Оценка"><span class="af-score">${ico("star")}${avg(m)}</span></td>
      <td data-label="С критикой"><strong>${pct(m.critical,m.tagged)}</strong><small>${num(m.critical)}</small></td>
      <td class="lead-issue" data-label="Частая жалоба">${issue?`<span>${esc(issue.tag_name)}</span><b>${pct(issue.n,m.tagged)}</b>`:"—"}</td>
      <td>${ico("right")}</td></tr>`;
  }).join("");
  $("model-table").classList.toggle("af-breakdown",breakdown());
  $("model-table").innerHTML=len?`<table><thead><tr>${head}${breakdown()?"":"<th>Частая жалоба</th>"}<th aria-label="Подробнее"></th></tr></thead><tbody>${rows}</tbody></table>`:`<p class="af-empty">${query?"Модели не найдены":"Выберите модели в фильтре"}</p>`;
  $("pages").innerHTML=`<span>${len?`${num(ix+1)}–${num(Math.min(len,ix+state.size))} из ${num(len)} · `:""}<span class="page-help">Нажмите на модель, чтобы увидеть ${breakdown()?"динамику по неделям":"все теги"}</span></span>`+(len>10?`<div>
    <select id="page-size" aria-label="Моделей на странице">${[10,25,50].map(n=>`<option value="${n}" ${n===state.size?"selected":""}>По ${n}</option>`).join("")}</select>
    <button data-page="-1" class="af-icon-btn" ${state.page===0?"disabled":""} aria-label="Предыдущая страница">${ico("left")}</button>
    <span>${state.page+1} / ${pages}</span><button data-page="1" class="af-icon-btn" ${state.page+1>=pages?"disabled":""} aria-label="Следующая страница">${ico("right")}</button></div>`:"");
}
function detail(modelId,sentiment){
  const base=modelId?state.summary.models.get(modelId):state.summary.all;
  const box=$("details");
  if(!base){box.close();return}
  const scroll=box.open?box.scrollTop:0;
  state.detail={modelId,sentiment};
  box.classList.toggle("single",!!sentiment);
  box.innerHTML=`<div class="af-dhead"><div><h2 id="details-title">${esc(base.model_name||"Выбранные модели")}</h2>
    <p>Всего ${num(base.total)} · Размечено ${num(base.tagged)} · Охват ${pct(base.tagged,base.total)}</p></div>
    <button data-close class="af-icon-btn" aria-label="Закрыть">${ico("close")}</button></div>
    <div class="af-leaders">${(sentiment?[sentiment]:["negative","positive"]).map(s=>panel(base,s,0)).join("")}</div>`;
  if(!box.open)box.showModal();
  box.scrollTop=scroll;
}
function draw(){
  if(!state.data)return;
  const {all,models,tags}=state.summary;
  $("text-scope").hidden=false;
  for(const name of Object.keys(scopeNames))$("count-"+name).textContent=num(all[name]);
  document.querySelectorAll("#text-scope [data-scope]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.scope===state.scope)));
  $("tag-filter").hidden=breakdown();
  const waiting=all.total-all.processed;
  $("processing").hidden=!waiting;
  $("processing").textContent=waiting?`Разметка не завершена. Осталось обработать ${num(waiting)} из ${num(all.total)}. Данные по тегам, охвату и критике пока неполные. Отчёт обновляется каждые 10 минут.`:"";
  $("filter-update").hidden=!state.filterUpdate;
  $("filter-update").textContent=state.filterUpdate;
  $("download-summary").disabled=!models.size||(!tags.length&&!breakdown())||state.busy;
  if(state.tab==="summary"){
    metrics();
    $("leaders").hidden=breakdown();
    $("leaders").innerHTML=breakdown()?"":all.total?["negative","positive"].map(s=>panel(all,s)).join(""):`<p class="af-empty af-panel">${models.size?"За этот период отзывов нет. Выберите другой диапазон.":"Список моделей пуст. Выберите хотя бы одну модель."}</p>`;
    table();
    if($("details").open&&state.detail)detail(state.detail.modelId,state.detail.sentiment);
  }else if(state.tab==="trend"){
    window.TrendUI.render({data:state.data,modelIds:[...models.keys()],tagNames:tags.map(t=>t.tag_name),
      volume:breakdown()?{scope:state.scope,title:scopeNames[state.scope],base:scopeDenominator()}:null,
      focusTag:state.focusTag,focusModel:state.focusModel,reset:state.resetTrend,
      explicitModels:state.model!==null,explicitTags:state.tag!==null});
    state.focusTag=state.focusModel=null;
    state.resetTrend=false;
  }else{
    window.ReplyUI.open({models:state.data.models,canEdit:state.data.can_edit});
  }
}
function openTab(tab){
  state.tab=tab;
  document.querySelectorAll("[data-tab]").forEach(b=>b.dataset.tab===tab?b.setAttribute("aria-current","page"):b.removeAttribute("aria-current"));
  for(const name in names)$(name).hidden=tab!==name||!state.data;
  $("page-name").textContent=names[tab];
  $("filters").hidden=tab==="reply";
  $("download-summary").hidden=tab!=="summary";
  document.title=names[tab]+" · Adam Frost";
  draw();
}
function jump(tab){
  history.pushState(null,"",tab==="summary"?location.pathname:"#"+tab);
  openTab(tab); window.scrollTo(0,0);
}
function fromUrl(){
  return ["trend","reply"].includes(location.hash.slice(1))?location.hash.slice(1):"summary";
}
window.addEventListener("popstate",()=>openTab(fromUrl()));
$("catalog-q").oninput=()=>{state.modelOffset=state.page=0;table()};
let columns=gridSize();
window.addEventListener("resize",()=>{
  if(columns!==gridSize()&&state.view==="tags"&&state.tab==="summary"&&state.summary)table();
  columns=gridSize();
});
$("pages").onchange=e=>{state.size=+e.target.value;state.page=0;table()};
document.addEventListener("click",e=>{
  const target=e.target.closest("button,tr[data-model],tr[data-week-model]");
  if(e.target===$("details")){
    const r=e.target.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close();
  }
  if(!target||target.disabled||target.closest("#trend,#reply"))return;
  const a=target.dataset;
  if(a.tab)jump(a.tab);
  if(a.scope&&state.scope!==a.scope){
    state.scope=a.scope;
    state.page=0;
    state.sort="total";state.asc=false;
    redraw();
  }
  if(a.weekModel){state.focusModel=a.weekModel;jump("trend")}
  if(a.plot){$("details").close();state.focusTag=a.plot;state.focusModel=a.focusModel;jump("trend")}
  if(a.view){state.view=a.view;table()}
  if(a.offset){state.modelOffset+=+a.offset*gridSize();table()}
  if(a.show)detail(null,a.show);
  if(a.model)detail(a.model);
  if("close" in a&&target.closest("#details"))$("details").close();
  if(a.sort){state.asc=state.sort===a.sort?!state.asc:a.sort==="model_name";state.sort=a.sort;state.page=0;table()}
  if(a.page){state.page+=+a.page;table();$("catalog").scrollIntoView({block:"start"})}
});
function csvCell(value){
  let v=String(value);
  if(/^\s*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(v))v="'"+v;
  return '"'+v.replaceAll('"','""')+'"';
}
function csvRows(){
  const {start,end}=state.data;
  if(breakdown()){
    const rows=[["Начало периода","Конец периода","Модель","Содержание","Количество",state.scope==="empty"?"Все отзывы":"С текстом","Доля от "+scopeDenominator()+", %","Средняя оценка"]];
    for(const m of state.summary.models.values())rows.push([start,end,m.model_name,scopeNames[state.scope],m.total,
      scopeBase(m),scopeBase(m)?dec(100*scopeRatio(m),4):"",m.rated?avg(m):""]);
    return rows;
  }
  const rows=[["Начало периода","Конец периода","Модель","Тональность","Тег","Отзывы с тегом","Размеченные отзывы модели",state.scope==="text"?"Отзывы модели с текстом":"Все отзывы модели","Доля тега среди размеченных, %","С текстом","Без текста","Текст без тегов","Охват среди отзывов с текстом, %","Охват от всех отзывов, %"]];
  for(const m of state.summary.models.values())for(const t of state.summary.tags){
    const n=m.counts.get(t.tag_name)||0;
    rows.push([start,end,m.model_name,t.sentiment==="positive"?"Положительная":"Отрицательная",t.tag_name,n,m.tagged,m.total,m.tagged?dec(n*100/m.tagged,4):"",
      m.text,m.empty,m.untagged,m.text?dec(100*m.tagged/m.text,4):"",m.all?dec(100*m.tagged/m.all,4):""]);
  }
  return rows;
}
$("download-summary").onclick=()=>{
  if(!state.summary||state.busy)return;
  const {start,end}=state.data;
  const rows=csvRows();
  const csv="\uFEFF"+rows.map(row=>row.map(csvCell).join(";")).join("\r\n");
  const link=document.createElement("a");
  link.href=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
  link.download=`adam-frost-${start}_${end}${state.scope==="all"?"":"-"+state.scope}.csv`;
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};
const dateTime=ms=>new Date(ms).toLocaleString("ru-RU",{timeZone:"Europe/Moscow",hour:"2-digit",minute:"2-digit"});
function showFresh(){
  if(!state.data)return;
  const src=state.data.status;
  const time=Math.min(Date.parse(src.reviews_checked_at),Date.parse(src.references_checked_at));
  const old=!time||Date.now()-time>25*60000;
  $("fresh").classList.toggle("stale",old);
  $("fresh").textContent=state.busy?"Обновление…":!time?"Ожидаем загрузку":old?"Задержка обновления":"Обновлено в "+dateTime(time)+" МСК";
  $("fresh").title=time?"Проверка источников каждые 10 минут. Последняя проверка — "+new Date(time).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})+" МСК":"Идёт загрузка";
}
function redraw(){
  state.filterUpdate="";
  state.modelOffset=0;
  state.resetTrend=true;
  state.summary=aggregate();
  modal.update();
  draw();
}
function reconcileTags(tags){
  // An intentionally empty selection is different from a set of tags that was retired.
  if(!state.tag?.size)return;
  const names=new Set(tags.map(t=>t.tag_name));
  const kept=new Set([...state.tag].filter(name=>names.has(name)));
  if(kept.size===state.tag.size)return;
  state.tag=kept.size?kept:null;
  state.filterUpdate=kept.size?"Справочник изменился. В фильтре остались только действующие выбранные теги.":
    "Выбранных тегов больше нет в справочнике. Фильтр переключён на все теги.";
}
async function load(period,reset=false){
  const id=++state.version;
  let previous;
  state.busy=true;
  $("download-summary").disabled=true;
  $("notice").hidden=true;
  showFresh();
  try{
    const dates=period?"?"+new URLSearchParams(period):"";
    const resp=await fetch("/api/dashboard"+dates,{cache:"no-store"});
    if(resp.status===401){location.replace("/login");return}
    if(!resp.ok)throw new Error("dashboard");
    const data=await resp.json();
    if(id!==state.version)return;
    previous={state:{...state},query:$("catalog-q").value};
    if(reset){state.model=null;state.tag=null;state.scope="all";state.sort="total";state.asc=false;state.filterUpdate="";state.resetTrend=true;$("catalog-q").value=""}
    else reconcileTags(data.tags);
    if(state.data&&(state.data.start!==data.start||state.data.end!==data.end||reset))state.modelOffset=state.page=0;
    state.data=data;state.custom=!!period;state.last=Date.now();state.busy=false;
    state.summary=aggregate();
    openTab(state.tab);
    modal.update();
    $("read-only").hidden=data.can_edit;
    $("boot").hidden=true;
  }catch(e){
    if(id!==state.version)return;
    console.error(e);
    if(previous){
      // The dates, metrics and CSV must always describe the same successful response.
      Object.assign(state,previous.state);
      $("catalog-q").value=previous.query;
      try{
        openTab(state.tab);
        if(state.data)modal.update();
      }catch(renderError){console.error(renderError)}
    }
    $("notice").innerHTML=`${state.data?"Не удалось обновить отчёт. На экране последняя доступная версия.":"Не удалось загрузить данные."} <button class="af-link">Повторить</button>`;
    $("notice").querySelector("button").onclick=()=>load(period,reset);
    $("notice").hidden=false;
  }finally{
    if(id===state.version){state.busy=false;showFresh();$("download-summary").disabled=(!state.summary?.tags.length&&!breakdown())||!state.summary?.models.size}
  }
}
modal=window.makeFilters({state,load,redraw,ico,esc,norm});
function refresh(){
  if(state.busy||document.hidden)return;
  const d=state.data;
  load(state.custom&&d?{start:d.start,end:d.end}:null);
  if(state.tab==="reply")window.ReplyUI.refresh();
}
setInterval(refresh,600000);
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&Date.now()-state.last>599000)refresh()});
openTab(fromUrl());load();
})();
