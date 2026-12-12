"use strict";

const $ = id => document.getElementById(id);
const fmt = new Intl.NumberFormat("ru-RU");
const asPercent = (n, d) => d ? (100 * n / d).toLocaleString("ru-RU", {maximumFractionDigits: 1}) + " %" : "—";
const displayDay = iso => new Date(iso + "T00:00:00Z").toLocaleDateString("ru-RU", {day:"2-digit",month:"2-digit",timeZone:"UTC"});
const displayTime = iso => new Date(iso).toLocaleString("ru-RU", {dateStyle:"short",timeStyle:"short",timeZone:"Europe/Moscow"});
const state = { tab:"summary", data:null, model:null, tag:null, mode:"models", anchor:{models:null,tags:null},
  graph:null, weekFocus:null, dashboardRequest:0, queueRequest:0, offset:0, reviews:[], active:null,
  dirty:false, busy:false, canEdit:null, customDates:false, lastDashboardAt:0 };

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(text, handler, cls) {
  const b = el("button", text, cls);
  b.type = "button";
  b.addEventListener("click", handler);
  return b;
}
function notice(message) {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}
async function api(path, options) {
  const res = await fetch(path, {cache:"no-store", ...options});
  if (!res.ok) {
    if(res.status===401)location.replace("/login");
    const body = await res.json().catch(()=>({}));
    throw new Error(typeof body.detail === "string" ? body.detail : "Запрос не выполнен. Попробуйте ещё раз.");
  }
  return await res.json();
}
function setPermissions(canEdit){
  if(state.canEdit===canEdit)return;
  state.canEdit=canEdit===true;
  $("read-only").hidden=state.canEdit;
  $("reply-hint").textContent="Отзывы без ответа в Wildberries. "+(state.canEdit
    ?"Готовый текст можно отредактировать и скопировать."
    :"Вы можете просматривать и копировать готовые черновики.");
  if(!state.canEdit)state.dirty=false;
  if(state.reviews.length)renderReply();
}
const allValues = kind => kind === "model" ? state.data.models.map(x=>x.model_id) : state.data.tags.map(x=>x.tag_name);
const selected = (kind, key) => state[kind] === null || state[kind].has(key);
const visibleModels = () => state.data.models.filter(x=>selected("model", x.model_id));
const visibleTags = () => state.data.tags.filter(x=>selected("tag", x.tag_name));

