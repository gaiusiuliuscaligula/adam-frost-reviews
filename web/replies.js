(() => {
  "use strict";

  const root = document.getElementById("reply");
  const get = name => root.querySelector("#rpl-" + name);
  const pageSize = 25;
  const initialFilters = () => ({q: "", model_id: "", rating: "", status: "", with_text: false});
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
    status: {label: "Все статусы", search: "Найти статус", values: () =>
      [["new", "Без черновика"], ["draft", "С черновиком"], ["review", "На проверку"]]},
  };

  function updatePickers() {
    for (const [key, config] of Object.entries(pickers)) {
      const value = state.filters[key], toggle = get(key);
      const text = config.values().find(([id]) => id === value)?.[1] || value || config.label;
      toggle.querySelector("span").textContent = text;
      toggle.classList.toggle("rpl-filtered", !!value);
      toggle.title = text;
    }
    get("reset").hidden = !Object.values(state.filters).some(Boolean);
  }
  function createPicker(key, config) {
    const toggle = get(key), menu = get(key + "-menu"), search = menu.querySelector("input");
    function options() {
      const needle = normalize(search.value);
      const choices = [["", config.label], ...config.values()]
        .filter(([id, name]) => normalize(name).includes(needle) || normalize(id).includes(needle));
      menu.lastElementChild.innerHTML = choices.length ? choices.map(([value, name]) => {
        const current = value === state.filters[key];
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
      if (item.dataset.value !== state.filters[key] && canMove()) {
        state.filters[key] = item.dataset.value;
        changeQueue();
      }
    });
    toggle.parentElement.addEventListener("focusout", e => {
      if (!menu.hidden && !toggle.parentElement.contains(e.relatedTarget)) dismissMenu();
    });
  }

  let searchTimer;
  function initialize() {
    root.innerHTML = `
      <div class="rpl-toolbar" aria-label="Фильтры отзывов">
        <label class="rpl-search">${icon("search")}
          <input id="rpl-search" type="search" placeholder="Отзыв, артикул или модель" maxlength="160" aria-label="Поиск по тексту, артикулу или модели">
        </label>
        ${Object.entries(pickers).map(([key, config]) => `
          <div class="rpl-filter">
            <button type="button" class="rpl-btn rpl-toggle" id="rpl-${key}" aria-expanded="false" aria-controls="rpl-${key}-menu">
              <span>${config.label}</span>${icon("chevron")}
            </button>
            <div id="rpl-${key}-menu" class="rpl-picker" hidden>
              <label class="rpl-search">${icon("search")}<input type="search" placeholder="${config.search}" aria-label="${config.search}"></label>
              <div class="rpl-options"></div>
            </div>
          </div>`).join("")}
        <label class="rpl-checkbox"><input type="checkbox" id="rpl-text">С текстом</label>
        <button type="button" class="rpl-link" id="rpl-reset" hidden>Сбросить</button>
        <button type="button" id="rpl-settings" class="rpl-btn rpl-settings-open" hidden>${icon("settings")}Настройки</button>
      </div>
      <div id="rpl-load-status" class="rpl-notice" role="status" hidden></div>
      <div id="rpl-layout" class="rpl-layout">
        <div class="rpl-panel rpl-sidebar">
          <div class="rpl-list-header">
            <h2>Без ответа</h2><span id="rpl-count" class="rpl-count">—</span>
            ${iconButton("reload", "reload", "Обновить список")}
          </div>
          <div id="rpl-queue" aria-label="Отзывы без ответа"></div>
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
    get("text").onchange = e => {
      if (!canMove()) { e.target.checked = state.filters.with_text; return; }
      state.filters.with_text = e.target.checked;
      changeQueue();
    };
    get("reset").onclick = () => {
      if (!canMove()) return;
      clearTimeout(searchTimer);
      state.filters = initialFilters();
      search.value = "";
      get("text").checked = false;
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
          JSON.stringify(previous) === JSON.stringify(state.selected) && get("body")?.readOnly === !state.canEdit) {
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
    if (row.settings_changed) return ["review", "Обновить ответ"];
    if (row.stale || row.needs_review) return ["review", row.stale ? "Обновлён" : "На проверку"];
    return row.body ? ["draft", "Черновик"] : ["new", "Новый"];
  }

  function renderList() {
    const {rows, selected, total, offset, more} = state;
    get("count").textContent = Number.isInteger(total) ? fmt.format(total) : "—";
    get("queue").innerHTML = rows.map((row, i) => {
      const [kind, status] = statusOf(row);
      return `<button type="button" class="rpl-row" data-review="${i}" aria-pressed="${selected?.feedback_id === row.feedback_id}">
        <span class="rpl-row-title"><strong>${escape(row.model_name)}</strong>
          <span class="rpl-rating">${icon("star")}${escape(row.rating || "—")}</span>
        </span>
        <span class="rpl-snippet">${escape(row.review_text || row.pros || row.cons || "Только оценка")}</span>
        <span class="rpl-row-meta"><span class="rpl-status rpl-${kind}">${status}</span>
          <span>${shortDate(row.created_at)}</span></span>
      </button>`;
    }).join("") || `<div class="rpl-empty">${icon("search")}Нет подходящих отзывов</div>`;
    get("page").textContent = rows.length ? `${fmt.format(offset + 1)}–${fmt.format(offset + rows.length)}` +
      (Number.isInteger(total) ? " из " + fmt.format(total) : "") : "Нет отзывов";
    get("prev").disabled = !offset;
    get("next").disabled = !more;
  }

  function renderDetail() {
    const row = state.selected, detail = get("detail");
    if (!row) {
      detail.innerHTML = `<div class="rpl-empty">${icon("message")}Здесь появится выбранный отзыв</div>`;
      return;
    }
    const fields = [["review_text", "Отзыв"], ["pros", "Достоинства"], ["cons", "Недостатки"]]
      .filter(([key]) => row[key]).map(([key, name]) =>
        `<div class="rpl-field"><h3>${name}</h3><p>${escape(row[key])}</p></div>`).join("");
    const warning = row.stale ? "Покупатель изменил отзыв. Сверьте ответ с новым текстом." :
      row.settings_changed ? "Этот черновик создан до изменения настроек ИИ." :
      row.needs_review ? "Перед отправкой проверьте ответ вручную." : "";
    detail.innerHTML = `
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
        ${fields || '<p class="rpl-note">Покупатель оставил только оценку.</p>'}
      </div>
      <div class="rpl-editor">
        <div class="rpl-editor-title">
          <h2><label for="rpl-body">Черновик ответа</label></h2>
          <span id="rpl-state" class="rpl-note"></span>
        </div>
        ${warning ? `<p class="rpl-warning">${icon("alert")}${warning}</p>` : ""}
        <div class="rpl-input-box">
          <textarea id="rpl-body" rows="5" maxlength="3000" ${state.canEdit ? "" : "readonly"}
            placeholder="${state.canEdit ? "Напишите ответ или создайте черновик с помощью ИИ" : "Для этого отзыва пока нет черновика."}"></textarea>
          <div class="rpl-counter"><span id="rpl-length"></span></div>
        </div>
        <div class="rpl-actions">
          ${state.canEdit ? `<button type="button" id="rpl-generate" class="rpl-btn rpl-primary"></button>
            <button type="button" id="rpl-save" class="rpl-btn"></button>` : ""}
          <button type="button" class="rpl-btn" id="rpl-copy">${icon("copy")}Скопировать</button>
        </div>
        <p class="rpl-note rpl-disclaimer">${state.canEdit
          ? "ИИ сохраняет ответ в черновики. Отправить его на Wildberries можно вручную."
          : "Доступ для чтения. Готовый ответ можно скопировать."}</p>
        <p id="rpl-draft-status" class="rpl-notice" role="status" hidden></p>
      </div>`;
    const editor = get("body"), copy = get("copy"), save = get("save"), generate = get("generate");
    editor.value = row.body || "";
    get("back").onclick = () => get("layout").classList.remove("rpl-show-detail");
    function controls() {
      const empty = !editor.value.trim();
      editor.readOnly = state.writing || !state.canEdit;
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
      if (!state.canEdit || state.writing || (body === null && !canMove())) return;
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
    get("dialog").close();
  }
  async function openSettings() {
    if (!state.canEdit || state.writing || state.settingsSaving) return;
    const dialog = get("dialog"), request = ++state.settingsRequest;
    dialog.innerHTML = `
      <div class="rpl-dialog-title">
        <div><h2 id="rpl-settings-title">Настройки ответов</h2>
          <p class="rpl-note">Применяются ко всем новым черновикам ИИ.</p></div>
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
  function renderSettings({settings, defaults}) {
    get("settings-body").innerHTML = `
      <form id="rpl-form">
        <div class="rpl-settings-scroll">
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
          <div id="rpl-settings-status" class="rpl-notice" role="alert" hidden></div>
          <button type="button" id="rpl-settings-reload" class="rpl-link" hidden>Загрузить сохранённые настройки</button>
        </div>
        <div class="rpl-settings-actions">
          <button type="button" id="rpl-defaults" class="rpl-link">Сбросить всё</button>
          <button type="button" id="rpl-cancel" class="rpl-btn">Отмена</button>
          <button type="submit" id="rpl-apply" class="rpl-btn rpl-primary">Сохранить</button>
        </div>
      </form>`;
    const form = get("form"), prompt = get("prompt"), signature = get("signature");
    const max = get("max"), emoji = get("emoji"), apply = get("apply");
    const read = () => ({
      prompt: prompt.value, tone: form.elements.tone.value, max_chars: max.valueAsNumber,
      signature: signature.value, allow_emoji: emoji.checked, revision: settings.revision,
    });
    function controls() {
      state.settingsDirty = Object.entries(read()).some(([key, value]) => settings[key] !== value);
      get("prompt-length").textContent = fmt.format(prompt.value.length) + " / 6 000";
      prompt.setCustomValidity(prompt.value.trim() ? "" : "Введите промпт для ИИ.");
      apply.disabled = state.settingsSaving || !state.settingsDirty;
      apply.innerHTML = state.settingsSaving ? spinner + "Сохраняем…" : "Сохранить";
      get("close").disabled = state.settingsSaving;
      form.inert = state.settingsSaving;
    }
    function write(item) {
      prompt.value = item.prompt;
      form.elements.tone.value = item.tone;
      max.value = item.max_chars;
      signature.value = item.signature;
      emoji.checked = item.allow_emoji;
      controls();
    }
    write(settings);
    form.oninput = controls;
    get("sample").onclick = () => {
      if (prompt.value !== defaults.prompt && !confirm("Заменить текущий промпт образцом для одежды?")) return;
      prompt.value = defaults.prompt;
      prompt.scrollTop = 0;
      controls();
    };
    get("defaults").onclick = () => {
      if (confirm("Вернуть исходный промпт и все настройки? Изменения вступят в силу после сохранения.")) write(defaults);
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
      state.settingsSaving = true;
      controls();
      try {
        await api("/api/reply-settings", "PUT", read());
        state.settingsDirty = false;
        get("dialog").close();
        await loadQueue(true);
        message("load-status", "Настройки сохранены. Создайте новый вариант, чтобы применить их к текущему ответу.");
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
