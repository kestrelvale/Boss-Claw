// login-state-regression.mjs —— 登录态三态判定（问题 A3）回归断言
//
// 为什么需要它：旧实现 `loggedIn: Boolean(wt2 && wt2.value)` 只看 cookie 在不在。
// 两个真实反例让它必然说谎：
//   ① 服务端已作废的 wt2 在本地仍是有效 cookie（未到 expirationDate）→ UI 显示已登录，
//      投递全部失败，用户以为「不用重扫」，越试越像被风控；
//   ② 桥侧操作已经回过 code=31（未登录/登录失效）→ cookie 还在，UI 继续显示已登录。
// 结果是「频繁登录」被误判成站点策略，实际是判据假阳性。
//
// 现在必须三态：logged_out / login_expired / logged_in，并且 login_expired 需要
// 「cookie 过期」或「最近一次操作被判定未登录（stale 标记）」这两条证据之一。
//
// 用法：node scripts/login-state-regression.mjs   （EXIT 0 = 全通过，1 = 有失败）
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const main = readFileSync(join(root, 'electron/main.cjs'), 'utf8');

let pass = 0;
const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fails.push(name + (detail ? '  → ' + detail : ''));
}

// ===== 一、旧判据必须已消失（否则三态等于没做）=====
ok('旧的 loggedIn: Boolean(wt2 && wt2.value) 已删除',
  !/loggedIn:\s*Boolean\(wt2\s*&&\s*wt2\.value\)/.test(main));

// ===== 二、三态与证据链 =====
ok('存在 logged_out 分支', /let state = 'logged_out'/.test(main));
ok('cookie 过期会判 login_expired', /cookieExpired\s*=\s*Boolean\(wt2\s*&&\s*wt2\.expirationDate/.test(main));
// 缺陷 D3 之后：stale 分两类参与判定 —— 普通 stale 是「登录失效」，risk_control 前缀的是「账号风控」，
// 后者若也判 login_expired，用户会重扫一百次而真问题（code 37）被掩盖。
ok('普通 stale 标记参与判定', /cookieExpired \|\| loginStale\b[\s\S]{0,40}state = 'login_expired'/.test(main));
ok('风控 stale 与登录失效已分型', /const loginStale = Boolean\(stale\) && !riskStale/.test(main));
ok('风控态单独成 state=risk_control', /riskStale\) \{\s*state = 'risk_control'/.test(main));
ok('loggedIn 由 state 派生', /loggedIn: state === 'logged_in'/.test(main));
ok('返回 state 字段', /^\s*state,$/m.test(main));
ok('返回 staleAt / staleReason（可解释为什么判失效）', /staleAt: stale \? stale\.at : null/.test(main) && /staleReason: stale \? stale\.reason : null/.test(main));

// ===== 三、stale 标记写入/清除接线 =====
ok('桥侧 code=31 写 stale 标记', /data\.code === 31\) writeLoginStale\(/.test(main));
ok('调用成功清除 stale 标记', /data\.ok\) clearLoginStale\(\)/.test(main));
ok('stale 文件落在 userData 下（不放临时目录，重启后仍可解释）', /path\.join\(app\.getPath\('userData'\), 'login-stale\.json'\)/.test(main));
ok('读取 stale 失败时返回 null 而非抛错', /function readLoginStale\(\)[\s\S]{0,260}catch \{ return null; \}/.test(main));

if (fails.length) {
  console.error(`❌ login-state-regression：${fails.length} 项失败 / ${pass} 项通过`);
  for (const f of fails) console.error('  · ' + f);
  process.exit(1);
}
console.log(`✅ login-state-regression：${pass} 项全部通过`);
