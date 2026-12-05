// test/bridge-mode-selftest.mjs —— 插件模式（侧边栏整体操作区）↔ BossClaw
// 不启动 Chrome：真 http 假桥 + jsdom 加载真实 sidepanel.html / bridge.js / bridge-mode.js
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
const until = async (fn, ms = 2500) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await wait(20); }
  return false;
};

// ── 假控制桥 ──
const calls = [];
let bridge;
const pending = [
  { id: 'p1', status: 'approved', deliveryGreeting: '', job: { title: '产品经理', company: '某科技', salary: '25-40K', url: 'https://www.zhipin.com/job_detail/abc123.html' }, analysis: { score: 82 } },
  { id: 'p2', status: 'pending', deliveryGreeting: '', job: { title: '后端工程师', company: '另一家', salary: '30-45K', url: 'https://www.zhipin.com/job_detail/def456.html' } },
];
let ivAsked = 0;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b) }); res.end(b); };
  if (url.pathname === '/health') return send(200, { ok: true, version: '2.6.4', port: 17650 });
  if (req.headers[HEADER] !== 'test-token') return send(401, { ok: false, error: 'token 无效' });
  if (url.pathname === '/state') {
    const p = url.searchParams.get('path');
    if (p === 'data.pending') return send(200, { ok: true, state: pending });
    return send(200, { ok: true, state: { app: { bossLoggedIn: true } } });
  }
  let body = '';
  for await (const c of req) body += c;
  const msg = JSON.parse(body || '{}');
  calls.push(msg);
  if (url.pathname !== '/action') return send(404, { ok: false });
  if (msg.action === 'extScore') {
    return send(200, {
      ok: true, message: 'AI 岗位评分完成',
      next: { score: 88, greeting: '您好，看到贵司在招产品经理：我在 SaaS 做过 3 年，主导过 2 个 0→1 项目。', fitLevel: 'match', reason: '经历对得上', gaps: ['缺少 AI 产品经验'] },
    });
  }
  if (msg.action === 'dataPendingAdd') return send(200, { ok: true, applied: true });
  if (msg.action === 'dataPendingUpdate') return send(200, { ok: true, applied: true });
  if (msg.action === 'extReply') {
    return send(200, { ok: true, applied: true, next: { text: '方便，简历上写的就是我做过 0→1 的那两个项目，发您哪一份更合适？', outcome: 'continue' } });
  }
  if (msg.action === 'extInterviewStart') {
    ivAsked = 1;
    return send(200, { ok: true, message: '已出题：第 1/4 题', next: { sessionId: 's1', status: 'ready', total: 4, answered: 0, question: { id: 'q1', text: '先说说你为什么想做 AI 产品？', phase: 1, category: 'icebreak' }, report: null } });
  }
  if (msg.action === 'extInterviewAnswer') {
    ivAsked = 2;
    return send(200, { ok: true, message: '已记录回答：第 2/4 题', next: { sessionId: 's1', status: 'running', total: 4, answered: 1, question: { id: 'q2', text: '你上一个项目里怎么定北极星指标？', phase: 1, category: 'project' }, report: null } });
  }
  if (msg.action === 'extInterviewFinish') {
    return send(200, { ok: true, message: '已出报告：本场已结束，报告已生成', next: { sessionId: 's1', status: 'finished', total: 4, answered: 4, question: null, report: { total: 73, band: 'match', dimensions: [{ name: '结构', score: 80 }, { name: '证据', score: 66 }] } } });
  }
  return send(200, { ok: false, error: '未知动作 ' + msg.action });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:' + server.address().port;

// ── jsdom：真 sidepanel.html + 真 bridge.js / bridge-mode.js ──
const html = readFileSync(resolve(HERE, '../src/sidepanel.html'), 'utf8');
const dom = new JSDOM(html, { url: 'https://www.zhipin.com/web/geek/job', runScripts: 'outside-only', pretendToBeVisual: true });
const win = dom.window;
const store = {};
let tabExec = async () => ({ ok: true });
const tabMessages = [];
win.chrome = {
  storage: { local: {
    get: (keys, cb) => { const o = {}; (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (k in store) o[k] = store[k]; }); cb(o); },
    set: (o, cb) => { Object.assign(store, o); if (cb) cb(); },
  } },
  runtime: {
    getURL: (p) => p,
    lastError: null,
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
    query: (_q, cb) => cb([{ id: 7, active: true, url: 'https://www.zhipin.com/web/geek/job' }]),
    sendMessage: (id, msg, cb) => {
      tabMessages.push(msg);
      const p = Promise.resolve().then(() => tabExec(msg));
      if (typeof cb === 'function') { p.then(cb); return; }
      return p;
    },
    create: () => {},
  },
};
win.globalThis.chrome = win.chrome;

for (const f of ['bridge.js', 'bridge-mode.js']) {
  win.eval(readFileSync(resolve(HERE, '../src/' + f), 'utf8'));
}

const $ = (id) => win.document.getElementById(id);
const click = (id) => $(id).dispatchEvent(new win.Event('click', { bubbles: true }));

console.log('插件模式（侧边栏整体操作区）↔ BossClaw');
ok('侧边栏里有插件模式区', !!$('bmSection') && !!$('bmQueue') && !!$('bmStatus'));
ok('插件模式区覆盖采集/队列/回复/面试四块', !!$('bmCollect') && !!$('bmPull') && !!$('bmReplyBtn') && !!$('bmIvStart'));
ok('没连桥时明确说未连接', /未连接/.test($('bmStatus').textContent), $('bmStatus').textContent);

