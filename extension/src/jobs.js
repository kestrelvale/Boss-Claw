// F-02 职位采集 + F-03 岗位评分。
// 采集只读当前这一页的卡片，不翻页、不扫全站 —— 翻页是最像机器人的动作。
// 评分给出的每条理由都必须在简历或岗位原文里逐字找到，找不到的丢掉；
// 一条都留不下就不给分（score=null），而不是给个「还行」。
(function () {
  const CARD_SELECTORS = [
    "li.job-card-wrapper",
    ".job-card-wrapper",
    ".job-list-box li",
    ".job-list li",
    ".rec-job-list li",
    ".job-card-box",
    ".job-list-container li",
  ];
  const FIELD_SELECTORS = {
    title: [".job-name", ".job-title", ".job-card-left .job-name", "h3 a", "a.job-name"],
    salary: [".salary", ".job-salary", ".red", ".job-card-left .salary"],
    company: [".company-name", ".company-text .name", ".company-info h3", "h4.company-name", ".company-text h3"],
    area: [".job-area", ".job-area-wrapper .job-area", ".job-card-left .job-area"],
    tags: [".tag-list li", ".job-card-footer .tag-list li", "li.tag-item", ".tags span"],
  };
  const SCORE_MAX = 100;

  function pick(root, list) {
    for (let i = 0; i < list.length; i++) {
      const el = root.querySelector(list[i]);
      if (el) return el;
    }
    return null;
  }

  function textOf(el) {
    if (!el) return "";
    const t = el.innerText || el.textContent || "";
    return String(t).replace(/[ \t\u3000]+/g, " ").trim();
  }

  function allText(root, list) {
    for (let i = 0; i < list.length; i++) {
      const els = root.querySelectorAll(list[i]);
      if (els && els.length) {
        return Array.prototype.map.call(els, textOf).filter(Boolean).slice(0, 6);
      }
    }
    return [];
  }

  function shortHash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h * 16777619) >>> 0;
    }
    return h.toString(36);
  }

  function idFromUrl(url) {
    const m = String(url || "").match(/job_detail\/([^.?]+?)(?:\.html)?(?:[?#]|$)/);
    return m ? m[1] : null;
  }

  // 返回这一页所有能认出来的卡片；一张都认不出来就返回空数组，
  // 让调用方去跑探针，而不是假装采集成功。
  function collectJobCards(doc) {
    const d = doc || globalThis.document;
    if (!d || !d.querySelectorAll) return [];
    let nodes = [];
    for (let i = 0; i < CARD_SELECTORS.length && !nodes.length; i++) {
      nodes = Array.prototype.slice.call(d.querySelectorAll(CARD_SELECTORS[i]));
    }
    const seen = {};
    const out = [];
    nodes.forEach(function (node) {
      const title = textOf(pick(node, FIELD_SELECTORS.title));
      const company = textOf(pick(node, FIELD_SELECTORS.company));
      if (!title && !company) return;
      const link = node.querySelector("a[href*='job_detail'], a.job-name, a[href*='/job_detail/']");
      const url = link ? link.href : "";
      const id = idFromUrl(url) || shortHash(title + "|" + company);
      if (seen[id]) return;
      seen[id] = true;
      out.push({
        id: id,
        title: title,
        company: company,
        salary: textOf(pick(node, FIELD_SELECTORS.salary)),
        area: textOf(pick(node, FIELD_SELECTORS.area)),
        tags: allText(node, FIELD_SELECTORS.tags),
        // 卡片原文留一段，评分时的「岗位侧证据」只能从这上面找
        text: (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 400),
        url: url,
        collectedAt: Date.now(),
      });
    });
    return out;
  }

  const SCORE_SYSTEM = [
    "你是招聘岗位匹配打分器。只输出 JSON，不要解释。",
    "输入：候选人的简历事实（profile + 简历原文片段）与一个岗位。",
    "输出字段：",
    '{"score": 0-100 的整数, "verdict": "一句话结论", "must_have": ["硬性要求"],',
    ' "gaps": ["明显缺口"], "trace": [{"point": "判断点", "quote": "原文里逐字的一句", "source": "resume|job"}]}',
    "纪律：",
    "1. trace 里每条 quote 必须是从简历原文或岗位原文里逐字复制的一段，不许改写、不许概括。",
    "2. 找不到逐字依据的判断不要写。一条 trace 都写不出来就给 score=null。",
    "3. 不要因为「可能有机会」加分；只看文本里写了的。",
    "4. 缺什么就写进 gaps，不要用「有待沟通」这种话糊过去。",
  ].join("\n");

  function buildScoreMessages(job, profile, resumeText) {
    const user = [
      "【候选人手填】",
      JSON.stringify(profile || {}, null, 2),
      "",
      "【简历原文节选】",
      String(resumeText || "").slice(0, 4000) || "（空）",
      "",
      "【岗位】",
      "标题：" + (job.title || ""),
      "公司：" + (job.company || ""),
      "薪资：" + (job.salary || ""),
      "地点：" + (job.area || ""),
      "标签：" + ((job.tags || []).join(" / ") || ""),
      "卡片原文：" + (job.text || ""),
    ].join("\n");
    return [
      { role: "system", content: SCORE_SYSTEM },
      { role: "user", content: user },
    ];
  }

  function parseJson(text) {
    let s = String(text || "").trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fence) s = fence[1].trim();
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    if (a !== -1 && b > a) s = s.slice(a, b + 1);
    try { return JSON.parse(s); } catch (e) { return null; }
  }

  function clampScore(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return null;
    return Math.max(0, Math.min(SCORE_MAX, Math.round(v)));
  }

  // 逐字核对：resume 的 quote 必须在简历原文里；job 的必须在岗位文本里。
  function verifyTrace(trace, job, resumeText) {
    const resume = String(resumeText || "");
    const jobText = [job.title, job.company, job.salary, job.area, (job.tags || []).join(" "), job.text].join(" ");
    const out = [];
    (Array.isArray(trace) ? trace : []).forEach(function (t) {
      if (!t || !t.quote) return;
      const q = String(t.quote).replace(/\s+/g, " ").trim();
      if (q.length < 4) return;
      const src = t.source === "job" ? "job" : "resume";
      const hay = (src === "job" ? jobText : resume).replace(/\s+/g, " ");
      if (hay.indexOf(q) === -1) return;
      out.push({ point: String(t.point || "").slice(0, 120), quote: q.slice(0, 200), source: src });
    });
    return out;
  }

  function normalizeScore(raw, job, resumeText) {
    if (!raw) return { score: null, verdict: "评分失败", reason: "模型没有返回可用 JSON", trace: [], gaps: [], must_have: [] };
    const trace = verifyTrace(raw.trace, job, resumeText);
    const verdict = String(raw.verdict || "").slice(0, 80);
    if (!trace.length) {
      return {
        score: null,
        verdict: verdict || "证据不足",
        reason: "没有一条理由能在简历或岗位原文里逐字找到，不给分",
        trace: [],
        gaps: Array.isArray(raw.gaps) ? raw.gaps.slice(0, 6).map(String) : [],
        must_have: Array.isArray(raw.must_have) ? raw.must_have.slice(0, 8).map(String) : [],
      };
    }
    return {
      score: clampScore(raw.score),
      verdict: verdict,
      reason: "",
      trace: trace,
      gaps: Array.isArray(raw.gaps) ? raw.gaps.slice(0, 6).map(String) : [],
      must_have: Array.isArray(raw.must_have) ? raw.must_have.slice(0, 8).map(String) : [],
      scoredAt: Date.now(),
    };
  }

  // 有分的排前面，没分的沉底；同分按采集时间新的先
  function rankJobs(list) {
    return (list || []).slice().sort(function (a, b) {
      const sa = a.score && typeof a.score.score === "number" ? a.score.score : -1;
      const sb = b.score && typeof b.score.score === "number" ? b.score.score : -1;
      if (sa !== sb) return sb - sa;
      return (b.collectedAt || 0) - (a.collectedAt || 0);
    });
  }

  globalThis.JobPilotJobs = {
    CARD_SELECTORS: CARD_SELECTORS,
    SCORE_SYSTEM: SCORE_SYSTEM,
    collectJobCards: collectJobCards,
    buildScoreMessages: buildScoreMessages,
    parseJson: parseJson,
    clampScore: clampScore,
    verifyTrace: verifyTrace,
    normalizeScore: normalizeScore,
    rankJobs: rankJobs,
    shortHash: shortHash,
    idFromUrl: idFromUrl,
  };
})();
