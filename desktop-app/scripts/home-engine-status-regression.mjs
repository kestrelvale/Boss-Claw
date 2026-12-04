// C3 回归：首页「投递引擎」状态必须来自主进程核验，而不是渲染层布尔值。
// 结构守卫（与仓库既有 jsx-key / css-guard 风格一致）：把「不该再出现的写法」钉住。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = path.join(HERE, '..', 'src', 'pages', 'Home.tsx');
const src = fs.readFileSync(HOME, 'utf8');

let pass = 0;
const fails = [];
const ok = (name, cond, detail = '') => { if (cond) { pass += 1; console.log('  ✓ ' + name); } else { fails.push(name); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); } };

console.log('— C3 首页引擎状态核验 —');

// 1) 必须引入主进程状态查询
ok('imports camoufoxStatus', /import \{ camoufoxStatus \} from '@\/lib\/bossclaw\/camoufox'/.test(src));

// 2) 必须有轮询（30s）且在引擎停止时清空，避免残留「运行中」
ok('polls engine status every 30s', /setInterval\(probe, 30000\)/.test(src));
ok('clears probe result when engine stopped', /if \(!autoAssist\) \{ setEngineLive\(null\); return; \}/.test(src));

// 3) 三态：未核验 / 未就绪 / 运行中
ok('shows 核验中 before first probe', /运行中（核验中）/.test(src));
ok('shows 未就绪 when running||ready false', /显示运行中 · 引擎未就绪/.test(src));
ok('engineCell exists and is used by the cell', /const engineCell = \(\(\) => \{/.test(src) && /value: engineCell\.value, on: engineCell\.on/.test(src));

// 4) 反证：旧的「只看 autoAssist 就报运行中」必须已消失
ok('old autoAssist-only value removed', !/label: '投递引擎', value: autoAssist \?/.test(src));

console.log('');
if (fails.length) { console.log('存在失败：' + pass + ' 通过 / ' + fails.length + ' 失败'); process.exit(1); }
console.log('✅ home-engine-status-regression：' + pass + ' 项全部通过');
