#!/usr/bin/env node
// 控制桥「显式确认 + 审计」回归（第23轮）
// 纯逻辑用 esbuild 打包真源码跑；接线用静态合同断言（防止有人把 confirm 判定又改回默认拒绝）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ✓ ' + name); };

// ── 1. 纯逻辑：confirmedReason / pushAudit / sliceRecent ────────────────────
const out = esbuild.buildSync({
  entryPoints: [path.join(root, 'src/lib/bossclaw/controlConfirm.ts')],
  bundle: true, format: 'cjs', write: false, platform: 'node', loader: { '.ts': 'ts' },
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
const { confirmedReason, pushAudit, sliceRecent, AUDIT_KEEP, MIN_REASON_LEN } = mod.exports;

ok('无 confirm 一律拒绝', () => {
  assert.equal(confirmedReason({ reason: '用户授权' }), null);
  assert.equal(confirmedReason({ confirm: false, reason: '用户授权' }), null);
  assert.equal(confirmedReason(undefined), null);
});
ok('confirm 但理由为空/过短 → 拒绝（防空手套话）', () => {
  assert.equal(confirmedReason({ confirm: true }), null);
  assert.equal(confirmedReason({ confirm: true, reason: '   ' }), null);
  assert.equal(confirmedReason({ confirm: true, reason: 'a'.repeat(MIN_REASON_LEN - 1) }), null);
});
ok('confirm:true + 有效理由 → 放行并回传理由（去空白）', () => {
  assert.equal(confirmedReason({ confirm: true, reason: '  用户明确要求放开  ' }), '用户明确要求放开');
});
ok("字符串 'true' 也认（curl/JSON 传参常是字符串）", () => {
  assert.equal(confirmedReason({ confirm: 'true', reason: 'CLI 授权' }), 'CLI 授权');
  assert.equal(confirmedReason({ confirm: 'false', reason: 'CLI 授权' }), null);
});
ok('审计环形缓冲裁剪到 AUDIT_KEEP，且保留最新', () => {
  let list = [];
  for (let i = 0; i < AUDIT_KEEP + 15; i++) list = pushAudit(list, { at: i, action: 'uiClick', reason: 'r' + i });
  assert.equal(list.length, AUDIT_KEEP);
  assert.equal(list[list.length - 1].reason, 'r' + (AUDIT_KEEP + 14));
  assert.equal(list[0].at, 15);
});
ok('审计字段长度截断（理由 500 字 → 200）', () => {
  const list = pushAudit([], { at: 1, action: 'a'.repeat(200), reason: 'x'.repeat(500), target: 't'.repeat(300) });
  assert.equal(list[0].reason.length, 200);
  assert.equal(list[0].action.length, 60);
  assert.equal(list[0].target.length, 120);
});
ok('sliceRecent 只取尾部 n 条', () => {
  const list = Array.from({ length: 30 }, (_, i) => ({ at: i, action: 'a', reason: 'r' }));
  assert.equal(sliceRecent(list, 20).length, 20);
  assert.equal(sliceRecent(list, 20)[19].at, 29);
  assert.equal(sliceRecent(list, 0).length, 20); // 非法值回落默认 20
});

// ── 2. 接线合同：controlRuntime.ts 必须真的用了它们 ─────────────────────────
const rt = fs.readFileSync(path.join(root, 'src/lib/controlRuntime.ts'), 'utf8');
const has = (re, msg) => ok(msg, () => assert.match(rt, re));

has(/from '@\/lib\/bossclaw\/controlConfirm'/, 'controlRuntime 从控制确认模块导入');
has(/uiClick: async \(\{ scope, selector, label, index, confirm, reason \}\)/, 'uiClick 接受 confirm/reason');
has(/uiType: async \(\{[^)]*confirm, reason[^)]*\}\)/, 'uiType 接受 confirm/reason');
has(/uiSubmit: async \(\{ scope, selector, confirm, reason \}\)/, 'uiSubmit 接受 confirm/reason');
has(/if \(!why\) \{\s*return \{\s*applied: false,[\s\S]{0,200}confirm:true \+ reason/, 'uiClick 无确认时仍拒绝并提示 confirm+reason');
has(/auditControl\('uiClick'/, 'uiClick 放行时写审计');
has(/auditControl\('uiType'/, 'uiType 放行时写审计');
has(/auditControl\('uiSubmit'/, 'uiSubmit 放行时写审计');
has(/executionMode: 'auto', autoConsentAt: Date\.now\(\)/, 'deliverySetMode 切 auto 时同时写 autoConsentAt');
has(/auditControl\('deliverySetMode:auto'/, 'deliverySetMode:auto 写审计');
has(/executionMode: 'review', autoConsentAt: 0/, 'deliverySetMode 切 review 时清 autoConsentAt');
has(/doctor: async \(\) => \{/, 'doctor 动作存在');
has(/controlAudit: sliceRecent\(controlAudit, 20\)/, 'state 暴露 controlAudit');

// doctor 必须覆盖 9 项
const doctorBody = rt.slice(rt.indexOf('doctor: async () => {'), rt.indexOf('  doctor: async () => {') + 4000);
const doctorNames = ['控制桥', '浏览器引擎', '登录态', '执行模式', '发送通道', '跟聊监听', '投递守卫', '队列', '调度'];
ok('doctor 覆盖 9 项检查（' + doctorNames.join('/') + '）', () => {
  const missing = doctorNames.filter((n) => !doctorBody.includes("'" + n + "'"));
  assert.deepEqual(missing, []);
});

// ── 3. 默认仍拦：CONFIG_DENY 不能被顺手清空 ────────────────────────────────
const deny = rt.slice(rt.indexOf('const CONFIG_DENY'), rt.indexOf('const CONFIG_DENY') + 900);
ok('CONFIG_DENY 仍含 executionMode（patchConfig 仍不可绕）', () => assert.match(deny, /executionMode/));

console.log('\n控制桥确认/审计回归：' + pass + ' 项全部通过');
