#!/usr/bin/env node
// 全链路 E2E（mock 站点层，不碰真 BOSS）
// ---------------------------------------------------------------------------
// 目的：回答「下周真投简历，凭什么保证这条链路能跑」。真 BOSS 现在被服务端 37 风控挡住
// （PRD N4：不绕验证码），所以把**浏览器传输层**换成夹具（fake BrowserHandle），其余全部是
// 生产代码：真 controlRuntime.dispatch → 真 safety 守卫 → 真 zustand store → 真审计。
// 断言的是控制平面的四件事：能点、能发、发出去的是真文本、越权必须有据可查。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

// ── 1. 浏览器环境（jsdom）：controlRuntime 读写 document / window / localStorage ──
const dom = new JSDOM('<!doctype html><html><body><button id="start">开始投递</button></body></html>', { url: 'https://www.zhipin.com/web/chat' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.navigator = window.navigator;
globalThis.localStorage = window.localStorage;
globalThis.HTMLElement = window.HTMLElement;
globalThis.HTMLInputElement = window.HTMLInputElement;
globalThis.HTMLTextAreaElement = window.HTMLTextAreaElement;
globalThis.Event = window.Event;
globalThis.KeyboardEvent = window.KeyboardEvent;
globalThis.MouseEvent = window.MouseEvent;
window.electron = { bossLogin: async () => ({ state: 'logged_in', loggedIn: true }) };
// jsdom 没有排版：把「可见性」相关量伪造成可见，否则 queryInteractive 一律返回 null
// （这不是绕过被测逻辑——被测的是「高危控件确认闸」，可见性只是取元素的入口条件）
for (const [prop, val] of [['offsetParent', () => window.document.body], ['offsetWidth', () => 120], ['offsetHeight', () => 28]]) {
  Object.defineProperty(window.HTMLElement.prototype, prop, { configurable: true, get: val });
}
window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 120, height: 28, top: 0, left: 0, right: 120, bottom: 28, toJSON: () => ({}) });
window.getComputedStyle = () => ({ visibility: 'visible', display: 'block', opacity: '1' });

// ── 2. esbuild 打包真实源码（生产代码，无改动） ─────────────────────────────
const esbuild = require('esbuild');
const outfile = path.join(os.tmpdir(), 'bossclaw-e2e-bundle-' + process.pid + '.cjs');
esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'fixtures/e2e-entry.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile,
  alias: { '@': path.join(root, 'src') },
  define: { 'import.meta.env.DEV': 'false' },
  logLevel: 'warning',
});
const M = require(outfile);

// ── 3. 夹具浏览器句柄：记录每次真实「发送」调用 ─────────────────────────────
const sent = [];
const handle = {
  mode: 'webview',
  activeTab: () => ({ id: 't1', url: 'https://www.zhipin.com/web/geek/job?query=产品经理', title: 'BOSS', canGoBack: false, canGoForward: false, active: true }),
  tabs: () => [],
  loadURL: () => {},
  joblist: async () => ({ ok: true, code: 0, jobs: [] }),
  jobCard: async () => ({ ok: true, code: 0 }),
  readPage: async () => ({ url: 'x', title: 'x', bodyText: 'x', listCards: [], listCount: 0, mode: 'webview' }),
  listCards: async () => [],
  prefillGreeting: async (g) => { sent.push({ kind: 'prefill', text: g }); return { ok: true }; },
  // 关键：只记录「真派发了什么文本」，不联网
  sendApply: async (opts) => {
    sent.push({ kind: 'sendApply', text: opts?.greeting });
    return { ok: true, accepted: true, sent: true, hint: '夹具确认已发送' };
  },
  uiExec: async () => ({ ok: true, result: {} }),
  chatWatch: async () => ({ ok: true }),
};
M.registerBrowser(handle);
M.installControlRuntime();
const api = window.__bossclawControl;
assert.ok(api && typeof api.dispatch === 'function', '控制运行时已安装');

let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ✓ ' + name); };
const call = (action, params = {}) => api.dispatch({ action, params });

// 种子：一条「已批准待发」的队列项 + 一条已生成招呼语
M.useAppStore.getState().setBossLoggedIn(true);
M.useDataStore.getState().setPending([
  { id: 'p1', status: 'approved', job: { id: 'j1', title: '产品经理', company: '某科技', platform: 'boss', salary: '25-40K' }, greeting: '您好，我在 SaaS 做过 3 年产品，主导过 2 个从 0 到 1 的项目，想和您聊聊这个岗位。', createdAt: Date.now() },
]);

