// 主循环：在用户自己的标签页里干活。
// 三条纪律，比功能本身重要：
//   1. 默认关闭。开启是显式动作，不是默认状态。
//   2. 所有发送都过 guard，没有例外出口。
//   3. 有上限、有间隔、有休息日 —— 行为不能比人更规律。
(function () {
  const G = globalThis.JobPilotGuard;
  const D = globalThis.JobPilotDom;
  const R = globalThis.JobPilotReply;
  const S = globalThis.JobPilotStorage;

  let busy = false;
  let stopped = false;

  function randBetween(min, max) {
    return Math.floor(min + Math.random() * (max - min));
  }

  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  function shortHash(str) {
    let h = 0;
    for (let i = 0; i < str.length; i += 1) {
      h = (h * 31 + str.charCodeAt(i)) | 0;
    }
    return "j" + (h >>> 0).toString(36);
  }

  // ---- 页面身份 ----

  function jobIdFromUrl() {
    const m = location.pathname.match(/\/job_detail\/([^.]+)\.html/);
    return m ? m[1] : null;
  }

  function jobFromPage() {
    const urlId = jobIdFromUrl();
    const titleEl = D.q(".job-banner .name h1, .job-name, .info-primary .name h1, h1.job-name");
    const companyEl = D.q(".company-info .name, .job-banner .company-info a, .company-name");
    let title = titleEl ? D.visibleText(titleEl) : "";
    let company = companyEl ? D.visibleText(companyEl) : "";

    // 聊天页没有职位详情那套 DOM。名字在会话列表的当前项里，
    // 拿不到就用当前会话头部 —— 否则 job.id 恒为 null，
    // 单会话自动回复上限永远记不上数。
    if (isChatPage() && !title && !company) {
      const activeName =
        D.q(".chat-conversation .name-box") ||
        D.q(".chat-conversation .name-text") ||
        D.q(".chat-user .name-box") ||
        D.q(".chat-record.selected .name-box");
      if (activeName) company = D.visibleText(activeName);
      const activeTitle = D.q(".chat-conversation .position, .chat-user .position, .chat-record.selected .position");
      if (activeTitle) title = D.visibleText(activeTitle);
    }

    // 聊天页没有 job id，用「公司+岗位」做一个稳定的键，
    // 这样同一个会话在不同时间访问仍然算同一个会话（单会话上限才有效）。
    const id = urlId || (title || company ? shortHash(company + "|" + title) : null);
    return { id: id, title: title, company: company, url: location.href };
  }

  function isChatPage() {
    return location.pathname.indexOf("/web/geek/chat") === 0;
  }

  function isJobDetailPage() {
    return /\/job_detail\//.test(location.pathname);
  }

  // ---- 发送窗口 ----
  // 凌晨三点回消息是最明显的机器人特征。窗口外的消息留到窗口内处理。
  function inSendWindow(cfg) {
    const w = (cfg.monitor || {}).send_window;
    if (!w || !w.start || !w.end) return true;
    const now = new Date();
    const cur = now.getHours() * 60 + now.getMinutes();
    const toMin = function (s) {
      const p = String(s).split(":");
      return Number(p[0]) * 60 + Number(p[1] || 0);
    };
    const a = toMin(w.start);
    const b = toMin(w.end);
    return a <= b ? cur >= a && cur <= b : cur >= a || cur <= b;
  }

  // 随机休息日：把「今天不干活」变成正常状态，而不是异常。
  function takeDayOff(cfg) {
    const p = Number((cfg.monitor || {}).day_off_probability);
    if (!isFinite(p) || p <= 0) return false;
    const key = "dayoff:" + S.today();
    // 同一天只掷一次骰子，否则刷新页面会重新抽
    const cached = sessionStorage.getItem(key);
    if (cached !== null) return cached === "1";
    const off = Math.random() < p;
    sessionStorage.setItem(key, off ? "1" : "0");
    return off;
  }

  async function loadCtx(job) {
    const cfg = await S.loadConfig();
    cfg._autoReplyToday = await S.countAutoToday();
    cfg._resumeText = cfg.resumeText || "";
    if (job && job.id) cfg._autoReplyInConversation = await S.countAutoInJob(job.id);
    return cfg;
  }

  // ---- 唯一的发送出口 ----
  // 所有消息都从这里出去。出站内容闸装在这里，任何路径都绕不过。
  async function sendMessage(text, cfg) {
    const outbound = G.guardOutbound(text, cfg);
    if (outbound.action !== G.AUTO_SEND) {
      await S.recordAudit({ kind: "blocked_outbound", detail: outbound.toDetail(), reply: text });
      return { sent: false, reason: outbound.reason };
    }

    const input = D.findChatInput();
    if (!input) return { sent: false, reason: "input_not_found" };

    input.focus();
    if (input.tagName === "TEXTAREA" || input.tagName === "INPUT") {
      D.setInputValue(input, text);
    } else {
      // contenteditable：直接改 innerText 不会被框架接受
      input.textContent = text;
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }

    await sleep(randBetween(300, 900));

    const btn = D.findSendButton();
    if (btn) {
      btn.click();
    } else {
      // 没有独立发送按钮时用 Enter。先发 keydown，再补 keyup，
      // 因为部分实现只监听 keydown。
      const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true };
      input.dispatchEvent(new KeyboardEvent("keydown", opts));
      input.dispatchEvent(new KeyboardEvent("keyup", opts));
    }

    // 验证真的发出去了：输入框清空或最后一条变成自己发的
    const ok = await D.waitFor(function () {
      const cur = D.findChatInput();
      if (cur && !(cur.value || cur.textContent || "").trim()) return true;
      const msgs = D.readMessages();
      const last = msgs[msgs.length - 1];
      return last && last.sender === "me";
    }, 4000);

    return { sent: !!ok, reason: ok ? "sent" : "unverified" };
  }

  // ---- 聊天页：回复当前会话 ----
  async function replyCurrentConversation(cfg) {
    const job = jobFromPage();
    const messages = D.readMessages();

    if (!messages.length) return { action: "skip", reason: "no_messages" };

    const last = messages[messages.length - 1];
    // 最后一条是自己发的 → 没什么可回的，等对方
    if (last.sender === "me") return { action: "skip", reason: "awaiting_hr" };
    if (last.sender !== "hr") return { action: "skip", reason: "last_not_hr" };

    await S.recordConversation(job, messages);

    const generated = R.generateReply(messages, job, cfg);
    if (!generated) {
      await S.recordAudit({
        kind: "human_needed",
        job: job,
        hr: last.text,
        reason: "no_factual_answer",
      });
      await S.addPending({ job: job, hr: last.text, reason: "no_factual_answer" });
      return { action: "human", reason: "no_factual_answer" };
    }

    const verdict = G.guardReply(messages, generated.text, job, cfg);

    if (verdict.action !== G.AUTO_SEND) {
      await S.recordAudit({
        kind: "human_needed",
        job: job,
        hr: last.text,
        reply: generated.text,
        detail: verdict.toDetail(),
      });
      // 草稿一起排队，工作台上直接改字后发，不用重新生成
      await S.addPending({ job: job, hr: last.text, draft: generated.text, reason: verdict.reason });
      return { action: "human", reason: verdict.reason, reply: generated.text };
    }

    await sleep(randBetween((cfg.monitor || {}).min_delay_ms || 3000, (cfg.monitor || {}).max_delay_ms || 8000));

    const res = await sendMessage(generated.text, cfg);
    await S.recordAudit({
      kind: res.sent ? "auto_sent" : "send_failed",
      job: job,
      hr: last.text,
      reply: generated.text,
      detail: verdict.toDetail(),
    });
    if (res.sent && job.id) await S.bumpCounter("autoCount", job.id);

    return { action: res.sent ? "sent" : "failed", reply: generated.text };
  }

  // ---- 职位详情页：投递 ----
  async function deliverCurrentJob(cfg) {
    const closed = D.pageLooksClosed();
    if (closed) return { action: "skip", reason: "job_closed:" + closed };

    const job = jobFromPage();
    if (!job.id) return { action: "skip", reason: "no_job_id" };

    // PRD F-05：日投 ≤30、间隔 60-180s 随机。两个闸都在这里，不在调用方。
    const mo = cfg.monitor || {};
    const counter = await S.loadCounter();
    if ((counter.greetCount || 0) >= (mo.max_greetings_per_day || 30)) {
      return { action: "skip", reason: "daily_greet_cap" };
    }
    if (counter.nextGreetAt && Date.now() < counter.nextGreetAt) {
      return { action: "skip", reason: "greet_too_soon" };
    }
    const nextGreetAt = Date.now() + randBetween(mo.greet_gap_min_ms || 60000, mo.greet_gap_max_ms || 180000);

    const btn = D.findChatButton();
    if (!btn) return { action: "skip", reason: "no_chat_button" };

    btn.click();
    await sleep(randBetween(800, 1600));

    const popup = D.detectGreetPopup();
    if (!popup.popup) {
      await S.recordAudit({ kind: "delivered", job: job, detail: "no_popup" });
      await S.bumpCounter("greetCount", job.id, { nextGreetAt: nextGreetAt });
      return { action: "delivered", job: job };
    }

    if (popup.kind === "preset_greeting") {
      // 预设招呼语弹窗：确认按钮是主按钮
      const confirm = D.q(".dialog-wrap .btn-sure-v2, .dialog-wrap .btn-sure, .greet-boss-pop .btn-sure, .greet-pop .btn-sure", popup.el) || D.q(".dialog-wrap .btn-sure-v2, .dialog-wrap .btn-sure");
      if (!confirm) return { action: "skip", reason: "no_confirm_button" };
      confirm.click();
      await sleep(randBetween(600, 1200));
      await S.recordAudit({ kind: "delivered", job: job, detail: "preset_greeting" });
      await S.bumpCounter("greetCount", job.id, { nextGreetAt: nextGreetAt });
      return { action: "delivered", job: job };
    }

    // startchat_dialog：要填自己的招呼语
    const ta = D.q("textarea.input-area", popup.el);
    if (!ta) return { action: "skip", reason: "no_textarea" };

    const greeting = R.buildGreeting(cfg);
    // 招呼语也是发出去的字，一样过出站闸。拦下就排队，不硬发。
    const card = G.guardOutbound(greeting, cfg);
    if (card.action !== G.AUTO_SEND) {
      await S.recordAudit({
        kind: "human_needed",
        job: job,
        reply: greeting,
        detail: card.toDetail(),
      });
      await S.addPending({ job: job, hr: "", draft: greeting, reason: card.reason });
      return { action: "human", reason: card.reason, reply: greeting };
    }
    D.setInputValue(ta, greeting);
    await sleep(randBetween(400, 900));

    const submit = D.q(".dialog-wrap .btn-sure-v2, .dialog-wrap .btn-sure, .dialog-wrap .btn-primary", popup.el);
    if (submit) submit.click();
    else {
      const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true };
      ta.dispatchEvent(new KeyboardEvent("keydown", opts));
    }

    await sleep(randBetween(800, 1500));
    await S.recordAudit({ kind: "delivered", job: job, detail: "startchat_dialog", reply: greeting });
    await S.bumpCounter("greetCount", job.id, { nextGreetAt: nextGreetAt });
    return { action: "delivered", job: job, greeting: greeting };
  }

  // ---- 调度 ----
  async function tick() {
    if (busy || stopped) return;
    busy = true;
    try {
      const job = jobFromPage();

      // 必须走 loadCtx：它把当日已自动回复数、本会话已自动回复数
      // 装进 cfg，审核链的两个上限闸读的就是这两个字段。
      // 直接 loadConfig 会让它们恒为 undefined → 上限形同虚设。
      const cfg = await loadCtx(job);
      if (!cfg.enabled) return;
      if (takeDayOff(cfg)) return;
      if (!inSendWindow(cfg)) return;

      let result = null;
      if (isChatPage()) {
        result = await replyCurrentConversation(cfg);
      } else if (isJobDetailPage()) {
        result = await deliverCurrentJob(cfg);
      }
      if (result) {
        try {
          chrome.runtime.sendMessage({ type: "jobpilot:tick", result: result });
        } catch (e) { /* popup 没开就忽略 */ }
      }
    } catch (e) {
      try {
        await S.recordAudit({ kind: "error", detail: String(e && e.message ? e.message : e) });
      } catch (e2) { /* ignore */ }
    } finally {
      busy = false;
    }
  }

  // 页面是 SPA，切路由不重新加载。监听 URL 变化再跑一次。
  let lastUrl = location.href;
  setInterval(function () {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      setTimeout(tick, 1500);
    }
  }, 1200);

  // ---- 工作台要的三件事：探针、对账、批准发送 ----
  // 都在页面上下文里做，因为它们要读的是页面，不是 storage。
  // F-02：只读当前这一页的卡片，不翻页、不滚到底。
  async function collectHere() {
    const J = globalThis.JobPilotJobs;
    if (!J) return { got: 0, saved: null, reason: "collector_missing" };
    const items = J.collectJobCards(document);
    if (!items.length) {
      await S.recordAudit({ kind: "collect_empty", detail: location.pathname });
      return { got: 0, saved: null, reason: "no_card_on_page" };
    }
    const saved = await S.saveJobs(items);
    await S.recordAudit({ kind: "collected", detail: "cards=" + items.length + " added=" + saved.added + " updated=" + saved.updated });
    return { got: items.length, saved: saved, reason: "" };
  }

  function runProbeHere() {
    const P = globalThis.JobPilotProbe;
    if (!P) return { ok: false, reason: "probe_not_loaded" };
    return P.runProbe(document);
  }

  function reconcileHere(delivered) {
    const RC = globalThis.JobPilotReconcile;
    if (!RC) return { ok: false, reason: "reconcile_not_loaded" };
    const rows = D.readChatList();
    const results = RC.matchDelivered(delivered || [], rows);
    return { ok: true, results: results, summary: RC.summarize(results), rows: rows.length };
  }

  // 批准发送：内容还要过一遍出站闸 —— 人在工作台上改过的字也一样不能带承诺词。
  async function approveAndSend(text) {
    const cfg = await S.loadConfig();
    cfg._resumeText = cfg.resumeText || "";
    const res = await sendMessage(text, cfg);
    await S.recordAudit({
      kind: res.sent ? "auto_sent" : "send_failed",
      detail: "manual_approved",
      reply: text,
    });
    if (res.sent) await S.bumpCounter("autoCount");
    return res;
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.type === "jobpilot:collect") {
      collectHere().then(function (res) { sendResponse(res); });
      return true;
    }
    if (msg && msg.type === "jobpilot:probe") {
      sendResponse(runProbeHere());
      return true;
    }
    if (msg && msg.type === "jobpilot:reconcile") {
      sendResponse(reconcileHere(msg.delivered));
      return true;
    }
    if (msg && msg.type === "jobpilot:approve") {
      approveAndSend(msg.text).then(function (res) { sendResponse(res); });
      return true;
    }
    if (msg && msg.type === "jobpilot:runNow") {
      // 手动执行要能解除之前的停止状态，否则点过一次停就永久停机
      stopped = false;
      tick().then(function () { sendResponse({ ok: true }); });
      return true;
    }
    if (msg && msg.type === "jobpilot:stop") {
      // 真停：后面的 tick 直接返回。用户在 popup 关掉开关也能停，
      // 但正在跑的那一轮需要这个标志立刻收手。
      stopped = true;
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });

  // 进页面后等一会儿再动手，别和页面自己的初始化抢
  setTimeout(tick, 2500);

  globalThis.JobPilotContent = {
    tick: tick,
    deliverCurrentJob: deliverCurrentJob,
    replyCurrentConversation: replyCurrentConversation,
    // 浏览器扩展模式（boss-claw/extension）：只暴露「把这段文字发出去」，判断仍在主程序
    send: sendMessage,
  };
})();
