// src/bridge.js —— 扩展与 BossClaw 本地控制桥之间的唯一通道
// 设计：浏览器插件只做「手」（在当前标签页里读写 DOM），决策/模型/队列/审计全在 BossClaw。
// 这样不需要第二个浏览器、不伪造指纹、不用 CDP，登录态就是用户自己那份。
(function () {
  const B = {};

  B.DEFAULT_URL = 'http://127.0.0.1:17650';
  B.TOKEN_HEADER = "x-bossclaw-token";
  B.KEY = 'bc_bridge';

  function normalizeUrl(u) {
    const s = String(u || '').trim().replace(/\/+$/, '');
    return s || B.DEFAULT_URL;
  }

  B.load = function () {
    return new Promise(function (resolve) {
      chrome.storage.local.get([B.KEY], function (o) {
        const v = (o && o[B.KEY]) || {};
        resolve({ url: normalizeUrl(v.url), token: String(v.token || '') });
      });
    });
  };

  B.save = function (s) {
    return new Promise(function (resolve) {
      chrome.storage.local.set({ [B.KEY]: { url: normalizeUrl(s && s.url), token: String((s && s.token) || '') } }, resolve);
    });
  };

  // 所有 HTTP 都走 background（扩展源身份，有 host_permissions，不受页面 CORS 影响）
  B.http = function (method, path, body, timeoutMs) {
    return new Promise(function (resolve, reject) {
      chrome.runtime.sendMessage({ type: 'bc:proxy', method: method, path: path, body: body, timeoutMs: timeoutMs || 30000 }, function (res) {
        const err = chrome.runtime.lastError;
        if (err) return reject(new Error(err.message));
        if (!res) return reject(new Error('后台没有响应（service worker 可能刚被回收，再点一次）'));
        if (res.ok) return resolve(res.data);
        reject(new Error(res.error || '控制桥请求失败'));
      });
    });
  };

  B.health = function () { return B.http('GET', '/health'); };
  // 真实控制桥的回包是 { ok, at, pid, port, state: <快照/取出值> }，这里只把状态本体交给调用方
  B.state = async function (path) {
    const r = await B.http('GET', '/state' + (path ? '?path=' + encodeURIComponent(path) : ''));
    return r && r.state !== undefined ? r.state : r;
  };
  B.action = function (action, params) { return B.http('POST', '/action', { action: action, params: params || {} }); };

  B.pending = async function () {
    const s = await B.state('data.pending');
    return Array.isArray(s) ? s : [];
  };

  globalThis.BossClawBridge = B;
})();