(async () => {
  // ① 动作清单必须含本轮新增的 doctor / mode / collect
  ok('动作清单含 doctor / deliverySetMode / collect / uiClick', () => {
    for (const a of ['doctor', 'deliverySetMode', 'collect', 'uiClick', 'uiType', 'deliverySendNow']) assert.ok(api.actions.includes(a), '缺动作 ' + a);
  });

  // ② doctor：9 项自检，夹具环境下应只剩「执行模式未二次确认 / 跟聊未运行」这类真实待办
  const doc = await call('doctor');
  if (process.env.DEBUG) console.log(JSON.stringify(doc.next.items, null, 1));
  ok('doctor 返回 9 项且给出卡点', () => {
    assert.equal(doc.next.total, 9);
    assert.equal(doc.next.items.length, 9);
    const names = doc.next.items.map((i) => i.name);
    assert.deepEqual(names, ['控制桥', '浏览器引擎', '登录态', '执行模式', '发送通道', '跟聊监听', '投递守卫', '队列', '调度']);
    assert.equal(doc.next.items.find((i) => i.name === '浏览器引擎').ok, true);
    assert.equal(doc.next.items.find((i) => i.name === '队列').ok, true);
  });

  // ③ 默认仍拦：review 下真实投递必须被拒（安全默认值没被这轮放开破坏）
  const denied = await call('deliverySendNow', { greeting: '试用招呼' });
  ok('review 模式下 deliverySendNow 被拒（默认仍拦）', () => {
    assert.equal(denied.applied, false);
    assert.equal(sent.filter((s) => s.kind === 'sendApply').length, 0);
  });

  // ④ 全自动切换：无确认必拒，有确认+理由才放行并留审计
  const noConfirm = await call('deliverySetMode', { mode: 'auto' });
  ok('deliverySetMode auto 无确认被拒', () => {
    assert.equal(noConfirm.applied, false);
    assert.match(noConfirm.message, /confirm:true/);
  });
  const withConfirm = await call('deliverySetMode', { mode: 'auto', confirm: true, reason: 'E2E：用户授权验证全链路' });
  ok('deliverySetMode auto 显式确认后生效并写 autoConsentAt', () => {
    assert.equal(withConfirm.applied, true);
    assert.ok(M.useSettingsStore.getState().config.autoConsentAt > 0);
  });
  const snap = api.snapshot();
  ok('state.controlAudit 记录放行理由（可追溯）', () => {
    assert.ok(Array.isArray(snap.controlAudit) && snap.controlAudit.length >= 1);
    const last = snap.controlAudit[snap.controlAudit.length - 1];
    assert.equal(last.action, 'deliverySetMode:auto');
    assert.match(last.reason, /E2E/);
  });

  // ⑤ 真实投递：夹具收到的是「真文本」，不是 [object Object]
  const send = await call('deliverySendNow', { greeting: '您好，我在 SaaS 做过 3 年产品，想和您聊聊这个岗位。' });
  ok('auto 下 deliverySendNow 派发成功', () => {
    assert.equal(send.applied, true, send.message);
    assert.equal(send.sent, true);
    assert.equal(sent.filter((s) => s.kind === 'sendApply').length, 1);
    const text = sent.find((s) => s.kind === 'sendApply').text;
    assert.equal(typeof text, 'string');
    assert.ok(text.length > 5 && !text.includes('[object Object]'), '发送文本非法：' + text);
  });

  // ⑥ 半自动预填（review 下也允许，不发送）
  const draft = await call('deliveryDraft', { greeting: '半自动草稿文本' });
  ok('deliveryDraft 预填但不发送', () => {
    assert.equal(draft.applied, true);
    assert.equal(sent.filter((s) => s.kind === 'prefill').length, 1);
    assert.equal(sent.filter((s) => s.kind === 'sendApply').length, 1, '草稿不应产生发送');
  });

  // ⑦ 应用内高危控件：默认拒绝 → 显式确认后放行（这解决了「口子开了却点不到」）
  const clickDenied = await call('uiClick', { scope: 'app', selector: '#start' });
  ok('高危按钮 uiClick 默认被拒', () => {
    assert.equal(clickDenied.applied, false);
    assert.match(clickDenied.message, /confirm:true/);
  });
  const clickOk = await call('uiClick', { scope: 'app', selector: '#start', confirm: true, reason: 'E2E：用户授权点击开始投递' });
  ok('高危按钮显式确认后放行且写审计', () => {
    assert.equal(clickOk.applied, true, clickOk.message);
    const audit = api.snapshot().controlAudit;
    assert.ok(audit.some((a) => a.action === 'uiClick' && /E2E/.test(a.reason)));
  });

  // ⑧ 守卫：暂停期间真实投递必须被 checkDeliveryGuards 拦下
  const paused = M.useSettingsStore.getState().config.pausedUntil;
  M.useSettingsStore.getState().setConfig({ pausedUntil: Date.now() + 600_000 });
  const g = M.checkDeliveryGuards(M.useSettingsStore.getState().config, 'boss', M.useDataStore.getState().pending);
  M.useSettingsStore.getState().setConfig({ pausedUntil: paused ?? 0 });
  ok('暂停期间投递守卫拦截（cooldown/pause）', () => {
    assert.equal(g.ok, false);
    assert.ok(/pause|cooldown/i.test(String(g.kind)), '收到 kind=' + g.kind);
  });

  // ⑨ 清场：切回 review，审计仍可读
  const back = await call('deliverySetMode', { mode: 'review', confirm: true, reason: 'E2E 结束切回人工确认' });
  ok('可切回 review 且 autoConsentAt 归零', () => {
    assert.equal(back.applied, true);
    assert.equal(M.useSettingsStore.getState().config.autoConsentAt, 0);
    assert.equal(api.snapshot().controlAudit.filter((a) => a.action === 'deliverySetMode:review').length, 1);
  });

  fs.rmSync(outfile, { force: true });
  console.log('\n全链路 E2E（夹具浏览器层）：' + pass + ' 项全部通过');
})().catch((e) => {
  console.error('E2E 失败：', e?.message || e);
  process.exit(1);
});
