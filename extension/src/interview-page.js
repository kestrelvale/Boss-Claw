// 面试页：只管界面与流程，出题/评分的逻辑都在 interview.js 里。
(function () {
  const S = globalThis.JobPilotStorage;
  const I = globalThis.JobPilotInterview;

  const $ = function (id) { return document.getElementById(id); };
  let cfg = null;
  const state = { questions: [], answers: {}, scored: {} };

  function hint(text, isErr) {
    const el = $("hint");
    el.textContent = text || "";
    el.className = isErr ? "note err" : "note";
  }

  function model() {
    const m = (cfg && cfg.model) || {};
    return {
      baseUrl: String(m.baseUrl || "").trim() || "https://api.deepseek.com",
      model: String(m.model || "").trim() || "deepseek-chat",
      apiKey: String(m.apiKey || "").trim(),
    };
  }

  function ctx() {
    return {
      direction: $("direction").value.trim(),
      interviewer: $("interviewer").value,
      jd: $("jd").value.trim(),
      resume: $("resume").value.trim(),
      answers: Object.keys(state.answers).map(function (id) {
        const q = state.questions.find(function (x) { return x.id === id; });
        return { question: q ? q.text : "", answer: state.answers[id] };
      }),
    };
  }

  // 自定义网关要在运行时申请权限，否则 fetch 会被 CORS/权限挡掉
  async function ensureHost(modelCfg) {
    const origin = new URL(modelCfg.baseUrl).origin + "/*";
    if (!chrome.permissions) return true;
    const has = await chrome.permissions.contains({ origins: [origin] });
    if (has) return true;
    return chrome.permissions.request({ origins: [origin] });
  }

  function render() {
    const box = $("questions");
    if (!state.questions.length) {
      box.innerHTML = "";
      return;
    }
    box.innerHTML = state.questions.map(function (q) {
      const ans = state.answers[q.id] || "";
      const sc = state.scored[q.id];
      let scoreHtml = "";
      if (sc) {
        scoreHtml =
          "<div class='score'>" +
          "<div><span class='n'>" + sc.score + "</span><span class='k'>/ 100</span></div>" +
          "<div class='row'>" + sc.verdict + "</div>" +
          (sc.strength ? "<div class='row'><span class='k'>答得好的：</span>" + sc.strength + "</div>" : "") +
          (sc.gap ? "<div class='row'><span class='k'>最该补的：</span>" + sc.gap + "</div>" : "") +
          (sc.rewrite ? "<div class='row'><span class='k'>换种说法：</span>" + sc.rewrite + "</div>" : "") +
          "</div>";
      }
      const ref = q.resumeRef ? "<div class='ref'>指回简历：" + q.resumeRef + "</div>" : "";
      return (
        "<div class='q' data-id='" + q.id + "'>" +
        "<div class='text'>" + q.text + "<span class='tag'>" + (q.kind || "open") + "</span></div>" +
        ref +
        "<textarea data-answer='" + q.id + "' placeholder='像真面试那样，直接说，不用写作文'>" + esc(ans) + "</textarea>" +
        "<div class='bar'><button data-score='" + q.id + "'>给这题打分</button>" +
        "<button data-voice='" + q.id + "'>念题</button>" +
        "<span class='note' data-note='" + q.id + "'></span></div>" +
        scoreHtml +
        "</div>"
      );
    }).join("");
  }

  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  async function callModel(messages, opts) {
    const m = model();
    if (!m.apiKey) throw new Error("先在「模型设置」里填 API Key");
    await ensureHost(m);
    const text = await I.chat(m, messages, Object.assign({ jsonMode: true }, opts || {}));
    return I.parseJson(text);
  }

  async function generate(phase) {
    const c = ctx();
    if (phase === 1 && !c.jd) { hint("先把 JD 贴进来", true); return; }
    if (phase === 2 && !state.answers.length) { hint("先答几道阶段一的题，深挖才有素材", true); return; }
    hint("正在出题…");
    $("gen").disabled = true; $("probe").disabled = true;
    try {
      const messages = phase === 1 ? I.buildPhase1(c) : I.buildPhase2(c);
      const obj = await callModel(messages, { maxTokens: 2400, temperature: 0.5 });
      const qs = I.normalizeQuestions(obj).slice(0, Number($("count").value) || 6);
      if (!qs.length) throw new Error("模型没给出可用的题");
      qs.forEach(function (q) { q.id = q.id + "-p" + phase; });
      state.questions = state.questions.concat(qs);
      render();
      hint("出了 " + qs.length + " 道题");
    } catch (e) {
      hint(String(e.message || e), true);
    } finally {
      $("gen").disabled = false; $("probe").disabled = false;
    }
  }

  async function score(id) {
    const q = state.questions.find(function (x) { return x.id === id; });
    if (!q) return;
    const answer = state.answers[id] || "";
    if (answer.trim().length < 10) { hint("先写点回答，太短没得评", true); return; }
    const note = document.querySelector("[data-note='" + id + "']");
    if (note) note.textContent = "评分中…";
    try {
      const obj = await callModel(I.buildScore({
        direction: ctx().direction, jd: ctx().jd, resume: ctx().resume,
        question: q.text, answer: answer,
      }), { maxTokens: 900, temperature: 0.2 });
      state.scored[id] = {
        score: I.clampScore(obj.score),
        verdict: String(obj.verdict || ""),
        strength: String(obj.strength || ""),
        gap: String(obj.gap || ""),
        rewrite: String(obj.rewrite || ""),
      };
      render();
      hint("");
    } catch (e) {
      if (note) note.textContent = "";
      hint(String(e.message || e), true);
    }
  }

  document.addEventListener("input", function (e) {
    const id = e.target.getAttribute && e.target.getAttribute("data-answer");
    if (id) state.answers[id] = e.target.value;
  });

  document.addEventListener("click", function (e) {
    const t = e.target;
    if (!t.getAttribute) return;
    const s = t.getAttribute("data-score");
    if (s) { score(s); return; }
    const v = t.getAttribute("data-voice");
    if (v) {
      const q = state.questions.find(function (x) { return x.id === v; });
      if (q && window.speechSynthesis) {
        const u = new SpeechSynthesisUtterance(q.text);
        u.lang = "zh-CN";
        speechSynthesis.speak(u);
      }
    }
  });

  $("gen").addEventListener("click", function () { generate(1); });
  $("probe").addEventListener("click", function () { generate(2); });

  $("saveModel").addEventListener("click", async function () {
    cfg.model = {
      baseUrl: $("baseUrl").value.trim() || "https://api.deepseek.com",
      model: $("model").value.trim() || "deepseek-chat",
      apiKey: $("apiKey").value.trim(),
    };
    await S.saveConfig(cfg);
    $("modelHint").textContent = "已保存";
    setTimeout(function () { $("modelHint").textContent = ""; }, 2000);
  });

  async function init() {
    cfg = await S.loadConfig();
    const m = cfg.model || {};
    $("baseUrl").value = m.baseUrl || "";
    $("model").value = m.model || "";
    $("apiKey").value = m.apiKey || "";
    $("direction").value = (cfg.profile && cfg.profile.direction) || "";
    $("resume").value = cfg.resumeText || "";
  }

  init();
})();
