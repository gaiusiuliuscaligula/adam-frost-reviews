(() => {
  "use strict";

  const palette = ["#5549e8", "#079680", "#e88718", "#da467c", "#2581d8"];
  const maxLines = palette.length;
  const pageSize = 16;
  const day = 86400000;
  const month = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  const int = new Intl.NumberFormat("ru-RU");
  const decimal = new Intl.NumberFormat("ru-RU", {maximumFractionDigits: 1});
  const compareNames = new Intl.Collator("ru", {numeric: true}).compare;
  const escape = value => String(value).replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
  const normalized = text => text.toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  const icons = {
    chevron: '<path d="m6 9 6 6 6-6"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.8"/><path d="m16 16 4.5 4.5"/>',
    models: '<path d="m12 3 10 5-10 5L2 8l10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5"/>',
    tags: '<path d="M3 4a1 1 0 0 1 1-1h8l9 9a1.5 1.5 0 0 1 0 2l-7 7a1.5 1.5 0 0 1-2 0l-9-9Z"/><circle cx="8" cy="8" r="1.2"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    sort: '<path d="M4 6h9M4 11h6M4 16h3M17 4v16m-4-4 4 4 4-4"/>',
    graph: '<path d="M3 3v17h18M6 14l5-6 4 4 6-8"/>',
    back: '<path d="m14 6-6 6 6 6"/>',
    next: '<path d="m10 6 6 6-6 6"/>'
  };
  const icon = name => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
  const settings = () => ({anchor: null, selected: null, focus: null});
  const state = {mode: "models", metric: "share", models: settings(), tags: settings(), newest: true, page: 0};
  let root, current, inputs, resizeObserver, openMenu;
  const get = selector => root.querySelector(selector);
  const display = point => !point.d ? "—" : state.metric === "share"
    ? decimal.format(100 * point.n / point.d) + "%" : int.format(point.n);
  const proportion = p => p.d ? `${int.format(p.n)} из ${int.format(p.d)}` : "Нет разметки";
  const score = p => state.metric === "share" ? (p.d ? 100 * p.n / p.d : 0) : p.n;

  function weekDates(start, end) {
    // Server dates are Moscow calendar days. UTC arithmetic avoids client timezone shifts.
    const from = Date.parse(start);
    const to = Date.parse(end);
    const monday = from - ((new Date(from).getUTCDay() + 6) % 7) * day;
    const weeks = [];
    const wide = start.slice(0, 4) !== end.slice(0, 4);
    for (let t = monday; t <= to; t += 7 * day) {
      const a = new Date(Math.max(t, from));
      const b = new Date(Math.min(t + 6 * day, to));
      const short = n => `${n.getUTCDate()} ${month[n.getUTCMonth()]}`;
      const sameMonth = a.getUTCMonth() === b.getUTCMonth();
      const newYear = a.getUTCFullYear() !== b.getUTCFullYear();
      let label = short(b);
      if (+a !== +b) {
        label = sameMonth ? `${a.getUTCDate()}–${label}`
          : `${short(a)}${newYear ? " " + a.getUTCFullYear() : ""} – ${label}`;
      }
      weeks.push({
        axis: short(a) + (wide ? " ’" + String(a.getUTCFullYear()).slice(-2) : ""),
        label: label + (wide ? " " + b.getUTCFullYear() : ""),
        full: label + " " + b.getUTCFullYear(),
        partial: +b - +a < 6 * day
      });
    }
    return {weeks, monday};
  }

  function prepare({data, modelIds, tagNames}) {
    const modelSet = new Set(modelIds.map(String));
    const tagSet = new Set(tagNames);
    const models = new Map(), tags = new Map();
    for (const m of data.models) {
      const id = String(m.model_id);
      if (modelSet.has(id)) models.set(id, {id, name: m.model_name, volume: 0, hits: 0});
    }
    for (const t of data.tags) {
      const id = t.tag_name;
      if (tagSet.has(id)) tags.set(id, {id, name: id, sentiment: t.sentiment, volume: 0, hits: 0});
    }
    if (!models.size || !tags.size) return null;
    const byModel = state.mode === "models", prefs = state[state.mode];
    const {weeks, monday} = weekDates(data.start, data.end);
    const inRange = row => row.day >= data.start && row.day <= data.end;
    const order = (a, b) => b.volume - a.volume || compareNames(a.name, b.name);
    const daily = data.daily.filter(row => inRange(row) && models.has(String(row.model_id)));
    for (const row of daily) models.get(String(row.model_id)).volume += row.tagged_reviews;
    const counts = data.tag_daily.filter(row => inRange(row)
      && models.has(String(row.model_id)) && tags.has(row.tag_name));
    for (const row of counts) tags.get(row.tag_name).volume += row.tag_count;

    const anchors = Array.from((byModel ? tags : models).values()).sort(order);
    const anchor = anchors.find(a => a.id === prefs.anchor)
      || (byModel && anchors.find(a => a.sentiment === "negative" && a.volume))
      || anchors[0];
    const candidates = byModel ? models : tags;
    const getSeries = row => byModel ? String(row.model_id) : row.tag_name;
    const relevant = counts.filter(row =>
      (byModel ? row.tag_name : String(row.model_id)) === anchor.id);
    for (const row of relevant) candidates.get(getSeries(row)).hits += row.tag_count;
    const options = Array.from(candidates.values()).sort((a, b) =>
      b.hits - a.hits || (byModel ? order(a, b) : compareNames(a.name, b.name)));
    const picked = (prefs.selected || []).map(id => candidates.get(id)).filter(Boolean);
    const automatic = options.slice(0, byModel || options.length <= maxLines ? maxLines : 4);
    const series = (picked.length ? picked : automatic).map((item, index) => ({
      ...item, color: palette[index], points: weeks.map(() => ({n: 0, d: 0})), n: 0, d: 0
    }));
    const byId = new Map(series.map(s => [s.id, s]));
    const weekIndex = row => Math.floor((Date.parse(row.day) - monday) / (7 * day));
    for (const row of daily) {
      const model = String(row.model_id);
      const add = line => {
        line.points[weekIndex(row)].d += row.tagged_reviews;
        line.d += row.tagged_reviews;
      };
      if (byModel && byId.has(model)) add(byId.get(model));
      if (!byModel && model === anchor.id) series.forEach(add);
    }
    for (const row of relevant) {
      const line = byId.get(getSeries(row));
      if (line) {
        line.points[weekIndex(row)].n += row.tag_count;
        line.n += row.tag_count;
      }
    }
    return {weeks, byModel, anchors, anchor, options, series};
  }

  function closeMenu(restore = false) {
    if (!openMenu) return;
    const {panel, trigger} = openMenu;
    panel.remove();
    trigger.setAttribute("aria-expanded", "false");
    if (restore) trigger.focus({preventScroll: true});
    openMenu = null;
  }

  function placeMenu() {
    if (!openMenu) return;
    const {trigger, panel} = openMenu;
    const r = trigger.getBoundingClientRect();
    const left = Math.max(12, Math.min(r.right - panel.offsetWidth, innerWidth - panel.offsetWidth - 12));
    panel.style.left = (left - r.left) + "px";
  }

  function showMenu(trigger, multi) {
    const toggle = openMenu?.trigger === trigger;
    closeMenu();
    if (toggle) return;
    const {byModel, anchors, anchor, options, series} = current;
    const isModel = multi ? byModel : !byModel;
    const pending = new Set(multi ? series.map(s => s.id) : [anchor.id]);
    // Keep the user's choices in view when reopening a long list. Preserve
    // positions while editing so toggling a row never moves it under the pointer.
    const list = (multi ? options : anchors).slice().sort((a, b) =>
      Number(pending.has(b.id)) - Number(pending.has(a.id)));
    const panel = document.createElement("div");
    panel.className = "tr-menu";
    panel.setAttribute("role", "group");
    const placeholder = isModel ? "Поиск модели" : "Поиск тега";
    panel.setAttribute("aria-label", placeholder);
    panel.innerHTML = `<label class="tr-search">${icon("search")}
        <input type="search" placeholder="${placeholder}" aria-label="${placeholder}" autocomplete="off">
      </label>
      ${multi ? '<div class="tr-menu-caption"><span></span><button type="button" data-clear>Снять все</button></div>' : ""}
      <div class="tr-options"></div>
      ${multi ? `<div class="tr-menu-end">
        <button type="button" data-top>Топ по частоте</button>
        <button type="button" data-apply>Применить</button>
      </div>` : ""}`;
    trigger.after(panel);
    trigger.setAttribute("aria-expanded", "true");
    openMenu = {panel, trigger};
    placeMenu();
    const search = panel.querySelector("input");
    const container = panel.querySelector(".tr-options");
    const prefs = state[state.mode];
    let shown = 60;
    const commit = (action) => {
      action();
      prefs.focus = null;
      state.page = 0;
      render(inputs);
      get(multi ? "[data-tr-series]" : "[data-tr-anchor]").focus({preventScroll: true});
    };
    function fill() {
      const query = normalized(search.value);
      const matches = list.map((item, i) => ({item, i}))
        .filter(({item}) => normalized(item.name + " " + item.id).includes(query));
      const oldScroll = container.scrollTop;
      container.innerHTML = matches.slice(0, shown).map(({item, i}) => {
        const selected = pending.has(item.id);
        const disabled = multi && !selected && pending.size >= maxLines;
        const sentiment = item.sentiment === "positive" ? "Хвалят" : "Критикуют";
        const extra = !isModel ? `<small class="tr-${item.sentiment === "positive" ? "pos" : "neg"}">${sentiment}</small>` : "";
        return `<button type="button" class="tr-option" data-index="${i}" aria-pressed="${selected}" ${disabled ? "disabled" : ""}>
          <span class="tr-mark">${selected ? icon("check") : ""}</span><span>${escape(item.name)}</span>${extra}</button>`;
      }).join("") || '<p class="tr-nothing">Совпадений нет</p>';
      if (shown < matches.length) container.insertAdjacentHTML("beforeend",
        `<button type="button" data-more>Ещё ${Math.min(60, matches.length - shown)}</button>`);
      container.scrollTop = oldScroll;
      if (multi) {
        panel.querySelector(".tr-menu-caption span").textContent = pending.size === maxLines
          ? "Все 5 линий заняты. Снимите одну" : `Выбрано ${pending.size} из ${maxLines} возможных`;
        panel.querySelector("[data-apply]").disabled = !pending.size;
      }
    }
    search.addEventListener("input", () => { shown = 60; container.scrollTop = 0; fill(); });
    panel.addEventListener("click", event => {
      const b = event.target.closest("button");
      if (!b || b.disabled) return;
      if (b.hasAttribute("data-index")) {
        const id = list[Number(b.dataset.index)].id;
        if (!multi) return commit(() => { prefs.anchor = id; });
        if (pending.has(id)) pending.delete(id);
        else if (pending.size < maxLines) pending.add(id);
        fill();
        container.querySelector(`[data-index="${b.dataset.index}"]`)?.focus({preventScroll: true});
      } else if (b.hasAttribute("data-more")) {
        shown += 60;
        fill();
      } else if (b.hasAttribute("data-clear")) {
        pending.clear();
        fill();
      } else if (b.hasAttribute("data-top")) {
        commit(() => { prefs.selected = null; });
      } else if (b.hasAttribute("data-apply") && pending.size) {
        commit(() => { prefs.selected = Array.from(pending); });
      }
    });
    panel.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu(true);
      } else if (event.key === "Enter" && event.target === search) {
        event.preventDefault();
        container.querySelector(".tr-option:enabled")?.click();
      } else if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        const buttons = Array.from(container.querySelectorAll("button:enabled"));
        const i = buttons.indexOf(document.activeElement);
        if (i === 0 && event.key === "ArrowUp") search.focus();
        else buttons[Math.max(0, i + (event.key === "ArrowDown" ? 1 : -1))]?.focus();
      }
    });
    fill();
    search.focus({preventScroll: true});
  }

  function scaleFor(series) {
    let peak = 0;
    for (const line of series) for (const p of line.points) peak = Math.max(peak, score(p));
    const share = state.metric === "share";
    if (peak === 0) peak = share ? 100 : 5;
    // Use readable tick steps instead of squeezing every percentage onto 0–100.
    const magnitude = 10 ** Math.floor(Math.log10(peak / 4));
    const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map(factor => factor * magnitude);
    const precise = n => Math.abs(Math.round(n) - n) < 1e-9;
    const step = Math.max(share ? 0.1 : 1,
      steps.find(n => n >= peak / 5 && precise(share ? n * 10 : n)) || magnitude * 10);
    const ticks = Math.max(1, Math.ceil(peak / step - 1e-9));
    return {ticks, max: ticks * step};
  }

  function highlight(index) {
    root.querySelectorAll(".tr-line, .tr-label").forEach(item => {
      const active = Number(item.dataset.line) === index;
      item.classList.toggle("tr-dim", index >= 0 && !active);
      item.classList.toggle("tr-active", active);
    });
    const top = get(".tr-line.tr-active");
    if (top) top.parentNode.append(top);
  }

  function draw() {
    const frame = get(".tr-plot");
    if (!frame || !frame.clientWidth) return;
    const {weeks, series} = current;
    const width = frame.clientWidth;
    const height = frame.clientHeight;
    const {ticks, max} = scaleFor(series);
    const share = state.metric === "share";
    const unit = value => share ? decimal.format(value) + "%" : int.format(value);
    const l = Math.max(40, unit(max).length * 8 + 12);
    const r = width - 13, b = height - 37, t = 17;
    const steps = weeks.length - 1;
    const x = i => steps ? l + i * (r - l) / steps : (l + r) / 2;
    const y = value => b - (b - t) * (value / max);
    const grid = [];
    for (let tick = 0; tick <= ticks; tick++) {
      const value = tick * max / ticks;
      const top = y(value);
      grid.push(`<text x="${l - 11}" y="${top + 4}" text-anchor="end">${unit(value)}</text>
        <path d="M${l} ${top} H${r}" class="tr-grid" ${tick ? 'stroke-dasharray="4 5"' : ""}/>`);
    }
    const labelWidth = weeks.some(w => w.axis.includes("’")) ? 108 : 77;
    const capacity = Math.max(1, Math.floor((r - l) / labelWidth) - 1);
    const intervals = steps <= capacity ? steps : Math.max(1, Math.floor(steps / Math.ceil(steps / capacity)));
    for (let i = 0; i <= intervals; i++) {
      const index = intervals ? Math.round(i / intervals * steps) : 0;
      const align = !intervals ? "middle" : i === 0 ? "start" : i === intervals ? "end" : "middle";
      grid.push(`<text x="${x(index)}" y="${b + 27}" text-anchor="${align}">${weeks[index].axis}</text>`);
    }
    const roomy = !steps || (r - l) / steps > 42;
    const lines = series.map((line, i) => {
      let path = "", markers = "";
      line.points.forEach((point, j) => {
        if (!point.d) return;
        const prev = line.points[j - 1]?.d, next = line.points[j + 1]?.d;
        const px = x(j).toFixed(2), py = y(score(point)).toFixed(2);
        path += (prev ? "L" : "M") + px + " " + py;
        if (roomy || !prev || !next) {
          markers += `<circle cx="${px}" cy="${py}" r="${roomy ? 3.7 : 3}" fill="${line.color}" stroke="#fff" stroke-width="1.5"/>`;
        }
      });
      return `<g data-line="${i}" class="tr-line">
        <path d="${path}" fill="none" stroke="${line.color}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>
        ${markers}</g>`;
    });
    frame.innerHTML = `<svg width="${width}" height="${height}" aria-hidden="true">
      ${grid.join("")}<g>${lines.join("")}</g><g class="tr-cursor"></g>
      </svg><div class="tr-tip" role="status" hidden></div>`;
    const focused = () => series.findIndex(s => s.id === state[state.mode].focus);
    highlight(focused());
    const cursor = get(".tr-cursor"), tip = get(".tr-tip");
    let pinned = null, week = null;
    function show(i) {
      if (week === i) return;
      week = i;
      tip.hidden = i == null;
      cursor.replaceChildren();
      if (i == null) return;
      const left = x(i);
      cursor.innerHTML = `<path d="M${left} ${t} V${b}" stroke="#91a0b7" stroke-dasharray="4 4"/>`
        + series.map(s => s.points[i].d ?
          `<circle cx="${left}" cy="${y(score(s.points[i]))}" r="5" stroke="#fff" stroke-width="2" fill="${s.color}"/>` : "").join("");
      const rows = series.map(s => {
        const p = s.points[i];
        return `<div class="tr-tip-row"><span class="tr-dot" style="--line:${s.color}"></span>
          <span>${escape(s.name)}</span><span class="tr-tip-num">${proportion(p)}</span>
          <b>${p.d ? decimal.format(100 * p.n / p.d) + "%" : "—"}</b></div>`;
      });
      tip.innerHTML = `<strong>${weeks[i].full}</strong>${rows.join("")}`;
      const fit = left + tip.offsetWidth + 20 < width ? left + 15 : left - tip.offsetWidth - 15;
      tip.style.left = Math.max(0, Math.min(width - tip.offsetWidth, fit)) + "px";
    }
    function nearest(event) {
      const local = event.clientX - frame.getBoundingClientRect().left;
      return Math.max(0, Math.min(steps, Math.round((local - l) / (r - l) * steps)));
    }
    frame.onpointermove = e => { if (pinned === null && e.pointerType !== "touch") show(nearest(e)); };
    frame.onpointerleave = () => { if (pinned === null) show(null); };
    frame.onclick = e => {
      pinned = pinned === nearest(e) ? null : nearest(e);
      show(pinned);
    };
    frame.onblur = () => { pinned = null; show(null); };
    frame.onkeydown = e => {
      if (e.key === "Escape") { pinned = null; show(null); return; }
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const forward = e.key === "ArrowRight";
      const pos = e.key === "End" ? steps : e.key === "Home" ? 0
        : week == null ? (forward ? 0 : steps) : week + (forward ? 1 : -1);
      pinned = Math.max(0, Math.min(steps, pos));
      show(pinned);
    };
  }

  function legend() {
    const prefs = state[state.mode];
    const {series} = current;
    const focus = () => series.findIndex(s => s.id === prefs.focus);
    get(".tr-legend").innerHTML = `<div class="tr-legend-caption">За весь период</div>`
      + series.map((s, i) => `<button type="button" data-line="${i}" class="tr-label"
        aria-pressed="${prefs.focus === s.id}" title="Выделить линию · ${escape(s.name)}" style="--line:${s.color}">
        <span class="tr-dot"></span>
        <span class="tr-name">${escape(s.name)}</span>
        <strong>${display(s)}</strong>
        <small>${proportion(s)}</small>
      </button>`).join("");
    root.querySelectorAll(".tr-label").forEach((btn, index) => {
      btn.onpointerenter = () => highlight(index);
      btn.onpointerleave = () => highlight(focus());
      btn.onfocus = () => highlight(index);
      btn.onblur = () => highlight(focus());
      btn.onclick = () => {
        prefs.focus = focus() === index ? null : series[index].id;
        root.querySelectorAll(".tr-label").forEach((item, i) =>
          item.setAttribute("aria-pressed", String(i === focus())));
        highlight(focus());
      };
    });
  }

  function table() {
    const {series, weeks} = current;
    const count = weeks.length;
    const pageCount = Math.ceil(count / pageSize);
    state.page = Math.min(state.page, pageCount - 1);
    const offset = pageSize * state.page;
    const upper = Math.min(count, offset + pageSize);
    const rows = [];
    const {max} = scaleFor(series);
    for (let i = offset; i < upper; i++) {
      const index = state.newest ? count - 1 - i : i;
      const w = weeks[index];
      const cells = series.map(s => {
        const p = s.points[index];
        const heat = Math.round(18 * score(p) / max);
        const title = p.d ? `${s.name} · ${proportion(p)}` : `${s.name} · нет размеченных отзывов`;
        return `<td style="--line:${s.color};--heat:${heat}%" title="${escape(title)}">
          <span class="tr-mobile"><span class="tr-dot"></span>${escape(s.name)}</span>
          <div class="tr-value"><strong>${display(p)}</strong>
          <span>${!p.d ? "Нет разметки" : state.metric === "share" ? proportion(p)
            : `Доля ${decimal.format(100 * p.n / p.d)}%`}</span></div>
        </td>`;
      });
      rows.push(`<tr><th scope="row" title="${w.full}">${w.label}${w.partial
        ? '<span class="tr-partial">Неполная неделя</span>' : ""}</th>${cells.join("")}</tr>`);
    }
    const headers = series.map(s =>
      `<th scope="col" style="--line:${s.color}"><span class="tr-dot"></span>${escape(s.name)}</th>`);
    const target = get(".tr-table");
    target.innerHTML = `<div class="tr-table-top">
      <h2>Данные по неделям</h2>
      <button type="button" data-order class="tr-sort">${icon("sort")}Сначала ${state.newest ? "новые" : "ранние"}</button>
    </div>
    <div class="tr-table-scroll" tabindex="0" role="region" aria-label="Недельные показатели">
      <table><thead><tr><th scope="col">Неделя</th>${headers.join("")}</tr></thead>
      <tbody>${rows.join("")}</tbody></table>
    </div>
    <div class="tr-table-foot">
      <span>Прочерк означает, что за неделю нет размеченных отзывов.</span>
      ${pageCount > 1 ? `<div class="tr-pages">
        <span>${offset + 1}–${upper} из ${count}</span>
        <button type="button" data-tr-page="-1" aria-label="Предыдущая страница" ${state.page ? "" : "disabled"}>${icon("back")}</button>
        <button type="button" data-tr-page="1" aria-label="Следующая страница" ${upper < count ? "" : "disabled"}>${icon("next")}</button>
      </div>` : ""}
    </div>`;
    get("[data-order]").onclick = () => { state.newest = !state.newest; state.page = 0; table(); };
    target.querySelectorAll("[data-tr-page]").forEach(btn => {
      btn.onclick = () => {
        state.page += Number(btn.dataset.trPage);
        table();
        if (target.getBoundingClientRect().top < 0) target.scrollIntoView({block: "start"});
      };
    });
  }

  function render({data, modelIds, tagNames, focusTag}) {
    root = document.getElementById("trend");
    if (!root || !data) return;
    closeMenu();
    resizeObserver?.disconnect();
    if (focusTag && tagNames.includes(focusTag)) {
      state.mode = "models";
      state.models = {...settings(), anchor: focusTag};
      state.page = 0;
    }
    if (inputs?.data.start !== data.start || inputs?.data.end !== data.end) state.page = 0;
    inputs = {data, modelIds, tagNames};
    current = prepare(inputs);
    if (!current) {
      root.innerHTML = `<div class="tr-card tr-empty">${icon("graph")}Выберите хотя бы одну модель и один тег в фильтрах.</div>`;
      return;
    }
    const {byModel, series, anchor, options} = current;
    const share = state.metric === "share";
    const hasData = series.some(s => s.d > 0);
    const noun = byModel ? "Модели" : "Теги";
    const subject = byModel ? "Тег" : "Модель";
    const title = share ? "Доля в размеченных отзывах" : "Отзывы с тегом";
    const explanation = byModel
      ? `Тег «${escape(anchor.name)}» по моделям за каждую неделю`
      : `Модель «${escape(anchor.name)}» по тегам за каждую неделю`;
    root.innerHTML = `<section class="tr-card" aria-label="Сравнение по неделям">
      <div class="tr-tools">
        <div class="tr-segment" role="group" aria-label="Вид сравнения">
          <button type="button" data-tr-mode="models" aria-pressed="${byModel}">${icon("models")}Сравнить модели</button>
          <button type="button" data-tr-mode="tags" aria-pressed="${!byModel}">${icon("tags")}Сравнить теги</button>
        </div>
        <div class="tr-filters">
          <div class="tr-picker">
            <button type="button" data-tr-anchor class="tr-select" aria-expanded="false">
              <span>${subject}</span><b>${escape(anchor.name)}</b>${icon("chevron")}</button>
          </div>
          <div class="tr-picker">
            <button type="button" data-tr-series class="tr-select" aria-expanded="false">
              <span>${noun}</span><b>${series.length} из ${int.format(options.length)}</b>${icon("chevron")}</button>
          </div>
        </div>
      </div>
      <div class="tr-heading">
        <div><h2>${title}</h2><p>${explanation}</p></div>
        <div class="tr-segment tr-units" role="group" aria-label="Показатель">
          <button type="button" data-tr-metric="share" aria-pressed="${share}">Доля, %</button>
          <button type="button" data-tr-metric="count" aria-pressed="${!share}">Количество</button>
        </div>
      </div>
      ${hasData ? `<div class="tr-body">
        <div class="tr-plot" tabindex="0" role="group"
          aria-label="${title}. Стрелки влево и вправо выбирают неделю. Все значения доступны в таблице ниже."></div>
        <div class="tr-legend"></div>
      </div>` : `<div class="tr-empty">${icon("graph")}Для выбранных моделей и дат нет размеченных отзывов.</div>`}
    </section>
    ${hasData ? '<section class="tr-card tr-table" aria-label="Данные по неделям"></section>' : ""}`;
    get("[data-tr-anchor]").onclick = e => showMenu(e.currentTarget, false);
    get("[data-tr-series]").onclick = e => showMenu(e.currentTarget, true);
    root.querySelectorAll("[data-tr-mode]").forEach(btn => {
      btn.onclick = () => {
        state.mode = btn.dataset.trMode;
        state.page = 0;
        render(inputs);
        get('[data-tr-mode][aria-pressed="true"]').focus({preventScroll: true});
      };
    });
    root.querySelectorAll("[data-tr-metric]").forEach(btn => {
      btn.onclick = () => {
        state.metric = btn.dataset.trMetric;
        render(inputs);
        get('[data-tr-metric][aria-pressed="true"]').focus({preventScroll: true});
      };
    });
    if (hasData) {
      legend();
      table();
      draw();
      resizeObserver ||= new ResizeObserver(draw);
      resizeObserver.observe(get(".tr-plot"));
    }
  }

  function dismiss(event) {
    if (openMenu && !openMenu.trigger.parentElement.contains(event.target)) closeMenu();
  }
  document.addEventListener("pointerdown", dismiss);
  document.addEventListener("focusin", dismiss);
  window.addEventListener("resize", placeMenu);
  window.TrendUI = {render};
})();
