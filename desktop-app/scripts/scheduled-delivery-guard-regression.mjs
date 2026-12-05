// scheduled-delivery-guard-regression.mjs —— 定时投递接入唯一守卫（缺陷 D5）回归断言
//
// 为什么需要它：投递路径有多条（工作台手动「开始沟通」、控制桥 delivery_start、定时任务、首条验收后自动续发）。
// 唯一守卫 checkDeliveryGuards 只在部分路径被调用；scheduler.ts 的 case 'deliver' 直接调 start()，
// 于是「executionMode=auto 且未二次确认」「冷却期」「活跃时段外」这些拦截对定时触发全部失效。
// 2026-12-05 真机 state 正好是 executionMode=auto + approved_queue=291 + 4 条定时任务 —— 用户睡觉时批量发给真人的条件齐了。
//
// 用法：node scripts/scheduled-delivery-guard-regression.mjs   （EXIT 0 = 全通过，1 = 有失败）
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const scheduler = readFileSync(join(root, 'src/lib/scheduler.ts'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fails.push(name + (detail ? '  → ' + detail : ''));
}

// 一、结构性合同：守卫必须在 deliver 分支里、且在 start() 之前
const deliverAt = scheduler.indexOf("case 'deliver'");
const guardAt = scheduler.indexOf('checkDeliveryGuards(guardCfg');
const startAt = scheduler.indexOf('useAutoChatStore.getState().start(', deliverAt);
ok("存在 case 'deliver' 分支", deliverAt > 0);
ok('deliver 分支内调用了 checkDeliveryGuards', guardAt > deliverAt, `guard@${guardAt} deliver@${deliverAt}`);
ok('守卫在 start() 之前（先判后发）', guardAt > 0 && startAt > 0 && guardAt < startAt, `guard@${guardAt} start@${startAt}`);
ok('拦截后不进 start（return false）', /if \(!gate\.ok\) \{[\s\S]{0,600}return false;/.test(scheduler.slice(guardAt - 100, startAt)));
ok('拦截留 warn 日志且写明任务名与原因', /level: 'warn'[\s\S]{0,200}定时任务「\${entry\.name}」触发被投递守卫拦下（\${gate\.kind}）/.test(scheduler));
ok('守卫入参来自真实 store 而非空对象', /checkDeliveryGuards\(guardCfg, \(targetPlatforms\(entry\) \?\? \[\]\)\[0\] \?\? 'boss', useDataStore\.getState\(\)\.pending\)/.test(scheduler));

// 二、行为合同：用的确实是那道闸门（不是自造的 if）
const outfile = join(mkdtempSync(join(tmpdir(), 'bossclaw-schedguard-')), 'bundle.cjs');
await build({
  stdin: {
    contents: "export { checkDeliveryGuards } from './src/lib/bossclaw/safety.ts';",
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent',
});

try {
  const mod = await import('file://' + outfile);
  const { checkDeliveryGuards } = mod.default || mod;
  const blocked = checkDeliveryGuards({ executionMode: 'auto' }, 'boss', []);
  ok('未二次确认的全自动被拒（定时任务同受此拦）', blocked.ok === false && blocked.kind === 'auto-consent', JSON.stringify(blocked));
  const review = checkDeliveryGuards({ executionMode: 'review' }, 'boss', []);
  ok('人工确认模式不被 auto-consent 拦', !(review.ok === false && review.kind === 'auto-consent'), JSON.stringify(review));
} finally {
  try { rmSync(dirname(outfile), { recursive: true, force: true }); } catch {}
}

console.log(`scheduled-delivery-guard: ${pass} passed, ${fails.length} failed`);
for (const f of fails) console.log('  ✗', f);
process.exit(fails.length ? 1 : 0);