function renderPicker(kind) {
  const options = $(kind + "-options");
  const all = allValues(kind);
  const title = kind === "model" ? "model-count" : "tag-count";
  $(title).textContent = all.filter(x=>selected(kind,x)).length + "/" + all.length;
  options.replaceChildren();
  const actions = el("div",null,"option-actions");
  actions.append(button("Выбрать все",()=>{ state[kind]=null; render(); },"text-btn"),
                 button("Снять все",()=>{ state[kind]=new Set(); render(); },"text-btn"));
  options.append(actions);
  function option(value, name, description) {
    const label = el("label");
    const check = el("input"); check.type="checkbox"; check.checked=selected(kind,value);
    check.addEventListener("change",()=>{
      const values = new Set(all.filter(x=>selected(kind,x)));
      check.checked ? values.add(value) : values.delete(value);
      state[kind] = values.size === all.length ? null : values;
      $(title).textContent = values.size + "/" + all.length;
      renderPage();
    });
    label.append(check, document.createTextNode(name));
    if (description) label.title=description;
    options.append(label);
  }
  if (kind==="model") state.data.models.forEach(m=>option(m.model_id,m.model_name));
  else for (const [sentiment,name] of [["positive","Положительные"],["negative","Отрицательные"]]) {
    const group = state.data.tags.filter(t=>t.sentiment===sentiment);
    if (group.length) options.append(el("strong",name,sentiment));
    group.forEach(t=>option(t.tag_name,t.tag_name,t.description));
  }
}
function totalsByModel() {
  const models = new Map(visibleModels().map(m=>[m.model_id,{...m,total:0,tagged:0,counts:new Map()}]));
  for (const row of state.data.daily) {
    const m = models.get(row.model_id);
    if (m) { m.total += row.total_reviews; m.tagged += row.tagged_reviews; }
  }
  for (const row of state.data.tag_daily) {
    const m = models.get(row.model_id);
    if (m) m.counts.set(row.tag_name, (m.counts.get(row.tag_name) || 0) + row.tag_count);
  }
  return models;
}
function csvCell(value) {
  let text = String(value);
  // Spreadsheet applications may interpret formulas even in a quoted CSV cell.
  if (/^\s*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
function summaryCsv(models, tags, start, end) {
  const rows = [["Начало периода", "Конец периода", "Модель", "Тональность", "Тег",
    "Отзывы с тегом", "Размеченные отзывы модели", "Все отзывы модели",
    "Доля тега среди размеченных, %"]];
  for (const model of models.values()) {
    for (const tag of tags) {
      const count = model.counts.get(tag.tag_name) || 0;
      const share = model.tagged
        ? (100 * count / model.tagged).toLocaleString("ru-RU", {maximumFractionDigits: 4, useGrouping: false})
        : "";
      rows.push([start, end, model.model_name, tag.sentiment === "positive" ? "Положительная" : "Отрицательная",
        tag.tag_name, count, model.tagged, model.total, share]);
    }
  }
  return "\uFEFF" + rows.map(row=>row.map(csvCell).join(";")).join("\r\n") + "\r\n";
}
function canExportSummary() {
  return state.data && state.data.start === $("start").value && state.data.end === $("end").value &&
    visibleModels().length > 0 && visibleTags().length > 0;
}
$("download-summary").addEventListener("click", () => {
  if (!canExportSummary()) return;
  const {start, end} = state.data;
  const text = summaryCsv(totalsByModel(), visibleTags(), start, end);
  const url = URL.createObjectURL(new Blob([text], {type:"text/csv;charset=utf-8"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "adam-frost-reviews_" + start + "_" + end + ".csv";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url), 1000);
});
function summary() {
  const models = totalsByModel();
  const tags = visibleTags();
  $("download-summary").disabled = !canExportSummary();
  let count=0, tagged=0;
  const cards=$("model-cards"); cards.replaceChildren();
  for (const m of models.values()) {
    count+=m.total; tagged+=m.tagged;
    const card=el("article",null,"model"), head=el("div",null,"model-heading");
    head.append(el("h3",m.model_name),
      el("span","Всего " + fmt.format(m.total) + " · размечено " + fmt.format(m.tagged) + " ("+asPercent(m.tagged,m.total)+")"));
    card.append(head);
    if (!tags.length) card.append(el("p","Выберите теги, чтобы показать их доли.","empty"));
    if (!m.total && tags.length) card.append(el("p","За этот период отзывов нет.","empty"));
    if (m.total && tags.length) {
      const groups=el("div",null,"groups");
      for (const [sent, label] of [["positive","Положительные"],["negative","Отрицательные"]]) {
        const group=el("section",null,"group");
        const matching=tags.filter(t=>t.sentiment===sent).sort((a,b)=>(m.counts.get(b.tag_name)||0)-(m.counts.get(a.tag_name)||0));
        if (!matching.length) continue;
        group.append(el("h4",label,sent));
        for (const t of matching) {
          const n=m.counts.get(t.tag_name)||0;
          const row=el("div",null,"barrow"), track=el("div",null,"track"+(sent==="negative"?" negative-track":""));
          const bar=el("i");
          bar.style.width=(m.tagged ? 100*n/m.tagged : 0)+"%";
          track.append(bar); row.append(el("span",t.tag_name),el("span",fmt.format(n)+" · "+asPercent(n,m.tagged)),track);
          row.title=t.description; group.append(row);
        }
        groups.append(group);
      }
      card.append(groups);
    }
    cards.append(card);
  }
  if (!models.size) cards.append(el("p",state.data.models.length?"Выберите модели для сравнения.":"Ожидание первого обновления справочника моделей.","empty"));
  $("stat-total").textContent=fmt.format(count);
  $("stat-tagged").textContent=fmt.format(tagged);
  $("stat-coverage").textContent=asPercent(tagged,count);
}

const isoDay = d => d.toISOString().slice(0,10);
function monday(value) {
  const d=new Date(value+"T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay()+6)%7);
  return isoDay(d);
}
const incDay = (iso,n) => isoDay(new Date(Date.parse(iso+"T00:00:00Z")+n*86400000));
const colors=["#266b54","#aa593c","#517ca1","#8c669f","#9a7e28","#2e7b80","#936062","#6164ab"];
function colorAt(i) {
  return colors[i] || "hsl("+((i*137.5)%360)+" 45% 40%)";
}
function trend() {
  const models=visibleModels(), tags=visibleTags(), byModel=state.mode==="models";
  const options=byModel ? tags.map(t=>[t.tag_name,t.tag_name]) : models.map(m=>[m.model_id,m.model_name]);
  const anchor=$("anchor");
  anchor.replaceChildren();
  options.forEach(([value,name])=>{ const o=el("option",name);o.value=value;anchor.append(o); });
  $("anchor-label").querySelector("span").textContent=byModel ? "Тег" : "Модель";
  const previous=state.anchor[state.mode];
  if (options.some(([key])=>key===previous)) anchor.value=previous;
  else if (byModel && options.length) {
    const counts=new Map();
    for(const row of state.data.tag_daily) if(selected("model",row.model_id)) counts.set(row.tag_name,(counts.get(row.tag_name)||0)+row.tag_count);
    const mostFrequent=tags.filter(t=>t.sentiment==="negative" && counts.get(t.tag_name)>0)
      .sort((a,b)=>counts.get(b.tag_name)-counts.get(a.tag_name))[0];
    if(mostFrequent) anchor.value=mostFrequent.tag_name;
  }
  const weeks=[];
  const start=state.data.start,end=state.data.end;
  for(let day=monday(start);day<=end;day=incDay(day,7)) weeks.push(day);
  const den=new Map(),num=new Map();
  const key=(...parts)=>JSON.stringify(parts);
  for(const row of state.data.daily){
    const k=key(monday(row.day),row.model_id);
    den.set(k,(den.get(k)||0)+row.tagged_reviews);
  }
  for(const row of state.data.tag_daily){
    const k=key(monday(row.day),row.model_id,row.tag_name);
    num.set(k,(num.get(k)||0)+row.tag_count);
  }
  const series=(byModel?models:tags).map((item,i)=>{
    const model=byModel?item.model_id:anchor.value, tag=byModel?anchor.value:item.tag_name;
    return {name:byModel?item.model_name:item.tag_name,color:colorAt(i),
      points:weeks.map(w=>({n:num.get(key(w,model,tag))||0,d:den.get(key(w,model))||0}))};
  });
  const valid=Boolean(models.length && tags.length);
  $("chart-empty").hidden=valid;
  $("chart-empty").textContent="Выберите хотя бы одну модель и один тег.";
  $("plot-wrap").hidden=!valid; $("chart-details").hidden=!valid; $("chart-tip").hidden=true;
  state.weekFocus=null; state.graph=valid?{weeks,series,start,end}:null;
  $("legend").replaceChildren(); $("chart-table").replaceChildren();
  if(!valid) return;
  for(const s of series){
    const label=el("span",s.name);label.style.setProperty("--swatch",s.color);$("legend").append(label);
  }
  const table=el("table"),thead=el("thead"),head=el("tr"),body=el("tbody");
  head.append(el("th","Неделя")); series.forEach(s=>head.append(el("th",s.name)));
  thead.append(head); table.append(thead,body);
  weeks.forEach((w,i)=>{
    const tr=el("tr");tr.append(el("td",weekLabel(i)));
    for(const s of series){const p=s.points[i];tr.append(el("td",pointLabel(p)));}
    body.append(tr);
  });
  $("chart-table").append(table);
  requestAnimationFrame(draw);
}
function weekLabel(i) {
  const g=state.graph,w=g.weeks[i],next=incDay(w,6);
  return displayDay(w<g.start?g.start:w)+"–"+displayDay(next>g.end?g.end:next);
}
function pointLabel(p) { return p.d ? asPercent(p.n,p.d)+" ("+p.n+" из "+p.d+")" : "Пропуск (0 размеченных)"; }
function draw() {
  const g=state.graph;
  if(!g || state.tab!=="trend") return;
  const canvas=$("plot"),rect=canvas.getBoundingClientRect();
  if(!rect.width||!rect.height) return;
  const ratio=window.devicePixelRatio||1,w=rect.width,h=rect.height;
  canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);
  const ctx=canvas.getContext("2d");ctx.scale(ratio,ratio);
  const left=45,right=w-12,top=15,bottom=h-28;
  const x=i=>g.weeks.length===1?(left+right)/2:left+i*(right-left)/(g.weeks.length-1);
  const y=n=>bottom-(bottom-top)*n;
  ctx.font="11px system-ui";ctx.lineWidth=1;ctx.fillStyle="#59635a";
  for(let tick=0;tick<=4;tick++) {
    const yy=y(tick/4);ctx.strokeStyle="#e1e4de";ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();
    ctx.textAlign="right";ctx.fillText(tick*25+" %",left-6,yy+3);
  }
  const step=Math.max(1,Math.ceil(g.weeks.length / Math.max(2,Math.floor((right-left)/65))));
  g.weeks.forEach((week,i)=>{
    if(i%step===0){ctx.textAlign=i===0?"left":i===g.weeks.length-1?"right":"center";ctx.fillText(displayDay(week<g.start?g.start:week),x(i),bottom+17);}
  });
  if(state.weekFocus!==null){const xx=x(state.weekFocus);ctx.strokeStyle="#79847b";ctx.beginPath();ctx.moveTo(xx,top);ctx.lineTo(xx,bottom);ctx.stroke();}
  for(const s of g.series){
    ctx.strokeStyle=s.color;ctx.fillStyle=s.color;ctx.lineWidth=2;ctx.beginPath();
    let inLine=false;
    s.points.forEach((p,i)=>{if(!p.d){inLine=false;return;}const xx=x(i),yy=y(p.n/p.d);
      if(inLine)ctx.lineTo(xx,yy);else ctx.moveTo(xx,yy);inLine=true;});
    ctx.stroke();
    s.points.forEach((p,i)=>{if(p.d){ctx.beginPath();ctx.arc(x(i),y(p.n/p.d),2.7,0,Math.PI*2);ctx.fill();}});
  }
}
function focusWeek(i){
  if(!state.graph)return;
  state.weekFocus=Math.max(0,Math.min(state.graph.weeks.length-1,i));
  const tip=$("chart-tip");
  tip.textContent=weekLabel(state.weekFocus)+"\n"+state.graph.series.map(s=>s.name+" · "+pointLabel(s.points[state.weekFocus])).join("\n");
  tip.hidden=false;draw();
}
function renderPage(){
  const showProgress = state.data !== null && state.tab !== "reply";
  $("processing").hidden = !showProgress;
  if(!showProgress)return;
  let processed = 0, total = 0;
  for(const row of state.data.daily){
    if(selected("model",row.model_id)){
      total += row.total_reviews;
      processed += row.processed_reviews;
    }
  }
  $("processing-count").textContent = "ИИ-разметка: обработано " + fmt.format(processed) + " из " + fmt.format(total);
  $("processing-bar").max = total || 1;
  $("processing-bar").value = processed;
  if(state.tab==="summary")summary();
  if(state.tab==="trend")trend();
}
function render(){
  if(!state.data)return;
  renderPicker("model");renderPicker("tag");renderPage();
  const replyModel=$("reply-model"), old=replyModel.value;
  replyModel.replaceChildren(new Option("Все модели",""));
  state.data.models.forEach(m=>replyModel.append(new Option(m.model_name,m.model_id)));
  if(Array.from(replyModel.options).some(o=>o.value===old)) replyModel.value=old;
}
async function loadDashboard(){
  const id=++state.dashboardRequest;
  const p=new URLSearchParams();
  if(state.customDates && $("start").value)p.set("start",$("start").value);
  if(state.customDates && $("end").value)p.set("end",$("end").value);
  try{
    const data=await api("/api/dashboard?"+p);
    if(id!==state.dashboardRequest)return;
    setPermissions(data.can_edit);
    state.data=data;state.lastDashboardAt=Date.now();$("start").value=data.start;$("end").value=data.end;
    const s=data.status||{};
    $("fresh").textContent="Отзывы: "+(s.reviews_checked_at?displayTime(s.reviews_checked_at):"ожидание загрузки")+
      " · Справочники: "+(s.references_checked_at?displayTime(s.references_checked_at):"ожидание загрузки")+" (МСК)";
    notice("");render();
  }catch(err){if(id===state.dashboardRequest) notice("Не удалось обновить аналитику. "+err.message);}
}

function confirmDiscard(){
  return !state.dirty || window.confirm("Перейти без сохранения изменений черновика?");
}
function queueItem(r){
  const b=button("",()=>{if(state.busy||!confirmDiscard())return; state.active=r.feedback_id;state.dirty=false;renderQueue();renderReply();},"queue-item");
  b.setAttribute("aria-pressed",String(r.feedback_id===state.active));
  b.append(el("strong",r.model_name+" · "+(r.rating??"—")+" ★"),
    el("span",r.review_text||r.pros||r.cons||"Отзыв без текста"),
    el("small",(r.created_at?displayTime(r.created_at):"")+" · "+(r.body?"Есть черновик":"Без черновика")));
  return b;
}
function renderQueue(){
  $("queue").replaceChildren(...state.reviews.map(queueItem));
  if(!state.reviews.length)$("queue").append(el("p","В этой выборке нет отзывов без ответа.","panel-heading muted"));
  $("queue-page").textContent=state.reviews.length?(state.offset+1)+"–"+(state.offset+state.reviews.length):"";
  $("prev").disabled=state.offset===0||state.busy;
  $("next").disabled=!state.more||state.busy;
}
async function loadQueue(){
  if(state.busy||state.dirty)return;
  const id=++state.queueRequest;
  const p=new URLSearchParams({offset:String(state.offset)});
  if($("reply-model").value)p.set("model_id",$("reply-model").value);
  try{
    const result=await api("/api/replies?"+p);
    if(id!==state.queueRequest||state.dirty||state.busy)return;
    setPermissions(result.can_edit);
    state.reviews=result.reviews;state.more=result.has_more;
    if(!state.reviews.some(r=>r.feedback_id===state.active))state.active=state.reviews[0]?.feedback_id??null;
    renderQueue();renderReply();$("reply-status").textContent="";
  }catch(err){if(id===state.queueRequest)$("reply-status").textContent=err.message;}
}
function renderReply(){
  const r=state.reviews.find(x=>x.feedback_id===state.active),panel=$("reply-detail");panel.replaceChildren();
  if(!r){panel.append(el("p","Выберите отзыв.","empty"));return;}
  const box=el("div",null,"detail-content"),fields=el("div",null,"review-fields");
  box.append(el("h3",r.product_name||r.model_name),el("p","Артикул "+r.nm_id+" · Оценка "+(r.rating??"—")+" / 5","muted"),fields);
  for(const [key,title] of [["review_text","Отзыв"],["pros","Достоинства"],["cons","Недостатки"]]){
    if(r[key]){const p=el("p");p.append(el("b",title),document.createTextNode(r[key]));fields.append(p);}
  }
  if(!fields.children.length)fields.append(el("p","Покупатель оставил только оценку.","muted"));
  const label=el("label","Черновик ответа"),input=el("textarea");input.maxLength=3000;
  input.value=r.body||"";input.readOnly=!state.canEdit;
  if(input.readOnly)input.placeholder="Черновик ещё не создан.";
  label.append(input);box.append(label);
  if(r.stale)box.append(el("p","Отзыв изменился после сохранения черновика.","flag"));
  if(r.needs_review)box.append(el("p","Рекомендуется проверка сотрудником.","flag"));
  const actions=el("div",null,"actions");
  const generate=button(r.body?"Перегенерировать":"Сгенерировать",()=>submit(null),"primary");
  const save=button("Сохранить",()=>submit(input.value.trim()),"secondary");
  const copy=button("Скопировать",async()=>{
    try{await navigator.clipboard.writeText(input.value);$("reply-status").textContent="Черновик скопирован.";}
    catch{input.focus();input.select();$("reply-status").textContent="Текст выделен. Скопируйте его сочетанием клавиш.";}
  },"secondary");
  function enabled(){
    generate.disabled=state.busy;save.disabled=state.busy||!state.dirty||!input.value.trim();
    copy.disabled=!input.value.trim();input.disabled=state.busy;
  }
  async function submit(body){
    if(!state.canEdit||state.busy||(body===null&&!confirmDiscard()))return;
    state.busy=true;enabled();renderQueue();
    $("reply-status").textContent=body===null?"Генерация черновика…":"Сохранение…";
    try{
      const record=await api("/api/replies/"+encodeURIComponent(r.feedback_id)+"/draft",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({revision:r.revision,source_hash:r.input_hash,body})});
      Object.assign(r,record,{stale:false});state.dirty=false;
      $("reply-status").textContent="Черновик сохранён.";
      state.busy=false;renderReply();
    }catch(err){$("reply-status").textContent=err.message;}
    finally{state.busy=false;enabled();renderQueue();}
  }
  if(state.canEdit){
    input.addEventListener("input",()=>{state.dirty=input.value!==(r.body||"");enabled();});
    actions.append(generate,save);
  }
  enabled();actions.append(copy);box.append(actions);panel.append(box);
}

document.querySelector(".sign-out").addEventListener("submit",e=>{
  if(state.busy||!confirmDiscard())e.preventDefault();
});
document.querySelectorAll("nav button").forEach(b=>b.addEventListener("click",()=>{
  if(state.busy || (state.tab==="reply"&&!confirmDiscard()))return;
  state.tab=b.dataset.tab;state.dirty=false;
  document.querySelectorAll("nav button").forEach(x=>x===b?x.setAttribute("aria-current","page"):x.removeAttribute("aria-current"));
  document.querySelectorAll(".page").forEach(p=>p.hidden=p.id!==state.tab);
  $("filters").hidden=state.tab==="reply";
  renderPage();
  if(state.tab==="reply")loadQueue();
}));
document.querySelectorAll("[data-mode]").forEach(b=>b.addEventListener("click",()=>{
  state.mode=b.dataset.mode;
  document.querySelectorAll("[data-mode]").forEach(x=>x.setAttribute("aria-pressed",String(x===b)));
  if(state.data)trend();
}));
$("anchor").addEventListener("change",()=>{state.anchor[state.mode]=$("anchor").value;trend();});
["start","end"].forEach(id=>$(id).addEventListener("change",()=>{
  $("download-summary").disabled = !canExportSummary();
  if(!$("start").value||!$("end").value)return;
  if($("start").value>$("end").value){notice("Дата окончания раньше даты начала.");return;}
  state.customDates=true;loadDashboard();
}));
document.addEventListener("click",e=>document.querySelectorAll(".picker[open]").forEach(p=>{if(!p.contains(e.target))p.open=false;}));
$("plot").addEventListener("pointermove",e=>{
  if(!state.graph)return;
  const r=e.target.getBoundingClientRect();
  focusWeek(Math.round((e.clientX-r.left-45)/(r.width-57)*(state.graph.weeks.length-1)));
});
$("plot").addEventListener("keydown",e=>{
  if(e.key!=="ArrowLeft"&&e.key!=="ArrowRight")return;e.preventDefault();
  focusWeek(state.weekFocus===null?0:state.weekFocus+(e.key==="ArrowRight"?1:-1));
});
function changeQueue(offset){
  if(state.busy||!confirmDiscard())return;
  state.dirty=false;state.offset=offset;loadQueue();
}
$("prev").addEventListener("click",()=>changeQueue(Math.max(0,state.offset-25)));
$("next").addEventListener("click",()=>changeQueue(state.offset+25));
$("queue-reload").addEventListener("click",()=>changeQueue(state.offset));
let previousModel="";
$("reply-model").addEventListener("change",e=>{
  if(state.busy||!confirmDiscard()){e.target.value=previousModel;return;}
  previousModel=e.target.value;state.dirty=false;state.offset=0;loadQueue();
});
new ResizeObserver(()=>{if(state.tab==="trend")draw();}).observe($("plot-wrap"));
loadDashboard();
function refresh(){loadDashboard();if(state.tab==="reply")loadQueue();}
const refreshInterval=10*60*1000;
setInterval(refresh,refreshInterval);
document.addEventListener("visibilitychange",()=>{
  if(!document.hidden && Date.now()-state.lastDashboardAt>=refreshInterval)refresh();
});
