// Service worker：图标状态、跨标签页转发、30 分钟巡检的叫醒人。
// 巡检循环本身在 content script（要碰 DOM）；这里只负责定时叫醒已经开着的
// BOSS 标签页。一个都没开就记一笔跳过 —— 绝不自己开新标签。
importScripts("storage.js", "bridge.js", "bridge-proxy.js");

const PATROL_ALARM = "jobpilot:patrol";
const PATROL_MINUTES = 30;
const S = globalThis.JobPilotStorage;

// 点扩展图标直接开侧边栏（Chrome 114+）。没有 sidePanel 能力就静默跳过，
// 不要因为一个可选 API 让整个 service worker 崩掉。
function openPanelOnActionClick() {
  if (!chrome.sidePanel || !chrome.sidePanel.setPanelBehavior) return;
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(function () {});
}
chrome.runtime.onInstalled.addListener(openPanelOnActionClick);
chrome.runtime.onStartup.addListener(openPanelOnActionClick);
openPanelOnActionClick();

// 开关一变就同步闹钟：用户关了自动运行，闹钟不该还在叫。
chrome.storage.onChanged.addListener(function (changes, area) {
  if (area === "local" && changes.config) syncAlarm();
});
chrome.runtime.onInstalled.addListener(syncAlarm);
chrome.runtime.onStartup.addListener(syncAlarm);

function syncAlarm() {
  chrome.storage.local.get(["config"], function (res) {
    const enabled = Boolean(res.config && res.config.enabled);
    chrome.alarms.get(PATROL_ALARM, function (a) {
      if (enabled && !a) {
        chrome.alarms.create(PATROL_ALARM, { delayInMinutes: 1, periodInMinutes: PATROL_MINUTES });
      } else if (!enabled && a) {
        chrome.alarms.clear(PATROL_ALARM);
      }
    });
  });
}

function bossTabs(tabs) {
  return (tabs || []).filter(function (t) {
    return t && typeof t.url === "string" && t.url.indexOf("zhipin.com") !== -1;
  });
}

async function patrol() {
  const tabs = await new Promise(function (r) {
    chrome.tabs.query({}, function (out) { r(out || []); });
  });
  const open = bossTabs(tabs);
  if (!open.length) {
    await S.recordAudit({ kind: "patrol", detail: "跳过：没有开着的 BOSS 标签页" });
    return { opened: 0, skipped: "no-tab" };
  }
  let opened = 0;
  open.forEach(function (t) {
    try {
      chrome.tabs.sendMessage(t.id, { type: "jobpilot:runNow" });
      opened += 1;
    } catch (e) { /* 标签页可能正在加载 */ }
  });
  await S.recordAudit({ kind: "patrol", detail: "叫醒 " + opened + " 个标签页" });
  return { opened: opened };
}

chrome.alarms.onAlarm.addListener(function (a) {
  if (a.name === PATROL_ALARM) patrol();
});

// 内容脚本上报后，把计数画到图标角标上
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg && msg.type === "jobpilot:tick") {
    const r = msg.result || {};
    if (r.action === "sent" || r.action === "delivered") {
      chrome.action.setBadgeText({ text: "+1" });
      chrome.action.setBadgeBackgroundColor({ color: "#2f7d32" });
      setTimeout(function () { chrome.action.setBadgeText({ text: "" }); }, 3000);
    } else if (r.action === "human") {
      chrome.action.setBadgeText({ text: "!" });
      chrome.action.setBadgeBackgroundColor({ color: "#c62828" });
    }
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

globalThis.JobPilotBackground = {
  PATROL_ALARM: PATROL_ALARM,
  bossTabs: bossTabs,
  patrol: patrol,
  syncAlarm: syncAlarm,
};
