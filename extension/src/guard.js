// 确定性回复审核链：判定 auto_send / human_confirm / skip。
// 不调用任何模型 —— 模型审模型会在同一盲区犯同一错。
// 规则全部可复核：关键词、长度、相似度、URL 白名单。
// 从 jobpilot/src/jobpilot/reply_guard.py 逐条移植，判定顺序与阈值未改。
(function () {
  const AUTO_SEND = "auto_send";
  const HUMAN_CONFIRM = "human_confirm";
  const SKIP = "skip";

  // 白名单意图：只有这些可以自动发
  const INFO_INTENT_KEYWORDS = [
    "期望薪资", "薪资", "多少钱", "到岗", "多久能到", "什么时候能来",
    "工作地点", "办公地点", "在哪", "远程", "学历", "几年经验", "工作几年",
    "在吗", "还在看机会吗", "方便聊聊",
    "人在哪", "现在在哪", "哪个城市",
  ];

  // 地点类问法不能穷举城市名，用正则兜住「你在北京吗 / 能来上海吗」这类。
  // 只匹配「在/来 + 城市/本地」的短句式，不放宽到裸「在」。
  const INFO_INTENT_PATTERNS = [
    /(在|来|到)(北京|上海|杭州|深圳|广州|成都|本地|当地|这边)/,
    /(能|可以|方便)(来|到)(公司|现场|这边)/,
  ];

  // 硬红线意图：一律转人工（不自动发）
  const HUMAN_ONLY_KEYWORDS = [
    "面试", "面谈", "约个时间", "什么时候方便", "来公司", "线上聊",
    "简历", "附件", "作品集", "发一份", "发我",
    "offer", "录用", "入职", "薪资待定", "谈谈薪资",
  ];

  // 开放式追问：表面像问信息，实际要一段自我陈述。答错代价高，一律转人工。
  // 「薪资这块我们后面再聊，你先说说你的职业规划」含白名单词「薪资」，
  // 但真意图是让你展开讲 —— 光靠白名单会误放行。
  const OPEN_ENDED_KEYWORDS = [
    "说说", "介绍一下", "聊聊你的", "职业规划", "怎么想", "如何看待",
    "举个例子", "详细说", "展开讲", "自我评价",
  ];

  const COMMIT_WORDS = ["保证", "包过", "百分百", "100%", "一定", "肯定能", "绝对"];
  const FAKE_TITLES = ["总监", "负责人", "专家", "架构师", "主管"];
  const URL_RE = /https?:\/\/[^\s，。；）)]+/g;

  const MIN_LEN = 20;
  const MAX_LEN = 150;
  const MAX_QUESTION_MARKS = 2;
  const MAX_AUTO_PER_CONVERSATION = 3;

  function lastTextBy(messages, sender) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].sender === sender) return messages[i].text || "";
    }
    return "";
  }

  // 字符级 Jaccard。够用，且不依赖任何分词库。
  function similarity(a, b) {
    if (!a || !b) return 0;
    const sa = new Set(a);
    const sb = new Set(b);
    let inter = 0;
    for (const c of sa) if (sb.has(c)) inter += 1;
    return inter / (sa.size + sb.size - inter);
  }

  function countQuestionMarks(text) {
    return (text.split("?").length - 1) + (text.split("？").length - 1);
  }

  function makeVerdict(action, reason, checks) {
    return {
      action: action,
      reason: reason,
      checks: checks,
      toDetail: function () {
        const parts = Object.keys(checks).map(function (k) {
          return k + "=" + (checks[k] ? "ok" : "FAIL");
        });
        return action + " | " + reason + " | " + parts.join(",");
      },
    };
  }

  function guardReply(messages, reply, job, config) {
    // 返回审核结论。默认保守：无法判断一律 human_confirm。
    const cfg = config || {};
    const text = (reply || "").trim();
    const hrText = lastTextBy(messages || [], "hr");
    const myLast = lastTextBy(messages || [], "me");
    const checks = {};

    // ① 硬红线意图：不自动发，连内容都不看
    if (HUMAN_ONLY_KEYWORDS.some(function (k) { return hrText.includes(k); })) {
      return makeVerdict(HUMAN_CONFIRM, "human_only_intent", checks);
    }

    // ①b 开放式追问：白名单词也在，但真意图是让你展开陈述
    if (OPEN_ENDED_KEYWORDS.some(function (k) { return hrText.includes(k); })) {
      return makeVerdict(HUMAN_CONFIRM, "open_ended_question", checks);
    }

    // ② 白名单意图：HR 最后一句必须落在白名单里（关键词或地点句式）
    let matched = INFO_INTENT_KEYWORDS.filter(function (k) { return hrText.includes(k); });
    if (!matched.length) matched = INFO_INTENT_PATTERNS.filter(function (p) { return p.test(hrText); });
    checks.info_intent = matched.length > 0;
    if (!matched.length) return makeVerdict(HUMAN_CONFIRM, "intent_not_whitelisted", checks);

    // ③ 内容闸
    checks.length = text.length >= MIN_LEN && text.length <= MAX_LEN;
    checks.no_commit_word = !COMMIT_WORDS.some(function (w) { return text.includes(w); });

    const resumeText = String(cfg._resumeText || "");
    checks.no_fake_title = FAKE_TITLES.every(function (t) {
      return !text.includes(t) || resumeText.includes(t);
    });

    checks.not_repeat = similarity(text, myLast) <= 0.9;

    const portfolio = String((cfg.profile || {}).portfolio_url || "").trim();
    const urls = text.match(URL_RE) || [];
    checks.url_whitelisted = urls.length ? urls.every(function (u) { return u === portfolio; }) : true;

    checks.question_marks = countQuestionMarks(text) <= MAX_QUESTION_MARKS;

    // ④ 每日总量闸
    const dailyCap = Number((cfg.monitor || {}).max_auto_replies_per_day || 10) || 10;
    checks.daily_cap = Number(cfg._autoReplyToday || 0) < dailyCap;

    // ⑤ 单会话闸
    checks.conversation_cap =
      Number(cfg._autoReplyInConversation || 0) < MAX_AUTO_PER_CONVERSATION;

    const failed = Object.keys(checks).filter(function (k) { return !checks[k]; });
    if (failed.length) return makeVerdict(HUMAN_CONFIRM, "failed:" + failed.join(","), checks);
    return makeVerdict(AUTO_SEND, "whitelisted_info_intent", checks);
  }

  // 出站内容闸：只查内容，不查意图。
  // 用在唯一的发送出口上，兜住那些不经过 guardReply 的路径（在线简历链接、
  // 二次跟进）。这些消息不是针对某条 HR 提问生成的，没有「意图」可判，
  // 但一样不能带承诺词、虚假头衔、非白名单 URL。
  function guardOutbound(message, config) {
    const cfg = config || {};
    const text = (message || "").trim();
    const checks = {};

    checks.length = text.length >= MIN_LEN && text.length <= MAX_LEN;
    checks.no_commit_word = !COMMIT_WORDS.some(function (w) { return text.includes(w); });

    const resumeText = String(cfg._resumeText || "");
    checks.no_fake_title = FAKE_TITLES.every(function (t) {
      return !text.includes(t) || resumeText.includes(t);
    });

    const portfolio = String((cfg.profile || {}).portfolio_url || "").trim();
    const urls = text.match(URL_RE) || [];
    checks.url_whitelisted = urls.length ? urls.every(function (u) { return u === portfolio; }) : true;

    checks.question_marks = countQuestionMarks(text) <= MAX_QUESTION_MARKS;

    const failed = Object.keys(checks).filter(function (k) { return !checks[k]; });
    if (failed.length) {
      return makeVerdict(HUMAN_CONFIRM, "outbound_failed:" + failed.join(","), checks);
    }
    return makeVerdict(AUTO_SEND, "outbound_content_ok", checks);
  }

  globalThis.JobPilotGuard = {
    AUTO_SEND: AUTO_SEND,
    HUMAN_CONFIRM: HUMAN_CONFIRM,
    SKIP: SKIP,
    INFO_INTENT_KEYWORDS: INFO_INTENT_KEYWORDS,
    INFO_INTENT_PATTERNS: INFO_INTENT_PATTERNS,
    HUMAN_ONLY_KEYWORDS: HUMAN_ONLY_KEYWORDS,
    OPEN_ENDED_KEYWORDS: OPEN_ENDED_KEYWORDS,
    COMMIT_WORDS: COMMIT_WORDS,
    FAKE_TITLES: FAKE_TITLES,
    MIN_LEN: MIN_LEN,
    MAX_LEN: MAX_LEN,
    MAX_QUESTION_MARKS: MAX_QUESTION_MARKS,
    MAX_AUTO_PER_CONVERSATION: MAX_AUTO_PER_CONVERSATION,
    guardReply: guardReply,
    guardOutbound: guardOutbound,
    similarity: similarity,
    countQuestionMarks: countQuestionMarks,
  };
})();
