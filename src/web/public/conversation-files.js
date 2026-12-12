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

  const KINDS = { document: "Dokument", image: "Bild", audio: "Audio", video: "Video", other: "Datei" };
  const ICONS = { document: "M6 3h8l4 4v14H6zM14 3v5h5", image: "M3 3h18v18H3zM3 17l6-6 4 4 3-3 5 5", audio: "M9 18V5l12-2v13M3 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 16a3 3 0 1 0 6 0 3 3 0 1 0-6 0", video: "M3 5h12v14H3zM15 9l6-4v14l-6-4", other: "M6 3h8l4 4v14H6z",
    /* Sprechblase: die Stelle im Verlauf */
    jump: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" };

  /** @param {string} d */
  function icon(d) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
  }

  /** Kurzes Datum ohne Sekunden, das Jahr nur, wenn es nicht das laufende ist (Issue #1046)
   * @param {string} iso @param {Date} [now] */
  function shortDate(iso, now = new Date()) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const year = date.getFullYear() !== now.getFullYear() ? "numeric" : undefined;
    return date.toLocaleString("de-DE", { day: "numeric", month: "numeric", year, hour: "2-digit", minute: "2-digit" });
  }

  /** @param {BrowserConversationFilesDeps} deps */
  function create(deps) {
    const trigger = /** @type {HTMLButtonElement} */ (document.getElementById("conversation-files"));
    const count = /** @type {HTMLElement} */ (document.getElementById("conversation-files-count"));
    const dialog = node("dialog", "conversation-files-dialog");
    dialog.setAttribute("aria-labelledby", "conversation-files-title");
    // Kopf mit Titel, Schließen, Suche und Filtern steht fest, nur der Bereich darunter scrollt (Issue #1046)
    const header = node("header", "conversation-files-header");
    const title = node("h2", "", "Dateien");
    title.id = "conversation-files-title";
    const total = node("span", "conversation-files-total");
    title.append(total);
    const close = node("button", "quiet-button", "Schließen");
    close.type = "button";
    const searchLabel = node("label", "visually-hidden", "Dateiname suchen");
    const search = Object.assign(node("input"), { id: "conversation-files-search", type: "search", maxLength: 120, placeholder: "Dateiname suchen", autocomplete: "off" });
    searchLabel.htmlFor = search.id;
    const filters = node("div", "conversation-file-filters");
    filters.setAttribute("role", "group");
    filters.setAttribute("aria-label", "Dateien filtern");
    let activeFilter = "all", searchTimer = 0, keepMessageFocus = false, rowNumber = 0;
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
    header.append(title, close, searchLabel, search, filters);
    const body = node("div", "conversation-files-body");
    const status = node("p", "actions-hint");
    status.setAttribute("role", "status");
    const list = node("ul", "conversation-file-list");
    const more = node("button", "quiet-button", "Weitere Dateien laden");
    const retry = node("button", "quiet-button", "Erneut laden");
    more.type = retry.type = "button";
    more.hidden = retry.hidden = true;
    body.append(status, retry, list, more);
    dialog.append(header, body);
    /** @type {{id: string | null, generation: number, request: number, revision: number, total: number | null,
     * keys: Set<string>, pending: Set<string>, cursor: string | null, busy: boolean, dirty: boolean}} */
    const state = { id: null, generation: 0, request: 0, revision: 0, total: null, keys: new Set(), pending: new Set(), cursor: null, busy: false, dirty: false };

    /** @param {Promise<unknown>} promise */
    function start(promise) {
      promise.catch(() => { say("Dateien konnten nicht geladen werden.", "error"); retry.hidden = false; });
    }

    /** Meldung im Scrollbereich; „quiet“ nur für Screenreader, weil der Zähler im Titel schon dasselbe zeigt
     * @param {string} text @param {"hint" | "quiet" | "error"} [kind] */
    function say(text, kind = "hint") {
      status.textContent = text;
      status.className = kind === "error" ? "actions-error" : kind === "quiet" ? "actions-hint visually-hidden" : "actions-hint";
    }

    /** Zähler in der Titelzeile: „Dateien · 197“, gefiltert „Dateien · 12 von 197“
     * @param {number | null} matched @param {number | null} all */
    function paintTotal(matched, all) {
      total.textContent = all === null ? "" : matched === null || matched === all ? ` · ${all}` : ` · ${matched} von ${all}`;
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
      paintTotal(null, null);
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
    /**
     * Kompakte Zeile (Issue #1046): Vorschau, Name mit Art, Quelle und Zeit
     * darunter, Herunterladen und „Im Verlauf zeigen“ als Symbolknöpfe. Die
     * Karte aus app.js liefert die Wege (Öffnen, Betrachter, Sichern in der
     * App), die Zeile ordnet sie nur neu an.
     * @param {BrowserConversationFile} entry */
    function row(entry) {
      const item = node("li", "conversation-file-item");
      item.dataset.fileKey = entry.key;
      const card = entry.uploaded ? deps.attachmentCard(entry.file) : deps.fileCard(entry.file);
      const name = entry.file.name || "Datei";
      const expired = !!entry.file.expired;
      const meta = node("span", "conversation-file-meta");
      meta.id = `conversation-file-meta-${++rowNumber}`;
      const source = entry.uploaded ? "Du" : deps.sourceLabel(entry.source);
      meta.textContent = [KINDS[entry.kind] || KINDS.other, source, shortDate(entry.createdAt), expired ? "abgelaufen" : ""].filter(Boolean).join(" · ");
      const label = node("span", "conversation-file-name", name);
      // Erster passender Weg: Öffnen (Blatt der App, Betrachter, Tab), dann groß ansehen, sonst Herunterladen
      const open = /** @type {HTMLElement | null} */ (card?.querySelector(".file-open") ?? card?.querySelector(".file-zoom") ?? null);
      const download = /** @type {HTMLElement | null} */ (card?.querySelector(".file-download") ?? null);
      const preview = /** @type {HTMLImageElement | null} */ (card?.querySelector(".file-preview") ?? null);
      /** @type {HTMLElement} */
      let main;
      if (expired || (!open && !download)) {
        main = node("div", "conversation-file-main");
      } else if (open) {
        // Der Knopf oder Link selbst wird zum Namen: Fokus kehrt nach dem Betrachter hierher zurück
        main = open;
        main.className = `${open.tagName === "A" ? "" : "quiet-button "}conversation-file-main conversation-file-open`;
        main.replaceChildren();
      } else {
        main = node("button", "quiet-button conversation-file-main conversation-file-open");
        /** @type {HTMLButtonElement} */ (main).type = "button";
        main.setAttribute("aria-label", `${name} herunterladen`);
        main.addEventListener("click", () => download?.click());
      }
      main.append(label, meta);
      if (main.tagName !== "DIV") main.setAttribute("aria-describedby", meta.id);
      const thumb = node("div", "conversation-file-thumb");
      thumb.setAttribute("aria-hidden", "true");
      if (preview && !expired) {
        thumb.append(preview);
        thumb.classList.add("conversation-file-thumb-image");
        thumb.addEventListener("click", () => main.click());
      } else {
        thumb.append(icon(ICONS[entry.kind] || ICONS.other));
      }
      const actions = node("div", "conversation-file-actions");
      if (download && !expired) {
        download.classList.add("conversation-file-icon");
        download.title = "Herunterladen";
        actions.append(download);
      }
      const jump = Object.assign(node("button", "quiet-button conversation-file-icon conversation-file-jump"), { type: "button", title: "Im Verlauf zeigen" });
      jump.setAttribute("aria-label", `${name} im Verlauf zeigen`);
      jump.append(icon(ICONS.jump));
      jump.addEventListener("click", () => { keepMessageFocus = true; dialog.close(); start(deps.showMessage(entry)); });
      actions.append(jump);
      item.append(thumb, main, actions);
      // Abspielen (Audio, Video) und Hinweise zum Sichern bleiben unter der Zeile
      const player = card?.querySelector(".file-media");
      if (player && !expired) item.append(player);
      const note = card?.querySelector(".file-note");
      if (note) item.append(note);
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
      say("Dateien werden geladen …");
      // Neuer Filter oder neue Suche: die Liste beginnt oben
      if (!append) { list.replaceChildren(); state.cursor = null; more.hidden = true; body.scrollTop = 0; }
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
        paintTotal(data.matched ?? null, data.total ?? null);
        if (!data.total) say("In diesem Gespräch wurden noch keine Dateien geteilt.");
        else if (!data.matched) say("Keine Dateien passen zur Auswahl.");
        else say(`${data.matched} von ${data.total} Dateien, neueste zuerst`, "quiet");
        more.hidden = !state.cursor;
        showLiveChange();
      } catch (error) {
        if (request !== state.request || generation !== state.generation) return;
        say(error instanceof Error ? error.message : "Dateien konnten nicht geladen werden.", "error");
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
      if (dialog.open && state.dirty) { say("Neue Dateien im Gespräch. Erneut laden zeigt den aktuellen Stand."); retry.hidden = false; }
    }
    trigger.addEventListener("click", () => { keepMessageFocus = false; document.body.append(dialog); dialog.showModal(); close.focus(); start(load()); });
    close.addEventListener("click", () => dialog.close());
    // Die Statusleiste von iOS scrollt nur die Seite, nicht diesen Bereich: Tipp auf den Titel tut es
    title.addEventListener("click", () => { body.scrollTop = 0; });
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
  window.TyboConversationFiles = { create, shortDate };
})();
