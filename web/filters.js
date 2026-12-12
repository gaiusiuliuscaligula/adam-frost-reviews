"use strict";
window.makeFilters=({state,load,redraw,ico,esc,norm})=>{
  const $=id=>document.getElementById(id);
  const box=$("choice");
  let anchor,syncPick;
  const stamp=iso=>new Date(iso+"T00:00:00Z");
  const date=d=>d.toISOString().slice(0,10);
  const monthNames="Январь Февраль Март Апрель Май Июнь Июль Август Сентябрь Октябрь Ноябрь Декабрь".split(" ");
  const fmt=(s,y=true)=>stamp(s).toLocaleDateString("ru-RU",{day:"numeric",month:"short",year:y?"numeric":undefined,timeZone:"UTC"}).replace(/ г\.$/,"").replace(".","");
  const range=(s,e)=>!e?fmt(s)+" — …":s===e?fmt(e):fmt(s,s.slice(0,4)!==e.slice(0,4))+" — "+fmt(e);
  const style=(key,label,active)=>{
    const b=$(key+"-filter");
    b.disabled=false;
    b.querySelector("span").textContent=label;
    b.classList.toggle("picked",active);
    b.title=label;
  };
  function update(){
    const d=state.data;
    style("date",range(d.start,d.end),state.custom);
    for(const k of ["model","tag"]){
      const models=k==="model";
      const list=models?d.models:d.tags;
      const sel=state[k];
      const selected=sel?list.filter(row=>sel.has(models?row.model_id:row.tag_name)):list;
      const label=!sel?(models?"Все модели":"Все теги"):selected.length===1?(models?selected[0].model_name:selected[0].tag_name):
        (models?"Модели · ":"Теги · ")+selected.length;
      style(k,label,sel!==null);
    }
    $("reset").hidden=!(state.custom||state.model||state.tag||state.scope&&state.scope!=="all");
    if(box.open&&box.className==="af-pick")syncPick?.();
  }
  function position(){
    if(!box.open)return;
    const r=anchor.getBoundingClientRect(), w=window.innerWidth,h=window.innerHeight;
    box.style.left=Math.max(10,Math.min(w-box.offsetWidth-10,r.left))+"px";
    box.style.top=Math.max(10,Math.min(h-box.offsetHeight-10,r.bottom+7))+"px";
  }
  function show(button,label){
    anchor=button;
    anchor.setAttribute("aria-expanded","true");
    box.setAttribute("aria-label",label);
    box.showModal();
    position();
  }
  box.addEventListener("click",ev=>{
    const r=box.getBoundingClientRect();
    if(ev.target===box&&(ev.clientX<r.left||ev.clientX>r.right||ev.clientY<r.top||ev.clientY>r.bottom))box.close();
  });
  box.addEventListener("close",()=>anchor?.setAttribute("aria-expanded","false"));
  window.addEventListener("resize",position);
  const footer=`<div class="af-choice-foot"><span id="af-sel"></span><button class="af-btn" id="af-cancel">Отмена</button><button class="af-btn primary" id="af-set">Применить</button></div>`;
  function pick(k){
    const isModel=k==="model";
    const choices=()=>isModel?state.data.models.map(r=>({key:r.model_id,name:r.model_name})):state.data.tags.map(t=>({key:t.tag_name,name:t.tag_name,group:t.sentiment}));
    let list=choices();
    const current=state[k];
    let work=new Set(list.map(r=>r.key).filter(id=>!current||current.has(id)));
    box.className="af-pick";
    box.innerHTML=`<div class="af-phead"><label class="af-search">${ico("search")}<input type="search" autocomplete="off" id="af-find" placeholder="${isModel?"Поиск модели":"Поиск тега"}" aria-label="Поиск" autofocus></label>
      <div><button class="af-link" id="af-all">Выбрать все</button><button class="af-link" id="af-none">Снять все</button></div></div>
      <div id="af-options"></div>${footer}`;
    const options=$("af-options"), input=$("af-find");
    let matches=[];
    function count(){
      $("af-sel").textContent=`${work.size} из ${list.length}`;
    }
    function render(reset=true){
      const q=norm(input.value);
      matches=list.filter(r=>norm(r.name+" "+r.key).includes(q));
      const groups=isModel?[null]:["positive","negative"];
      options.innerHTML=groups.map(group=>{
        const part=matches.filter(r=>!group||r.group===group);
        if(!part.length)return "";
        return (group?`<strong class="${group}">${group==="positive"?"Положительные":"Отрицательные"}</strong>`:"")+
          part.map(r=>`<div class="option-row"><label><input type="checkbox" value="${esc(r.key)}" ${work.has(r.key)?"checked":""}><span>${esc(r.name)}</span></label><button data-only="${esc(r.key)}" aria-label="Только ${esc(r.name)}">Только</button></div>`).join("");
      }).join("")||'<div class="af-empty">Ничего не найдено</div>';
      $("af-all").textContent=q?"Выбрать найденные":"Выбрать все";
      $("af-none").textContent=q?"Снять найденные":"Снять все";
      count(); if(reset)options.scrollTop=0;
    }
    syncPick=()=>{
      // A ten-minute refresh can arrive while the user is searching or editing a filter.
      const fresh=choices();
      if(fresh.length===list.length&&fresh.every((r,i)=>r.key===list[i].key&&r.name===list[i].name&&r.group===list[i].group))return;
      const all=work.size===list.length,keys=fresh.map(r=>r.key);
      const kept=keys.filter(key=>work.has(key));
      work=new Set(all||(work.size&&!kept.length)?keys:kept);
      list=fresh;
      render(false);position();
    };
    options.onchange=e=>{const c=e.target;c.checked?work.add(c.value):work.delete(c.value);count()};
    options.onclick=e=>{
      if(e.target.dataset.only!=null){work.clear();work.add(e.target.dataset.only);render(false)}
    };
    input.onkeydown=e=>{if(e.key==="Escape"){e.preventDefault();box.close()}};
    input.oninput=()=>render();
    $("af-all").onclick=()=>{matches.forEach(r=>work.add(r.key));render(false)};
    $("af-none").onclick=()=>{matches.forEach(r=>work.delete(r.key));render(false)};
    $("af-cancel").onclick=()=>box.close();
    $("af-set").onclick=()=>{
      state[k]=work.size===list.length?null:work;
      state.page=0;
      if(isModel)$("catalog-q").value="";
      box.close();redraw();
    };
    render();show($(k+"-filter"),isModel?"Выберите модели":"Выберите теги");input.focus();
  }
  function dates(button,from,to,apply,allowAll=false){
    const data=state.data;
    const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow"}).format(new Date());
    const d=stamp(today), y=d.getUTCFullYear(), m=d.getUTCMonth();
    const first=data.status.first_review_at?new Date(Date.parse(data.status.first_review_at)+10800000).toISOString().slice(0,10):data.start;
    const month=(delta,day=1)=>date(new Date(Date.UTC(y,m+delta,day)));
    const last=n=>date(new Date(+d-(n-1)*86400000));
    const presets=[["Сегодня",today,today],["7 дней",last(7),today],["30 дней",last(30),today],
      ["Этот месяц",month(0),today],["Прошлый месяц",month(-1),month(0,0)],
      ["3 месяца",month(-3,Math.min(d.getUTCDate(),stamp(month(-2,0)).getUTCDate())),today],
      [allowAll?"Все даты":"Весь период",first,today]];
    const serial=s=>stamp(s).getUTCFullYear()*12+stamp(s).getUTCMonth();
    const dual=()=>window.innerWidth>775;
    let unbounded=allowAll&&!from&&!to;
    let start=from||first,end=to||today,cursor=serial(end)-(dual()?1:0),hover="";
    box.className="af-date";
    box.innerHTML=`<div class="af-calendar"><div class="af-presets">${presets.map(([label],i)=>`<button data-span="${i}">${label}</button>`).join("")}</div>
      <div class="af-months" id="af-months"></div></div>${footer}`;
    const months=$("af-months");
    function calendar(x,i){
      const yr=Math.floor(x/12),mn=x%12;
      const offset=(new Date(Date.UTC(yr,mn,1)).getUTCDay()+6)%7;
      const n=new Date(Date.UTC(yr,mn+1,0)).getUTCDate();
      const days=Array.from({length:offset+n},(_,index)=>{
        const day=index+1-offset;
        if(day<=0)return "<span></span>";
        const s=date(new Date(Date.UTC(yr,mn,day)));
        return `<button data-day="${s}" aria-label="${fmt(s)}" ${s===today?'aria-current="date"':""}>${day}</button>`;
      }).join("");
      const years=Array.from({length:Math.max(y+4,yr+1)-Math.min(yr-1,y-15)},(_,j)=>Math.min(yr-1,y-15)+j);
      return `<div class="af-month"><div class="af-mhead">
        <button data-step="-1" aria-label="Предыдущий месяц" class="af-icon-btn">${ico("left")}</button>
        <select data-m="${i}" aria-label="Месяц">${monthNames.map((name,j)=>`<option value="${j}" ${j===mn?"selected":""}>${name}</option>`).join("")}</select>
        <select data-y="${i}" aria-label="Год">${years.map(year=>`<option ${year===yr?"selected":""}>${year}</option>`).join("")}</select>
        <button data-step="1" aria-label="Следующий месяц" class="af-icon-btn">${ico("right")}</button>
      </div><div class="af-days">${"Пн Вт Ср Чт Пт Сб Вс".split(" ").map(s=>`<small>${s}</small>`).join("")}${days}</div></div>`;
    }
    function paint(){
      const last=end||hover||start;
      const lo=start<last?start:last,hi=start>last?start:last;
      months.querySelectorAll("[data-day]").forEach(el=>{
        const s=el.dataset.day;
        el.className=s===lo&&s===hi?"af-bound":s===lo?"af-bound af-start":s===hi?"af-bound af-end":s>lo&&s<hi?"af-between":"";
        el.setAttribute("aria-pressed",String(s===start||s===end));
      });
      $("af-set").disabled=!end;
      $("af-sel").textContent=unbounded?"Все даты":end?range(start,end):fmt(start)+" — выберите конец";
      box.querySelectorAll("[data-span]").forEach(el=>{
        const [,a,b]=presets[el.dataset.span];
        const all=allowAll&&Number(el.dataset.span)===presets.length-1;
        el.setAttribute("aria-pressed",String(all===unbounded&&start===a&&end===b));
      });
    }
    function draw(){
      cursor=Math.max(1200,Math.min(119998,cursor));
      months.innerHTML=calendar(cursor,0)+calendar(cursor+1,1);
      hover="";paint();
    }
    months.onchange=e=>{
      const t=e.target,v=+t.value;
      if(t.hasAttribute("data-m"))cursor+=v-(cursor+(+t.dataset.m))%12;
      else cursor+=(v-Math.floor((cursor+(+t.dataset.y))/12))*12;
      draw();
    };
    months.onmouseover=e=>{if(!end&&e.target.dataset.day){hover=e.target.dataset.day;paint()}};
    months.onmouseleave=()=>{if(hover){hover="";paint()}};
    months.onclick=e=>{
      const b=e.target.closest("button");
      if(!b)return;
      if(b.dataset.step){cursor+=+b.dataset.step;draw();return}
      unbounded=false;
      if(end){start=b.dataset.day;end="";hover=""}
      else {end=b.dataset.day;if(end<start)[start,end]=[end,start]}
      paint();
    };
    box.querySelector(".af-presets").onclick=e=>{
      if(!e.target.hasAttribute("data-span"))return;
      [,start,end]=presets[e.target.dataset.span];
      unbounded=allowAll&&Number(e.target.dataset.span)===presets.length-1;
      cursor=serial(end)-(dual()?1:0);draw();
    };
    $("af-cancel").onclick=()=>box.close();
    $("af-set").onclick=()=>{if(end){box.close();apply(unbounded?"":start,unbounded?"":end)}};
    draw();show(button,"Выбор диапазона дат");
  }
  $("date-filter").onclick=()=>dates($("date-filter"),state.data.start,state.data.end,(start,end)=>load({start,end}));
  window.replyCalendar=(button,onApply)=>{
    let from="",to="";
    button.setAttribute("aria-haspopup","dialog");
    button.setAttribute("aria-expanded","false");
    button.innerHTML=ico("calendar")+"<span></span>"+ico("down");
    button.onclick=()=>dates(button,from,to,onApply,true);
    function sync(start="",end=""){
      from=start;to=end;
      button.title=from&&to?range(from,to):"Все даты";
      button.querySelector("span").textContent=button.title;
      button.classList.toggle("rpl-filtered",!!from);
    }
    sync();
    return {sync};
  };
  $("model-filter").onclick=()=>pick("model");
  $("tag-filter").onclick=()=>pick("tag");
  $("reset").onclick=()=>load(null,true);
  return {update};
};
