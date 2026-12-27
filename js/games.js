(function () {
  "use strict";

  const gameState = {
    mode: "menu", // menu | quiz | match | fill | grammar
    onlyUnmastered: false,
    quizDir: "en2zh", // en2zh | zh2en
    fillMode: "choice", // choice | type
    round: null
  };

  function api() {
    return window.EnVocab;
  }

  function poolWords() {
    const E = api();
    const all = E.getWords(E.getCurrentLevel());
    if (gameState.onlyUnmastered) {
      const un = all.filter((w) => !E.isMastered(w.id));
      if (un.length >= 4) return un;
    }
    return all;
  }

  function sampleDistractors(target, pool, count, getKey) {
    const E = api();
    const targetKey = getKey(target).toLowerCase();
    const samePos = pool.filter((w) => w.id !== target.id && w.pos === target.pos && getKey(w).toLowerCase() !== targetKey);
    const others = pool.filter((w) => w.id !== target.id && w.pos !== target.pos && getKey(w).toLowerCase() !== targetKey);
    const candidates = E.shuffle(samePos).concat(E.shuffle(others));
    const seen = new Set([targetKey]);
    const out = [];
    for (const c of candidates) {
      const k = getKey(c).toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(c);
      if (out.length >= count) break;
    }
    return out;
  }

  function maskAnswer(sentence, answer, revealed) {
    const E = api();
    const raw = String(sentence || "");
    const ans = String(answer || "").trim();
    if (!ans) return E.esc(raw);
    const idx = raw.toLowerCase().indexOf(ans.toLowerCase());
    if (idx < 0) return E.esc(raw) + ' <span class="blank-slot">' + (revealed ? E.esc(ans) : "______") + "</span>";
    const before = raw.slice(0, idx);
    const hit = raw.slice(idx, idx + ans.length);
    const after = raw.slice(idx + ans.length);
    return E.esc(before) + '<span class="blank-slot">' + (revealed ? E.esc(hit) : "&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;") + "</span>" + E.esc(after);
  }

  function shortMeaning(m) {
    return String(m || "").split(/[；;]/)[0].trim();
  }

  function renderMenu(el) {
    const E = api();
    const levelLabel = E.getLevelLabel(E.getCurrentLevel());
    const allWords = E.getWords(E.getCurrentLevel());
    const unCount = allWords.filter((w) => !E.isMastered(w.id)).length;
    const gCards = E.getGrammar(E.getCurrentLevel());
    const gQCount = gCards.reduce((sum, c) => sum + ((c.quiz && c.quiz.length) || 0), 0);

    el.innerHTML = `
      <div class="sub-bar">
        <span>${E.esc(levelLabel)}小遊戲 · 共 ${allWords.length} 詞・${gQCount} 條文法題</span>
        <button type="button" class="mini-btn${gameState.onlyUnmastered ? " active" : ""}" id="g-unmastered" ${unCount < 4 ? "disabled" : ""}>
          只練未熟 (${unCount})
        </button>
      </div>
      <div class="game-menu">
        <button type="button" class="game-card-btn game-card-fill" data-open-game="fill">
          <strong>生字填空位</strong>
          <span>睇例句同中文意思填入正確生字（可揀輕鬆選詞或打字拼寫）</span>
        </button>
        <button type="button" class="game-card-btn game-card-match" data-open-game="match">
          <strong>詞彙連連看</strong>
          <span>6 組中英文配對消除，考反應兼記意思</span>
        </button>
        <button type="button" class="game-card-btn game-card-quiz" data-open-game="quiz">
          <strong>四選一快答</strong>
          <span>英譯中／中譯英，答完自動讀出英文</span>
        </button>
        <button type="button" class="game-card-btn game-card-grammar" data-open-game="grammar">
          <strong>文法填空挑戰</strong>
          <span>${E.esc(levelLabel)}重點文法 ${gQCount} 題，即時講解答案原因</span>
        </button>
      </div>
      <p class="kb-hint">提示：全部遊戲完全離線運作，答啱會自動幫你溫習進度加分。</p>
    `;

    el.querySelector("#g-unmastered").addEventListener("click", () => {
      gameState.onlyUnmastered = !gameState.onlyUnmastered;
      renderMenu(el);
    });
    el.querySelectorAll("[data-open-game]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openMode(btn.getAttribute("data-open-game"));
      });
    });
  }

  // ============================================================
  // GAME 1: 四選一快答 (Quick Quiz)
  // ============================================================
  function startQuiz(customItems) {
    const E = api();
    const pool = poolWords();
    if (pool.length < 4) { E.toast("需要最少 4 個生字先可以玩測驗。"); return; }
    const items = E.shuffle(customItems || pool).slice(0, 10);
    const questions = items.map((target) => {
      const getKey = gameState.quizDir === "en2zh" ? (w) => shortMeaning(w.meaning) : (w) => w.word;
      const dist = sampleDistractors(target, pool, 3, getKey);
      return {
        target,
        options: E.shuffle([target].concat(dist))
      };
    });
    gameState.mode = "quiz";
    gameState.round = { idx: 0, score: 0, chosenId: null, wrongs: [], questions };
    render();
  }

  function renderQuiz(el) {
    const E = api();
    const r = gameState.round;
    if (r.idx >= r.questions.length) {
      renderResult(el, "四選一快答完成", r.score, r.questions.length, r.wrongs, () => startQuiz(), r.wrongs.length ? () => startQuiz(r.wrongs.map((x) => x.target)) : null);
      return;
    }
    const q = r.questions[r.idx];
    const isEn2Zh = gameState.quizDir === "en2zh";
    el.innerHTML = `
      <div class="game-stage">
        <div class="game-head">
          <button type="button" class="mini-btn" id="g-back">← 遊戲選單</button>
          <div class="seg">
            <button type="button" data-dir="en2zh" aria-pressed="${isEn2Zh}">英→中</button>
            <button type="button" data-dir="zh2en" aria-pressed="${!isEn2Zh}">中→英</button>
          </div>
          <span>${r.idx + 1} / ${r.questions.length}</span>
        </div>
        <div class="game-prompt">
          <div class="${isEn2Zh ? "gp-box-en" : "gp-box-zh"}">
            <span class="sec-tag ${isEn2Zh ? "sec-tag-en" : "sec-tag-zh"}" style="margin-bottom:4px;">${isEn2Zh ? "英文" : "解釋"}</span>
            <p class="game-prompt-big" ${isEn2Zh ? 'lang="en"' : ""}>${E.esc(isEn2Zh ? q.target.word : shortMeaning(q.target.meaning))}</p>
            <p class="game-prompt-sub">${isEn2Zh ? `${E.esc(q.target.pos)}${q.target.ipa ? " · " + E.esc(q.target.ipa) : ""}` : E.esc(q.target.pos)}</p>
            ${isEn2Zh ? `<button type="button" class="speak-btn" style="margin-top:8px;" id="g-speak">🔊 讀出英文</button>` : ""}
          </div>
        </div>
        <div class="quiz-options${isEn2Zh ? "" : " grid-2"}">
          ${q.options.map((opt) => {
            let cls = "quiz-opt";
            if (r.chosenId) {
              if (opt.id === q.target.id) cls += " correct";
              else if (opt.id === r.chosenId) cls += " wrong";
            }
            return `<button type="button" class="${cls}" data-ans="${E.esc(opt.id)}" ${r.chosenId ? "disabled" : ""}>${E.esc(isEn2Zh ? shortMeaning(opt.meaning) : opt.word)}</button>`;
          }).join("")}
        </div>
        ${r.chosenId ? `
          <p class="feedback-line ${r.chosenId === q.target.id ? "ok" : "err"}">
            ${r.chosenId === q.target.id ? "✓ 答啱！" : `正確答案：${E.esc(q.target.word)} — ${E.esc(q.target.meaning)}`}
          </p>
          <div style="margin-top:12px;text-align:right;">
            <button type="button" class="btn-primary" id="g-next">${r.idx + 1 === r.questions.length ? "睇成績" : "下一題 →"}</button>
          </div>
        ` : ""}
      </div>
    `;

    el.querySelector("#g-back").addEventListener("click", backToMenu);
    el.querySelectorAll("[data-dir]").forEach((btn) => {
      btn.addEventListener("click", () => {
        gameState.quizDir = btn.getAttribute("data-dir");
        startQuiz();
      });
    });
    const sp = el.querySelector("#g-speak");
    if (sp) sp.addEventListener("click", () => E.speakEn(q.target.word));
    el.querySelectorAll("[data-ans]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (r.chosenId) return;
        const cid = btn.getAttribute("data-ans");
        r.chosenId = cid;
        const ok = cid === q.target.id;
        if (ok) {
          r.score += 1;
          E.setMastered(q.target.id, true);
        } else {
          r.wrongs.push({ target: q.target, label: `${q.target.word} — ${q.target.meaning}` });
        }
        E.speakEn(q.target.word);
        renderQuiz(el);
      });
    });
    const nxt = el.querySelector("#g-next");
    if (nxt) nxt.addEventListener("click", () => { r.idx += 1; r.chosenId = null; renderQuiz(el); });
  }

  // ============================================================
  // GAME 2: 詞彙連連看 (Word Match)
  // ============================================================
  function startMatch() {
    const E = api();
    const pool = poolWords();
    if (pool.length < 4) { E.toast("需要最少 4 個生字先可以玩配對。"); return; }
    const picked = E.shuffle(pool).slice(0, Math.min(6, pool.length));
    const tiles = [];
    for (const w of picked) {
      tiles.push({ key: w.id, side: "en", text: w.word, uid: `e:${w.id}` });
      tiles.push({ key: w.id, side: "zh", text: shortMeaning(w.meaning), uid: `z:${w.id}` });
    }
    gameState.mode = "match";
    gameState.round = {
      tiles: E.shuffle(tiles),
      totalPairs: picked.length,
      matched: {},
      selected: null,
      wrongPair: [],
      moves: 0,
      startedAt: Date.now(),
      finishedSec: null
    };
    render();
  }

  function renderMatch(el) {
    const E = api();
    const r = gameState.round;
    const matchedCount = Object.keys(r.matched).length;
    const isDone = matchedCount === r.totalPairs;

    if (isDone && r.finishedSec == null) {
      r.finishedSec = Math.max(1, Math.round((Date.now() - r.startedAt) / 1000));
    }

    el.innerHTML = `
      <div class="game-stage">
        <div class="game-head">
          <button type="button" class="mini-btn" id="g-back">← 遊戲選單</button>
          <span>配對 ${matchedCount} / ${r.totalPairs}</span>
          <span>步數 ${r.moves}</span>
        </div>
        ${isDone ? `
          <div class="result-box">
            <p class="game-prompt-sub">全部配對成功！</p>
            <p class="result-score">${r.finishedSec} 秒</p>
            <p class="game-prompt-sub">總共行咗 ${r.moves} 步</p>
            <div style="display:flex;gap:8px;justify-content:center;margin-top:16px;">
              <button type="button" class="btn-outline" id="m-menu">返選單</button>
              <button type="button" class="btn-primary" id="m-again">再玩一局</button>
            </div>
          </div>
        ` : `
          <p class="game-prompt-sub" style="text-align:center;margin:0 0 12px;">撳一個英文詞，再撳對應中文意思。</p>
          <div class="match-grid">
            ${r.tiles.map((t) => {
              const isMatched = Boolean(r.matched[t.key]);
              const isSel = r.selected && r.selected.uid === t.uid;
              const isWrong = r.wrongPair.includes(t.uid);
              let cls = "match-tile";
              if (t.side === "en") cls += " is-en";
              if (isMatched) cls += " is-matched";
              if (isSel) cls += " is-selected";
              if (isWrong) cls += " is-wrong";
              return `<button type="button" class="${cls}" data-uid="${E.esc(t.uid)}" ${isMatched ? "disabled" : ""}>${E.esc(t.text)}</button>`;
            }).join("")}
          </div>
        `}
      </div>
    `;

    el.querySelector("#g-back").addEventListener("click", backToMenu);
    if (isDone) {
      el.querySelector("#m-menu").addEventListener("click", backToMenu);
      el.querySelector("#m-again").addEventListener("click", startMatch);
      return;
    }

    el.querySelectorAll("[data-uid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (r.wrongPair.length) return;
        const uid = btn.getAttribute("data-uid");
        const tile = r.tiles.find((t) => t.uid === uid);
        if (!tile || r.matched[tile.key]) return;
        if (tile.side === "en") E.speakEn(tile.text);
        if (!r.selected) {
          r.selected = tile;
          renderMatch(el);
          return;
        }
        if (r.selected.uid === tile.uid) {
          r.selected = null;
          renderMatch(el);
          return;
        }
        r.moves += 1;
        if (r.selected.key === tile.key && r.selected.side !== tile.side) {
          r.matched[tile.key] = true;
          E.setMastered(tile.key, true);
          r.selected = null;
          renderMatch(el);
        } else {
          r.wrongPair = [r.selected.uid, tile.uid];
          r.selected = null;
          renderMatch(el);
          setTimeout(() => {
            if (gameState.round === r) {
              r.wrongPair = [];
              renderMatch(el);
            }
          }, 500);
        }
      });
    });
  }

  // ============================================================
  // GAME 3: 生字填空位 (Fill in the Blank)
  // ============================================================
  function startFill(customItems) {
    const E = api();
    const pool = poolWords().filter((w) => w.example && w.example.trim());
    if (pool.length < 4) { E.toast("呢組詞暫時唔夠例句玩填空。"); return; }
    const items = E.shuffle(customItems || pool).slice(0, 8);
    const questions = items.map((target) => {
      const answer = (target.answer || target.word).trim();
      const dist = sampleDistractors(target, pool, 3, (w) => w.answer || w.word);
      const bank = E.shuffle([answer].concat(dist.map((d) => (d.answer || d.word).trim())));
      return { target, answer, bank };
    });
    gameState.mode = "fill";
    gameState.round = {
      idx: 0,
      score: 0,
      answered: false,
      isCorrect: false,
      chosenText: "",
      hintShown: false,
      wrongs: [],
      questions
    };
    render();
  }

  function renderFill(el) {
    const E = api();
    const r = gameState.round;
    if (r.idx >= r.questions.length) {
      renderResult(el, "生字填空完成", r.score, r.questions.length, r.wrongs, () => startFill(), r.wrongs.length ? () => startFill(r.wrongs.map((x) => x.target)) : null);
      return;
    }
    const q = r.questions[r.idx];
    const isChoice = gameState.fillMode === "choice";
    const ansChars = q.answer.split("");
    const hintText = ansChars.map((ch, i) => (ch === " " ? "  " : i === 0 ? ch : "_")).join(" ");

    el.innerHTML = `
      <div class="game-stage">
        <div class="game-head">
          <button type="button" class="mini-btn" id="g-back">← 遊戲選單</button>
          <div class="seg">
            <button type="button" data-fmode="choice" aria-pressed="${isChoice}">揀詞</button>
            <button type="button" data-fmode="type" aria-pressed="${!isChoice}">打字</button>
          </div>
          <span>${r.idx + 1} / ${r.questions.length}</span>
        </div>
        <div class="game-prompt">
          <div class="gp-box-en">
            <span class="sec-tag sec-tag-ex" style="margin-bottom:4px;">例句填空</span>
            <p class="game-prompt-sent" lang="en">${maskAnswer(q.target.example, q.answer, r.answered)}</p>
            <div style="display:flex;justify-content:center;gap:6px;margin-top:8px;">
              <button type="button" class="speak-btn" id="g-speak-word">🔊 讀目標詞</button>
              <button type="button" class="speak-btn speak-coral" id="g-speak-sent">🔊 讀例句</button>
            </div>
          </div>
          <div class="gp-box-zh">
            <span class="sec-tag sec-tag-zh" style="margin-right:6px;">中文</span>${E.esc(q.target.exampleZh || q.target.meaning)}（${E.esc(q.target.pos)}）
          </div>
        </div>
        ${isChoice ? `
          <div class="quiz-options grid-2">
            ${q.bank.map((opt) => {
              let cls = "quiz-opt";
              if (r.answered) {
                if (opt.toLowerCase() === q.answer.toLowerCase()) cls += " correct";
                else if (opt.toLowerCase() === r.chosenText.toLowerCase()) cls += " wrong";
              }
              return `<button type="button" class="${cls}" data-fopt="${E.esc(opt)}" ${r.answered ? "disabled" : ""}>${E.esc(opt)}</button>`;
            }).join("")}
          </div>
        ` : `
          <form class="spell-form" id="spell-form">
            <input type="text" class="spell-input${r.answered ? (r.isCorrect ? " correct" : " wrong") : ""}" id="spell-input" placeholder="輸入英文生字…" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" value="${E.esc(r.chosenText)}" ${r.answered ? "disabled" : ""} />
            <button type="submit" class="btn-primary" ${r.answered ? "disabled" : ""}>核對</button>
          </form>
          ${!r.answered ? `
            <div style="margin-top:8px;display:flex;align-items:center;justify-content:space-between;">
              <button type="button" class="mini-btn" id="btn-hint">${r.hintShown ? "提示：" + E.esc(hintText) : "顯示首字母提示"}</button>
              <span style="font-size:0.8rem;color:var(--muted);">共 ${q.answer.replace(/\s/g, "").length} 個字母</span>
            </div>
          ` : ""}
        `}
        ${r.answered ? `
          <p class="feedback-line ${r.isCorrect ? "ok" : "err"}">
            ${r.isCorrect ? "✓ 答啱！" : `正確寫法：<strong>${E.esc(q.answer)}</strong>`}（${E.esc(q.target.meaning)}）
            ${q.target.tip ? `<br><span style="color:var(--muted);">${E.esc(q.target.tip)}</span>` : ""}
          </p>
          <div style="margin-top:12px;text-align:right;">
            <button type="button" class="btn-primary" id="g-next">${r.idx + 1 === r.questions.length ? "睇成績" : "下一題 →"}</button>
          </div>
        ` : ""}
      </div>
    `;

    el.querySelector("#g-back").addEventListener("click", backToMenu);
    el.querySelectorAll("[data-fmode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        gameState.fillMode = btn.getAttribute("data-fmode");
        startFill();
      });
    });
    el.querySelector("#g-speak-word").addEventListener("click", () => E.speakEn(q.target.word));
    el.querySelector("#g-speak-sent").addEventListener("click", () => E.speakEn(q.target.example));

    function checkAnswer(val) {
      if (r.answered) return;
      const clean = String(val || "").trim().replace(/\s+/g, " ");
      if (!clean) return;
      r.answered = true;
      r.chosenText = clean;
      r.isCorrect = clean.toLowerCase() === q.answer.toLowerCase();
      if (r.isCorrect) {
        r.score += 1;
        E.setMastered(q.target.id, true);
      } else {
        r.wrongs.push({ target: q.target, label: `${q.answer} — ${q.target.meaning}` });
      }
      E.speakEn(q.target.example);
      renderFill(el);
    }

    el.querySelectorAll("[data-fopt]").forEach((btn) => {
      btn.addEventListener("click", () => checkAnswer(btn.getAttribute("data-fopt")));
    });

    const form = el.querySelector("#spell-form");
    if (form) {
      const inp = el.querySelector("#spell-input");
      if (!r.answered && inp) setTimeout(() => inp.focus(), 40);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        checkAnswer(inp ? inp.value : "");
      });
    }
    const hintBtn = el.querySelector("#btn-hint");
    if (hintBtn) {
      hintBtn.addEventListener("click", () => {
        r.hintShown = true;
        renderFill(el);
      });
    }
    const nxt = el.querySelector("#g-next");
    if (nxt) {
      nxt.addEventListener("click", () => {
        r.idx += 1;
        r.answered = false;
        r.isCorrect = false;
        r.chosenText = "";
        r.hintShown = false;
        renderFill(el);
      });
    }
  }

  // ============================================================
  // GAME 4: 文法填空挑戰 (Grammar Quiz)
  // ============================================================
  function startGrammar() {
    const E = api();
    const cards = E.getGrammar(E.getCurrentLevel());
    const qs = [];
    for (const c of cards) {
      for (const q of c.quiz || []) {
        qs.push({ ...q, tag: c.tag, title: c.title });
      }
    }
    if (!qs.length) { E.toast("呢個階段未有文法題。"); return; }
    gameState.mode = "grammar";
    gameState.round = { idx: 0, score: 0, chosen: null, wrongs: [], questions: E.shuffle(qs) };
    render();
  }

  function renderGrammarGame(el) {
    const E = api();
    const r = gameState.round;
    if (r.idx >= r.questions.length) {
      renderResult(el, "文法填空完成", r.score, r.questions.length, r.wrongs, startGrammar, null);
      return;
    }
    const q = r.questions[r.idx];
    const sentHtml = E.esc(q.sentence).replace("______", `<span class="blank-slot">${r.chosen ? E.esc(q.answer) : "&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;"}</span>`);

    el.innerHTML = `
      <div class="game-stage">
        <div class="game-head">
          <button type="button" class="mini-btn" id="g-back">← 遊戲選單</button>
          <span class="pos-badge">${E.esc(q.tag || "文法")}</span>
          <span>${r.idx + 1} / ${r.questions.length}</span>
        </div>
        <div class="game-prompt">
          <div class="gp-box-en">
            <span class="sec-tag sec-tag-ex" style="margin-bottom:4px;">文法題</span>
            <p class="game-prompt-sent" lang="en">${sentHtml}</p>
            <p class="game-prompt-sub">${E.esc(q.title)}</p>
          </div>
        </div>
        <div class="quiz-options grid-2">
          ${q.options.map((opt) => {
            let cls = "quiz-opt";
            if (r.chosen) {
              if (opt === q.answer) cls += " correct";
              else if (opt === r.chosen) cls += " wrong";
            }
            return `<button type="button" class="${cls}" data-gopt="${E.esc(opt)}" ${r.chosen ? "disabled" : ""}>${E.esc(opt)}</button>`;
          }).join("")}
        </div>
        ${r.chosen ? `
          <p class="feedback-line ${r.chosen === q.answer ? "ok" : "err"}">
            ${r.chosen === q.answer ? "✓ 答啱！" : `正確答案係「${E.esc(q.answer)}」。`}${E.esc(q.explain)}
          </p>
          <div style="margin-top:12px;text-align:right;">
            <button type="button" class="btn-primary" id="g-next">${r.idx + 1 === r.questions.length ? "睇成績" : "下一題 →"}</button>
          </div>
        ` : ""}
      </div>
    `;

    el.querySelector("#g-back").addEventListener("click", backToMenu);
    el.querySelectorAll("[data-gopt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (r.chosen) return;
        const opt = btn.getAttribute("data-gopt");
        r.chosen = opt;
        if (opt === q.answer) r.score += 1;
        else r.wrongs.push({ label: `${q.sentence.replace("______", q.answer)}（${q.title}）` });
        renderGrammarGame(el);
      });
    });
    const nxt = el.querySelector("#g-next");
    if (nxt) nxt.addEventListener("click", () => { r.idx += 1; r.chosen = null; renderGrammarGame(el); });
  }

  function renderResult(el, title, score, total, wrongs, onRetry, onRetryWrong) {
    const E = api();
    const pct = total ? Math.round((score / total) * 100) : 0;
    const cheer = pct === 100 ? "滿分！好厲害！" : pct >= 70 ? "做得好好，繼續保持！" : "唔錯呀，再溫多次會更熟！";
    el.innerHTML = `
      <div class="game-stage">
        <div class="result-box">
          <p class="game-prompt-sub">${E.esc(title)}</p>
          <p class="result-score">${score} / ${total}</p>
          <p class="game-prompt-sub">${cheer}</p>
          ${wrongs.length ? `
            <ul class="wrong-list">
              ${wrongs.map((w) => `<li>${E.esc(w.label)}</li>`).join("")}
            </ul>
          ` : ""}
          <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:14px;">
            <button type="button" class="btn-outline" id="r-menu">返選單</button>
            ${onRetryWrong ? `<button type="button" class="btn-outline" id="r-wrong">重練錯題 (${wrongs.length})</button>` : ""}
            <button type="button" class="btn-primary" id="r-again">再玩一局</button>
          </div>
        </div>
      </div>
    `;
    el.querySelector("#r-menu").addEventListener("click", backToMenu);
    el.querySelector("#r-again").addEventListener("click", onRetry);
    const rw = el.querySelector("#r-wrong");
    if (rw && onRetryWrong) rw.addEventListener("click", onRetryWrong);
  }

  function backToMenu() {
    api().stopSpeech();
    gameState.mode = "menu";
    gameState.round = null;
    render();
  }

  function openMode(mode) {
    if (mode === "quiz") startQuiz();
    else if (mode === "match") startMatch();
    else if (mode === "fill") startFill();
    else if (mode === "grammar") startGrammar();
    else backToMenu();
  }

  function render() {
    const el = document.getElementById("view-game");
    if (!el) return;
    if (gameState.mode === "quiz") renderQuiz(el);
    else if (gameState.mode === "match") renderMatch(el);
    else if (gameState.mode === "fill") renderFill(el);
    else if (gameState.mode === "grammar") renderGrammarGame(el);
    else renderMenu(el);
  }

  window.EnVocabGames = {
    render,
    openMode,
    onLevelChange: () => {
      gameState.mode = "menu";
      gameState.round = null;
    }
  };
})();
