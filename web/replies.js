(() => {
  "use strict";

  const root = document.getElementById("reply");
  const get = name => root.querySelector("#rpl-" + name);
  const pageSize = 25;
  const initialFilters = () => ({
    q: "", model_id: "", rating: "", status: "", content: "", answer: "unanswered",
    start: "", end: "", sort: "",
  });
  const scopes = {unanswered: "Без ответа", answered: "С ответом", all: "Все"};
  // Classification status is useful for inspection, never a trigger for automatic replies.
  const autoContent = [["text", "С текстом"], ["empty", "Без текста"], ["media", "С фото или видео"]];
  const scopeOf = answer => Object.hasOwn(scopes, answer) ? answer : "answered";
  const comparisonHint = "Ответ в WB отличается от сохранённого черновика или черновика нет. WB не указывает, где создан ответ.";
  let calendar;
  const state = {
    initialized: false, canEdit: false, models: [], filters: initialFilters(), offset: 0,
    rows: [], total: 0, more: false, selected: null, dirty: false, writing: false,
    request: 0, loading: false, updatedAt: 0, settingsDirty: false, settingsSaving: false, settingsRequest: 0,
  };
  const fmt = new Intl.NumberFormat("ru-RU");
  const date = new Intl.DateTimeFormat("ru-RU", {
    day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Moscow",
  });
  const time = new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow",
  });
  const dayOf = value => value ? date.format(new Date(value)).replace(" г.", "") : "";
  const shortDate = value => value ? dayOf(value) + " · " + time.format(new Date(value)) : "";
  const escape = value => String(value ?? "").replace(/[&<>"']/g, ch =>
    ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[ch]);
  const normalize = value => String(value).toLowerCase().replaceAll("ё", "е").trim();
  const paths = {
    bookmark: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z"/>',
    trash: '<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
    sort: '<path d="M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4"/>',
    filter: '<path d="M3 5h18M6 12h12M9 19h6"/>',
    tag: '<path d="M3 4a1 1 0 0 1 1-1h8l9 9a1 1 0 0 1 0 1.4L13.4 21a1 1 0 0 1-1.4 0l-9-9Z"/><circle cx="8" cy="8" r="1.3"/>',
    photo: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="1.6"/><path d="m6 20 8-8a2 2 0 0 1 3 0l4 4"/>',
    video: '<rect x="3" y="5" width="13" height="14" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',
    search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    prev: '<path d="m15 6-6 6 6 6"/>',
    next: '<path d="m9 6 6 6-6 6"/>',
    close: '<path d="M6 6l12 12M6 18 18 6"/>',
    settings: '<path d="M4 7h3m6 0h7M4 17h7m6 0h3"/><circle cx="10" cy="7" r="3"/><circle cx="14" cy="17" r="3"/>',
    check: '<path d="m4 12 5 5L20 6"/>',
    reload: '<path d="M20 11a8 8 0 0 0-14-5L3 9m0-6v6h6m-5 4a8 8 0 0 0 14 5l3-3m0 6v-6h-6"/>',
    star: '<path d="m12 2 3.1 6.45 7.05 1.02-5.1 4.98 1.2 7.05L12 18.16 5.75 21.5l1.2-7.05-5.1-4.98L8.9 8.45Z"/>',
    sparkle: '<path d="M9.5 5.5c1.3 6.4 2.1 7.2 8.5 8.5-6.4 1.3-7.2 2.1-8.5 8.5C8.2 16.1 7.4 15.3 1 14c6.4-1.3 7.2-2.1 8.5-8.5ZM18 1v7m-3.5-3.5h7"/>',
    copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
    message: '<path d="M21 14a4 4 0 0 1-4 4H9l-6 4V6a3 3 0 0 1 3-3h11a4 4 0 0 1 4 4Z"/><path d="M8 9h8m-8 4h5"/>',
    box: '<path d="m12 3 9 4.5v9L12 21l-9-4.5v-9Zm0 9L3 7.5M12 12l9-4.5M12 12v9M7.5 5.25l9 4.5"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4v-.1"/>',
    save: '<path d="M4 3h12l5 5v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm3 18v-8h10v8M7 3v5h8V3"/>',
  };
  const icon = name => `<svg class="rpl-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
  const iconButton = (id, glyph, title) => `<button type="button" id="rpl-${id}" class="rpl-btn rpl-icon-btn" aria-label="${title}" title="${title}">${icon(glyph)}</button>`;
  const spinner = '<span class="rpl-spinner" aria-hidden="true"></span>';

  async function api(path, method = "GET", payload) {
    const response = await fetch(path, {
      method, cache: "no-store",
      ...(payload && {headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload)}),
    }).catch(() => { throw new Error("Нет связи с сервером. Проверьте подключение."); });
    const result = await response.json().catch(() => null);
    if (response.status === 401) {
      if (!hasChanges()) location.replace("/login");
      throw new Error("Время сессии истекло. Скопируйте изменения и войдите снова.");
    }
    if (!response.ok || !result) {
      const error = new Error(typeof result?.detail === "string" ? result.detail : "Не удалось выполнить запрос. Попробуйте ещё раз.");
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function message(id, text, error = false) {
    const target = get(id);
    target.textContent = text;
    target.hidden = !text;
    target.classList.toggle("rpl-error", error);
  }
  const hasChanges = () => state.dirty || state.settingsDirty || state.writing || state.settingsSaving;
  function canMove() {
    return !state.writing && (!state.dirty || confirm("Оставить изменения черновика без сохранения?"));
  }
  function dismissMenu(restore = false) {
    const menu = root.querySelector(".rpl-picker:not([hidden])");
    if (!menu) return;
    menu.hidden = true;
    const toggle = menu.previousElementSibling;
    toggle.setAttribute("aria-expanded", "false");
    if (restore) toggle.focus();
  }
  const pickers = {
    model_id: {label: "Все модели", search: "Найти модель", values: () =>
      state.models.map(m => [String(m.model_id), m.model_name])},
    rating: {label: "Все оценки", search: "Найти оценку", values: () =>
      [["5", "5 звёзд"], ["4", "4 звезды"], ["3", "3 звезды"], ["2", "2 звезды"], ["1", "1 звезда"]]},
    status: {label: "Черновики", search: "Найти статус черновика", reset: "Любой статус", values: () =>
      [["new", "Без черновика"], ["draft", "С черновиком"], ["review", "На проверку"]]},
    content: {label: "Содержание", search: "Найти тип отзыва", reset: "Любое содержание", values: () =>
      [...autoContent, ["untagged", "Текст без тегов"]]},
    sort: {label: "Сначала новые", search: "Найти сортировку", values: () =>
      [["oldest", "Сначала старые"], ["low", "Сначала низкие оценки"], ["high", "Сначала высокие оценки"]]},
    answer: {label: "Сверка с WB", search: "Найти статус WB", reset: "Любой ответ", values: () => [
      ["external", "Без совпадения"], ["matched", "Совпадает с черновиком"],
      ["published", "Ответ на WB"], ["rejected", "Отклонён WB"],
    ]},
  };

  function pickerValue(key) {
    const value = state.filters[key];
    return key === "answer" && Object.hasOwn(scopes, value) ? "" : value;
  }
  function applyChoice(key, value) {
    const filters = state.filters;
    if (key === "answer") value ||= "answered";
    if (filters[key] === value || !canMove()) return;
    filters[key] = value;
    // A review that already has a WB answer is outside the draft review queue.
    if (key === "answer" && scopeOf(value) === "answered" && filters.status === "review") filters.status = "";
    if (key === "status" && value === "review" && scopeOf(filters.answer) === "answered") filters.answer = "unanswered";
    changeQueue();
  }
  function updatePickers() {
    const filters = state.filters, defaults = initialFilters();
    const scope = scopeOf(filters.answer);
    get("scopes").querySelectorAll("button").forEach(button =>
      button.setAttribute("aria-pressed", String(button.dataset.scope === scope)));
    for (const [key, config] of Object.entries(pickers)) {
      const value = pickerValue(key), toggle = get(key);
      const text = config.values().find(([id]) => id === value)?.[1] || value || config.label;
      toggle.querySelector("span").textContent = text;
      toggle.classList.toggle("rpl-filtered", !!value);
      toggle.title = text;
    }
    get("reset").hidden = Object.entries(filters).every(([key, value]) => value === defaults[key]);
    const count = [filters.model_id, filters.status, filters.rating, filters.content, filters.start || filters.end].filter(Boolean).length;
    get("expand").classList.toggle("rpl-filtered", count > 0);
    get("expand").querySelector("span").textContent = count ? "Фильтры · " + count : "Фильтры";
    get("queue-title").textContent = scope === "all" ? "Отзывы" : scopes[scope];
    const hint = filters.answer === "external" ? comparisonHint :
      filters.answer === "matched" ? "Текст ответа в WB совпадает с черновиком. Это не указывает, где был отправлен ответ." : "";
    get("match-hint").textContent = hint;
    get("match-hint").hidden = !hint;
  }
  function createPicker(key, config) {
    const toggle = get(key), menu = get(key + "-menu"), search = menu.querySelector("input");
    function options() {
      const needle = normalize(search.value);
      const choices = [["", config.reset || config.label], ...config.values()]
        .filter(([id, name]) => normalize(name).includes(needle) || normalize(id).includes(needle));
      menu.lastElementChild.innerHTML = choices.length ? choices.map(([value, name]) => {
        const current = value === pickerValue(key) && (key !== "answer" || scopeOf(state.filters.answer) === "answered");
        return `<button type="button" data-value="${escape(value)}" aria-pressed="${current}">
          <span>${escape(name)}</span>${current ? icon("check") : ""}</button>`;
      }).join("") : '<p class="rpl-note">Нет совпадений</p>';
    }
    toggle.addEventListener("click", () => {
      const show = menu.hidden;
      dismissMenu();
      if (!show) return;
      toggle.setAttribute("aria-expanded", "true");
      menu.hidden = false;
      menu.classList.remove("rpl-align-end");
      if (menu.getBoundingClientRect().right > window.innerWidth - 12) menu.classList.add("rpl-align-end");
      search.value = "";
      options();
      search.focus();
    });
    search.addEventListener("input", options);
    search.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); menu.querySelector("button")?.click(); }
      if (e.key === "ArrowDown") { e.preventDefault(); menu.querySelector("button")?.focus(); }
    });
    menu.addEventListener("click", e => {
      const item = e.target.closest("button[data-value]");
      if (!item) return;
      dismissMenu(true);
      applyChoice(key, item.dataset.value);
    });
    toggle.parentElement.addEventListener("focusout", e => {
      if (!menu.hidden && !toggle.parentElement.contains(e.relatedTarget)) dismissMenu();
    });
  }

  function filterButton(key) {
    const config = pickers[key];
    return `<div class="rpl-filter rpl-filter-${key}">
      <button type="button" class="rpl-btn rpl-toggle" id="rpl-${key}" aria-expanded="false" aria-controls="rpl-${key}-menu">
        ${key === "sort" ? icon("sort") : ""}<span>${config.label}</span>${icon("chevron")}
      </button>
      <div id="rpl-${key}-menu" class="rpl-picker" hidden>
        <label class="rpl-search">${icon("search")}<input type="search" placeholder="${config.search}" aria-label="${config.search}"></label>
        <div class="rpl-options"></div>
      </div>
    </div>`;
  }

  let searchTimer;
  function initialize() {
    root.innerHTML = `
      <div class="rpl-toolbar" aria-label="Фильтры отзывов">
        <div class="rpl-main-filters">
          <div id="rpl-scopes" role="group" aria-label="Наличие ответа в Wildberries">
            ${Object.entries(scopes).map(([scope, title]) =>
              `<button type="button" data-scope="${scope}">${title}</button>`).join("")}
          </div>
          ${filterButton("answer")}
          <button type="button" class="rpl-link" id="rpl-reset" hidden>Сбросить</button>
          ${filterButton("sort")}
          <button type="button" id="rpl-settings" class="rpl-btn rpl-settings-open" aria-label="Настройки ответов" title="Настройки ответов" hidden>${icon("settings")}<span>Настройки</span></button>
        </div>
        <div class="rpl-secondary-filters">
          <label class="rpl-search">${icon("search")}
            <input id="rpl-search" type="search" placeholder="Отзыв, ответ, артикул…" maxlength="160" aria-label="Поиск по отзыву, ответу, черновику, артикулу или модели">
          </label>
          <button type="button" id="rpl-expand" aria-expanded="false" aria-controls="rpl-extra" class="rpl-btn">${icon("filter")}<span>Фильтры</span></button>
          <div id="rpl-extra">
            <div class="rpl-calendar"><button type="button" id="rpl-calendar" class="rpl-btn rpl-toggle" aria-label="Период отзывов по Москве">Все даты</button></div>
            ${["model_id", "rating", "status", "content"].map(filterButton).join("")}
          </div>
        </div>
        <p id="rpl-match-hint" class="rpl-note" hidden></p>
      </div>
      <div id="rpl-load-status" class="rpl-notice" role="status" hidden></div>
      <div id="rpl-layout" class="rpl-layout">
        <div class="rpl-panel rpl-sidebar">
          <div class="rpl-list-header">
            <h2 id="rpl-queue-title">Без ответа</h2><span id="rpl-count" class="rpl-count">—</span>
            ${iconButton("reload", "reload", "Обновить список")}
          </div>
          <div id="rpl-queue" aria-labelledby="rpl-queue-title"></div>
          <div class="rpl-paging">
            <span id="rpl-page" aria-live="polite"></span>
            ${iconButton("prev", "prev", "Предыдущая страница")}
            ${iconButton("next", "next", "Следующая страница")}
          </div>
        </div>
        <div class="rpl-panel" id="rpl-detail"></div>
      </div>
      <dialog id="rpl-dialog" aria-labelledby="rpl-settings-title"></dialog>`;
    for (const [key, config] of Object.entries(pickers)) createPicker(key, config);
    get("scopes").onclick = e => {
      const button = e.target.closest("[data-scope]");
      if (button) applyChoice("answer", button.dataset.scope);
    };
    get("expand").onclick = e => {
      const button = e.currentTarget;
      button.setAttribute("aria-expanded", String(button.getAttribute("aria-expanded") !== "true"));
    };
    calendar = window.replyCalendar(get("calendar"), (start, end) => {
      if (start === state.filters.start && end === state.filters.end) return;
      if (!canMove()) { calendar.sync(state.filters.start, state.filters.end); return; }
      state.filters.start = start;
      state.filters.end = end;
      calendar.sync(start, end);
      changeQueue();
    });
    calendar.sync("", "");
    document.addEventListener("pointerdown", e => {
      if (!e.target.closest(".rpl-filter")) dismissMenu();
    });
    root.addEventListener("keydown", e => {
      if (e.key === "Escape" && !get("dialog").open) dismissMenu(true);
    });
    const search = get("search");
    function useSearch() {
      clearTimeout(searchTimer);
      if (state.filters.q === search.value.trim()) return;
      if (!canMove()) { search.value = state.filters.q; return; }
      state.filters.q = search.value.trim();
      changeQueue();
    }
    search.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(useSearch, 350);
    });
    search.addEventListener("keydown", e => { if (e.key === "Enter") useSearch(); });
    get("reset").onclick = () => {
      if (!canMove()) return;
      clearTimeout(searchTimer);
      state.filters = initialFilters();
      search.value = "";
      calendar.sync("", "");
      changeQueue();
    };
    get("reload").onclick = () => { if (canMove()) changeQueue(state.offset, true); };
    get("prev").onclick = () => { if (canMove()) changeQueue(Math.max(0, state.offset - pageSize)); };
    get("next").onclick = () => { if (canMove()) changeQueue(state.offset + pageSize); };
    get("settings").onclick = openSettings;
    get("dialog").addEventListener("cancel", e => { e.preventDefault(); closeSettings(); });
    get("queue").addEventListener("click", e => {
      const row = e.target.closest("button[data-review]");
      if (!row) return;
      const item = state.rows[Number(row.dataset.review)];
      if (item && item !== state.selected) {
        if (!canMove()) return;
        state.dirty = false;
        state.selected = item;
        for (const button of get("queue").querySelectorAll("button[data-review]")) {
          button.setAttribute("aria-pressed", String(button === row));
        }
        renderDetail();
      }
      get("layout").classList.add("rpl-show-detail");
      if (window.matchMedia("(max-width: 760px)").matches) get("detail").scrollIntoView({block: "nearest"});
    });
    window.addEventListener("beforeunload", e => {
      if (hasChanges()) { e.preventDefault(); e.returnValue = true; }
    });
    document.addEventListener("submit", e => {
      if (e.target.matches('form[action="/logout"]') && hasChanges()) {
        if (state.settingsSaving || !canMove()) { e.preventDefault(); return; }
        state.dirty = false;
      }
    });
    state.initialized = true;
  }

  function changeQueue(offset = 0, keep = false) {
    state.dirty = false;
    state.offset = offset;
    if (!keep) {
      state.selected = null;
      get("layout").classList.remove("rpl-show-detail");
    }
    updatePickers();
    loadQueue(true);
  }

  async function loadQueue(manual = false, pinned = null) {
    if (state.writing || state.dirty || (state.loading && !manual)) return;
    const request = ++state.request;
    state.loading = true;
    const params = new URLSearchParams({offset: String(state.offset)});
    for (const [key, value] of Object.entries(state.filters)) if (value) params.set(key, value);
    const panel = get("layout");
    if (manual) {
      panel.inert = true;
      panel.setAttribute("aria-busy", "true");
      message("load-status", "");
      if (!state.selected) {
        get("queue").innerHTML = `<div class="rpl-empty">${spinner}Загружаем отзывы…</div>`;
        get("detail").replaceChildren();
      }
    }
    try {
      const data = await api("/api/replies?" + params);
      if (request !== state.request || state.dirty || state.writing) return;
      if (state.offset && !data.reviews.length && Number.isInteger(data.total)) {
        state.offset = Math.max(0, Math.floor((data.total - 1) / pageSize) * pageSize);
        return loadQueue(true, pinned);
      }
      const previous = state.selected;
      state.updatedAt = Date.now();
      state.canEdit = data.can_edit === true;
      get("settings").hidden = !state.canEdit;
      if (!state.canEdit && get("dialog").open) get("dialog").close();
      state.rows = data.reviews;
      state.total = data.total;
      state.more = data.has_more;
      state.selected = state.rows.find(r => r.feedback_id === previous?.feedback_id) || pinned || state.rows[0] || null;
      if (!state.selected) panel.classList.remove("rpl-show-detail");
      message("load-status", "");
      renderList();
      if (manual && !pinned) get("queue").scrollTop = 0;
      if (!manual && state.selected && previous?.feedback_id === state.selected.feedback_id &&
          JSON.stringify(previous) === JSON.stringify(state.selected) &&
          (state.selected.has_answer || get("body")?.readOnly === !state.canEdit)) {
        state.rows[state.rows.indexOf(state.selected)] = previous;
        state.selected = previous;
      } else {
        renderDetail();
        if (pinned && state.selected === pinned) message("draft-status", "Черновик сохранён. Отзыв больше не подходит под выбранный фильтр.");
      }
    } catch (error) {
      if (request !== state.request) return;
      if (manual && !state.selected) {
        state.rows = []; state.total = 0; state.more = false;
        renderList(); renderDetail();
      }
      message("load-status", error.message + " Нажмите «Обновить список».", true);
    } finally {
      if (request === state.request) {
        state.loading = false;
        panel.inert = false;
        panel.removeAttribute("aria-busy");
      }
    }
  }

  function statusOf(row) {
    if (row.has_answer && row.answer_state === "rejectedAntispam") return ["rejected", "Отклонён WB"];
    if (row.has_answer) return ["answered", "Ответ на WB"];
    if (row.settings_changed) return ["review", "Обновить ответ"];
    if (row.stale || row.needs_review) return ["review", row.stale ? "Обновлён" : "На проверку"];
    return row.body ? ["draft", "Черновик"] : ["new", "Новый"];
  }

  function attachments(row) {
    const tags = [];
    if (row.has_photo) tags.push("Фото");
    if (row.has_video) tags.push("Видео");
    return tags;
  }

  function reviewLabels(row) {
    const media = attachments(row).map(label =>
      `<span>${icon(label === "Фото" ? "photo" : "video")}${label}</span>`);
    const labels = row.has_text === false || row.service_tag
      ? [row.service_tag || "Без текста"]
      : row.classification_complete === false ? ["В очереди на разметку"]
      : row.tag_names?.length ? row.tag_names : row.classification_complete ? ["Текст без тегов"] : [];
    const topics = labels.map(label =>
      `<span class="rpl-topic">${icon("tag")}${escape(label)}</span>`);
    if (!media.length && !topics.length) return "";
    return `<div class="rpl-media" role="group" aria-label="Вложения и теги отзыва">${media.join("")}${topics.join("")}</div>`;
  }

  function renderList() {
    const {rows, selected, total, offset, more} = state;
    get("count").textContent = Number.isInteger(total) ? fmt.format(total) : "—";
    get("queue").innerHTML = rows.map((row, i) => {
      const [kind, status] = statusOf(row);
      const media = attachments(row);
      return `<button type="button" class="rpl-row" data-review="${i}" aria-pressed="${selected?.feedback_id === row.feedback_id}">
        <span class="rpl-row-title"><strong>${escape(row.model_name)}</strong>
          ${media.length ? `<span class="rpl-attachments" aria-label="${media.join(", ")}" title="${media.join(", ")}">${row.has_photo ? icon("photo") : ""}${row.has_video ? icon("video") : ""}</span>` : ""}
          <span class="rpl-rating">${icon("star")}${escape(row.rating || "—")}</span>
        </span>
        <span class="rpl-snippet">${escape([row.review_text, row.pros, row.cons].find(s => s?.trim()) || "Без текста")}</span>
        <span class="rpl-row-meta"><span class="rpl-status rpl-${kind}">${status}</span>
          <span>${shortDate(row.created_at)}</span></span>
      </button>`;
    }).join("") || `<div class="rpl-empty">${icon("search")}Нет подходящих отзывов</div>`;
    get("page").textContent = rows.length ? `${fmt.format(offset + 1)}–${fmt.format(offset + rows.length)}` +
      (Number.isInteger(total) ? " из " + fmt.format(total) : "") : "Нет отзывов";
    get("prev").disabled = !offset;
    get("next").disabled = !more;
  }

  function answerCard(row) {
    const rejected = row.answer_state === "rejectedAntispam";
    const status = rejected ? "Отклонён WB" : row.answer_state === "wbRu" ? "Ответ на WB" : row.answer_state;
    const comparison = row.draft_matches ? "Совпадает с черновиком" :
      row.body ? "Отличается от черновика" : "Нет сохранённого черновика";
    return `<div class="rpl-editor rpl-answer-card">
      <div class="rpl-editor-title">
        <h2>Ответ продавца</h2>
        ${status ? `<span class="rpl-status ${rejected ? "rpl-rejected" : "rpl-answered"}">${escape(status)}</span>` : ""}
      </div>
      <p class="rpl-answer-text">${escape(row.answer_text || "Текст ответа недоступен.")}</p>
      <p class="rpl-comparison">${icon(row.draft_matches ? "check" : "message")}${comparison}</p>
      ${state.filters.answer === "external" || state.filters.answer === "matched" ? "" :
        '<p class="rpl-note">WB не указывает, где создан ответ.</p>'}
      ${row.body && !row.draft_matches ? `
        <details class="rpl-local-draft">
          <summary>Сохранённый черновик</summary>
          <p>${escape(row.body)}</p>
          ${row.updated_at ? `<span class="rpl-note">${shortDate(row.updated_at)} МСК</span>` : ""}
        </details>` : ""}
      ${exampleButton(row)}
      <p id="rpl-draft-status" class="rpl-notice" role="status" hidden></p>
    </div>`;
  }

  function exampleButton(row) {
    if (!state.canEdit) return "";
    const usable = row.has_answer ? row.answer_state === "wbRu" && row.answer_text : row.body && !row.stale;
    if (!usable && !row.example_source) return "";
    const chosen = !!row.example_source;
    const hint = chosen ? "Удалить ответ из выбранных примеров" :
      row.has_answer ? "Дать этому ответу приоритет при подборе примеров" : "Использовать сохранённый вариант как пример";
    return `<button type="button" class="rpl-link" id="rpl-example" aria-pressed="${chosen}" title="${hint}">
      ${icon("bookmark")}${chosen ? "Убрать из примеров" : "В примеры"}</button>`;
  }

  async function setExample(id, payload) {
    const result = await api("/api/reply-examples/" + encodeURIComponent(id), "PUT", payload);
    const source = payload.source === "remove" ? null : payload.source;
    for (const row of [...state.rows, state.selected]) {
      if (row?.feedback_id === id) row.example_source = source;
    }
    return result.examples;
  }

  function bindExample(row) {
    const button = get("example");
    if (!button) return;
    button.onclick = async () => {
      if (!state.canEdit || state.dirty || state.writing || row !== state.selected) return;
      const remove = !!row.example_source;
      const payload = remove ? {source: "remove"} : {
        source: row.has_answer ? "wb" : "draft", body: row.has_answer ? row.answer_text : row.body,
        revision: row.revision, input_hash: row.input_hash,
      };
      state.writing = "example";
      state.request++;
      state.loading = false;
      get("layout").inert = root.querySelector(".rpl-toolbar").inert = true;
      button.innerHTML = spinner + "Сохраняем…";
      let text, error = false;
      try {
        await setExample(row.feedback_id, payload);
        text = remove ? "Ответ удалён из выбранных примеров." : "Пример сохранён. Режим обучения можно выбрать в настройках.";
      } catch (err) {
        error = true;
        text = err.message;
      } finally {
        state.writing = false;
        get("layout").inert = root.querySelector(".rpl-toolbar").inert = false;
        renderDetail();
        message("draft-status", text, error);
      }
    };
  }

  function renderDetail() {
    const row = state.selected, detail = get("detail");
    if (!row) {
      detail.innerHTML = `<div class="rpl-empty">${icon("message")}Здесь появится выбранный отзыв</div>`;
      return;
    }
    const fields = [["review_text", "Отзыв"], ["pros", "Достоинства"], ["cons", "Недостатки"]]
      .filter(([key]) => row[key]?.trim()).map(([key, name]) =>
        `<div class="rpl-field"><h3>${name}</h3><p>${escape(row[key])}</p></div>`).join("");
    const warning = row.stale ? "Покупатель изменил отзыв. Сверьте ответ с новым текстом." :
      row.settings_changed ? "Этот черновик создан до изменения настроек ИИ." :
      row.from_template ? "Заготовка по шаблону. Проверьте и дополните её перед отправкой." :
      row.needs_review ? "Перед отправкой проверьте ответ вручную." : "";
    const source = `
      <div class="rpl-source">
        <button type="button" id="rpl-back" class="rpl-link">${icon("prev")}К списку</button>
        <div class="rpl-review-header">
          <div class="rpl-review-id"><span class="rpl-product-icon">${icon("box")}</span>
            <div><h2>${escape(row.product_name || row.model_name)}</h2>
              <p class="rpl-note">${escape(row.model_name)} · Артикул ${escape(row.nm_id)}</p></div>
          </div>
          <div class="rpl-review-time">
            <span class="rpl-stars" role="img" aria-label="Оценка ${escape(row.rating ?? "не указана")} из 5">
              ${Array.from({length: 5}, (_, i) => `<span class="${i < row.rating ? "rpl-filled" : ""}">${icon("star")}</span>`).join("")}
            </span>
            <span class="rpl-note">${shortDate(row.created_at)} МСК</span>
          </div>
        </div>
        ${fields}
        ${reviewLabels(row)}
      </div>`;
    if (row.has_answer) {
      detail.innerHTML = source + answerCard(row);
      get("back").onclick = () => get("layout").classList.remove("rpl-show-detail");
      bindExample(row);
      return;
    }
    detail.innerHTML = source + `
      <div class="rpl-editor">
        <div class="rpl-editor-title">
          <h2><label for="rpl-body">Черновик ответа</label></h2>
          ${exampleButton(row)}
        </div>
        ${warning ? `<p class="rpl-warning">${icon("alert")}${warning}</p>` : ""}
        <div class="rpl-input-box">
          <textarea id="rpl-body" rows="5" maxlength="3000" ${state.canEdit ? "" : "readonly"}
            placeholder="${state.canEdit ? "Напишите ответ или создайте черновик с помощью ИИ" : "Для этого отзыва пока нет черновика."}"></textarea>
          <div class="rpl-counter"><span id="rpl-state"></span><span id="rpl-length"></span></div>
        </div>
        <div class="rpl-actions">
          ${state.canEdit ? `<button type="button" id="rpl-generate" class="rpl-btn rpl-primary"></button>
            <button type="button" id="rpl-save" class="rpl-btn"></button>` : ""}
          <button type="button" class="rpl-btn" id="rpl-copy">${icon("copy")}Скопировать</button>
        </div>
        <p class="rpl-note rpl-disclaimer">${state.canEdit
          ? "Вручную сохранённые черновики не публикуются автоматически."
          : "Доступ для чтения. Готовый ответ можно скопировать."}</p>
        <p id="rpl-draft-status" class="rpl-notice" role="status" hidden></p>
      </div>`;
    const editor = get("body"), copy = get("copy"), save = get("save"), generate = get("generate");
    editor.value = row.body || "";
    bindExample(row);
    get("back").onclick = () => get("layout").classList.remove("rpl-show-detail");
    function controls() {
      const empty = !editor.value.trim();
      editor.readOnly = state.writing || !state.canEdit;
      if (get("example")) get("example").disabled = !!state.writing || state.dirty;
      copy.disabled = empty || state.writing;
      get("length").textContent = fmt.format(editor.value.length) + " / 3 000";
      get("state").textContent = state.dirty ? "Не сохранено" :
        (row.updated_at ? "Сохранено · " + shortDate(row.updated_at) : "");
      if (save && generate) {
        save.disabled = state.writing || !state.dirty || empty;
        generate.disabled = state.writing;
        generate.innerHTML = state.writing === "generate" ? spinner + "Создаём ответ…" :
          icon("sparkle") + (row.body ? "Новый вариант" : "Создать с ИИ");
        save.innerHTML = state.writing === "save" ? spinner + "Сохраняем…" : icon("save") + "Сохранить";
      }
      get("settings").disabled = !!state.writing;
      root.querySelector(".rpl-toolbar").inert = !!state.writing;
      root.querySelector(".rpl-sidebar").inert = !!state.writing;
      get("back").disabled = !!state.writing;
    }
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(editor.value);
        if (state.selected === row) message("draft-status", "Текст скопирован.");
      } catch {
        editor.focus(); editor.select();
        message("draft-status", "Текст выделен. Скопируйте его вручную.");
      }
    };
    async function submit(body) {
      if (row.has_answer || !state.canEdit || state.writing || (body === null && !canMove())) return;
      // Discard replies from a background refresh started before this write.
      state.request++;
      state.loading = false;
      state.writing = body === null ? "generate" : "save";
      const oldStatus = statusOf(row)[0];
      controls();
      message("draft-status", "");
      try {
        const saved = await api("/api/replies/" + encodeURIComponent(row.feedback_id) + "/draft", "POST", {
          revision: row.revision, source_hash: row.input_hash, body,
        });
        if (saved.body !== row.body) row.example_source = null;
        Object.assign(row, saved, {stale: false, settings_changed: false});
        state.dirty = false;
      } catch (error) {
        message("draft-status", error.message, true);
        return;
      } finally {
        state.writing = false;
        controls();
      }
      renderList();
      renderDetail();
      message("draft-status", "Черновик сохранён.");
      if (state.filters.status && oldStatus !== statusOf(row)[0]) loadQueue(true, row);
    }
    if (state.canEdit) {
      generate.onclick = () => submit(null);
      save.onclick = () => submit(editor.value.trim());
      editor.oninput = () => {
        state.dirty = editor.value !== (row.body || "");
        message("draft-status", "");
        controls();
      };
    }
    controls();
  }

  function closeSettings() {
    if (state.settingsSaving || (state.settingsDirty && !confirm("Закрыть настройки без сохранения изменений?"))) return;
    state.settingsDirty = false;
    state.settingsRequest++;
    if (get("token")) get("token").value = "";
    get("dialog").close();
  }
  async function openSettings() {
    if (!state.canEdit || state.writing || state.settingsSaving) return;
    const dialog = get("dialog"), request = ++state.settingsRequest;
    dialog.innerHTML = `
      <div class="rpl-dialog-title">
        <div><h2 id="rpl-settings-title">Настройки ответов</h2>
          <p class="rpl-note">Изменения применяются к новым черновикам.</p></div>
        ${iconButton("close", "close", "Закрыть настройки")}
      </div>
      <div id="rpl-settings-body"><div class="rpl-empty">${spinner}Загружаем настройки…</div></div>`;
    get("close").onclick = closeSettings;
    if (!dialog.open) dialog.showModal();
    try {
      const data = await api("/api/reply-settings");
      if (request === state.settingsRequest && dialog.open && state.canEdit) renderSettings(data);
    } catch (error) {
      if (request !== state.settingsRequest) return;
      get("settings-body").innerHTML = `<div class="rpl-empty">${escape(error.message)}
          <button type="button" id="rpl-try" class="rpl-btn">Попробовать снова</button></div>`;
      get("try").onclick = openSettings;
    }
  }
  const learningModes = [
    ["off", "Выключено", "Использовать правила и промпт без примеров из ваших ответов."],
    ["selected", "Только выбранные мной", "Учитывать ответы и черновики, которые вы отметили кнопкой «В примеры»."],
    ["published", "Выбранные и опубликованные в WB", "Подбирать также похожие отзывы с ответами на WB. Выбранные вручную примеры имеют приоритет."],
  ];
  function automationSettings() {
    return `
      <label class="rpl-switch rpl-auto-switch">
        <span>Готовить черновики автоматически</span>
        <input type="checkbox" role="switch" id="rpl-auto-enabled">
      </label>
      <p class="rpl-description">ИИ создаёт черновики для новых отзывов, поступивших после включения. Запросы оплачивает владелец ключа OpenAI.</p>
      <label class="rpl-switch">
        <span>Публиковать на WB автоматически</span>
        <input type="checkbox" role="switch" id="rpl-auto-publish" aria-describedby="rpl-publish-reason" disabled>
      </label>
      <p class="rpl-description">Только для новых отзывов по выбранным правилам. Ответы, требующие проверки, останутся в черновиках.</p>
      <p class="rpl-info">${icon("alert")}<span id="rpl-publish-reason"></span></p>
      <fieldset class="rpl-auto-ratings">
        <legend>Оценки покупателей</legend>
        <div>${[1,2,3,4,5].map(n => `<label>
          <input type="checkbox" name="rating" value="${n}" aria-label="Оценка ${n}">
          <span>${n}${icon("star")}</span></label>`).join("")}
        </div>
        <p id="rpl-no-ratings" class="rpl-note rpl-error" hidden>Выберите хотя бы одну оценку.</p>
      </fieldset>
      <div class="rpl-settings-pair rpl-auto-pair">
        <div><label for="rpl-auto-content">Содержание отзыва</label>
          <select id="rpl-auto-content">
            <option value="all">Любое</option>
            ${autoContent.map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}
          </select>
        </div>
        <div><label for="rpl-auto-limit">Лимит за 10 минут</label>
          <input type="number" id="rpl-auto-limit" min="1" max="50" step="1" required>
          <p class="rpl-note">От 1 до 50 черновиков</p></div>
      </div>
      <div class="rpl-label-line">
        <label for="rpl-auto-search">Модели</label>
        <button type="button" class="rpl-link" id="rpl-auto-all">Все модели</button>
      </div>
      <label class="rpl-search">${icon("search")}<input type="search" id="rpl-auto-search" placeholder="Найти модель"></label>
      <div id="rpl-auto-models"></div>
      <p id="rpl-auto-count" class="rpl-note"></p>
      <p class="rpl-note">Если ничего не выбрано, автоответы действуют для всех моделей, включая новые.</p>`;
  }
  function learningSettings() {
    return `
      <fieldset class="rpl-learning">
        <legend>Обучение на ответах</legend>
        <p class="rpl-description">При создании черновика ИИ получает подходящие примеры, чтобы перенять стиль и тон. Сама модель не переобучается.</p>
        ${learningModes.map(([value, label, note]) => `
          <label><input type="radio" name="learning" value="${value}">
            <span><strong>${label}</strong><span class="rpl-note">${note}</span></span>
          </label>`).join("")}
      </fieldset>
      <div class="rpl-label-line"><h3>Выбранные примеры</h3><span id="rpl-example-count" class="rpl-count"></span></div>
      <p class="rpl-note">Откройте карточку с ответом на WB или сохранённым черновиком и нажмите «В примеры». Добавление и удаление примера действуют сразу.</p>
      <div id="rpl-examples"></div>`;
  }
  function exampleRows(examples) {
    get("example-count").textContent = fmt.format(examples.length);
    get("examples").innerHTML = examples.map((item, i) => `
      <div class="rpl-sample-card">
        <div class="rpl-sample-title">
          <strong>${escape(item.model_name || "Модель не указана")}</strong>
          <span class="rpl-rating">${icon("star")}${escape(item.rating || "—")}</span>
          <button type="button" class="rpl-btn rpl-icon-btn" data-remove="${i}" aria-label="Удалить пример ${i + 1}" title="Удалить пример">${icon("trash")}</button>
        </div>
        <span class="rpl-note">${item.source === "wb" ? "Ответ на WB" : "Черновик"} · ${dayOf(item.created_at)}</span>
        ${item.active === false ? '<p class="rpl-warning">Пример устарел и больше не используется.</p>' : ""}
        ${item.active === false ? "" : `<p class="rpl-sample-review">${escape([item.review_text, item.pros, item.cons].filter(Boolean).join("\n") || "Отзыв без текста")}</p>`}
        <p class="rpl-answer-text">${escape(item.body)}</p>
      </div>`).join("") || '<p class="rpl-note">Пока нет выбранных примеров.</p>';
  }

  const keyLabels = {
    write: "Чтение и публикация",
    read_only: "Только чтение",
    expired: "Срок истёк",
    unavailable: "Статус недоступен",
  };
  function keySettings(wb) {
    const current = keyLabels[wb.status] || keyLabels.unavailable;
    return `
      <h3>Ключ Wildberries</h3>
      <div class="rpl-key-card">
        <div><span>Права доступа</span><strong>${escape(current)}</strong></div>
        <div><span>Срок действия</span><strong>${wb.expires_at ? shortDate(wb.expires_at) + " МСК" : "Неизвестен"}</strong></div>
      </div>
      <p class="rpl-description">Ключ используется на сервере для загрузки отзывов и публикации ответов. Текущий ключ здесь не отображается.</p>
      <p class="rpl-info">${icon("alert")}После замены ключа автоматическая публикация отключится. Её можно будет включить отдельно в разделе «Автоответы», если новый ключ разрешает запись.</p>
      <label for="rpl-token">Новый ключ WB</label>
      <input id="rpl-token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Вставьте новый ключ">
      <p id="rpl-key-reason" class="rpl-note"></p>
      <button type="button" id="rpl-key-update" class="rpl-btn rpl-primary" disabled>Заменить ключ</button>
      <p id="rpl-key-status" class="rpl-notice" role="status" hidden></p>`;
  }

  function renderSettings({settings, defaults, examples = [], wb = {}}, section = "style") {
    get("settings-body").innerHTML = `
      <form id="rpl-form" novalidate autocomplete="off">
        <div class="rpl-setting-tabs" role="group" aria-label="Раздел настроек">
          <button type="button" data-panel="style" aria-pressed="true">Стиль</button>
          <button type="button" data-panel="auto" aria-pressed="false">Автоответы</button>
          <button type="button" data-panel="learning" aria-pressed="false">Обучение</button>
          <button type="button" data-panel="key" aria-pressed="false">Ключ WB</button>
        </div>
        <div class="rpl-settings-scroll">
          <div data-section="style">
          <div class="rpl-label-line">
            <label for="rpl-prompt">Промпт для ИИ</label>
            <button type="button" class="rpl-link" id="rpl-sample">Вернуть образец</button>
          </div>
          <textarea id="rpl-prompt" maxlength="6000" rows="8" required></textarea>
          <div class="rpl-counter"><span id="rpl-prompt-length"></span></div>
          <p class="rpl-note">ИИ получит оценку, текст отзыва и данные о модели. Опишите, как отвечать на похвалу, замечания и жалобы.</p>
          <fieldset class="rpl-tone">
            <legend>Тон ответа</legend>
            <div>${[["warm","Тёплый"],["neutral","Нейтральный"],["formal","Деловой"]].map(([value, label]) =>
              `<label><input type="radio" name="tone" value="${value}"><span>${label}</span></label>`
            ).join("")}</div>
          </fieldset>
          <div class="rpl-settings-pair">
            <div><label for="rpl-max">Лимит знаков</label>
              <input type="number" id="rpl-max" min="120" max="600" step="1" required>
              <p class="rpl-note">120–600 с подписью</p></div>
            <div><label for="rpl-signature">Подпись</label>
              <input type="text" id="rpl-signature" placeholder="Команда Adam Frost" maxlength="60">
              <p class="rpl-note">Необязательно, до 60 знаков</p></div>
          </div>
          <label class="rpl-switch">
            <span>Разрешить эмодзи</span>
            <input type="checkbox" role="switch" id="rpl-emoji">
          </label>
          </div>
          <div data-section="auto" hidden>${automationSettings()}</div>
          <div data-section="learning" hidden>${learningSettings()}</div>
          <div data-section="key" hidden>${keySettings(wb)}</div>
          <div id="rpl-settings-status" class="rpl-notice" role="alert" hidden></div>
          <button type="button" id="rpl-settings-reload" class="rpl-link" hidden>Загрузить сохранённые настройки</button>
        </div>
        <div class="rpl-settings-actions">
          <button type="button" id="rpl-defaults" class="rpl-link">Сбросить стиль</button>
          <button type="button" id="rpl-cancel" class="rpl-btn">Отмена</button>
          <button type="submit" id="rpl-apply" class="rpl-btn rpl-primary">Сохранить</button>
        </div>
      </form>`;
    const form = get("form"), prompt = get("prompt"), signature = get("signature");
    const max = get("max"), emoji = get("emoji"), apply = get("apply");
    const autoEnabled = get("auto-enabled"), autoLimit = get("auto-limit");
    const publish = get("auto-publish"), token = get("token"), replaceKey = get("key-update");
    const canPublish = wb.can_publish === true && wb.status === "write";
    // An expired key must be replaceable even if sending was enabled before expiry.
    const baseline = {...settings, auto_publish: canPublish && settings.auto_enabled && settings.auto_publish};
    const ratings = [...form.querySelectorAll('input[name="rating"]')];
    const chosen = new Set(settings.auto_models || []);
    const models = new Map(state.models.map(m => [String(m.model_id), m.model_name]));
    for (const id of chosen) if (!models.has(id)) models.set(id, id + " · нет в справочнике");
    const modelSearch = get("auto-search"), modelList = get("auto-models");
    function showSection(name) {
      if (name !== "key") token.value = "";
      section = name;
      form.querySelectorAll("[data-panel]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.panel === name)));
      form.querySelectorAll("[data-section]").forEach(panel => { panel.hidden = name !== panel.dataset.section; });
      get("defaults").hidden = name !== "style";
      form.querySelector(".rpl-settings-scroll").scrollTop = 0;
      keyControls();
    }
    form.querySelectorAll("[data-panel]").forEach(b => { b.onclick = () => showSection(b.dataset.panel); });
    function countModels() {
      get("auto-count").textContent = chosen.size ? "Выбрано моделей — " + fmt.format(chosen.size) : "Все модели";
      get("auto-all").disabled = !chosen.size && !modelSearch.value;
    }
    function drawModels(limit = 80) {
      const position = limit > 80 ? modelList.scrollTop : 0;
      const needle = normalize(modelSearch.value);
      const matches = [...models].filter(([id, name]) => normalize(id + " " + name).includes(needle));
      matches.sort(([a], [b]) => Number(chosen.has(b)) - Number(chosen.has(a)));
      modelList.innerHTML = matches.slice(0, limit).map(([id, name]) => `
        <label><input type="checkbox" value="${escape(id)}" ${chosen.has(id) ? "checked" : ""}>
          <span>${escape(name)}</span></label>`).join("") || '<p class="rpl-note">Нет совпадений</p>';
      if (matches.length > limit) {
        modelList.insertAdjacentHTML("beforeend", `<button type="button" class="rpl-link" id="rpl-show-more">Показать ещё ${Math.min(80, matches.length - limit)} из ${fmt.format(matches.length - limit)}</button>`);
        get("show-more").onclick = () => drawModels(limit + 80);
      }
      modelList.scrollTop = position;
      countModels();
    }
    modelSearch.oninput = () => drawModels();
    modelSearch.onkeydown = e => { if (e.key === "Enter") e.preventDefault(); };
    modelList.onchange = e => {
      const item = e.target;
      if (item.checked) chosen.add(item.value); else chosen.delete(item.value);
      countModels();
      controls();
    };
    get("auto-all").onclick = () => { chosen.clear(); modelSearch.value = ""; drawModels(); controls(); };
    const read = () => ({
      prompt: prompt.value, tone: form.elements.tone.value, max_chars: max.valueAsNumber,
      signature: signature.value, allow_emoji: emoji.checked, revision: settings.revision,
      auto_enabled: autoEnabled.checked, auto_limit: autoLimit.valueAsNumber,
      auto_ratings: ratings.filter(input => input.checked).map(input => Number(input.value)),
      auto_content: get("auto-content").value, auto_models: [...chosen].sort(),
      auto_publish: publish.checked, learning_mode: form.elements.learning.value,
    });
    function keyControls() {
      token.disabled = !!state.settingsDirty;
      const length = token.value.trim().length;
      const invalid = length > 8192;
      replaceKey.disabled = !!state.settingsSaving || state.settingsDirty || !length || invalid;
      replaceKey.innerHTML = state.settingsSaving === "key" ? spinner + "Проверяем ключ…" : "Заменить ключ";
      get("key-reason").textContent = state.settingsDirty ? "Сначала сохраните или отмените изменения настроек." :
        invalid ? "Слишком длинный ключ. Проверьте скопированный текст." : "Не добавляйте префикс Bearer.";
      get("key-reason").classList.toggle("rpl-error", invalid);
      apply.hidden = section === "key" && !state.settingsDirty;
      get("cancel").textContent = apply.hidden ? "Закрыть" : "Отмена";
    }
    function controls() {
      publish.disabled = !autoEnabled.checked || !canPublish;
      if (publish.disabled) publish.checked = false;
      get("publish-reason").textContent =
        wb.status === "read_only" ? "Публикация недоступна. Текущий ключ WB разрешает только чтение. Заменить его можно во вкладке «Ключ WB»." :
        wb.status === "expired" ? "Срок действия ключа истёк. Замените его в разделе «Ключ WB»." :
        !canPublish ? "Публикация недоступна. Проверьте ключ WB и права доступа." :
        !autoEnabled.checked ? "Чтобы настроить публикацию, сначала включите автоответы." :
        !publish.checked ? "Автоматические ответы останутся в черновиках." :
        "После сохранения ИИ сможет отправлять ответы на Wildberries без подтверждения каждого текста.";
      get("publish-reason").parentElement.classList.toggle("rpl-publish-warning", publish.checked);
      const value = read();
      state.settingsDirty = Object.entries(value).some(([key, current]) => Array.isArray(current)
        ? JSON.stringify([...(baseline[key] || [])].sort()) !== JSON.stringify(current)
        : baseline[key] !== current);
      get("prompt-length").textContent = fmt.format(prompt.value.length) + " / 6 000";
      prompt.setCustomValidity(prompt.value.trim() ? "" : "Введите промпт для ИИ.");
      get("no-ratings").hidden = value.auto_ratings.length > 0;
      ratings[0].setCustomValidity(value.auto_ratings.length ? "" : "Выберите хотя бы одну оценку.");
      form.querySelector('[data-panel="auto"]').classList.toggle("rpl-on", value.auto_enabled);
      form.querySelector('[data-panel="learning"]').classList.toggle("rpl-on", value.learning_mode !== "off");
      apply.disabled = state.settingsSaving || !state.settingsDirty;
      apply.innerHTML = state.settingsSaving === true ? spinner + "Сохраняем…" : "Сохранить";
      get("close").disabled = state.settingsSaving;
      form.inert = state.settingsSaving;
      keyControls();
    }
    function writeStyle(item) {
      prompt.value = item.prompt;
      form.elements.tone.value = item.tone;
      max.value = item.max_chars;
      signature.value = item.signature;
      emoji.checked = item.allow_emoji;
      controls();
    }
    autoEnabled.checked = settings.auto_enabled;
    publish.checked = baseline.auto_publish;
    autoLimit.value = settings.auto_limit;
    get("auto-content").value = settings.auto_content;
    for (const rating of ratings) rating.checked = settings.auto_ratings.includes(Number(rating.value));
    form.elements.learning.value = settings.learning_mode;
    drawModels();
    exampleRows(examples);
    writeStyle(settings);
    showSection(section);
    form.oninput = controls;
    token.oninput = e => {
      e.stopPropagation();
      message("key-status", "");
      keyControls();
    };
    token.onkeydown = e => { if (e.key === "Enter") e.preventDefault(); };
    replaceKey.onclick = async () => {
      if (!state.canEdit || state.settingsSaving || state.settingsDirty || replaceKey.disabled || section !== "key") return;
      if (!confirm("Заменить на сервере ключ загрузки отзывов и публикации ответов Wildberries? Автоматическая публикация отключится.")) return;
      state.settingsSaving = "key";
      controls();
      message("key-status", "");
      try {
        const pending = api("/api/wb-key", "PUT", {token: token.value.trim(), revision: settings.revision});
        token.value = "";
        const updated = await pending;
        state.settingsSaving = false;
        if (!state.canEdit || !get("dialog").open) return;
        renderSettings(updated, "key");
        message("key-status", "Ключ заменён. Автоматическая публикация отключена.");
      } catch (error) {
        state.settingsSaving = false;
        controls();
        const help = error.status === 409 ? "Настройки изменились. Загрузите их заново." :
          error.status === 422 ? error.message :
          "Замена ключа не подтверждена. Проверьте состояние ключа и повторите позже.";
        message("key-status", help, true);
        get("settings-reload").hidden = error.status !== 409;
      }
    };
    get("examples").onclick = async e => {
      const button = e.target.closest("button[data-remove]");
      if (!button || state.settingsSaving || !state.canEdit) return;
      if (!confirm("Удалить этот пример из выбранных? Сам ответ сохранится.")) return;
      const id = examples[Number(button.dataset.remove)].feedback_id;
      state.settingsSaving = "example";
      button.innerHTML = spinner;
      controls();
      try {
        examples = await setExample(id, {source: "remove"});
        if (state.selected?.feedback_id === id) {
          const old = get("example");
          if (old) {
            old.outerHTML = exampleButton(state.selected);
            bindExample(state.selected);
            if (get("example")) get("example").disabled = state.dirty;
          }
        }
        exampleRows(examples);
        message("settings-status", "Пример удалён из выбранных.");
      } catch (error) {
        button.innerHTML = icon("trash");
        message("settings-status", error.message, true);
        get("settings-status").scrollIntoView({block: "nearest"});
      } finally {
        state.settingsSaving = false;
        controls();
      }
    };
    get("sample").onclick = () => {
      if (prompt.value !== defaults.prompt && !confirm("Заменить текущий промпт образцом для одежды?")) return;
      prompt.value = defaults.prompt;
      prompt.scrollTop = 0;
      controls();
    };
    get("defaults").onclick = () => {
      if (confirm("Вернуть исходный промпт, тон, длину, подпись и настройку эмодзи? Автоответы и обучение останутся без изменений.")) writeStyle(defaults);
    };
    get("cancel").onclick = closeSettings;
    get("settings-reload").onclick = () => {
      if (state.settingsDirty && !confirm("Загрузить сохранённые настройки и отменить свои правки?")) return;
      state.settingsDirty = false;
      openSettings();
    };
    form.onsubmit = async e => {
      e.preventDefault();
      if (!state.canEdit || state.settingsSaving || !state.settingsDirty) return;
      const invalid = form.querySelector("input:invalid,textarea:invalid");
      if (invalid) {
        showSection(invalid.closest("[data-section]").dataset.section);
        invalid.reportValidity();
        return;
      }
      const payload = read();
      if (payload.auto_publish) {
        if (!canPublish || !payload.auto_enabled) return;
        const scope = payload.auto_models.length ? "выбрано моделей — " + fmt.format(payload.auto_models.length) : "все модели";
        const content = autoContent.find(([id]) => id === payload.auto_content)?.[1] || "любое содержание";
        const intro = settings.auto_publish ? "Сохранить изменения с автоматической публикацией?" :
          "Разрешить ИИ публиковать ответы на Wildberries без ручного подтверждения?";
        if (!confirm(`${intro}\n\nТолько новые отзывы (${scope}, ${content.toLowerCase()}). Оценки — ${payload.auto_ratings.join(", ")}. До ${payload.auto_limit} за 10 минут. Ответы, требующие проверки, останутся в черновиках.`)) return;
      }
      state.settingsSaving = true;
      controls();
      try {
        await api("/api/reply-settings", "PUT", payload);
        state.settingsDirty = false;
        get("dialog").close();
        await loadQueue(true);
        message("load-status", "Настройки сохранены. " + (publish.checked
          ? "Включена автоматическая публикация ответов на новые отзывы по выбранным правилам." : autoEnabled.checked
          ? "ИИ будет готовить черновики для новых отзывов по выбранным условиям." : "Автоматическое создание черновиков отключено."));
      } catch (error) {
        message("settings-status", error.message, true);
        get("settings-reload").hidden = error.status !== 409;
        get("settings-status").scrollIntoView({block: "nearest"});
      } finally {
        state.settingsSaving = false;
        controls();
        if (!get("dialog").open) state.settingsDirty = false;
      }
    };
  }
  window.ReplyUI = {
    open({models, canEdit}) {
      const first = !state.initialized;
      if (first) initialize();
      state.models = Array.isArray(models) ? models : [];
      const roleChanged = state.canEdit !== (canEdit === true);
      state.canEdit = canEdit === true;
      get("settings").hidden = !state.canEdit;
      updatePickers();
      if (!first && roleChanged) {
        if (!state.canEdit) {
          state.settingsRequest++;
          state.settingsDirty = false;
          get("dialog").close();
          get("dialog").replaceChildren();
          state.dirty = false;
        }
        renderDetail();
      }
      if (state.loading || get("dialog").open) return;
      if (!first && !roleChanged && Date.now() - state.updatedAt < 1500) return;
      if (first || !state.selected) return loadQueue(true);
      return loadQueue();
    },
    refresh() {
      if (state.initialized && !get("dialog").open && Date.now() - state.updatedAt >= 1500) return loadQueue();
    },
  };
})();
