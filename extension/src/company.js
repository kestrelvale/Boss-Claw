// 查公司：不抓取、不调用接口，只给你可以直接点开的查询链接 + 本地负信号判定。
// 判定口径来自 boss-claw 的 companyDueDiligence.ts，只保留可复核的部分：
// 强信号单独出现即算，弱信号必须与强信号共现才算。
(function () {
  // 强信号：出现一条就值得警惕，措辞本身就指向劳资风险。
  const STRONG_RULES = [
    "拖欠", "欠薪", "违法", "不给", "仲裁", "被执行", "失信", "跑路",
    "未缴", "没交社保", "不交社保", "克扣", "拒不",
  ];

  // 弱信号：招聘市场的常见噪音，单独出现说明不了问题。
  const WEAK_RULES = ["裁员", "罚款", "诉讼", "纠纷", "投诉", "离职", "加班", "调岗"];

  // 三组查询：劳资纠纷 / 投诉曝光 / 社保合同
  function buildQueries(companyName) {
    const n = String(companyName || "").trim();
    if (!n) return [];
    return [
      {
        group: "劳资纠纷",
        items: [
          { label: "裁判文书", url: "https://wenshu.court.gov.cn/website/wenshu/181217BMTKHNT2W0/index.html?searchWord=" + encodeURIComponent(n) },
          { label: "被执行人", url: "https://zxgk.court.gov.cn/zhzxgk/?name=" + encodeURIComponent(n) },
          { label: "失信被执行人", url: "https://zxgk.court.gov.cn/shixin/?name=" + encodeURIComponent(n) },
          { label: "劳动仲裁（百度）", url: "https://www.baidu.com/s?wd=" + encodeURIComponent(n + " 劳动仲裁") },
        ],
      },
      {
        group: "投诉曝光",
        items: [
          { label: "黑猫投诉", url: "https://tousu.sina.com.cn/search?keywords=" + encodeURIComponent(n) },
          { label: "脉脉（百度）", url: "https://www.baidu.com/s?wd=" + encodeURIComponent(n + " 脉脉 员工评价") },
          { label: "知乎（百度）", url: "https://www.baidu.com/s?wd=" + encodeURIComponent(n + " 知乎 怎么样") },
          { label: "拖欠工资（百度）", url: "https://www.baidu.com/s?wd=" + encodeURIComponent(n + " 拖欠工资") },
        ],
      },
      {
        group: "社保合同",
        items: [
          { label: "社保缴纳（百度）", url: "https://www.baidu.com/s?wd=" + encodeURIComponent(n + " 社保 缴纳") },
          { label: "天眼查", url: "https://www.tianyancha.com/search?key=" + encodeURIComponent(n) },
          { label: "企查查", url: "https://www.qcc.com/web/search?key=" + encodeURIComponent(n) },
          { label: "国家企业信用信息公示系统", url: "https://www.gsxt.gov.cn/index.html" },
        ],
      },
    ];
  }

  // 官方入口：直接可查的权威站点
  function officialEntries() {
    return [
      { label: "国家企业信用信息公示系统", url: "https://www.gsxt.gov.cn/index.html" },
      { label: "中国裁判文书网", url: "https://wenshu.court.gov.cn/" },
      { label: "中国执行信息公开网", url: "https://zxgk.court.gov.cn/" },
      { label: "信用中国", url: "https://www.creditchina.gov.cn/" },
      { label: "黑猫投诉", url: "https://tousu.sina.com.cn/" },
    ];
  }

  // 对一段文字做负信号扫描。返回命中的规则，不返回「分数」——
  // 分数会让人以为是概率，实际只是命中条数。
  function scan(text) {
    const t = String(text || "");
    const strong = STRONG_RULES.filter(function (k) { return t.includes(k); });
    const weakRaw = WEAK_RULES.filter(function (k) { return t.includes(k); });
    // 弱信号必须与强信号共现才算 —— 单看「投诉」「加班」几乎每家公司都有
    const weak = strong.length ? weakRaw : [];
    return { strong: strong, weak: weak, ignoredWeak: strong.length ? [] : weakRaw };
  }

  // 评级：没信号就不给评级（不给「安全」结论，只给「没查到」）。
  function grade(result) {
    const strong = (result && result.strong) || [];
    if (!strong.length) return { level: null, text: "未发现明显风险信号（不代表没有风险）" };
    if (strong.length >= 2) return { level: "high", text: "发现多条强风险信号，建议谨慎" };
    return { level: "medium", text: "发现风险信号，建议核实" };
  }

  // ---- PRD F-09：每条依据必须挂来源、quote 能在原文里逐字找到 ----

  // 判定一条依据成立的标准只有一条：quote 是原文的子串。
  // 截取出来的片段理论上天然成立，仍然显式校验一次 —— 将来若对原文做
  // 归一化（去空白、全角转半角），这条校验是唯一能拦住「引用对不上」的地方。
  function verifyQuote(sourceText, quote) {
    if (!quote) return false;
    return String(sourceText || "").indexOf(quote) !== -1;
  }

  // 围绕命中词截一段上下文当 quote。截不到（越界）就返回空串。
  function snippetAround(text, word, span) {
    const at = text.indexOf(word);
    if (at === -1) return "";
    const w = span || 16;
    const from = Math.max(0, at - w);
    const to = Math.min(text.length, at + word.length + w);
    return text.slice(from, to).replace(/\s+/g, " ").trim();
  }

  // 把扫描结果变成「可引用的依据列表」。挂不上来源的直接丢，不留在结果里。
  function collectEvidence(text, sourceId, span) {
    const t = String(text || "");
    const out = [];
    const seen = {};
    const push = function (word, strength) {
      if (seen[word]) return;
      const quote = snippetAround(t, word, span);
      if (!verifyQuote(t, quote)) return;
      seen[word] = true;
      out.push({ sourceId: sourceId || "page", rule: word, strength: strength, quote: quote });
    };
    // 强信号先收，保证被截断时留下的是更要紧的证据
    STRONG_RULES.forEach(function (w) { if (t.indexOf(w) !== -1) push(w, "strong"); });
    // 弱信号只在有强信号时收（同 scan 的口径）
    if (out.length) WEAK_RULES.forEach(function (w) { if (t.indexOf(w) !== -1) push(w, "weak"); });
    return out;
  }

  // 依据 -> 评级。没有一条可引用依据时不给评级。
  function gradeWithEvidence(evidences) {
    const list = (evidences || []).filter(function (e) { return e && e.quote; });
    if (!list.length) return { level: null, text: "没有一条依据能在原文里逐字找到，不给评级", evidences: [] };
    const strong = list.filter(function (e) { return e.strength === "strong"; });
    if (strong.length >= 2) return { level: "high", text: "多条强风险信号，建议谨慎", evidences: list };
    if (strong.length === 1) return { level: "medium", text: "发现强风险信号，建议核实", evidences: list };
    return { level: "low", text: "只命中一般性描述，风险未定", evidences: list };
  }

  globalThis.JobPilotCompany = {
    STRONG_RULES: STRONG_RULES,
    WEAK_RULES: WEAK_RULES,
    buildQueries: buildQueries,
    officialEntries: officialEntries,
    scan: scan,
    grade: grade,
    verifyQuote: verifyQuote,
    collectEvidence: collectEvidence,
    gradeWithEvidence: gradeWithEvidence,
  };
})();
