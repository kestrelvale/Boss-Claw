// scripts/single-identity-regression.mjs
// 2026-12-06 用户要求的两条「别再撞风控」约束回归：
//   ① 风控态探针 10 分钟 → 6 小时
//   ② 同一账号只允许一个登录指纹（内置浏览器为准），会话双向同步，登录环境（代理）变了就拒绝
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const require = createRequire(import.meta.url);

let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fails.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}

console.log('单身份 + 风控探针节流回归');
const probe = require(resolve(ROOT, 'electron/lib/login-probe.cjs'));

// ① 探针节流
ok('普通间隔仍是 10 分钟', probe.PROBE_FLOOR_MS === 10 * 60 * 1000);
ok('风控间隔是 6 小时', probe.RISK_PROBE_FLOOR_MS === 6 * 60 * 60 * 1000);
ok('首次必探', probe.shouldProbe(null) === true);
ok('风控下 11 分钟不重探', probe.shouldProbe({ at: Date.now() - 11 * 60 * 1000 }, probe.RISK_PROBE_FLOOR_MS) === false);
ok('风控下 7 小时允许重探', probe.shouldProbe({ at: Date.now() - 7 * 60 * 60 * 1000 }, probe.RISK_PROBE_FLOOR_MS) === true);
ok('默认（无参）仍按 10 分钟', probe.shouldProbe({ at: Date.now() - 11 * 60 * 1000 }) === true);

// ② 单身份约束（结构合同）
const main = readFileSync(resolve(ROOT, 'electron/main.cjs'), 'utf8');
ok('有 BOSS 动作清单', /const BOSS_TOUCHING_ACTIONS = new Set\(\['search', 'send', 'chat', 'chatWatch', 'login'\]\)/.test(main));
ok('内置已登录时拒绝隐身登录', /code: 'SINGLE_IDENTITY'/.test(main) && /action === 'login' && wvLoggedIn/.test(main));
ok('代理变化时拒绝碰 BOSS', /code: 'LOGIN_ENV_CHANGED'/.test(main) && /proxyConsistentWithLogin/.test(main));
ok('内置→隐身 cookie 同步被调用', /identitySync = await syncWebviewCookiesToCamoufox\(bossSes\)/.test(main));
ok('隐身登录成功反向同步回内置', /if \(action === 'login' && data && data\.ok\)[\s\S]{0,200}syncCamoufoxCookiesToWebview\(bossSes\)/.test(main));
ok('同步前备份旧 cookie 文件', /copyFileSync\(file, file\.replace\(/.test(main));
ok('风控态用 6 小时节流', /RISK_PROBE_FLOOR_MS/.test(main) && /shouldProbe\(lastBossProbe, probeFloor\)/.test(main));
ok('登录成功记录出口环境', /recordLoginEnv\(ses\)/.test(main));
ok('登录间隔限制 3 分钟', /BOSS_LOGIN_MIN_GAP_MS = 3 \* 60 \* 1000/.test(main) && /code: 'LOGIN_TOO_FREQUENT'/.test(main));
ok('cookie 只同步 zhipin 域', /includes\('zhipin'\)/.test(main) && /toStorageState/.test(main));

console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fails.length + ' 项');
if (fails.length) { for (const f of fails) console.log('  ✗ ' + f); process.exit(1); }
