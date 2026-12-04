// interview-stages-regression.mjs —— 模拟面试「真实节奏」层（阶段 5.2）回归断言
//
// 为什么需要它：压力难度是唯一会改变追问行为的开关。如果 suffix 在非压力难度也返回内容，
// 标准难度的面试会突然变成压力面（用户体感直接变差）；如果压力阶段不注入规则，
// 「压力」只是换了个标签。开场/收尾话术必须每个难度都有，不能返回 undefined。
//
// 用法：node scripts/interview-stages-regression.mjs   （EXIT 0 = 全通过，1 = 有失败）
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outfile = join(mkdtempSync(join(tmpdir(), 'bossclaw-stages-')), 'bundle.cjs');
await build({
  stdin: {
    contents: "export { stagePlan, openingLine, closingLine, STRESS_RULE, stageSystemSuffix, stageForPhase } from './src/lib/bossclaw/interviewStages.ts';",
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent',
});

let pass = 0;
const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log('  ✓ ' + name); } else { fails.push(name); console.log('  ✗ ' + name + (detail ? '  → ' + detail : '')); }
}

console.log('— 模拟面试节奏层 —');
try {
  const mod = (await import('file://' + outfile));
  const M = mod.default || mod;
  const { stagePlan, openingLine, closingLine, STRESS_RULE, stageSystemSuffix, stageForPhase } = M;

  // 1) 阶段序列
  ok('basic 无压力阶段', JSON.stringify(stagePlan('basic')) === JSON.stringify(['opening', 'qa', 'closing']));
  ok('standard 无压力阶段', !stagePlan('standard').includes('pressure'));
  ok('stress 有压力阶段且在 qa 之后', JSON.stringify(stagePlan('stress')) === JSON.stringify(['opening', 'qa', 'pressure', 'closing']));

  // 2) 开场/收尾每个难度都有话
  for (const d of ['basic', 'standard', 'stress']) {
    const o = openingLine(d), c = closingLine(d);
    ok(d + ' 开场白非空', typeof o === 'string' && o.length >= 10, String(o));
    ok(d + ' 收尾话术非空且不复读开场', typeof c === 'string' && c.length >= 10 && c !== o, String(c));
  }
  ok('未知难度回落到 standard', openingLine('xxx') === openingLine('standard'));

  // 3) 压力规则只在该出现时出现（这是最容易写错的地方）
  ok('standard+pressure 注入空串', stageSystemSuffix('standard', 'pressure') === '');
  ok('stress+qa 注入空串', stageSystemSuffix('stress', 'qa') === '');
  ok('stress+pressure 注入规则', stageSystemSuffix('stress', 'pressure').includes(STRESS_RULE.trim().slice(0, 12)));

  // 4) 阶段映射
  ok('phase1 恒为 qa', stageForPhase('stress', 1) === 'qa');
  ok('phase2 在 stress 下为 pressure', stageForPhase('stress', 2) === 'pressure');
  ok('phase2 在 basic 下为 qa', stageForPhase('basic', 2) === 'qa');

  // 5) 安全边界：压力规则不得允许人身评价
  ok('压力规则禁止人身评价', /禁止人身评价/.test(STRESS_RULE));
  ok('压力规则要求一轮只问一个问题', /每轮仍只问一个问题/.test(STRESS_RULE));
} finally {
  try { rmSync(dirname(outfile), { recursive: true, force: true }); } catch {}
}

console.log('');
if (fails.length) { console.log('存在失败：' + pass + ' 通过 / ' + fails.length + ' 失败'); process.exit(1); }
console.log('✅ interview-stages-regression：' + pass + ' 项全部通过');
