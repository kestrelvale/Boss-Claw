// 存储层：用 chrome.storage.local 替代原来的 SQLite。
// 三张「表」：config（配置）、audit（审核留痕）、conversations（会话）。
// 计数器单独存，按日期滚动，用来卡每日自动回复上限。
(function () {
  const KEY_CONFIG = "config";
  const KEY_AUDIT = "audit";
  const KEY_CONV = "conversations";
  const KEY_COUNTER = "counter";
  const KEY_PENDING = "pending";
  const KEY_RECON = "recon";
  const KEY_JOBS = "jobs";

  const AUDIT_MAX = 500;
  const CONV_MAX_JOBS = 200;

  function area() {
    return chrome.storage.local;
  }

  function get(keys) {
    return new Promise(function (resolve) {
      area().get(keys, function (res) {
        resolve(res || {});
      });
    });
  }

  function set(obj) {
    return new Promise(function (resolve) {
      area().set(obj, function () {
        resolve();
      });
    });
  }

  const DEFAULT_CONFIG = {
    enabled: false,
    profile: {
      name: "",
      years: "",
      education: "",
      city: "",
      direction: "",
      expected_salary: "",
      available_from: "",
      remote: null,
      portfolio_url: "",
    },
    // 简历原文，用来判断某个头衔是不是简历里真有的（虚假头衔检查依赖它）
    resumeText: "",
    greet: { message: "" },
    // 模拟面试用的模型。baseUrl 留空即官方 DeepSeek；apiKey 只存在本机 chrome.storage。
    model: { baseUrl: "https://api.deepseek.com", apiKey: "", model: "deepseek-chat" },
    monitor: {
      max_auto_replies_per_day: 10,
      max_greetings_per_run: 10,
      max_greetings_per_day: 30,
      greet_gap_min_ms: 60000,
      greet_gap_max_ms: 180000,
      min_delay_ms: 3000,
      max_delay_ms: 8000,
      max_conversations_per_scan: 5,
      // 发送窗口与随机休息日必须有默认值：缺了它们，代码里那两个闸
      // 会读到 undefined 然后永远放行 —— 等于风控没开。
      send_window: { start: "09:00", end: "17:00" },
      day_off_probability: 0.05,
    },
  };

  function mergeConfig(stored) {
    const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    if (!stored || typeof stored !== "object") return cfg;
    Object.keys(stored).forEach(function (k) {
      if (k === "profile" || k === "monitor" || k === "greet" || k === "model") {
        Object.assign(cfg[k], stored[k] || {});
      } else {
        cfg[k] = stored[k];
      }
    });
    return cfg;
  }

  async function loadConfig() {
    const res = await get(KEY_CONFIG);
    return mergeConfig(res[KEY_CONFIG]);
  }

  async function saveConfig(cfg) {
    const obj = {};
    obj[KEY_CONFIG] = cfg;
    await set(obj);
  }

  function today() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + m + "-" + day;
  }

  async function loadCounter() {
    const res = await get(KEY_COUNTER);
    const c = res[KEY_COUNTER];
    if (!c || c.date !== today()) {
      return { date: today(), autoCount: 0, greetCount: 0, perJob: {} };
    }
    return c;
  }

  async function bumpCounter(field, jobId, extra) {
    const c = await loadCounter();
    c[field] = (c[field] || 0) + 1;
    if (jobId) c.perJob[jobId] = (c.perJob[jobId] || 0) + 1;
    if (extra) Object.assign(c, extra);
    const obj = {};
    obj[KEY_COUNTER] = c;
    await set(obj);
    return c;
  }

  async function countAutoToday() {
    const c = await loadCounter();
    return c.autoCount || 0;
  }

  async function countAutoInJob(jobId) {
    const c = await loadCounter();
    return (c.perJob || {})[jobId] || 0;
  }

  async function recordAudit(entry) {
    const res = await get(KEY_AUDIT);
    const list = res[KEY_AUDIT] || [];
    list.unshift(Object.assign({ at: new Date().toISOString() }, entry));
    const obj = {};
    obj[KEY_AUDIT] = list.slice(0, AUDIT_MAX);
    await set(obj);
  }

  async function recentAudit(limit) {
    const res = await get(KEY_AUDIT);
    return (res[KEY_AUDIT] || []).slice(0, limit || 50);
  }

  async function recordConversation(job, messages) {
    if (!job || !job.id) return;
    const res = await get(KEY_CONV);
    const all = res[KEY_CONV] || {};
    all[job.id] = { name: job.name || "", title: job.title || "", at: Date.now(), messages: messages };
    const ids = Object.keys(all);
    if (ids.length > CONV_MAX_JOBS) {
      ids.sort(function (a, b) { return (all[a].at || 0) - (all[b].at || 0); });
      ids.slice(0, ids.length - CONV_MAX_JOBS).forEach(function (id) { delete all[id]; });
    }
    const obj = {};
    obj[KEY_CONV] = all;
    await set(obj);
  }

  async function listConversations(limit) {
    const res = await get(KEY_CONV);
    const all = res[KEY_CONV] || {};
    return Object.keys(all)
      .map(function (id) { return Object.assign({ id: id }, all[id]); })
      .sort(function (a, b) { return (b.at || 0) - (a.at || 0); })
      .slice(0, limit || 50);
  }

  // ---- 待办队列（PRD F-11）----
  // 转人工的会话在这里排着，等人在工作台上处理。
  // 去重按「岗位 + HR 原话前 20 字」：同一句话反复巡检不该反复排队。
  async function addPending(item) {
    const res = await get(KEY_PENDING);
    const list = res[KEY_PENDING] || [];
    const hr = String((item && item.hr) || "").slice(0, 20);
    const jobId = (item && item.job && item.job.id) || "";
    const dup = list.filter(function (p) {
      return p.status === "pending" && p.jobId === jobId && String(p.hr || "").slice(0, 20) === hr;
    })[0];
    if (dup) {
      // 同一会话已在队列里，只补后来才有的草稿和原因，不重复排队。
      if (item && item.draft) dup.draft = item.draft;
      if (item && item.reason) dup.reason = item.reason;
      const o = {};
      o[KEY_PENDING] = list;
      await set(o);
      return dup;
    }
    const rec = {
      id: "p" + Date.now() + Math.floor(Math.random() * 1000),
      at: new Date().toISOString(),
      status: "pending",
      jobId: jobId,
      title: (item && item.job && item.job.title) || "",
      company: (item && item.job && item.job.company) || "",
      hr: (item && item.hr) || "",
      draft: (item && item.draft) || "",
      reason: (item && item.reason) || "",
    };
    list.unshift(rec);
    const obj = {};
    obj[KEY_PENDING] = list.slice(0, 200);
    await set(obj);
    return rec;
  }

  async function listPending(status) {
    const res = await get(KEY_PENDING);
    const list = res[KEY_PENDING] || [];
    if (!status) return list;
    return list.filter(function (p) { return p.status === status; });
  }

  async function decidePending(id, status, text) {
    const res = await get(KEY_PENDING);
    const list = res[KEY_PENDING] || [];
    const item = list.filter(function (p) { return p.id === id; })[0];
    if (!item) return null;
    item.status = status;
    if (typeof text === "string") item.draft = text;
    item.decidedAt = new Date().toISOString();
    const obj = {};
    obj[KEY_PENDING] = list;
    await set(obj);
    return item;
  }

  // ---- 对账结果（PRD F-10）----
  async function saveRecon(results) {
    const obj = {};
    obj[KEY_RECON] = { at: new Date().toISOString(), results: results || [] };
    await set(obj);
  }

  async function loadRecon() {
    const res = await get(KEY_RECON);
    return res[KEY_RECON] || { at: null, results: [] };
  }

  // ---- 职位池（PRD F-02 采集 / F-03 评分）----
  // 采集按 id 去重：同一岗位第二次采到只更新字段，不新增一条，
  // 已经打过的分也不丢（否则重采一次评分全白做）。
  async function saveJobs(items) {
    const res = await get(KEY_JOBS);
    const list = res[KEY_JOBS] || [];
    const byId = {};
    list.forEach(function (j) { byId[j.id] = j; });
    let added = 0;
    let updated = 0;
    (items || []).forEach(function (it) {
      if (!it || !it.id) return;
      if (byId[it.id]) {
        const old = byId[it.id];
        const score = old.score;
        byId[it.id] = Object.assign({}, old, it);
        if (score && !it.score) byId[it.id].score = score;
        updated++;
      } else {
        byId[it.id] = it;
        added++;
      }
    });
    const out = Object.keys(byId).map(function (k) { return byId[k]; })
      .sort(function (a, b) { return (b.collectedAt || 0) - (a.collectedAt || 0); })
      .slice(0, 300);
    const obj = {};
    obj[KEY_JOBS] = out;
    await set(obj);
    return { total: out.length, added: added, updated: updated };
  }

  async function listJobs() {
    const res = await get(KEY_JOBS);
    return res[KEY_JOBS] || [];
  }

  async function setJobScore(id, score) {
    const res = await get(KEY_JOBS);
    const list = res[KEY_JOBS] || [];
    const item = list.filter(function (j) { return j.id === id; })[0];
    if (!item) return null;
    item.score = score;
    const obj = {};
    obj[KEY_JOBS] = list;
    await set(obj);
    return item;
  }

  async function clearJobs() {
    const obj = {};
    obj[KEY_JOBS] = [];
    await set(obj);
  }

  // ---- 漏斗（PRD F-13）----
  // 只统计 audit 里已有的事实，不推算、不补齐缺的那一段。
  async function funnel() {
    const list = await recentAudit(500);
    const count = function (kind) {
      return list.filter(function (e) { return e.kind === kind; }).length;
    };
    const c = await loadCounter();
    return {
      scanned: list.filter(function (e) { return e.kind === "delivered" || e.kind === "skipped"; }).length,
      delivered: count("delivered"),
      autoSent: count("auto_sent"),
      humanNeeded: count("human_needed"),
      blockedOutbound: count("blocked_outbound"),
      failed: count("send_failed") + count("error"),
      todayDelivered: c.greetCount || 0,
      todayAutoReply: c.autoCount || 0,
    };
  }

  globalThis.JobPilotStorage = {
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    loadConfig: loadConfig,
    saveConfig: saveConfig,
    loadCounter: loadCounter,
    bumpCounter: bumpCounter,
    countAutoToday: countAutoToday,
    countAutoInJob: countAutoInJob,
    recordAudit: recordAudit,
    recentAudit: recentAudit,
    addPending: addPending,
    listPending: listPending,
    decidePending: decidePending,
    saveRecon: saveRecon,
    loadRecon: loadRecon,
    funnel: funnel,
    saveJobs: saveJobs,
    listJobs: listJobs,
    setJobScore: setJobScore,
    clearJobs: clearJobs,
    KEY_JOBS: KEY_JOBS,
    recordConversation: recordConversation,
    listConversations: listConversations,
    today: today,
  };
})();
