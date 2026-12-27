(function () {
  "use strict";

  const LEVELS = [
    { id: "p1-p3", label: "初小", short: "P1–3", file: "./data/p1-p3.json" },
    { id: "p4-p6", label: "高小", short: "P4–6", file: "./data/p4-p6.json" },
    { id: "s1-s3", label: "初中", short: "S1–3", file: "./data/s1-s3.json" },
    { id: "s4-s6", label: "高中", short: "S4–6", file: "./data/s4-s6.json" }
  ];
  const POS_FILTERS = ["全部", "名詞", "動詞", "形容詞", "副詞／片語"];

  const KEYS = {
    prefs: "envocab.prefs.v1",
    mastery: "envocab.mastery.v1",
    customPacks: "envocab.custom.v1",
    dataCache: "envocab.dataCache.v1",
    readCursor: "envocab.readCursor.v1"
  };

  const DEFAULT_PREFS = {
    level: "p1-p3",
    tab: "card",
    accent: "en-GB",
    trLang: "yue",
    rate: 0.95,
    showMeaning: true,
    showExample: true,
    fontSize: "lg"
  };

  const state = {
    prefs: Object.assign({}, DEFAULT_PREFS, loadJsonStorage(KEYS.prefs, {})),
    mastery: loadJsonStorage(KEYS.mastery, {}),
    customPacks: loadJsonStorage(KEYS.customPacks, []),
    builtinWords: { "p1-p3": [], "p4-p6": [], "s1-s3": [], "s4-s6": [] },
    grammarCards: [],
    posFilter: "全部",
    unmasteredOnly: false,
    shuffledIds: null,
    cardIndex: 0,
    flipped: false,
    speech: {
      playingId: null,
      seqRunning: false,
      seqIndex: 0,
      seqToken: 0,
      resumeWordId: null
    },
    grammarAnswers: {},
    deferredPrompt: null,
    ready: false
  };

  // Load saved read-aloud cursor map per level
  const readCursors = loadJsonStorage(KEYS.readCursor, {});

  function loadJsonStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed == null ? fallback : parsed;
    } catch {
      return fallback;
    }
  }

  function saveJsonStorage(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch {
      return false;
    }
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function shuffle(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  let toastTimer = null;
  function toast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
  }

  function setToolMsg(msg, isErr) {
    const el = document.getElementById("tool-msg");
    if (!el) return;
    el.textContent = msg || "";
    el.classList.toggle("is-err", Boolean(isErr));
  }

  function levelMeta(levelId) {
    return LEVELS.find((l) => l.id === levelId) || LEVELS[0];
  }

  function normalizePos(pos) {
    const p = String(pos || "").trim();
    if (p === "名詞" || p === "noun" || p === "n.") return "名詞";
    if (p === "動詞" || p === "verb" || p === "v.") return "動詞";
    if (p === "形容詞" || p === "adjective" || p === "adj.") return "形容詞";
    if (p === "副詞" || p === "片語" || p === "副詞／片語" || p === "adv." || p === "phrase") return "副詞／片語";
    return "副詞／片語";
  }

  function getWordsForLevel(levelId) {
    const base = state.builtinWords[levelId] || [];
    const custom = [];
    for (const pack of state.customPacks) {
      if (pack.level === levelId && Array.isArray(pack.words)) {
        for (const w of pack.words) custom.push(w);
      }
    }
    return base.concat(custom);
  }

  function getFilteredWords() {
    let list = getWordsForLevel(state.prefs.level);
    if (state.posFilter !== "全部") {
      list = list.filter((w) => normalizePos(w.pos) === state.posFilter);
    }
    if (state.unmasteredOnly) {
      list = list.filter((w) => !state.mastery[w.id]);
    }
    if (state.shuffledIds) {
      const byId = new Map(list.map((w) => [w.id, w]));
      const ordered = [];
      for (const id of state.shuffledIds) {
        if (byId.has(id)) {
          ordered.push(byId.get(id));
          byId.delete(id);
        }
      }
      for (const w of byId.values()) ordered.push(w);
      return ordered;
    }
    return list;
  }

  function getGrammarForLevel(levelId) {
    return state.grammarCards.filter((c) => c.level === levelId);
  }

  function countMastered(levelId) {
    const all = getWordsForLevel(levelId);
    let n = 0;
    for (const w of all) if (state.mastery[w.id]) n += 1;
    return { done: n, total: all.length };
  }

  function setMastered(id, isDone) {
    if (!id) return;
    if (isDone) state.mastery[id] = true;
    else delete state.mastery[id];
    saveJsonStorage(KEYS.mastery, state.mastery);
  }

  function isMastered(id) {
    return Boolean(state.mastery[id]);
  }

  // ------------------------------------------------------------
  // Web Speech API (EN accent + Cantonese/Mandarin + iOS safe!)
  // ------------------------------------------------------------
  function synthAvailable() {
    return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
  }

  function pickEnglishVoice(preferredLang) {
    if (!synthAvailable()) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    const en = voices.filter((v) => String(v.lang || "").toLowerCase().replaceAll("_", "-").startsWith("en"));
    if (!en.length) return null;
    const pref = String(preferredLang || "en-GB").toLowerCase();
    const matched = en.filter((v) => String(v.lang || "").toLowerCase().replaceAll("_", "-").startsWith(pref));
    const pool = matched.length ? matched : en;
    return pool.find((v) => v.localService && v.default) || pool.find((v) => v.localService) || pool.find((v) => v.default) || pool[0];
  }

  function pickChineseVoice(kind) {
    if (!synthAvailable() || kind === "none") return null;
    const voices = window.speechSynthesis.getVoices() || [];
    const norm = (l) => String(l || "").toLowerCase().replaceAll("_", "-");
    if (kind === "yue") {
      const yue = voices.filter((v) => {
        const l = norm(v.lang);
        return l === "yue" || l.startsWith("yue-") || l === "zh-hk" || l.startsWith("zh-hk-");
      });
      if (yue.length) return yue.find((v) => v.localService) || yue[0];
      const named = voices.filter((v) => /cantonese|粵語|廣東話|sinji/i.test(`${v.name || ""}`));
      return named[0] || null;
    }
    const cmn = voices.filter((v) => {
      const l = norm(v.lang);
      return (l.startsWith("zh-tw") || l.startsWith("zh-cn") || l.startsWith("cmn") || l === "zh") && !l.startsWith("zh-hk");
    });
    return cmn.find((v) => norm(v.lang).startsWith("zh-tw")) || cmn[0] || null;
  }

  let speakTimer = null;
  function clearSpeakTimer() {
    if (speakTimer) { clearTimeout(speakTimer); speakTimer = null; }
  }

  function stopSpeech(silent) {
    state.speech.seqToken += 1;
    state.speech.seqRunning = false;
    state.speech.playingId = null;
    clearSpeakTimer();
    if (synthAvailable()) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    if (!silent) updateSpeakButtonStyles();
  }

  function speakUtterance(text, lang, rate, voice) {
    return new Promise((resolve) => {
      if (!synthAvailable() || !text) { resolve(false); return; }
      const myToken = state.speech.seqToken;
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearSpeakTimer();
        resolve(ok && myToken === state.speech.seqToken);
      };
      try {
        if (window.speechSynthesis.paused) window.speechSynthesis.resume();
      } catch {}
      const utt = new SpeechSynthesisUtterance(text);
      utt.lang = lang;
      utt.rate = rate;
      if (voice) utt.voice = voice;
      utt.onend = () => finish(true);
      utt.onerror = () => finish(false);
      // Safety fallback timeout so iOS Safari never freezes mid-sequence
      const estMs = Math.min(12000, Math.max(2200, String(text).length * 220 / Math.max(0.5, rate)));
      speakTimer = setTimeout(() => finish(true), estMs);
      try {
        window.speechSynthesis.speak(utt);
      } catch {
        finish(false);
      }
    });
  }

  function speakSingle(btnId, text, opts) {
    if (!synthAvailable()) {
      toast("呢個瀏覽器暫時未支援語音朗讀。");
      return;
    }
    const wasSame = !state.speech.seqRunning && state.speech.playingId === btnId;
    stopSpeech(true);
    if (wasSame) {
      updateSpeakButtonStyles();
      return;
    }
    state.speech.playingId = btnId;
    updateSpeakButtonStyles();
    const myToken = state.speech.seqToken;
    const voice = pickEnglishVoice(state.prefs.accent);
    const rate = (opts && opts.rate) || state.prefs.rate || 0.95;
    speakUtterance(text, voice ? voice.lang : state.prefs.accent, rate, voice).then(() => {
      if (myToken !== state.speech.seqToken) return;
      state.speech.playingId = null;
      updateSpeakButtonStyles();
    });
  }

  function speakEnQuiet(text) {
    if (!synthAvailable() || !text) return;
    stopSpeech(true);
    const voice = pickEnglishVoice(state.prefs.accent);
    speakUtterance(text, voice ? voice.lang : state.prefs.accent, state.prefs.rate || 0.95, voice);
  }

  async function startSequenceFrom(startIdx) {
    if (!synthAvailable()) {
      toast("呢個瀏覽器暫時未支援連讀。");
      return;
    }
    const words = getFilteredWords();
    if (!words.length) return;
    const safeStart = Math.max(0, Math.min(startIdx, words.length - 1));
    stopSpeech(true);
    const myToken = state.speech.seqToken;
    state.speech.seqRunning = true;
    state.speech.seqIndex = safeStart;

    for (let i = safeStart; i < words.length; i += 1) {
      if (myToken !== state.speech.seqToken) return;
      const w = words[i];
      state.speech.seqIndex = i;
      state.speech.playingId = `seq:${w.id}`;
      readCursors[state.prefs.level] = w.id;
      saveJsonStorage(KEYS.readCursor, readCursors);
      renderListView();
      const row = document.querySelector(`.vocab-item[data-word-id="${CSS.escape(w.id)}"]`);
      if (row) row.scrollIntoView({ behavior: "smooth", block: "nearest" });

      // 1. Read English word
      const enVoice = pickEnglishVoice(state.prefs.accent);
      const ok1 = await speakUtterance(w.word, enVoice ? enVoice.lang : state.prefs.accent, state.prefs.rate || 0.95, enVoice);
      if (!ok1 || myToken !== state.speech.seqToken) return;

      // 2. Small pause then optional Chinese meaning
      if (state.prefs.trLang !== "none" && w.meaning) {
        const cleanMeaning = w.meaning.replace(/[（(][^）)]*[）)]/g, "").replace(/[；;]/g, "，").trim();
        const zhVoice = pickChineseVoice(state.prefs.trLang);
        if (zhVoice && cleanMeaning) {
          await pauseMs(260);
          if (myToken !== state.speech.seqToken) return;
          const ok2 = await speakUtterance(cleanMeaning, zhVoice.lang, Math.min(1.15, (state.prefs.rate || 0.95) + 0.05), zhVoice);
          if (!ok2 || myToken !== state.speech.seqToken) return;
        }
      }
      await pauseMs(420);
    }

    if (myToken === state.speech.seqToken) {
      state.speech.seqRunning = false;
      state.speech.playingId = null;
      delete readCursors[state.prefs.level];
      saveJsonStorage(KEYS.readCursor, readCursors);
      renderListView();
      toast("呢組詞連讀完成！");
    }
  }

  function pauseMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function updateSpeakButtonStyles() {
    document.querySelectorAll("[data-speak-id]").forEach((btn) => {
      const id = btn.getAttribute("data-speak-id");
      const active = !state.speech.seqRunning && state.speech.playingId === id;
      btn.classList.toggle("playing", active);
      const lbl = btn.getAttribute("data-idle-label") || "讀";
      btn.textContent = active ? "■ 停" : `🔊 ${lbl}`;
    });
  }

  // ------------------------------------------------------------
  // Data loading (network-first when online, cached for offline)
  // ------------------------------------------------------------
  async function fetchJsonData(url, forceFresh) {
    const reqUrl = forceFresh ? `${url}?t=${Date.now()}` : url;
    const res = await fetch(reqUrl, { cache: forceFresh ? "no-store" : "default" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  }

  async function loadAllData(forceFresh) {
    const statusEl = document.getElementById("status-line");
    const cached = loadJsonStorage(KEYS.dataCache, null);
    if (cached && !forceFresh) {
      if (cached.builtinWords) state.builtinWords = cached.builtinWords;
      if (cached.grammarCards) state.grammarCards = cached.grammarCards;
      if (statusEl) statusEl.textContent = navigator.onLine ? "更新詞庫中…" : "離線模式 · 已讀取本機詞庫";
    }

    let updatedCount = 0;
    try {
      const results = await Promise.allSettled(
        LEVELS.map((l) => fetchJsonData(l.file, forceFresh)).concat([fetchJsonData("./data/grammar.json", forceFresh)])
      );
      LEVELS.forEach((l, idx) => {
        const r = results[idx];
        if (r.status === "fulfilled" && r.value && Array.isArray(r.value.words)) {
          state.builtinWords[l.id] = r.value.words.map((w) => ({ ...w, source: "builtin", level: l.id }));
          updatedCount += 1;
        }
      });
      const gr = results[LEVELS.length];
      if (gr.status === "fulfilled" && gr.value && Array.isArray(gr.value.cards)) {
        state.grammarCards = gr.value.cards;
        updatedCount += 1;
      }
      if (updatedCount > 0) {
        saveJsonStorage(KEYS.dataCache, {
          savedAt: new Date().toISOString(),
          builtinWords: state.builtinWords,
          grammarCards: state.grammarCards
        });
      }
    } catch {
      // stay on cached data
    }

    if (statusEl) {
      const total = LEVELS.reduce((s, l) => s + getWordsForLevel(l.id).length, 0);
      statusEl.textContent = navigator.onLine
        ? `離線可用 · 共 ${total} 詞・${state.grammarCards.length} 條文法`
        : `離線模式 · 共 ${total} 詞`;
    }

    if (forceFresh) {
      setToolMsg(updatedCount > 0 ? "已同步最新詞庫！" : "目前離線或無法連線，繼續用本機詞庫。", updatedCount === 0);
      toast(updatedCount > 0 ? "詞庫已更新！" : "目前離線，用緊本機詞庫");
    }

    state.ready = true;
    renderAll();
  }

  // ------------------------------------------------------------
  // Rendering: Filters, Flashcard, List, Grammar
  // ------------------------------------------------------------
  function filterChipsHtml(showShuffle) {
    const all = getWordsForLevel(state.prefs.level);
    const counts = { "全部": all.length };
    for (const w of all) {
      const p = normalizePos(w.pos);
      counts[p] = (counts[p] || 0) + 1;
    }
    const { done, total } = countMastered(state.prefs.level);
    const pct = total ? Math.round((done / total) * 100) : 0;
    return `
      <div class="progress-wrap" aria-label="已記住 ${done} / ${total} 詞">
        <div class="progress-fill" style="width:${pct}%"></div>
      </div>
      <div class="filter-row" role="group" aria-label="詞性篩選">
        ${POS_FILTERS.map((pos) => `
          <button type="button" class="chip" data-pos="${esc(pos)}" aria-pressed="${state.posFilter === pos}">
            ${esc(pos)} <small>${counts[pos] || 0}</small>
          </button>
        `).join("")}
      </div>
      <div class="sub-bar">
        <span>已記住 ${done} / ${total} 詞</span>
        <div class="sub-bar-right">
          <button type="button" class="mini-btn${state.unmasteredOnly ? " active" : ""}" id="btn-unmastered-toggle" aria-pressed="${state.unmasteredOnly}">只看未熟</button>
          ${showShuffle ? `<button type="button" class="mini-btn${state.shuffledIds ? " active" : ""}" id="btn-shuffle-toggle">${state.shuffledIds ? "還原" : "隨機"}</button>` : ""}
        </div>
      </div>
    `;
  }

  function bindFilterEvents(root) {
    root.querySelectorAll("[data-pos]").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopSpeech();
        state.posFilter = btn.getAttribute("data-pos") || "全部";
        state.cardIndex = 0;
        state.flipped = false;
        if (state.shuffledIds) state.shuffledIds = shuffle(getFilteredWords().map((w) => w.id));
        renderActiveTab();
      });
    });
    const unBtn = root.querySelector("#btn-unmastered-toggle");
    if (unBtn) {
      unBtn.addEventListener("click", () => {
        stopSpeech();
        state.unmasteredOnly = !state.unmasteredOnly;
        state.cardIndex = 0;
        state.flipped = false;
        renderActiveTab();
      });
    }
    const shBtn = root.querySelector("#btn-shuffle-toggle");
    if (shBtn) {
      shBtn.addEventListener("click", () => {
        stopSpeech();
        if (state.shuffledIds) {
          state.shuffledIds = null;
        } else {
          state.shuffledIds = shuffle(getFilteredWords().map((w) => w.id));
        }
        state.cardIndex = 0;
        state.flipped = false;
        renderActiveTab();
      });
    }
  }

  function renderCardView() {
    const el = document.getElementById("view-card");
    if (!el) return;
    const words = getFilteredWords();
    if (state.cardIndex >= words.length) state.cardIndex = 0;
    const w = words[state.cardIndex];

    if (!w) {
      el.innerHTML = `
        ${filterChipsHtml(true)}
        <div class="empty-state">
          <p>${state.unmasteredOnly ? "呢組詞全部記住晒！叻！" : "呢個分類暫時未有生字。"}</p>
          ${state.unmasteredOnly ? `<button type="button" class="btn-outline" id="btn-show-all">睇返全部詞</button>` : ""}
        </div>
      `;
      bindFilterEvents(el);
      const allBtn = el.querySelector("#btn-show-all");
      if (allBtn) allBtn.addEventListener("click", () => { state.unmasteredOnly = false; renderActiveTab(); });
      return;
    }

    const done = isMastered(w.id);
    const meta = levelMeta(state.prefs.level);

    el.innerHTML = `
      ${filterChipsHtml(true)}
      <div class="card-scene" id="flashcard" role="button" tabindex="0" aria-pressed="${state.flipped}" aria-label="點一下翻卡">
        <div class="card-inner${state.flipped ? " is-flipped" : ""}">
          <!-- FRONT: English only -->
          <div class="card-face card-front" aria-hidden="${state.flipped}">
            <div>
              <div class="card-accent-bar" aria-hidden="true"></div>
              <div class="card-top">
                <span class="pos-badge">${esc(meta.label)} · ${esc(w.pos)}</span>
                <span class="topic-tag">${esc(w.topic || "")}${done ? " · ✓" : ""}</span>
              </div>
            </div>
            <div class="card-center">
              <span class="sec-tag sec-tag-en">英文</span>
              <p class="word-main" lang="en">${esc(w.word)}</p>
              ${w.ipa ? `<p class="word-ipa">${esc(w.ipa)}</p>` : ""}
              <button type="button" class="speak-btn" data-speak-id="card:${esc(w.id)}" data-speak-text="${esc(w.word)}" data-idle-label="讀音" data-speak-control>🔊 讀音</button>
            </div>
            <div class="card-foot">
              <span>${state.cardIndex + 1} / ${words.length}</span>
              <span>點卡片翻開解釋與例句</span>
            </div>
          </div>
          <!-- BACK: Clean separated blocks for 英文 / 解釋 / 例句 / 貼士 -->
          <div class="card-face card-back" aria-hidden="${!state.flipped}">
            <div>
              <div class="card-accent-bar" aria-hidden="true"></div>
              <div class="card-top">
                <span class="pos-badge">${esc(w.pos)}</span>
                <span class="topic-tag">${esc(w.topic || "")}${done ? " · ✓" : ""}</span>
              </div>
            </div>
            <div class="back-sections">
              <div class="block-en" data-speak-control>
                <div class="block-en-main">
                  <span class="sec-tag sec-tag-en">英文</span>
                  <p class="block-en-word" lang="en">${esc(w.word)}${w.ipa ? `<span class="block-en-ipa">${esc(w.ipa)}</span>` : ""}</p>
                </div>
                <button type="button" class="speak-btn" data-speak-id="card-back:${esc(w.id)}" data-speak-text="${esc(w.word)}" data-idle-label="讀" data-speak-control>🔊 讀</button>
              </div>
              <div class="block-meaning">
                <span class="sec-tag sec-tag-zh">解釋</span>
                <p class="card-meaning">${esc(w.meaning)}</p>
              </div>
              ${w.example ? `
                <div class="block-example" data-speak-control>
                  <div class="block-ex-head">
                    <span class="sec-tag sec-tag-ex">例句</span>
                    <button type="button" class="speak-btn speak-coral" data-speak-id="ex:${esc(w.id)}" data-speak-text="${esc(w.example)}" data-idle-label="讀句" data-speak-control>🔊 讀句</button>
                  </div>
                  <p class="card-example-en" lang="en">${esc(w.example)}</p>
                  ${w.exampleZh ? `<p class="card-example-zh">${esc(w.exampleZh)}</p>` : ""}
                </div>
              ` : ""}
              ${w.tip ? `
                <div class="block-tip">
                  <span class="sec-tag sec-tag-tip">貼士</span>
                  <span>${esc(w.tip)}</span>
                </div>
              ` : ""}
            </div>
            <div class="card-foot">
              <span>${state.cardIndex + 1} / ${words.length}</span>
              <span>點一下翻回正面</span>
            </div>
          </div>
        </div>
      </div>

      <div class="card-controls">
        <button type="button" class="btn-outline" id="btn-prev">← 上一張</button>
        <button type="button" class="btn-primary" id="btn-next">下一張 →</button>
      </div>
      <div class="mastery-row">
        <button type="button" class="btn-review" id="btn-mark-review">未熟（再溫）</button>
        <button type="button" class="btn-know${done ? " is-on" : ""}" id="btn-mark-know">${done ? "✓ 已記住" : "標記已記住"}</button>
      </div>
      <p class="kb-hint">提示：左右方向鍵換卡，空白鍵翻面。</p>
    `;

    bindFilterEvents(el);
    bindSpeakButtons(el);

    const card = el.querySelector("#flashcard");
    const doFlip = () => {
      state.flipped = !state.flipped;
      const inner = card.querySelector(".card-inner");
      if (inner) inner.classList.toggle("is-flipped", state.flipped);
      card.setAttribute("aria-pressed", String(state.flipped));
      const f = card.querySelector(".card-front");
      const b = card.querySelector(".card-back");
      if (f) f.setAttribute("aria-hidden", String(state.flipped));
      if (b) b.setAttribute("aria-hidden", String(!state.flipped));
    };
    card.addEventListener("click", (e) => {
      if (e.target.closest("[data-speak-control]")) return;
      if ((window.getSelection()?.toString() || "").length > 0) return;
      doFlip();
    });
    card.addEventListener("keydown", (e) => {
      if (e.target.closest("[data-speak-control]")) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); doFlip(); }
    });

    el.querySelector("#btn-prev").addEventListener("click", () => {
      stopSpeech();
      state.flipped = false;
      state.cardIndex = (state.cardIndex - 1 + words.length) % words.length;
      renderCardView();
    });
    el.querySelector("#btn-next").addEventListener("click", () => {
      stopSpeech();
      state.flipped = false;
      state.cardIndex = (state.cardIndex + 1) % words.length;
      renderCardView();
    });
    el.querySelector("#btn-mark-know").addEventListener("click", () => {
      setMastered(w.id, !done);
      if (!done && words.length > 1) {
        state.flipped = false;
        state.cardIndex = (state.cardIndex + 1) % words.length;
        toast("太好喇，已記住「" + w.word + "」！");
      }
      renderCardView();
    });
    el.querySelector("#btn-mark-review").addEventListener("click", () => {
      setMastered(w.id, false);
      state.flipped = false;
      if (words.length > 1) state.cardIndex = (state.cardIndex + 1) % words.length;
      toast("已留低之後再溫「" + w.word + "」");
      renderCardView();
    });
    updateSpeakButtonStyles();
  }

  function renderListView() {
    const el = document.getElementById("view-list");
    if (!el) return;
    const words = getFilteredWords();
    const savedId = readCursors[state.prefs.level];
    const resumeIdx = savedId ? words.findIndex((w) => w.id === savedId) : -1;
    const isSeq = state.speech.seqRunning;
    const curWord = isSeq ? words[state.speech.seqIndex] : null;
    const trLabel = state.prefs.trLang === "yue" ? "廣東話" : state.prefs.trLang === "cmn" ? "普通話" : "只讀英文";
    const showMeaning = state.prefs.showMeaning !== false;
    const showExample = state.prefs.showExample !== false;

    el.innerHTML = `
      ${filterChipsHtml(true)}
      <div class="read-bar">
        <button type="button" class="mini-btn${isSeq ? " active" : ""}" id="btn-seq-toggle" ${words.length ? "" : "disabled"}>
          ${isSeq ? "■ 停止連讀" : resumeIdx >= 0 ? `▶ 繼續連讀（第 ${resumeIdx + 1} 詞）` : "▶ 連讀全部"}
        </button>
        ${resumeIdx >= 0 || isSeq ? `<button type="button" class="mini-btn" id="btn-seq-restart">從頭開始</button>` : ""}
        <button type="button" class="mini-btn tog-meaning${showMeaning ? " active" : ""}" id="btn-toggle-meaning" aria-pressed="${showMeaning}">
          ${showMeaning ? "解釋：開" : "解釋：遮"}
        </button>
        <button type="button" class="mini-btn tog-example${showExample ? " active" : ""}" id="btn-toggle-example" aria-pressed="${showExample}">
          ${showExample ? "例句：開" : "例句：關"}
        </button>
        <span style="margin-left:auto;font-size:0.78rem;color:var(--muted);">${state.prefs.accent === "en-GB" ? "英式" : "美式"} · ${trLabel}</span>
        <p class="read-bar-note">每詞已分開「英文／解釋／例句」；可以關掉「解釋」當自測表。按「由此」即由嗰詞連讀。</p>
      </div>
      ${words.length === 0 ? `<div class="empty-state">呢個篩選未有生字。</div>` : `
        <ul class="vocab-list" aria-label="生字列表">
          ${words.map((w, idx) => {
            const playingHere = curWord && curWord.id === w.id;
            const resumeHere = !isSeq && resumeIdx === idx;
            const done = isMastered(w.id);
            return `
              <li class="vocab-item${playingHere ? " is-playing" : ""}${resumeHere ? " is-resume" : ""}" data-word-id="${esc(w.id)}">
                <div class="vi-en-row">
                  <div class="vi-en-info">
                    <div class="vocab-item-head">
                      <span class="sec-tag sec-tag-en">英文</span>
                      <span class="vocab-item-word" lang="en">${esc(w.word)}</span>
                      ${w.ipa ? `<span class="vocab-item-ipa">${esc(w.ipa)}</span>` : ""}
                      <span class="vi-pos-mini">${esc(w.pos)}</span>
                      ${done ? `<span class="done-dot" title="已記住"></span>` : ""}
                    </div>
                  </div>
                  <div class="vi-actions">
                    <button type="button" class="speak-btn" data-speak-id="list:${esc(w.id)}" data-speak-text="${esc(w.word)}" data-idle-label="讀">🔊 讀</button>
                    <button type="button" class="mini-btn${playingHere ? " active" : ""}" data-seq-from="${idx}">${playingHere ? "停" : "由此"}</button>
                    <button type="button" class="mini-btn" data-copy-word="${esc(w.word)}">複製</button>
                    <button type="button" class="mini-btn${done ? " active" : ""}" data-toggle-done="${esc(w.id)}">${done ? "✓" : "記住"}</button>
                  </div>
                </div>
                ${showMeaning ? `
                  <div class="vi-zh-block">
                    <span class="sec-tag sec-tag-zh">解釋</span>
                    <span class="vi-zh-text">${esc(w.meaning)}</span>
                  </div>
                ` : ""}
                ${showExample && w.example ? `
                  <div class="vi-ex-block">
                    <div class="vi-ex-en-row">
                      <div style="min-width:0;">
                        <span class="sec-tag sec-tag-ex" style="margin-bottom:3px;">例句</span>
                        <p class="vi-ex-en" lang="en">${esc(w.example)}</p>
                      </div>
                      <button type="button" class="speak-btn speak-coral" style="min-height:30px;padding:3px 10px;font-size:0.78rem;" data-speak-id="lex:${esc(w.id)}" data-speak-text="${esc(w.example)}" data-idle-label="讀句">🔊 讀句</button>
                    </div>
                    ${showMeaning && w.exampleZh ? `<p class="vi-ex-zh">${esc(w.exampleZh)}</p>` : ""}
                  </div>
                ` : ""}
                ${showMeaning && w.tip ? `
                  <div class="vi-tip-block">
                    <span class="sec-tag sec-tag-tip">貼士</span>
                    <span>${esc(w.tip)}</span>
                  </div>
                ` : ""}
              </li>
            `;
          }).join("")}
        </ul>
      `}
    `;

    bindFilterEvents(el);
    bindSpeakButtons(el);

    const mBtn = el.querySelector("#btn-toggle-meaning");
    if (mBtn) {
      mBtn.addEventListener("click", () => {
        state.prefs.showMeaning = !showMeaning;
        saveJsonStorage(KEYS.prefs, state.prefs);
        renderListView();
      });
    }
    const eBtn = el.querySelector("#btn-toggle-example");
    if (eBtn) {
      eBtn.addEventListener("click", () => {
        state.prefs.showExample = !showExample;
        saveJsonStorage(KEYS.prefs, state.prefs);
        renderListView();
      });
    }
    const seqBtn = el.querySelector("#btn-seq-toggle");
    if (seqBtn) {
      seqBtn.addEventListener("click", () => {
        if (state.speech.seqRunning) {
          stopSpeech();
          renderListView();
        } else {
          startSequenceFrom(resumeIdx >= 0 ? resumeIdx : 0);
        }
      });
    }
    const restartBtn = el.querySelector("#btn-seq-restart");
    if (restartBtn) {
      restartBtn.addEventListener("click", () => startSequenceFrom(0));
    }
    el.querySelectorAll("[data-seq-from]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-seq-from"));
        const w = words[idx];
        if (state.speech.seqRunning && state.speech.playingId === `seq:${w.id}`) {
          stopSpeech();
          renderListView();
        } else {
          startSequenceFrom(idx);
        }
      });
    });
    el.querySelectorAll("[data-copy-word]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const txt = btn.getAttribute("data-copy-word") || "";
        try {
          await navigator.clipboard.writeText(txt);
          toast(`已複製「${txt}」`);
        } catch {
          toast("複製失敗，可長按文字複製");
        }
      });
    });
    el.querySelectorAll("[data-toggle-done]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-toggle-done");
        setMastered(id, !isMastered(id));
        renderListView();
      });
    });
    updateSpeakButtonStyles();
  }

  function renderGrammarView() {
    const el = document.getElementById("view-grammar");
    if (!el) return;
    const cards = getGrammarForLevel(state.prefs.level);
    const meta = levelMeta(state.prefs.level);
    if (!cards.length) {
      el.innerHTML = `<div class="empty-state">呢個階段暫時未有文法筆記。</div>`;
      return;
    }

    el.innerHTML = `
      <div class="sub-bar">
        <span>${esc(meta.label)}重點文法 · 共 ${cards.length} 課</span>
        <button type="button" class="mini-btn" id="btn-go-grammar-game">去玩文法填空 →</button>
      </div>
      <div class="grammar-list">
        ${cards.map((c) => {
          const q = c.quiz && c.quiz[0];
          const chosen = state.grammarAnswers[c.id];
          return `
            <article class="grammar-card">
              <div class="grammar-head">
                <div>
                  <span class="pos-badge">${esc(c.tag || "文法")}</span>
                  <h3>${esc(c.title)}</h3>
                </div>
              </div>
              <div class="grammar-pattern">${esc(c.pattern)}</div>
              <div class="grammar-explain-box">
                <span class="sec-tag sec-tag-zh">解釋</span>
                <p class="grammar-explain">${esc(c.explain)}</p>
              </div>
              <div class="grammar-examples">
                ${(c.examples || []).map((ex, i) => `
                  <div class="grammar-ex">
                    <div class="grammar-ex-top">
                      <div>
                        <span class="sec-tag sec-tag-ex" style="margin-bottom:3px;">例句</span>
                        <p class="grammar-ex-en" lang="en">${esc(ex.en)}</p>
                      </div>
                      <button type="button" class="speak-btn speak-coral" data-speak-id="gex:${esc(c.id)}:${i}" data-speak-text="${esc(ex.en)}" data-idle-label="讀">🔊 讀</button>
                    </div>
                    <p class="grammar-ex-zh">${esc(ex.zh)}</p>
                  </div>
                `).join("")}
              </div>
              ${c.mistake ? `
                <div class="grammar-mistake">
                  <div><span class="sec-tag sec-tag-tip" style="margin-right:5px;">常見錯誤</span><span class="wrong">${esc(c.mistake.wrong)}</span> → <span class="right">${esc(c.mistake.right)}</span></div>
                  <div style="margin-top:3px;color:var(--brand-coral-ink);">${esc(c.mistake.why)}</div>
                </div>
              ` : ""}
              ${q ? `
                <div class="grammar-check">
                  <p class="grammar-check-q">小試牛刀：${esc(q.sentence)}</p>
                  <div class="inline-opts">
                    ${q.options.map((opt) => {
                      let cls = "opt-btn";
                      if (chosen) {
                        if (opt === q.answer) cls += " correct";
                        else if (opt === chosen) cls += " wrong";
                      }
                      return `<button type="button" class="${cls}" data-gq="${esc(c.id)}" data-opt="${esc(opt)}">${esc(opt)}</button>`;
                    }).join("")}
                  </div>
                  ${chosen ? `<p class="feedback-line ${chosen === q.answer ? "ok" : "err"}">${chosen === q.answer ? "✓ 答啱！" : `正確答案係「${esc(q.answer)}」。`}${esc(q.explain)}</p>` : ""}
                </div>
              ` : ""}
            </article>
          `;
        }).join("")}
      </div>
    `;

    bindSpeakButtons(el);
    el.querySelector("#btn-go-grammar-game").addEventListener("click", () => {
      switchTab("game");
      if (window.EnVocabGames && window.EnVocabGames.openMode) {
        window.EnVocabGames.openMode("grammar");
      }
    });
    el.querySelectorAll("[data-gq]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const gid = btn.getAttribute("data-gq");
        const opt = btn.getAttribute("data-opt");
        state.grammarAnswers[gid] = opt;
        renderGrammarView();
      });
    });
    updateSpeakButtonStyles();
  }

  function bindSpeakButtons(root) {
    root.querySelectorAll("[data-speak-id]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = btn.getAttribute("data-speak-id");
        const text = btn.getAttribute("data-speak-text") || "";
        speakSingle(id, text);
      });
    });
  }

  // ------------------------------------------------------------
  // Import / Export Custom JSON Packs
  // ------------------------------------------------------------
  function renderCustomPacksList() {
    const el = document.getElementById("custom-packs-list");
    if (!el) return;
    if (!state.customPacks.length) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML = state.customPacks.map((p) => `
      <div class="custom-pack-row">
        <span>${esc(levelMeta(p.level).label)} · ${esc(p.name)}（${p.words.length} 詞）</span>
        <button type="button" class="btn-ghost danger-text" data-del-pack="${esc(p.id)}">移除</button>
      </div>
    `).join("");
    el.querySelectorAll("[data-del-pack]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.getAttribute("data-del-pack");
        state.customPacks = state.customPacks.filter((p) => p.id !== pid);
        saveJsonStorage(KEYS.customPacks, state.customPacks);
        renderCustomPacksList();
        renderAll();
        toast("已移除自訂詞表");
      });
    });
  }

  function validateAndImportJson(text, fileName) {
    let raw;
    try {
      raw = JSON.parse(String(text || "").replace(/^\uFEFF/, "").trim());
    } catch {
      setToolMsg("檔案唔係有效 JSON，請檢查逗號或引號。", true);
      return;
    }
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.words) ? raw.words : null);
    if (!list || !list.length) {
      setToolMsg("JSON 入面要包含 words 陣列。", true);
      return;
    }
    const validLevels = new Set(LEVELS.map((l) => l.id));
    const level = (raw && validLevels.has(raw.level)) ? raw.level : state.prefs.level;
    const packId = `c-${Date.now().toString(36)}`;
    const existing = new Set(getWordsForLevel(level).map((w) => w.word.toLowerCase()));
    const added = [];
    let skipped = 0;

    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (!item || typeof item.word !== "string" || !item.word.trim() || typeof item.meaning !== "string" || !item.meaning.trim()) {
        setToolMsg(`第 ${i + 1} 筆資料缺少 word 或 meaning。`, true);
        return;
      }
      const word = item.word.trim();
      if (existing.has(word.toLowerCase())) {
        skipped += 1;
        continue;
      }
      existing.add(word.toLowerCase());
      const example = typeof item.example === "string" ? item.example.trim() : "";
      const answer = typeof item.answer === "string" && item.answer.trim() ? item.answer.trim() : word;
      added.push({
        id: `${packId}-${i}`,
        word,
        ipa: typeof item.ipa === "string" ? item.ipa.trim() : "",
        pos: normalizePos(item.pos || item.type || "名詞"),
        meaning: item.meaning.trim(),
        example,
        answer,
        exampleZh: typeof item.exampleZh === "string" ? item.exampleZh.trim() : "",
        topic: typeof item.topic === "string" ? item.topic.trim() : "自訂",
        tip: typeof item.tip === "string" ? item.tip.trim() : "",
        source: "import",
        level
      });
    }

    if (!added.length) {
      setToolMsg(`所有 ${skipped} 個詞已經喺詞庫入面。`, false);
      return;
    }

    const pack = {
      id: packId,
      name: (raw && raw.theme) || String(fileName || "自訂詞表").replace(/\.json$/i, ""),
      level,
      words: added
    };
    state.customPacks.push(pack);
    saveJsonStorage(KEYS.customPacks, state.customPacks);
    renderCustomPacksList();
    renderAll();
    setToolMsg(`已加入 ${added.length} 詞至「${levelMeta(level).label}」${skipped ? `（略過 ${skipped} 重複）` : ""}。`, false);
    toast(`已匯入 ${added.length} 個新詞！`);
  }

  function templateJsonString() {
    return JSON.stringify({
      level: state.prefs.level,
      theme: "自訂主題",
      words: [
        {
          word: "curious",
          ipa: "/ˈkjʊəriəs/",
          pos: "形容詞",
          meaning: "好奇的",
          example: "Kids are curious about the stars.",
          answer: "curious",
          exampleZh: "小朋友對星星感到好奇。",
          topic: "性格",
          tip: "配搭：curious about"
        }
      ]
    }, null, 2);
  }

  // ------------------------------------------------------------
  // Navigation & Settings Sync
  // ------------------------------------------------------------
  function syncHeaderUI() {
    document.documentElement.setAttribute("data-stage", state.prefs.level);
    const fsize = state.prefs.fontSize || "lg";
    document.documentElement.setAttribute("data-font", fsize);
    const fBtn = document.getElementById("btn-font-cycle");
    if (fBtn) fBtn.textContent = fsize === "md" ? "字：中" : fsize === "xl" ? "字：特大" : "字：大";
    document.querySelectorAll("[data-fsize]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.getAttribute("data-fsize") === fsize));
    });
    document.querySelectorAll(".level-pill").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.getAttribute("data-level") === state.prefs.level));
    });
    document.querySelectorAll(".mode-tabs button").forEach((btn) => {
      btn.setAttribute("aria-selected", String(btn.getAttribute("data-tab") === state.prefs.tab));
    });
    ["card", "list", "grammar", "game"].forEach((tab) => {
      const panel = document.getElementById(`view-${tab}`);
      if (panel) panel.hidden = tab !== state.prefs.tab;
    });
    document.querySelectorAll("[data-accent]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.getAttribute("data-accent") === state.prefs.accent));
    });
    document.querySelectorAll("[data-trlang]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.getAttribute("data-trlang") === state.prefs.trLang));
    });
    document.querySelectorAll("[data-rate]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(Number(btn.getAttribute("data-rate")) === Number(state.prefs.rate)));
    });
  }

  function switchTab(tab) {
    stopSpeech();
    state.prefs.tab = tab;
    saveJsonStorage(KEYS.prefs, state.prefs);
    syncHeaderUI();
    renderActiveTab();
  }

  function switchLevel(level) {
    stopSpeech();
    state.prefs.level = level;
    state.shuffledIds = null;
    state.cardIndex = 0;
    state.flipped = false;
    saveJsonStorage(KEYS.prefs, state.prefs);
    syncHeaderUI();
    if (window.EnVocabGames && window.EnVocabGames.onLevelChange) {
      window.EnVocabGames.onLevelChange();
    }
    renderActiveTab();
  }

  function renderActiveTab() {
    if (!state.ready) return;
    if (state.prefs.tab === "card") renderCardView();
    else if (state.prefs.tab === "list") renderListView();
    else if (state.prefs.tab === "grammar") renderGrammarView();
    else if (state.prefs.tab === "game" && window.EnVocabGames && window.EnVocabGames.render) {
      window.EnVocabGames.render();
    }
  }

  function renderAll() {
    syncHeaderUI();
    renderCustomPacksList();
    renderActiveTab();
  }

  function bindShell() {
    document.querySelectorAll(".level-pill").forEach((btn) => {
      btn.addEventListener("click", () => switchLevel(btn.getAttribute("data-level")));
    });
    document.querySelectorAll(".mode-tabs button").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.getAttribute("data-tab")));
    });

    const settingsBtn = document.getElementById("btn-settings");
    const drawer = document.getElementById("panel-tools");
    settingsBtn.addEventListener("click", () => {
      const open = drawer.hidden;
      drawer.hidden = !open;
      settingsBtn.setAttribute("aria-expanded", String(open));
    });

    document.querySelectorAll("[data-accent]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.prefs.accent = btn.getAttribute("data-accent");
        saveJsonStorage(KEYS.prefs, state.prefs);
        syncHeaderUI();
        if (state.prefs.tab === "list") renderListView();
      });
    });
    document.querySelectorAll("[data-trlang]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.prefs.trLang = btn.getAttribute("data-trlang");
        saveJsonStorage(KEYS.prefs, state.prefs);
        syncHeaderUI();
        if (state.prefs.tab === "list") renderListView();
      });
    });
    document.querySelectorAll("[data-rate]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.prefs.rate = Number(btn.getAttribute("data-rate")) || 0.95;
        saveJsonStorage(KEYS.prefs, state.prefs);
        syncHeaderUI();
      });
    });
    document.querySelectorAll("[data-fsize]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.prefs.fontSize = btn.getAttribute("data-fsize") || "lg";
        saveJsonStorage(KEYS.prefs, state.prefs);
        syncHeaderUI();
      });
    });
    const fontCycleBtn = document.getElementById("btn-font-cycle");
    if (fontCycleBtn) {
      fontCycleBtn.addEventListener("click", () => {
        const order = ["lg", "xl", "md"];
        const cur = state.prefs.fontSize || "lg";
        const next = order[(order.indexOf(cur) + 1) % order.length];
        state.prefs.fontSize = next;
        saveJsonStorage(KEYS.prefs, state.prefs);
        syncHeaderUI();
        toast(next === "xl" ? "已轉做「特大」字體" : next === "md" ? "已轉做「標準」字體" : "已轉做「大字」字體");
      });
    }

    document.getElementById("btn-sync").addEventListener("click", () => loadAllData(true));
    document.getElementById("import-file").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      if (file.size > 500_000) { setToolMsg("檔案太大（上限 500KB）。", true); return; }
      try {
        const text = await file.text();
        validateAndImportJson(text, file.name);
      } catch {
        setToolMsg("讀唔到呢個檔案。", true);
      }
    });
    document.getElementById("btn-export-custom").addEventListener("click", () => {
      if (!state.customPacks.length) { setToolMsg("暫時未有自訂詞表可匯出。", false); return; }
      const blob = new Blob([JSON.stringify(state.customPacks, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "english-vocab-custom.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setToolMsg("已下載自訂詞表備份。", false);
    });
    document.getElementById("btn-copy-template").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(templateJsonString());
        setToolMsg("已複製 JSON 模版！改完即可匯入或放上 GitHub。", false);
      } catch {
        setToolMsg("複製失敗，可打開 README 查看格式。", true);
      }
    });
    document.getElementById("btn-reset-mastery").addEventListener("click", () => {
      const meta = levelMeta(state.prefs.level);
      if (!confirm(`確定要重設「${meta.label}」全部已記住進度？`)) return;
      for (const w of getWordsForLevel(state.prefs.level)) {
        delete state.mastery[w.id];
      }
      saveJsonStorage(KEYS.mastery, state.mastery);
      renderActiveTab();
      toast(`已重設${meta.label}進度`);
    });

    // Keyboard shortcuts for flashcard mode
    window.addEventListener("keydown", (e) => {
      if (state.prefs.tab !== "card") return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      const words = getFilteredWords();
      if (!words.length) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        stopSpeech();
        state.flipped = false;
        state.cardIndex = (state.cardIndex + 1) % words.length;
        renderCardView();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stopSpeech();
        state.flipped = false;
        state.cardIndex = (state.cardIndex - 1 + words.length) % words.length;
        renderCardView();
      } else if (e.key === " " && !(t instanceof HTMLElement && t.closest("[data-speak-control]"))) {
        e.preventDefault();
        const card = document.getElementById("flashcard");
        if (card) card.click();
      }
    });

    // PWA Service Worker + Install prompt
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => undefined);
    }
    const installBtn = document.getElementById("btn-install");
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      state.deferredPrompt = e;
      if (installBtn) installBtn.hidden = false;
    });
    window.addEventListener("appinstalled", () => {
      state.deferredPrompt = null;
      if (installBtn) installBtn.hidden = true;
      toast("已安裝！離線都用得。");
    });
    if (installBtn) {
      installBtn.addEventListener("click", async () => {
        if (!state.deferredPrompt) return;
        await state.deferredPrompt.prompt();
        const res = await state.deferredPrompt.userChoice;
        if (res.outcome === "accepted") installBtn.hidden = true;
        state.deferredPrompt = null;
      });
    }

    // Online/offline live status
    window.addEventListener("offline", () => {
      const el = document.getElementById("status-line");
      if (el) el.textContent = "離線模式 · 繼續安心溫習";
    });
    window.addEventListener("online", () => {
      const el = document.getElementById("status-line");
      if (el) {
        const total = LEVELS.reduce((s, l) => s + getWordsForLevel(l.id).length, 0);
        el.textContent = `離線可用 · 共 ${total} 詞・${state.grammarCards.length} 條文法`;
      }
    });
  }

  // Expose API for js/games.js
  window.EnVocab = {
    getCurrentLevel: () => state.prefs.level,
    getLevelLabel: (id) => levelMeta(id).label,
    getWords: getWordsForLevel,
    getGrammar: getGrammarForLevel,
    isMastered,
    setMastered,
    speakEn: speakEnQuiet,
    stopSpeech,
    shuffle,
    esc,
    toast,
    switchTab
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { bindShell(); loadAllData(false); });
  } else {
    bindShell();
    loadAllData(false);
  }
})();
