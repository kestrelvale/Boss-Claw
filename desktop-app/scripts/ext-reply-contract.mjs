// scripts/ext-reply-contract.mjs
// 浏览器扩展的「回复」不能在插件里自己调模型：插件只提交 HR 原话，生成必须走主程序同一入口。
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0; const fails = [];
const ok = (n, c, d) => { if (c) { pass += 1; console.log('  ✓ ' + n); } else { fails.push(n); console.log('  ✗ ' + n + (d ? ' — ' + d : '')); } };

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(resolve(ROOT, 'src/lib/controlRuntime.ts'), 'utf8');
const i = src.indexOf('extReply:');
const seg = i >= 0 ? src.slice(i, i + 1200) : '';

console.log('扩展回复契约');
ok('控制运行时提供 extReply 动作', i > 0);
ok('生成入口是 generateReply（与跟聊监听同一口径）', /generateReply\(\{/.test(seg));
ok('用简历原文与画像，而不是另起一份', /resumeText: useDataStore\.getState\(\)\.resumeText/.test(seg) && /profile: useDataStore\.getState\(\)\.profile/.test(seg));
ok('模型配置来自设置', /model: useSettingsStore\.getState\(\)\.config\.model/.test(seg));
ok('空消息直接拒绝', /缺少 HR 最后一条消息/.test(seg));
ok('返回结构带 next.text 给插件执行', /next: \{ text: reply\.text/.test(seg));
ok('HR 拒绝时不回复', /hr_rejected/.test(seg));

console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fails.length + ' 项');
if (fails.length) process.exit(1);
