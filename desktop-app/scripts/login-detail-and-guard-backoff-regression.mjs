// login-detail-and-guard-backoff-regression.mjs —— D-2/D-3 登录三态映射 + D-4 守卫退避 回归断言
//
// 为什么需要它：
//   D-2/D-3：真机出现过「cookie 在 → 显示已登录 → 投递全失败」，以及「账号被风控 37 却提示去重新扫码」。
//            判定权威在主进程三态（logged_in / login_expired / risk_control），渲染层只做映射与分档提示。
//   D-4：守卫拦截是确定性结论（auto 未二次确认等），15s 心跳在 90s 容差窗口内会重试 6 次 → 刷屏 6 条 warn。
//        修法是给被拦条目 10 分钟退避，退避期内 tick 直接跳过；瞬态原因（已有批量沟通在跑）不退避。
//
// 用法：node scripts/login-detail-and-guard-backoff-regression.mjs   （EXIT 0 = 全通过，1 = 有失败）
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dir = mkdtempSync(join(tmpdir(), 'bossclaw-logindetail-'));
const outfile = join(dir, 'bundle.cjs');
await build({
  stdin: {
    contents: "export { checkBossLoginDetail, checkBossLogin } from './src/lib/bossLogin.ts';",
    resolveDir: root,
    loader: 'ts',
  },
  alias: { '@': join(root, 'src') },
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
  const { checkBossLoginDetail, checkBossLogin } = mod.default || mod;

  // ── 一、三态映射（主进程返回值 → 渲染层 detail）────────────────────────────
  const withIpc = async (payload, throwIt = false) => {
    globalThis.window = { electron: { bossLogin: async () => { if (throwIt) throw new Error('ipc down'); return payload; } } };
    return await checkBossLoginDetail();
  };

  const d1 = await withIpc({ loggedIn: true, state: 'logged_in', riskCode: null, probe: { state: 'ok', at: 111 } });
  ok('logged_in → loggedIn true', d1.loggedIn === true && d1.state === 'logged_in');
  ok('logged_in 无风控码', d1.riskCode === null && d1.at === 111);

  const d2 = await withIpc({ loggedIn: false, state: 'risk_control', riskCode: 37, probe: { state: 'risk_control', code: 37, message: '您的环境存在异常.', at: 222 } });
  ok('risk_control → state 保留', d2.state === 'risk_control' && d2.loggedIn === false);
  ok('风控码数字转字符串', d2.riskCode === '37');
  ok('风控文案来自探针', d2.riskMessage === '您的环境存在异常.');
  ok('风控探针时间透出', d2.at === 222);

  const d3 = await withIpc({ loggedIn: false, state: 'login_expired', riskCode: null, staleReason: '登录 cookie 已过期' });
  ok('login_expired → state 保留', d3.state === 'login_expired' && d3.loggedIn === false);
  ok('过期原因透出', d3.riskMessage === '登录 cookie 已过期');
  ok('过期无风控码', d3.riskCode === null);

  // 主进程没回 state 时按 loggedIn 兜底，不能把「已登录」判成未登录
  const d4 = await withIpc({ loggedIn: true });
  ok('缺 state 时按 loggedIn 兜底', d4.state === 'logged_in' && d4.loggedIn === true);

  // IPC 不存在 / 抛错 → 明确 unknown/logged_out，不能抛穿页面
  globalThis.window = { electron: {} };
  const d5 = await checkBossLoginDetail();
  ok('无 IPC → logged_out', d5.state === 'logged_out' && d5.loggedIn === false);
  const d6 = await withIpc(null, true);
  ok('IPC 抛错 → unknown 不崩', d6.state === 'unknown' && d6.loggedIn === false);

  // 兼容入口：checkBossLogin() 必须等价于 detail.loggedIn（既有调用方按 boolean 用）
  globalThis.window = { electron: { bossLogin: async () => ({ loggedIn: true, state: 'logged_in' }) } };
  const b1 = await checkBossLogin();
  ok('checkBossLogin 等价 loggedIn(true)', b1 === true);
  globalThis.window = { electron: { bossLogin: async () => ({ loggedIn: false, state: 'risk_control', riskCode: 37 }) } };
  const b2 = await checkBossLogin();
  ok('checkBossLogin 等价 loggedIn(false)', b2 === false);

  // ── 二、接线合同：UI 必须真的用三态（否则修了也白修）────────────────────
  const workbench = readFileSync(join(root, 'src/pages/Workbench.tsx'), 'utf8');
  ok('Workbench 用 checkBossLoginDetail', workbench.includes('checkBossLoginDetail()'));
  ok('Workbench 区分风控提示', workbench.includes("d.state === 'risk_control'") && workbench.includes('BOSS 环境异常'));
  ok('Workbench 区分过期提示', workbench.includes("d.state === 'login_expired'"));
  ok('Workbench 写入 bossRisk', workbench.includes('setBossRisk('));

  const home = readFileSync(join(root, 'src/pages/Home.tsx'), 'utf8');
  ok('Home 展示风控徽标', home.includes('bossRisk') && home.includes('风控 '));

  const cr = readFileSync(join(root, 'src/lib/controlRuntime.ts'), 'utf8');
  ok('控制桥 state 暴露 bossRisk', cr.includes('bossRisk: app.bossRisk'));

  const store = readFileSync(join(root, 'src/store/useAppStore.ts'), 'utf8');
  ok('store 有 bossRisk 字段与 setter', store.includes('bossRisk: { code: string; message: string; at: number } | null') && store.includes('setBossRisk:'));

  // ── 三、D-4 守卫退避：静态合同（行为已在真机用日志验证：1 条 warn 而非 6 条）──
  const sched = readFileSync(join(root, 'src/lib/scheduler.ts'), 'utf8');
  ok('退避常量 10 分钟', /const GUARD_BACKOFF_MS = 10 \* 60_000;/.test(sched));
  ok('守卫拦截写入退避', sched.includes('guardBlockedUntil.set(entry.id, Date.now() + GUARD_BACKOFF_MS)'));
  ok('tick 在退避期内跳过', sched.includes('if ((guardBlockedUntil.get(entry.id) ?? 0) > Date.now()) continue;'));
  ok('退避内跳过发生在 pendingRun 之后', sched.indexOf('guardBlockedUntil.get(entry.id)') > sched.indexOf('if (pendingRun.has(entry.id)) continue;'));
  ok('放行后清除退避', sched.includes('guardBlockedUntil.delete(entry.id)'));
  ok('瞬态原因不退避（chatRunning 分支无 set）',
    sched.slice(sched.indexOf('chatRunning'), sched.indexOf('const guardCfg')).includes('guardBlockedUntil') === false);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (fails.length) {
  console.error('❌ login-detail-and-guard-backoff-regression：失败 ' + fails.length + ' 项，通过 ' + pass + ' 项');
  for (const f of fails) console.error('   - ' + f);
  process.exit(1);
}
console.log('✅ login-detail-and-guard-backoff-regression：' + pass + ' 项全部通过');
