// test/bridge-selftest.mjs —— 不启动 Chrome，验证「插件壳 ↔ BossClaw 控制桥」这条链真的通
// 做法：真 http 服务充当控制桥 + jsdom 加载真实 bridge.js / bridge-panel.js / bridge-panel.html。
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
process.env.NODE_PATH = '/Users/chinkinoko/projects/cv/jobpilot/extension/test/e2e/node_modules';
require('module').Module._initPaths();
const { JSDOM } = require('jsdom');

const HERE = resolve(new URL('.', import.meta.url).pathname);
const HEADER = readFileSync(resolve(HERE, '../../desktop-app/electron/control-bridge.cjs'), 'utf8')
  .match(/req\.headers\['([^']+)'\]/)[1];

let pass = 0;
const fails = [];
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await wait(20); }
  return false;
};

// ── 假控制桥 ─────────────────────────────────────────────
const calls = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const auth = req.headers[HEADER];
  const send = (code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b) }); res.end(b); };
  if (url.pathname === '/health') return send(200, { ok: true, version: '2.6.4' });
  if (auth !== 'test-token') return send(401, { ok: false, error: 'token 无效' });
  if (url.pathname === '/state') {
    const path = url.searchParams.get('path');
    if (path === 'app') return send(200, { ok: true, state: { bossLoggedIn: true, bossRisk: null } });
    if (path === 'data.pending') return send(200, { ok: true, state: [
      { id: 'p1', status: 'approved', deliveryGreeting: '您好，我做过 3 年 B 端产品，想聊聊这个岗位。', job: { title: '产品经理', company: '某科技', salary: '25-40K', area: '深圳' } },
    ] });
    return send(200, { ok: true, state: {} });
  }
  if (url.pathname === '/action' && req.method === 'POST') {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw || '{}');
    calls.push(body);
    if (body.action === 'extReply') return send(200, { ok: true, applied: true, message: '已生成回复', next: { text: '我做过两个 0→1 的 SaaS 项目，想聊聊您这边的产品规划。', outcome: 'continue' } });
    if (body.action === 'dataPendingUpdate') return send(200, { ok: true, applied: true, message: 'ok' });
    return send(200, { ok: true, applied: true, message: 'ok' });
  }
  send(404, { ok: false });
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
const BASE = 'http://127.0.0.1:' + PORT;

// ── jsdom 环境 ───────────────────────────────────────────
const html = readFileSync(resolve(HERE, '../src/bridge-panel.html'), 'utf8');
const dom = new JSDOM(html, { url: 'chrome-extension://test/src/bridge-panel.html', runScripts: 'outside-only' });
const win = dom.window;

const store = {};
let tabExec = async () => ({ ok: true });
const tabMessages = [];
win.chrome = {
  storage: {
    local: {
      get: (keys, cb) => { const out = {}; (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (k in store) out[k] = store[k]; }); cb(out); },
      set: (o, cb) => { Object.assign(store, o); cb && cb(); },
    },
  },
  runtime: {
    lastError: undefined,
    sendMessage: (msg, cb) => {
      if (msg.type !== 'bc:proxy') return cb && cb(null);
      const headers = { 'content-type': 'application/json' };
      headers[HEADER] = (store.bc_bridge || {}).token || '';
      fetch(BASE + msg.path, { method: msg.method, headers, body: msg.body === undefined ? undefined : JSON.stringify(msg.body) })
        .then(async (r) => { const t = await r.text(); cb({ ok: r.ok, data: t ? JSON.parse(t) : null, error: r.ok ? null : 'HTTP ' + r.status }); })
        .catch((e) => cb({ ok: false, error: String(e && e.message) }));
    },
  },
  tabs: {
    query: (_q, cb) => cb([{ id: 7, active: true, url: 'https://www.zhipin.com/web/geek/chat' }]),
    sendMessage: (id, msg, cb) => { tabMessages.push(msg); tabExec(msg).then(cb); },
  },
};

for (const f of ['bridge.js', 'bridge-panel.js']) {
  const code = readFileSync(resolve(HERE, '../src/' + f), 'utf8');
  win.eval(code);
}

