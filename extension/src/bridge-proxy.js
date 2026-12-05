// background 里的代理：用扩展源身份请求本机控制桥（token 只存在扩展存储里）
// 这里不碰 BOSS 页面，只做 HTTP 转发。
self.addEventListener('install', function () {});

async function bcSettings() {
  const B = self.BossClawBridge;
  return await B.load();
}

async function bcRequest(method, path, body, timeoutMs) {
  const B = self.BossClawBridge;
  const s = await B.load();
  if (!s.token) throw new Error('还没填连接令牌：打开侧边栏粘贴一次即可');
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || 30000);
  try {
    const res = await fetch(s.url + path, {
      method: method,
      headers: (function () {
        const h = { 'content-type': 'application/json' };
        h[B.TOKEN_HEADER] = s.token;
        return h;
      })(),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (res.status === 401) throw new Error('连接令牌不对（在 BossClaw 的 control-bridge.json 里）');
    if (!res.ok) throw new Error('控制桥返回 ' + res.status + '：' + String(text).slice(0, 120));
    return data;
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
  if (!msg || msg.type !== 'bc:proxy') return false;
  bcRequest(msg.method, msg.path, msg.body, msg.timeoutMs)
    .then(function (data) { sendResponse({ ok: true, data: data }); })
    .catch(function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); });
  return true;
});
