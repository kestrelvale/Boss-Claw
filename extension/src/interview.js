// 模拟面试引擎：从 boss-claw 的 mockInterviewEngine 抽出来的流程，重写成不依赖框架的一套函数。
// 保留的是它真正有价值的部分：两段式出题（先方向题、再按简历深挖）、逐题裁决、复盘评分。
// 丢掉的是它的 UI 与存储；这个文件只做「给提示词、解析 JSON」两件事，好单独测。
(function () {
  const PHASE1_SYSTEM = [
    "你是这个岗位的资深面试官，正在为一场真实面试做练习。你只负责提问，不评价、不给分、不解释。",
    "阶段一只按岗位方向和面试官类型出题，不要针对简历里的具体项目细节（简历还没给你），目的是先听候选人怎么说。",
    "要求：",
    "1. 每题一句，25-60 字，像真人开口问，不要「请介绍」这种模板腔。",
    "2. 至少 1 道行为题（过去怎么做），至少 1 道开放题（怎么想）。",
    "3. 不要问薪资、学历、婚育、年龄。",
    '只输出 JSON：{"questions":[{"id":"q1","text":"题干","kind":"behavior|open|skill"}]}',
  ].join("\n");

  const PHASE2_SYSTEM = [
    "你是这个岗位的资深面试官。你已经听完候选人的第一轮回答，现在要针对简历与刚才的回答出深挖题。",
    "要求：",
    "1. 每题必须能指回简历里的某一段（resumeRef 写那段原文的前 20 字），或指回第一轮某个回答（answerRef）。",
    "2. 优先问「为什么这么做 / 当时还有什么选择 / 结果怎么衡量」这类只能本人答的题。",
    "3. 不要重复第一轮问过的方向；不要问薪资、学历、婚育、年龄。",
    '只输出 JSON：{"questions":[{"id":"q1","text":"题干","kind":"probe","resumeRef":"","answerRef":""}]}',
  ].join("\n");

  const SCORE_SYSTEM = [
    "你是面试复盘教练。给你一道题、岗位 JD、候选人简历和他的回答，给这一题打分。",
    "评分只看回答本身：有没有具体事实、有没有讲清自己的动作、结果是否可验证。空话、套话、编造都要扣。",
    "不要因为回答短就扣分；不要替候选人补他没说的事实。",
    '只输出 JSON：{"score":0,"verdict":"一句话结论","strength":"这题答得最好的一点","gap":"最该补的一点","rewrite":"用他的口吻改写一版，60-120 字"}',
  ].join("\n");

  function parseJson(text) {
    const raw = String(text == null ? "" : text).trim();
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const body = fenced ? fenced[1].trim() : raw;
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("模型没有返回 JSON");
    return JSON.parse(body.slice(start, end + 1));
  }

  function clampScore(n) {
    const v = Number(n);
    if (!isFinite(v)) return null;
    return Math.max(0, Math.min(100, Math.round(v)));
  }

  function normalizeQuestions(obj) {
    const list = (obj && Array.isArray(obj.questions)) ? obj.questions : [];
    const seen = {};
    const out = [];
    list.forEach(function (q, i) {
      const text = String((q && q.text) || "").trim();
      if (text.length < 8) return;
      const key = text.replace(/\s+/g, "").slice(0, 24);
      if (seen[key]) return;
      seen[key] = true;
      out.push({
        id: String((q && q.id) || "q" + (i + 1)),
        text: text,
        kind: String((q && q.kind) || "open"),
        resumeRef: String((q && q.resumeRef) || ""),
        answerRef: String((q && q.answerRef) || ""),
      });
    });
    return out;
  }

  function jdBlock(ctx) {
    return [
      "【岗位】" + (ctx.direction || "未填写方向"),
      "【面试官类型】" + (ctx.interviewer || "用人经理"),
      "【JD】",
      String(ctx.jd || "（没有 JD，按岗位方向出题）").slice(0, 3000),
    ].join("\n");
  }

  function buildPhase1(ctx) {
    return [
      { role: "system", content: PHASE1_SYSTEM },
      { role: "user", content: jdBlock(ctx) + "\n\n请出 6 道阶段一的题。" },
    ];
  }

  function buildPhase2(ctx) {
    const answers = (ctx.answers || []).map(function (a) {
      return "Q：" + a.question + "\nA：" + String(a.answer || "（没答）").slice(0, 1200);
    }).join("\n\n");
    return [
      { role: "system", content: PHASE2_SYSTEM },
      {
        role: "user",
        content: jdBlock(ctx) +
          "\n\n【简历】\n" + String(ctx.resume || "（简历为空，只能基于 JD 出题，resumeRef 留空）").slice(0, 4000) +
          "\n\n【第一轮问答】\n" + (answers || "（无）") +
          "\n\n请出 4 道阶段二的深挖题。",
      },
    ];
  }

  function buildScore(ctx) {
    return [
      { role: "system", content: SCORE_SYSTEM },
      {
        role: "user",
        content: jdBlock({ direction: ctx.direction, jd: ctx.jd }) +
          "\n\n【简历】\n" + String(ctx.resume || "").slice(0, 3000) +
          "\n\n【题目】\n" + String(ctx.question || "") +
          "\n\n【候选人的回答】\n" + String(ctx.answer || "（没答）").slice(0, 2000),
      },
    ];
  }

  function endpointOf(model) {
    const base = String((model && model.baseUrl) || "https://api.deepseek.com").replace(/\/+$/, "");
    return base + "/chat/completions";
  }

  // 调用层：fetch 可注入，测试里不用真的发请求。
  async function chat(model, messages, opts) {
    const o = opts || {};
    const key = String((model && model.apiKey) || "").trim();
    if (!key) throw new Error("还没填 API Key");
    const fetchImpl = o.fetch || (typeof fetch === "function" ? fetch : null);
    if (!fetchImpl) throw new Error("没有可用的 fetch");

    const body = {
      model: String((model && model.model) || "deepseek-chat"),
      messages: messages,
      temperature: o.temperature == null ? 0.5 : o.temperature,
      max_tokens: o.maxTokens || 2000,
      stream: false,
    };
    if (o.jsonMode) body.response_format = { type: "json_object" };

    const res = await fetchImpl(endpointOf(model), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const detail = await res.text().catch(function () { return ""; });
      throw new Error("模型返回 " + res.status + "：" + String(detail).slice(0, 200));
    }
    const data = await res.json();
    const choice = (data.choices || [])[0] || {};
    return String((choice.message || {}).content || "");
  }

  globalThis.JobPilotInterview = {
    PHASE1_SYSTEM: PHASE1_SYSTEM,
    PHASE2_SYSTEM: PHASE2_SYSTEM,
    SCORE_SYSTEM: SCORE_SYSTEM,
    parseJson: parseJson,
    clampScore: clampScore,
    normalizeQuestions: normalizeQuestions,
    buildPhase1: buildPhase1,
    buildPhase2: buildPhase2,
    buildScore: buildScore,
    endpointOf: endpointOf,
    chat: chat,
  };
})();
