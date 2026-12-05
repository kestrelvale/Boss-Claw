// login-probe-regression.mjs —— 登录「可用性」探针（缺陷 D3）回归断言
//
// 为什么需要它：三态判定只看 cookie 是否存在/过期/有没有 code=31，而 2026-12-05 真机出现过
// 「cookie 齐全（wt2 89B / zp_at 44B / __zp_stoken__ 467B）→ logged_in=true，但接口一律
// code 37『您的环境存在异常』」的状态。状态栏说已登录、实际不可用，等于把风控问题伪装成登录问题。
// 探针判定是纯函数，删除/改坏都不会让 typecheck 失败，只能靠这组断言守住。
//
// 用法：node scripts/login-probe-regression.mjs   （EXIT 0 = 全通过，1 = 有失败）
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const probe = require(join(root, 'electron/lib/login-probe.cjs'));
const { classifyProbe, shouldProbe, riskStaleReason, parseRiskReason } = probe;

let pass = 0;
const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fails.push(name + (detail ? '  → ' + detail : ''));
}

// 一、风控码：37/38 必须归 risk_control（不能归登录失效）
const r37 = classifyProbe(200, JSON.stringify({ code: 37, message: '您的环境存在异常' }));
ok('code 37 → risk_control', r37.state === 'risk_control', JSON.stringify(r37));
ok('code 37 保留码值与原文', r37.code === 37 && /环境存在异常/.test(r37.message), JSON.stringify(r37));
const r38 = classifyProbe(200, JSON.stringify({ code: 38 }));
ok('code 38 → risk_control', r38.state === 'risk_control', JSON.stringify(r38));

// 二、登录失效：17/31 与 HTTP 401/403
ok('code 17 → login_expired', classifyProbe(200, JSON.stringify({ code: 17 })).state === 'login_expired');
ok('code 31 → login_expired', classifyProbe(200, JSON.stringify({ code: 31 })).state === 'login_expired');
ok('HTTP 401 → login_expired', classifyProbe(401, '').state === 'login_expired');
ok('HTTP 403 → login_expired', classifyProbe(403, '').state === 'login_expired');

// 三、正常与不可判：code 0 → ok；非 JSON / 5xx → unknown（宁可不判，不可误判）
ok('code 0 → ok', classifyProbe(200, JSON.stringify({ code: 0 })).state === 'ok');
ok('HTML 非 JSON → unknown', classifyProbe(200, '<html>').state === 'unknown');
ok('HTTP 500 → unknown', classifyProbe(500, 'oops').state === 'unknown');

// 四、节流：首次必探；刚探过不探；超过 floor 再探
ok('从未探过 → 该探', shouldProbe(null) === true);
ok('刚探过 → 不探', shouldProbe({ at: Date.now(), result: { state: 'ok' } }) === false);
ok('超过 10 分钟 → 该探', shouldProbe({ at: Date.now() - 11 * 60 * 1000 }) === true);

// 五、stale 原因串：风控与登录失效必须可区分（否则风控会被误报成要重新扫码）
const reason = riskStaleReason(r37);
ok('风控原因串带前缀', reason.startsWith('risk_control:37:'), reason);
const back = parseRiskReason(reason);
ok('风控原因串可回读', back && back.code === 37 && /环境存在异常/.test(back.message), JSON.stringify(back));
ok('非风控原因不被误认', parseRiskReason('登录 cookie 已过期') === null);
ok('空原因不被误认', parseRiskReason(undefined) === null);

// 六、接线合同：主进程必须真的调用探针，并把风控写成 stale；且不再用「有 stale 就登录失效」的旧逻辑
const main = readFileSync(join(root, 'electron/main.cjs'), 'utf8');
ok('主进程 require 探针模块', /require\('\.\/lib\/login-probe\.cjs'\)/.test(main));
ok('登录检测里调用 classifyProbe（经 probeBossAvailability）', /classifyProbe\(res\.status, text\)/.test(main));
ok('命中风控写 stale（riskStaleReason）', /writeLoginStale\(riskStaleReason\(probe\)\)/.test(main));
ok('风控态会定期重探以自动恢复', /state === 'risk_control'\) && shouldProbe/.test(main));
ok('旧「有 stale 就 login_expired」已按类型拆分', /const loginStale = Boolean\(stale\) && !riskStale/.test(main));

console.log(`login-probe: ${pass} passed, ${fails.length} failed`);
for (const f of fails) console.log('  ✗', f);
process.exit(fails.length ? 1 : 0);
