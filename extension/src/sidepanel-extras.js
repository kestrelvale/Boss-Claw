// 侧边栏补充块：把 popup.js / dashboard-page.js 没覆盖的那几项配置接上
// （F-05 的间隔·时段·休息日、F-06 的巡检说明、F-03/F-08 用的模型）。
// 两个老页面的控制器原样复用，这里只加自己这几行输入框，不重复渲染逻辑。
(function () {
  const S = globalThis.JobPilotStorage;
  const $ = function (id) { return document.getElementById(id); };
  let cfg = null;

  function toNum(v, dflt, min, max) {
    const n = Number(v);
    if (!isFinite(n) || v === "" || v === null) return dflt;
    return Math.min(max, Math.max(min, n));
  }

  function fill(c) {
    const m = c.monitor || {};
    const mo = c.model || {};
    $("gapMin").value = Math.round((m.greet_gap_min_ms || 60000) / 1000);
    $("gapMax").value = Math.round((m.greet_gap_max_ms || 180000) / 1000);
    $("winStart").value = (m.send_window || {}).start || "09:00";
    $("winEnd").value = (m.send_window || {}).end || "17:00";
    $("dayOff").value = Math.round((m.day_off_probability === undefined ? 0.05 : m.day_off_probability) * 100);
    $("modelBaseUrl").value = mo.baseUrl || "https://api.deepseek.com";
    $("modelName").value = mo.model || "deepseek-chat";
    $("modelApiKey").value = mo.apiKey || "";
    renderGuard(c);
    renderPatrol();
  }

  function collect(c) {
    const out = JSON.parse(JSON.stringify(c || {}));
    out.monitor = out.monitor || {};
    out.model = out.model || {};
    let lo = toNum($("gapMin").value, 60, 5, 3600);
    let hi = toNum($("gapMax").value, 180, 5, 3600);
    if (hi < lo) { const t = lo; lo = hi; hi = t; }
    out.monitor.greet_gap_min_ms = lo * 1000;
    out.monitor.greet_gap_max_ms = hi * 1000;
    out.monitor.send_window = {
      start: ($("winStart").value || "09:00").trim(),
      end: ($("winEnd").value || "17:00").trim(),
    };
    out.monitor.day_off_probability = toNum($("dayOff").value, 5, 0, 100) / 100;
    out.model.baseUrl = ($("modelBaseUrl").value || "https://api.deepseek.com").trim().replace(/\/+$/, "");
    out.model.model = ($("modelName").value || "deepseek-chat").trim();
    out.model.apiKey = $("modelApiKey").value.trim();
    return out;
  }

  // 只读说明：闸门值是真的从配置读的，不是写死文案
  function renderGuard(c) {
    const cap = (c.monitor || {}).max_auto_replies_per_day;
    $("guardInfo").textContent =
      "硬约束：同一会话连发 3 条自动回复后转人工；每天自动回复上限 " + (cap === undefined ? 10 : cap) +
      " 条；拿不准、原文里找不到依据的，一律进待办队列等你点。";
  }

  async function renderPatrol() {
    const rows = await S.recentAudit(200);
    const last = rows.filter(function (r) { return r.kind === "patrol"; })[0];
    $("patrolInfo").textContent = last
      ? "每 30 分钟叫醒一次已经开着的 BOSS 标签页（不自己开新标签）。最近一次：" +
        String(last.at || "").slice(5, 16).replace("T", " ") + " · " + (last.detail || "")
      : "每 30 分钟叫醒一次已经开着的 BOSS 标签页（不自己开新标签）。还没有巡检记录。";
  }

  let saving = false;
  async function saveFromInputs(where) {
    if (saving) return;
    saving = true;
    try {
      cfg = collect(await S.loadConfig());
      await S.saveConfig(cfg);
      const hint = $("modelHint");
      if (hint) {
        hint.textContent = "已保存" + (where ? "（" + where + "）" : "") + " · 只用你自己的 Key，请求直接打到上面的地址";
        setTimeout(function () {
          hint.textContent = "只用你自己的 Key，请求直接打到上面的地址。留空时评分与自动回复都不发请求。";
        }, 2500);
      }
      renderGuard(cfg);
    } finally { saving = false; }
  }

  const EXTRA_IDS = ["gapMin", "gapMax", "winStart", "winEnd", "dayOff", "modelBaseUrl", "modelName", "modelApiKey"];
  EXTRA_IDS.forEach(function (id) {
    const n = $(id);
    if (!n) return;
    n.addEventListener("change", function () { saveFromInputs(id === "modelApiKey" ? "模型" : "节流"); });
  });

  // 侧边栏是常驻的：切标签页后页面状态要跟着变，不让人对着旧页面点采集
  if (chrome.tabs && chrome.tabs.onActivated) {
    chrome.tabs.onActivated.addListener(function () {
      const r = $("refresh");
      if (r) r.click();
      renderPatrol();
    });
  }

  (async function init() {
    if (!S) return;
    cfg = await S.loadConfig();
    fill(cfg);
  })();
})();
