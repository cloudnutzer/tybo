// @ts-check
/* Dateiliste eines Gesprächs: ein Abruf beim Wechsel, keine regelmäßige Abfrage. */
(function () {
  "use strict";
  /** @template {keyof HTMLElementTagNameMap} T
   * @param {T} tag @param {string} [cls] @param {string} [text] */
  function node(tag, cls, text) {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  /** @param {BrowserConversationFilesDeps} deps */
  function create(deps) {
    const trigger = /** @type {HTMLButtonElement} */ (document.getElementById("conversation-files"));
    const count = /** @type {HTMLElement} */ (document.getElementById("conversation-files-count"));
    const dialog = node("dialog", "conversation-files-dialog");
    dialog.setAttribute("aria-labelledby", "conversation-files-title");
    const header = node("header", "conversation-files-header");
    const title = node("h2", "", "Dateien");
    title.id = "conversation-files-title";
    const close = node("button", "quiet-button", "Schließen");
    close.type = "button";
    header.append(title, close);
    const controls = node("div", "conversation-files-controls");
    const searchLabel = node("label", "", "Dateiname suchen");
    const search = node("input");
    search.type = "search";
    search.maxLength = 120;
    search.placeholder = "Dateiname";
    searchLabel.append(search);
    const filters = node("div", "conversation-file-filters");
    filters.setAttribute("role", "group");
    filters.setAttribute("aria-label", "Dateien filtern");
    let activeFilter = "all", searchTimer = 0, keepMessageFocus = false;
    for (const [value, label] of [["all", "Alle"], ["document", "Dokumente"], ["image", "Bilder"], ["media", "Audio und Video"], ["uploaded", "Von mir hochgeladen"]]) {
      const button = node("button", "quiet-button", label);
      button.type = "button";
      button.dataset.filter = value;
      button.setAttribute("aria-pressed", String(value === activeFilter));
      button.addEventListener("click", () => {
        activeFilter = value;
        for (const other of filters.querySelectorAll("button")) other.setAttribute("aria-pressed", String(other === button));
        clearTimeout(searchTimer);
        start(load());
      });
      filters.append(button);
    }
    controls.append(searchLabel, filters);
    const status = node("p", "actions-hint");
    status.setAttribute("role", "status");
    const list = node("ul", "conversation-file-list");
    const more = node("button", "quiet-button", "Weitere Dateien laden");
    const retry = node("button", "quiet-button", "Erneut laden");
    more.type = retry.type = "button";
    more.hidden = retry.hidden = true;
    dialog.append(header, controls, status, retry, list, more);
    /** @type {{id: string | null, generation: number, request: number, revision: number, total: number | null,
     * keys: Set<string>, pending: Set<string>, cursor: string | null, busy: boolean, dirty: boolean}} */
    const state = { id: null, generation: 0, request: 0, revision: 0, total: null, keys: new Set(), pending: new Set(), cursor: null, busy: false, dirty: false };

    /** @param {Promise<unknown>} promise */
    function start(promise) {
      promise.catch(() => { status.textContent = "Dateien konnten nicht geladen werden."; retry.hidden = false; });
    }

    function paintCount() {
      count.textContent = state.total === null ? "…" : String(state.total);
      trigger.setAttribute("aria-label", state.total === null ? "Dateien" : `Dateien (${state.total})`);
    }
    /** @param {string | null} id */
    function select(id) {
      state.generation++;
      state.request++;
      state.id = id;
      clearTimeout(searchTimer);
      search.value = "";
      activeFilter = "all";
      for (const button of filters.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.filter === "all"));
      state.total = null;
      state.keys.clear();
      state.pending.clear();
      state.cursor = null;
      state.busy = state.dirty = false;
      dialog.close();
      list.replaceChildren();
      trigger.hidden = !id;
      paintCount();
      if (id) start(loadCount());
    }
    async function loadCount() {
      const generation = state.generation;
      try {
        const response = await deps.api("GET", `/api/conversations/${state.id}/files?count=1`);
        if (generation !== state.generation) return;
        if (!response.ok || !response.data || !Array.isArray(response.data.keys)) throw new Error("Anzahl nicht lesbar");
        state.keys = new Set(response.data.keys);
        for (const key of state.pending) state.keys.add(key);
        state.pending.clear();
        state.total = state.keys.size;
        paintCount();
      } catch {
        if (generation !== state.generation) return;
        count.textContent = "?";
        trigger.setAttribute("aria-label", "Dateien, Anzahl gerade nicht lesbar");
      }
    }
    /** @param {BrowserConversationFile} entry */
    function row(entry) {
      const item = node("li", "conversation-file-item");
      item.dataset.fileKey = entry.key;
      const meta = node("p", "conversation-file-meta");
      const kinds = { document: "Dokument", image: "Bild", audio: "Audio", video: "Video", other: "Datei" };
      const icons = { document: "M6 3h8l4 4v14H6zM14 3v5h5", image: "M3 3h18v18H3zM3 17l6-6 4 4 3-3 5 5", audio: "M9 18V5l12-2v13M3 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 16a3 3 0 1 0 6 0 3 3 0 1 0-6 0", video: "M3 5h12v14H3zM15 9l6-4v14l-6-4", other: "M6 3h8l4 4v14H6z" };
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(icon.namespaceURI, "path");
      path.setAttribute("d", icons[entry.kind]);
      icon.append(path);
      const source = entry.uploaded ? "Du" : deps.sourceLabel(entry.source);
      meta.append(icon, document.createTextNode(`${kinds[entry.kind]} · ${source} · ${new Date(entry.createdAt).toLocaleString("de-DE")}`));
      item.append(meta);
      const card = entry.uploaded ? deps.attachmentCard(entry.file) : deps.fileCard(entry.file);
      if (card) {
        const name = card.querySelector(".file-name");
        const action = /** @type {HTMLElement | null} */ (card.querySelector(".file-open, .file-zoom, .file-download"));
        if (name && action && !entry.file.expired) {
          const open = node("button", "file-name quiet-button file-title-action", entry.file.name);
          open.type = "button";
          open.addEventListener("click", () => action.click());
          name.replaceWith(open);
        }
        item.append(card);
      }
      const jump = node("button", "quiet-button conversation-file-jump", "Im Verlauf zeigen");
      jump.type = "button";
      jump.addEventListener("click", () => {
        keepMessageFocus = true;
        dialog.close();
        start(deps.showMessage(entry));
      });
      item.append(jump);
      return item;
    }
    /** @param {boolean} [append] */
    async function load(append = false) {
      if (!state.id || (append && state.busy)) return;
      const request = ++state.request;
      const generation = state.generation;
      const revision = state.revision;
      state.busy = true;
      more.disabled = true;
      retry.hidden = true;
      status.textContent = "Dateien werden geladen …";
      status.className = "actions-hint";
      if (!append) { list.replaceChildren(); state.cursor = null; more.hidden = true; }
      const params = new URLSearchParams();
      params.set("filter", activeFilter);
      if (search.value.trim()) params.set("q", search.value.trim());
      if (append && state.cursor) params.set("before", state.cursor);
      if (!append && state.dirty) params.set("fresh", "1");
      try {
        const response = await deps.api("GET", `/api/conversations/${state.id}/files?${params}`);
        if (request !== state.request || generation !== state.generation) return;
        const data = response.data;
        if (!response.ok || !data || !Array.isArray(data.files)) throw new Error(data?.error || "Dateien konnten nicht geladen werden.");
        for (const entry of data.files) list.append(row(entry));
        state.cursor = data.nextCursor || null;
        state.dirty = state.revision !== revision;
        if (!state.dirty) state.total = data.total ?? null;
        paintCount();
        status.textContent = !data.total ? "In diesem Gespräch wurden noch keine Dateien geteilt."
          : !data.matched ? "Keine Dateien passen zur Auswahl." : `${data.matched} von ${data.total} Dateien, neueste zuerst`;
        more.hidden = !state.cursor;
        showLiveChange();
      } catch (error) {
        if (request !== state.request || generation !== state.generation) return;
        status.textContent = error instanceof Error ? error.message : "Dateien konnten nicht geladen werden.";
        status.className = "actions-error";
        retry.hidden = false;
      } finally {
        if (request === state.request && generation === state.generation) { state.busy = false; more.disabled = false; }
      }
    }
    /** @param {Parameters<BrowserConversationFiles["live"]>[0]} messages */
    function live(messages) {
      for (const message of messages) {
        const keys = message.kind === "notice" && message.file ? [`outbox:${message.file.id}`]
          : message.role === "user" ? (message.attachments || []).map(file => `upload:${file.id}`) : [];
        for (const key of keys) {
          if (state.total === null) state.pending.add(key);
          else if (!state.keys.has(key)) { state.keys.add(key); state.total++; }
          state.dirty = true;
          state.revision++;
        }
      }
      paintCount();
      showLiveChange();
    }
    function showLiveChange() {
      if (dialog.open && state.dirty) { status.textContent = "Neue Dateien im Gespräch. Erneut laden zeigt den aktuellen Stand."; retry.hidden = false; }
    }
    trigger.addEventListener("click", () => { keepMessageFocus = false; document.body.append(dialog); dialog.showModal(); close.focus(); start(load()); });
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      if (dialog.open) return;
      for (const media of dialog.querySelectorAll("audio,video")) /** @type {HTMLMediaElement} */ (media).pause();
      dialog.remove();
      if (!trigger.hidden && !keepMessageFocus) trigger.focus();
      keepMessageFocus = false;
    });
    more.addEventListener("click", () => start(load(true)));
    retry.addEventListener("click", () => { state.dirty = true; start(load()); });
    search.addEventListener("input", () => {
      clearTimeout(searchTimer);
      state.request++;
      more.hidden = true;
      searchTimer = window.setTimeout(() => start(load()), 200);
    });
    return { select, live };
  }
  window.TyboConversationFiles = { create };
})();