// 连接令牌
store.bc_bridge = { url: BASE, token: 'test-token' };
$('bmRefresh').dispatchEvent(new win.Event('click', { bubbles: true }));
await until(() => /已连接 BossClaw 2\.6\.4/.test($('bmStatus').textContent), 2500);
ok('连上后显示版本与端口', /已连接 BossClaw/.test($('bmStatus').textContent) && /2\.6\.4/.test($('bmStatus').textContent) && /17650/.test($('bmStatus').textContent), $('bmStatus').textContent);

await until(() => $('bmQueue').textContent.includes('产品经理'), 2500);
ok('拉取队列：显示 BossClaw 里的待投递岗位', $('bmQueue').textContent.includes('产品经理') && $('bmQueue').textContent.includes('某科技'));
ok('拉取队列：分数来自 BossClaw 的 analysis', $('bmQueue').textContent.includes('82 分'), $('bmQueue').textContent.slice(0, 200));

// 生成招呼语（走 extScore，插件不碰模型）
const greetBtn = win.document.querySelector('button[data-act="greet"]');
greetBtn.dispatchEvent(new win.Event('click', { bubbles: true }));
await until(() => /已生成招呼语/.test($('bmQueue').textContent), 2500);
ok('生成招呼语调用 extScore（模型在 BossClaw）', calls.some((c) => c.action === 'extScore' && c.params.job.title === '产品经理'));
ok('招呼语回填到对应草稿框', win.document.querySelector('[data-draft="0"]').value.includes('0→1'));

// 发送
const sendBtn = win.document.querySelector('button[data-act="send"]');
sendBtn.dispatchEvent(new win.Event('click', { bubbles: true }));
await until(() => calls.some((c) => c.action === 'dataPendingUpdate'), 2500);
ok('发送走页面输入框（bc:exec send）', tabMessages.some((m) => m.op === 'send' && m.args.text.includes('0→1')));
ok('发送后回写 BossClaw 队列状态', (() => { const u = calls.find((c) => c.action === 'dataPendingUpdate'); return u && u.params.id === 'p1' && u.params.patch.status === 'sent'; })());

// 采集
tabExec = async (msg) => {
  if (msg.op === 'cards') return { ok: true, count: 2, cards: [
    { id: 'abc123', title: '产品经理', company: '某科技', salary: '25-40K', area: '深圳', url: 'https://www.zhipin.com/job_detail/abc123.html', text: 'JD 原文' },
    { id: 'def456', title: '后端工程师', company: '另一家', salary: '30-45K', area: '深圳', url: 'https://www.zhipin.com/job_detail/def456.html', text: '' },
  ] };
  return { ok: true };
};
click('bmCollect');
await until(() => calls.filter((c) => c.action === 'dataPendingAdd').length >= 2, 2500);
const adds = calls.filter((c) => c.action === 'dataPendingAdd');
ok('采集：当前页岗位逐条交给 BossClaw', adds.length === 2);
ok('采集：交出去的 id 带 ext_ 前缀，不与应用内岗位撞号', adds[0].params.item.id === 'ext_abc123');
ok('采集：JD 原文一并带过去（评分与出题都要用）', adds[0].params.item.job.jdText === 'JD 原文');

// 回复
tabExec = async (msg) => {
  if (msg.op === 'thread') return { ok: true, conversation: '王女士', jobTitle: '产品经理', messages: [
    { sender: 'me', text: '您好' }, { sender: 'hr', text: '方便发一份简历吗？' },
  ] };
  if (msg.op === 'send') return { ok: true, result: { sent: true } };
  return { ok: true };
};
click('bmReplyBtn');
await until(() => ($('bmReply').value || '').includes('0→1'), 2500);
ok('回复：HR 原话交给 BossClaw 生成', calls.some((c) => c.action === 'extReply' && c.params.hrMessage === '方便发一份简历吗？'));
ok('回复：草稿来自 BossClaw', $('bmReply').value.includes('0→1'));

// 面试：出题/作答/报告都在 BossClaw
$('bmJd').value = '负责 AI 产品规划，需要 3 年以上 B 端经验，要求懂数据分析。';
$('bmIvTitle').value = 'AI 产品经理';
click('bmIvStart');
await until(() => /为什么想做/.test($('bmQuestion').textContent), 2500);
ok('面试：出题请求带 JD 与难度', calls.some((c) => c.action === 'extInterviewStart' && c.params.jdText.includes('AI 产品规划') && c.params.difficulty === 'standard'));
ok('面试：题干渲染在主程序返回的第一题', /为什么想做/.test($('bmQuestion').textContent), $('bmQuestion').textContent);

$('bmAnswer').value = '因为我在 B 端做过两年，想把 AI 用在真实的流程里。';
click('bmIvNext');
await until(() => /北极星/.test($('bmQuestion').textContent), 2500);
ok('面试：作答提交到主程序', calls.some((c) => c.action === 'extInterviewAnswer' && c.params.answer.includes('B 端')));
ok('面试：下一题来自主程序（追问链没断）', /北极星/.test($('bmQuestion').textContent));

click('bmIvFinish');
await until(() => /总分 73/.test($('bmReport').textContent), 2500);
ok('面试：报告由主程序生成并显示总分与维度', /总分 73/.test($('bmReport').textContent) && /结构 80/.test($('bmReport').textContent), $('bmReport').textContent);

server.close();
console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fails.length + ' 项');
if (fails.length) { for (const f of fails) console.log('  ✗ ' + f); process.exit(1); }