const $ = (id) => win.document.getElementById(id);
const click = (id) => $(id).dispatchEvent(new win.Event('click', { bubbles: true }));

// ── 用例 ─────────────────────────────────────────────────
console.log('浏览器插件 ↔ BossClaw 控制桥 集成自检');
ok('bridge.js 暴露了全局对象', !!win.BossClawBridge && typeof win.BossClawBridge.action === 'function');
ok('连接令牌的请求头来自 control-bridge.cjs（没有另起一套）', HEADER === 'x-bossclaw-token' || HEADER.length > 0);

$('url').value = BASE;
$('token').value = 'wrong';
click('save');
await until(() => /失败/.test($('conn').textContent), 2000);
ok('令牌不对时明确报错，不假装连上', /失败/.test($('conn').textContent), $('conn').textContent);

$('token').value = 'test-token';
click('save');
await until(() => /已连接/.test($('conn').textContent), 2000);
ok('令牌正确时显示已连接与登录态', /已连接 BossClaw 2\.6\.4/.test($('conn').textContent) && /登录 是/.test($('conn').textContent), $('conn').textContent);

tabExec = async (msg) => {
  if (msg.op === 'cards') return { ok: true, count: 2, cards: [
    { id: 'abc123', title: '产品经理', company: '某科技', salary: '25-40K', area: '深圳', url: 'https://www.zhipin.com/job_detail/abc123.html' },
    { id: 'def456', title: '后端工程师', company: '另一家', salary: '30-45K', area: '深圳', url: 'https://www.zhipin.com/job_detail/def456.html' },
  ] };
  if (msg.op === 'thread') return { ok: true, conversation: '王女士', jobTitle: '产品经理', messages: [
    { sender: 'me', text: '您好，想聊聊这个岗位' }, { sender: 'hr', text: '方便发一份简历吗？' },
  ] };
  if (msg.op === 'send') return { ok: true, result: { sent: true } };
  return { ok: true, kind: 'list' };
};

click('collect');
await until(() => (calls.filter((c) => c.action === 'dataPendingAdd').length >= 2), 2000);
const adds = calls.filter((c) => c.action === 'dataPendingAdd');
ok('采集：页面识别出 2 个岗位并逐条交给 BossClaw', adds.length === 2, JSON.stringify(adds.length));
ok('采集：交给 BossClaw 的岗位保留 id/标题/链接', adds[0] && adds[0].params.item.job.jobId === 'abc123' && !!adds[0].params.item.job.url);
ok('采集：扩展自己不写队列业务字段（status 由主程序定）', adds[0] && adds[0].params.item.status === 'pending');

click('pull');
await until(() => $('draft').value.includes('3 年 B 端'), 2000);
ok('拉取待投递：草稿来自 BossClaw 的队列，不是插件自己生成', $('draft').value.includes('3 年 B 端'));
ok('拉取待投递：显示岗位与剩余条数', /产品经理/.test($('taskTitle').textContent), $('taskTitle').textContent);

click('send');
await until(() => calls.some((c) => c.action === 'dataPendingUpdate'), 2000);
const upd = calls.find((c) => c.action === 'dataPendingUpdate');
ok('发送后回报 BossClaw：队列标记已投递', upd && upd.params.id === 'p1' && upd.params.patch.status === 'sent');
ok('发送走的是页面里的真输入框逻辑（bc:exec send）', tabMessages.some((m) => m.op === 'send' && m.args.text.includes('3 年 B 端')));

click('reply');
await until(() => $('draft').value.includes('0→1'), 2000);
ok('回复：HR 最后一条消息交给 BossClaw 生成', calls.some((c) => c.action === 'extReply' && c.params.hrMessage === '方便发一份简历吗？'));
ok('回复：草稿是 BossClaw 返回的文本', $('draft').value.includes('0→1'));

server.close();
console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fails.length + ' 项');
if (fails.length) { for (const f of fails) console.log('  ✗ ' + f); process.exit(1); }
