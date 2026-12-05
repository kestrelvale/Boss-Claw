// collect-watch-regression.mjs —— 采集「结果核验」（缺陷 D4）回归断言
//
// 为什么需要它：2026-12-05 真机 `bossclaw collect` 返回 {applied:true, clicked:true}，
// 但 stats.discovered 仍是 956、0 条新增、日志空白。点击成功≠采集发生。
// 与事故 A5（接口 ok 当发送成功）同类：只报「已发出」，不报「产生了什么」。
//
// 用法：node scripts/collect-watch-regression.mjs   （EXIT 0 = 全通过，1 = 有失败）
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outfile = join(mkdtempSync(join(tmpdir(), 'bossclaw-collectwatch-')), 'bundle.cjs');
await build({
  stdin: {
    contents: "export { collectFingerprintOf, sameFingerprint, judgeCollect, reasonFromLogs } from './src/lib/bossclaw/collectWatch.ts';",
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent',
});

let pass = 0;
const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fails.push(name + (detail ? '  → ' + detail : ''));
}

try {
  const mod = await import('file://' + outfile);
  const { collectFingerprintOf, sameFingerprint, judgeCollect, reasonFromLogs } = mod.default || mod;

  const fp = (d, t, p) => collectFingerprintOf({ discovered: d }, t, p);

  // 一、指纹：三个维度任一变化都不能被漏掉
  ok('同值指纹相等', sameFingerprint(fp(956, { done: 2 }, 333), fp(956, { done: 2 }, 333)));
  ok('已发现变化被识别', !sameFingerprint(fp(956, {}, 0), fp(957, {}, 0)));
  ok('采集任务数变化被识别', !sameFingerprint(fp(956, { pending: 1 }, 0), fp(956, { pending: 2 }, 0)));
  ok('队列变化被识别', !sameFingerprint(fp(956, {}, 0), fp(956, {}, 1)));
  ok('缺字段不炸且按 0 计', JSON.stringify(collectFingerprintOf(undefined, undefined, undefined)) === '{"discovered":0,"tasks":0,"pending":0}');

  // 二、结论：无变化必须判「未生效」，不能判成功
  const stuck = judgeCollect({ before: fp(956, {}, 333), after: fp(956, {}, 333), logs: [], waitedMs: 90000 });
  ok('无变化 → 未生效', stuck.effective === false, JSON.stringify(stuck));
  ok('未生效带等待时长', /等待 90s/.test(stuck.reason), stuck.reason);
  const moved = judgeCollect({ before: fp(956, {}, 333), after: fp(957, {}, 333), logs: [], waitedMs: 4000 });
  ok('有变化 → 生效', moved.effective === true, JSON.stringify(moved));

  // 三、原因归因：从同期日志读，且按优先级（风控 > 登录 > 验证码 > 冷却 > 未命中）
  ok('37 风控可归因', /风控/.test(reasonFromLogs([{ msg: 'code 37 您的环境存在异常' }])), reasonFromLogs([{ msg: 'code 37' }]));
  ok('38 风控可归因', /风控/.test(reasonFromLogs([{ msg: '接口返回 38' }])));
  ok('登录墙可归因', /登录/.test(reasonFromLogs([{ msg: '命中登录墙，请扫码' }])));
  ok('验证码可归因', /验证码/.test(reasonFromLogs([{ msg: '需要滑块验证' }])));
  ok('冷却可归因', /冷却/.test(reasonFromLogs([{ msg: '投递冷却中' }])));
  ok('全无线索给中性结论且不编原因', !/风控|登录|验证码/.test(reasonFromLogs([])) && /原因未知/.test(reasonFromLogs([])), reasonFromLogs([]));
  const risky = judgeCollect({ before: fp(1, {}, 0), after: fp(1, {}, 0), logs: [{ msg: 'code 37 环境存在异常' }], waitedMs: 30000 });
  ok('失败结论里带得出风控原因', /风控/.test(risky.reason), risky.reason);

  // 四、接线合同：动作层必须走判定并留 warn 日志
  const rt = readFileSync(join(root, 'src/lib/controlRuntime.ts'), 'utf8');
  ok('存在 collect 动作', /collect: async \(/.test(rt));
  ok('collect 复用 uiClick 触发', /handlers\.uiClick\(\{ scope: 'app', label/.test(rt));
  ok('collect 用 judgeCollect 判定', /judgeCollect\(\{ before, after: snap\(\)/.test(rt));
  ok('未生效时写 warn 日志（可观测）', /addChatLog\(\{ level: 'warn'[\s\S]{0,80}采集未生效/.test(rt));
  ok('未生效返回 applied:false（调用方据此记失败）', /applied: false, message: `采集未生效/.test(rt));
} finally {
  try { rmSync(dirname(outfile), { recursive: true, force: true }); } catch {}
}

console.log(`collect-watch: ${pass} passed, ${fails.length} failed`);
for (const f of fails) console.log('  ✗', f);
process.exit(fails.length ? 1 : 0);
