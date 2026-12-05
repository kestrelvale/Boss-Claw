// 工作台：把 F-10 对账、F-11 待办队列、F-12 探针、F-13 漏斗放在一页。
// 数据全部来自 storage 与页面消息，这里不做任何没有依据的推算。
(function () {
  const S = globalThis.JobPilotStorage;
  const $ = function (id) { return document.getElementById(id); };

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // 只有 BOSS 标签页能跑探针和对账 —— 它们要读页面，读的是标签页不是 storage。
  // 不按 url 过滤查：那需要 tabs 权限。查全部再按 url 挑，host 权限就够了。
  function bossTab() {
    return new Promise(function (resolve) {
      chrome.tabs.query({}, function (tabs) {
        const hit = (tabs || []).filter(function (t) { return (t.url || "").indexOf("zhipin.com") !== -1; })[0];
        resolve(hit || null);
      });
    });
  }

  function ask(tab, msg) {
    return new Promise(function (resolve) {
      chrome.tabs.sendMessage(tab.id, msg, function (res) {
        resolve(res || { ok: false, reason: "no_response" });
      });
    });
  }


  // ---- F-02 采集 / F-03 评分 ----
  async function renderJobs() {
    const list = await S.listJobs();
    const J2 = globalThis.JobPilotJobs;
    const rows = J2 && J2.rankJobs ? J2.rankJobs(list) : list;
    const tbody = $("jobs").querySelector("tbody");
    tbody.textContent = "";
    if (!rows.length) {
      const tr = el("tr");
      const td = el("td", "muted", "还没有采集到岗位。打开 BOSS 的职位列表页，点上面的「采集这一页的岗位」。");
      td.colSpan = 5;
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    rows.forEach(function (j) {
      const tr = el("tr");
      tr.appendChild(el("td", "", j.title || "（无标题）"));
      tr.appendChild(el("td", "", j.company || ""));
      tr.appendChild(el("td", "", j.salary || ""));
      const sc = j.score && typeof j.score.score === "number" ? String(j.score.score) : "—";
      tr.appendChild(el("td", "num", sc));
      const cell = el("td");
      if (j.score) {
        cell.appendChild(el("div", "", j.score.verdict || ""));
        if (j.score.reason) cell.appendChild(el("div", "muted", j.score.reason));
        (j.score.trace || []).forEach(function (t) {
          const d = el("div", "muted", "· " + (t.point || "") + " — " + (t.source === "job" ? "岗位" : "简历") + "：「" + t.quote + "」");
          cell.appendChild(d);
        });
        (j.score.gaps || []).slice(0, 3).forEach(function (g) {
          cell.appendChild(el("div", "bad", "缺口：" + g));
        });
      } else {
        cell.appendChild(el("span", "muted", "未评分"));
      }
      tr.appendChild(cell);
      tbody.appendChild(tr);
    });
  }

  async function doCollect() {
    const hint = $("jobsHint");
    const tab = await bossTab();
    if (!tab) { hint.textContent = "没有打开的 BOSS 标签页 —— 先打开职位列表页"; return; }
    hint.textContent = "采集中…";
    const res = await ask(tab, { type: "jobpilot:collect" });
    if (res && res.got) {
      hint.textContent = "这一页认出 " + res.got + " 个岗位，新增 " + (res.saved && res.saved.added || 0) + "，更新 " + (res.saved && res.saved.updated || 0);
    } else {
      hint.textContent = res && res.reason === "no_card_on_page"
        ? "这一页没有认出的岗位卡片 —— 换成职位列表页，或去跑一次探针看选择器是不是变了"
        : "采集没成功：" + ((res && res.reason) || "无响应");
    }
    await renderJobs();
  }

  // 评分一次最多 5 个：模型调用要花钱也要时间，一页 30 个岗位一次打完既慢又难查错。
  const SCORE_BATCH = 5;
  // 插件模式下评分走 BossClaw（模型 Key 在那边）；没连桥才回落本机模型
  async function bridgeScore(j) {
    const B = globalThis.BossClawBridge;
    if (!B) return null;
    const c = await B.load();
    if (!c.token) return null;
    const r = await B.action("extScore", {
      job: { jobId: j.id, title: j.title, company: j.company, salary: j.salary, location: j.area, url: j.url, jdText: j.text || "" },
    });
    if (!r || r.ok === false) throw new Error((r && (r.error || r.message)) || "控制桥评分失败");
    const out = (r.next && (r.next.next || r.next)) || {};
    return {
      score: typeof out.score === "number" ? out.score : null,
      verdict: out.fitLevel || out.decision || "",
      reason: out.reason || "",
      trace: [],
      gaps: out.gaps || [],
      must_have: out.matchedEvidence || [],
    };
  }

  async function doScore() {
    const hint = $("jobsHint");
    const I2 = globalThis.JobPilotInterview;
    const J2 = globalThis.JobPilotJobs;
    if (!I2 || !J2) { hint.textContent = "评分模块没加载"; return; }
    const cfg = await S.loadConfig();
    const bcfg = globalThis.BossClawBridge ? await globalThis.BossClawBridge.load() : null;
    const viaBridge = Boolean(bcfg && bcfg.token);
    if (!viaBridge && (!cfg.model || !cfg.model.apiKey)) {
      hint.textContent = "还没连 BossClaw，也没填模型 API Key —— 二选一：连上 BossClaw（插件模式）或在本机填 Key";
      return;
    }
    const list = await S.listJobs();
    const todo = J2.rankJobs(list).filter(function (j) { return !j.score; }).slice(0, SCORE_BATCH);
    if (!todo.length) { hint.textContent = "没有待评分的岗位（要么没采集，要么都打过分了）"; return; }
    let done = 0;
    let failed = 0;
    for (let i = 0; i < todo.length; i++) {
      const j = todo[i];
      hint.textContent = "评分中 " + (i + 1) + "/" + todo.length + "：" + (j.title || j.id);
      try {
        const norm = viaBridge
          ? await bridgeScore(j)
          : J2.normalizeScore(J2.parseJson(await I2.chat(cfg.model, J2.buildScoreMessages(j, cfg.profile, cfg.resumeText), { jsonMode: true })), j, cfg.resumeText);
        await S.setJobScore(j.id, norm);
        if (typeof norm.score === "number") done++;
        else failed++;
      } catch (e) {
        failed++;
        await S.setJobScore(j.id, {
          score: null, verdict: "请求失败", reason: String((e && e.message) || e).slice(0, 120), trace: [], gaps: [], must_have: [],
        });
      }
    }
    hint.textContent = "评完 " + (done + failed) + " 个：有分 " + done + "，证据不足/失败 " + failed;
    await renderJobs();
  }

  // ---- F-13 漏斗 ----
  async function renderFunnel() {
    const f = await S.funnel();
    const box = $("funnel");
    box.textContent = "";
    const items = [
      ["已投递", f.delivered],
      ["自动回复", f.autoSent],
      ["转人工", f.humanNeeded],
      ["出站被拦", f.blockedOutbound],
      ["失败/异常", f.failed],
      ["今日投递", f.todayDelivered],
      ["今日自动回复", f.todayAutoReply],
    ];
    items.forEach(function (pair) {
      const card = el("div", "card");
      const b = el("b", "num", String(pair[1]));
      card.appendChild(b);
      card.appendChild(el("span", "", pair[0]));
      box.appendChild(card);
    });
    $("funnelNote").textContent = f.delivered
      ? "漏斗只覆盖「投递 → 回复」这一段。采集、评分两段还没做，所以这里没有那两个数。"
      : "还没有任何投递记录 —— 漏斗是空的。先在一个真实岗位上跑一次。";
  }

  // ---- F-11 待办队列 ----
  async function renderQueue() {
    const list = await S.listPending("pending");
    const box = $("queue");
    box.textContent = "";
    if (!list.length) {
      box.appendChild(el("p", "muted", "队列是空的。只有当自动回复被审核链拦下时，才会在这里排队。"));
      return;
    }
    const table = el("table");
    const thead = el("thead");
    const hr = el("tr");
    ["岗位 / 公司", "HR 原话", "草稿", "操作"].forEach(function (t) { hr.appendChild(el("th", "", t)); });
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = el("tbody");

    list.forEach(function (item) {
      const tr = el("tr");
      const c1 = el("td");
      c1.appendChild(el("div", "", item.title || "（无标题）"));
      c1.appendChild(el("div", "muted", item.company || ""));
      tr.appendChild(c1);

      const c2 = el("td", "muted", item.hr || "");
      tr.appendChild(c2);

      const c3 = el("td");
      const ta = document.createElement("textarea");
      ta.value = item.draft || "";
      c3.appendChild(ta);
      tr.appendChild(c3);

      const c4 = el("td");
      const send = el("button", "primary", "发出");
      const ignore = el("button", "", "忽略");
      ignore.style.marginLeft = "6px";
      send.onclick = async function () {
        const text = ta.value.trim();
        if (!text) { ta.focus(); return; }
        send.disabled = true;
        const tab = await bossTab();
        if (!tab) {
          $("probeHint").textContent = "没有打开的 BOSS 标签页，先打开那条会话。";
          send.disabled = false;
          return;
        }
        const res = await ask(tab, { type: "jobpilot:approve", text: text });
        if (res && res.sent) {
          await S.decidePending(item.id, "sent", text);
        } else {
          await S.decidePending(item.id, "failed", text);
          ta.value = text;
        }
        renderQueue();
      };
      ignore.onclick = async function () {
        await S.decidePending(item.id, "ignored", ta.value);
        renderQueue();
      };
      c4.appendChild(send);
      c4.appendChild(ignore);
      tr.appendChild(c4);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    box.appendChild(table);
    box.appendChild(el("p", "muted", "草稿也是要过闸的：点「发出」之后仍会走一遍出站检查，带承诺词照样发不出去。"));
  }

  // ---- F-12 探针 ----
  async function runProbe() {
    $("probeHint").textContent = "";
    const box = $("probeResult");
    const tab = await bossTab();
    if (!tab) {
      $("probeHint").textContent = "没有打开的 BOSS 标签页。探针必须跑在真实页面上。";
      return;
    }
    const res = await ask(tab, { type: "jobpilot:probe" });
    box.textContent = "";
    if (!res || !res.results) {
      $("probeHint").textContent = "页面没回应，刷新一下 BOSS 标签页再试。";
      return;
    }
    $("probeHint").textContent = res.at ? "跑于 " + res.at.replace("T", " ").slice(0, 19) : "";
    const table = el("table");
    const thead = el("thead");
    const hr = el("tr");
    ["控件", "页面", "结果"].forEach(function (t) { hr.appendChild(el("th", "", t)); });
    thead.appendChild(hr);
    const tbody = el("tbody");
    res.results.forEach(function (r) {
      const tr = el("tr");
      tr.appendChild(el("td", "", r.name));
      tr.appendChild(el("td", "muted", r.where));
      const td = el("td", r.ok ? "ok" : "bad", r.ok ? "在" : "找不到");
      tr.appendChild(td);
      tbody.appendChild(tr);
    });
    table.appendChild(thead);
    table.appendChild(tbody);
    box.appendChild(table);
    box.appendChild(el("p", "muted",
      "单页只会有其中一部分控件（详情页没有聊天框），所以「找不到」要对着页面类型看。一条都找不到才是真的坏了。"));
  }

  // ---- F-10 对账 ----
  async function runRecon() {
    $("reconHint").textContent = "";
    const box = $("reconResult");
    const tab = await bossTab();
    if (!tab) {
      $("reconHint").textContent = "没有打开的 BOSS 标签页。";
      return;
    }
    const audit = await S.recentAudit(500);
    const delivered = audit.filter(function (e) { return e.kind === "delivered"; });
    if (!delivered.length) {
      box.textContent = "";
      box.appendChild(el("p", "muted", "还没有投递记录，没有可对账的对象。"));
      return;
    }
    const res = await ask(tab, { type: "jobpilot:reconcile", delivered: delivered });
    box.textContent = "";
    if (!res || !res.results) {
      $("reconHint").textContent = "页面没回应。对账要在 BOSS 聊天列表页（/web/geek/chat）跑。";
      return;
    }
    await S.saveRecon(res.results);
    $("reconHint").textContent = "会话 " + res.rows + " 行 · 到达 " + res.summary.reached + "/" + res.summary.total + "（" + res.summary.rate + "%）";
    const table = el("table");
    const thead = el("thead");
    const hr = el("tr");
    ["岗位", "公司", "结论"].forEach(function (t) { hr.appendChild(el("th", "", t)); });
    thead.appendChild(hr);
    const tbody = el("tbody");
    res.results.forEach(function (r) {
      const tr = el("tr");
      tr.appendChild(el("td", "", r.title || "（无标题）"));
      tr.appendChild(el("td", "muted", r.company || ""));
      const td = el("td", r.reached ? "ok" : "bad", r.reached ? "列表里有" : "列表里没有");
      tr.appendChild(td);
      tbody.appendChild(tr);
    });
    table.appendChild(thead);
    table.appendChild(tbody);
    box.appendChild(table);
    box.appendChild(el("p", "muted",
      "「列表里没有」不等于没发出去：HR 可能还没回、会话被折叠，或标题改过。这是提示，不是结论。"));
  }

  // 顶栏那句「当前页面」，避免在错误的页面上点按钮
  function currentPage() {
    bossTab().then(function (tab) {
      const s = $("pageState");
      if (!tab) { s.textContent = "没有 BOSS 标签页"; return; }
      const url = tab.url || "";
      if (url.indexOf("/web/geek/chat") !== -1) s.textContent = "当前：聊天页";
      else if (url.indexOf("/job_detail") !== -1) s.textContent = "当前：职位详情页";
      else s.textContent = "当前：BOSS 其他页";
    });
  }

  document.getElementById("refresh").onclick = function () { renderFunnel(); renderQueue(); renderJobs(); currentPage(); };
  document.getElementById("probe").onclick = runProbe;
  document.getElementById("recon").onclick = runRecon;
  document.getElementById("collect").onclick = doCollect;
  document.getElementById("score").onclick = doScore;
  document.getElementById("clearJobs").onclick = async function () {
    await S.clearJobs();
    $("jobsHint").textContent = "职位池已清空";
    await renderJobs();
  };

  renderFunnel();
  renderQueue();
  renderJobs();
  currentPage();
})();
