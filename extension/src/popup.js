// Popup：只读写配置和展示记录，不直接操作页面。
// 页面操作一律通过消息发给 content script，避免两处逻辑。
(function () {
  const S = globalThis.JobPilotStorage;

  const FIELDS = [
    "name", "years", "education", "city", "direction",
    "expected_salary", "available_from", "portfolio_url",
  ];

  let cfg = null;

  function $(id) { return document.getElementById(id); }

  function fillForm(c) {
    FIELDS.forEach(function (k) { $(k).value = (c.profile || {})[k] || ""; });
    $("greet").value = (c.greet || {}).message || "";
    $("resumeText").value = c.resumeText || "";
    $("max_auto").value = (c.monitor || {}).max_auto_replies_per_day || 10;
    $("max_greet").value = (c.monitor || {}).max_greetings_per_run || 10;
    renderState(c);
  }

  function renderState(c) {
    const badge = $("stateBadge");
    const btn = $("toggle");
    if (c.enabled) {
      badge.textContent = "运行中";
      badge.className = "badge on";
      btn.textContent = "关闭";
      btn.className = "danger";
    } else {
      badge.textContent = "已关闭";
      badge.className = "badge off";
      btn.textContent = "开启";
      btn.className = "primary";
    }
  }

  function readForm() {
    const c = JSON.parse(JSON.stringify(cfg));
    c.profile = c.profile || {};
    FIELDS.forEach(function (k) { c.profile[k] = $(k).value.trim(); });
    c.greet = c.greet || {};
    c.greet.message = $("greet").value.trim();
    c.resumeText = $("resumeText").value.trim();
    c.monitor = c.monitor || {};
    c.monitor.max_auto_replies_per_day = Number($("max_auto").value) || 0;
    c.monitor.max_greetings_per_run = Number($("max_greet").value) || 0;
    return c;
  }

  // ---- F-01 简历解析 ----
  // 解析出来的东西只往空字段里填；填了什么要明说，不能让人以为是自己写的。
  async function doParse(file) {
    const RES = globalThis.JobPilotResume;
    const hint = $("parseHint");
    if (!RES) { hint.textContent = "解析模块没加载"; return; }
    try {
      let text = $("resumeText").value.trim();
      if (file) {
        text = await RES.fileText(file);
        $("resumeText").value = text;
      }
      if (!text) { hint.textContent = "没有简历正文可解析"; return; }
      const parsed = RES.parseProfile(text);
      const merged = RES.mergeProfile(parsed, (cfg && cfg.profile) || {});
      const label = { name: "姓名", years: "年限", education: "学历", city: "城市", direction: "方向", expected_salary: "薪资", available_from: "到岗", portfolio_url: "作品集", remote: "远程" };
      FIELDS.forEach(function (k) {
        if (merged.profile[k] !== undefined) $(k).value = merged.profile[k] || "";
      });
      cfg = readForm();
      await S.saveConfig(cfg);
      const got = merged.filled.map(function (k) { return label[k] || k; });
      const parts = [];
      parts.push(got.length ? "填好了：" + got.join("、") : "字段都已填过，没有覆盖");
      if (parsed.skills.length) parts.push("技能 " + parsed.skills.length + " 项：" + parsed.skills.slice(0, 8).join("、"));
      if (parsed.highlights.length) parts.push("亮点 " + parsed.highlights.length + " 条");
      hint.textContent = parts.join(" · ");
    } catch (e) {
      const msg = String((e && e.message) || e);
      hint.textContent = /doc_unsupported/.test(msg)
        ? ".doc 老格式读不了，请另存为 .docx"
        : /pdf_unsupported/.test(msg)
        ? "PDF 读不了（不引第三方解析库，也不想把你的简历发给别人），请另存为 .docx 或直接粘贴正文"
        : "解析失败：" + msg;
    }
  }

  async function renderLog() {
    const rows = await S.recentAudit(20);
    const box = $("log");
    if (!rows.length) {
      box.innerHTML = "<div style=\"color:#999\">还没有记录</div>";
      return;
    }
    box.innerHTML = rows.map(function (r) {
      const t = String(r.at || "").slice(11, 19);
      const kind = r.kind || "?";
      const label = {
        auto_sent: "已自动回复",
        delivered: "已投递",
        human_needed: "转人工",
        blocked_outbound: "出站被拦",
        send_failed: "发送失败",
        error: "出错",
        patrol: "巡检",
      }[kind] || kind;
      const extra = r.reason ? " · " + r.reason : "";
      return "<div><span class=\"t\">" + t + "</span> " + label + extra + "</div>";
    }).join("");
  }

  // ── 查公司 ──
  // 不抓取、不请求接口，只给可直接点开的查询链接 + 本地负信号判定。
  // 判定用的是公司名本身能匹配到的字面信号，不是对公司的结论。
  function renderCompany(name) {
    const C = globalThis.JobPilotCompany;
    const box = $("companyResult");
    const n = String(name || "").trim();
    if (!n) {
      box.innerHTML = "";
      return;
    }

    const queries = C.buildQueries(n);
    const scan = C.scan(n);
    const g = C.grade(scan);

    let html = "";
    if (g.level) {
      html +=
        "<div style=\"margin:6px 0;padding:6px 8px;border-radius:5px;background:" +
        (g.level === "high" ? "#fdecec" : "#fff6e5") +
        ";color:" + (g.level === "high" ? "#b3261e" : "#8a5a00") + ";\">" +
        g.text + "</div>";
    } else {
      html += "<div style=\"color:#888;font-size:11px;margin:6px 0;\">" + g.text + "</div>";
    }

    html += "<div style=\"font-size:11px;color:#888;margin-top:6px;\">点开逐个核实，结论要自己看原文</div>";

    queries.forEach(function (group) {
      html += "<div style=\"margin-top:8px;\"><div style=\"font-size:11px;color:#666;margin-bottom:3px;\">" + group.group + "</div>";
      html += group.items
        .map(function (it) {
          return "<a href=\"" + it.url + "\" target=\"_blank\" rel=\"noopener\" style=\"display:inline-block;margin:0 6px 4px 0;font-size:11px;color:#2f6fed;\">" + it.label + "</a>";
        })
        .join("");
      html += "</div>";
    });

    box.innerHTML = html;
  }

  $("lookup").addEventListener("click", function () {
    renderCompany($("companyName").value);
  });

  $("companyName").addEventListener("keydown", function (e) {
    if (e.key === "Enter") renderCompany($("companyName").value);
  });

  async function init() {
    cfg = await S.loadConfig();
    fillForm(cfg);
    await renderLog();
  }

  $("toggle").addEventListener("click", async function () {
    cfg = await S.loadConfig();
    cfg = readForm();
    cfg.enabled = !cfg.enabled;
    await S.saveConfig(cfg);
    renderState(cfg);
  });

  $("save").addEventListener("click", async function () {
    cfg = await S.loadConfig();
    cfg = readForm();
    await S.saveConfig(cfg);
    $("saveHint").textContent = "已保存";
    setTimeout(function () { $("saveHint").textContent = ""; }, 2000);
  });

  $("run").addEventListener("click", async function () {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tabs.length) return;
    chrome.tabs.sendMessage(tabs[0].id, { type: "jobpilot:runNow" }, function () {
      $("saveHint").textContent = "已触发";
      setTimeout(function () { $("saveHint").textContent = ""; }, 2000);
    });
  });

  // 侧边栏模式后不再需要「打开工作台」按钮，元素不在就跳过
  const dashBtn = $("openDashboard");
  if (dashBtn) {
    dashBtn.addEventListener("click", function () {
      chrome.tabs.create({ url: chrome.runtime.getURL("src/sidepanel.html") });
    });
  }

  $("openInterview").addEventListener("click", function () {
    chrome.tabs.create({ url: chrome.runtime.getURL("src/interview.html") });
  });

  // 扩展 popup 里 target=_blank 不生效，链接要自己接管
  document.addEventListener("click", function (e) {
    const a = e.target && e.target.closest ? e.target.closest("a[href^='http']") : null;
    if (!a) return;
    e.preventDefault();
    chrome.tabs.create({ url: a.href });
  });

  init();
  $("pickFile").addEventListener("click", function () { $("resumeFile").click(); });
  $("resumeFile").addEventListener("change", function () {
    const f = this.files && this.files[0];
    if (f) doParse(f);
  });
  $("parseResume").addEventListener("click", function () { doParse(null); });
})();
