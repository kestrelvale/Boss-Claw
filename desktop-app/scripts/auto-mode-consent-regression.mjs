// auto-mode-consent-regression.mjs —— 全自动投递二次确认闸门（事故 A2）回归断言
//
// 为什么需要它：2026-12-04 事故 A2 —— executionMode 被改成 auto 后，AI 直接对真实 HR 发送，
// 20+ 人收到了 [object Object]。这类事故的可怕之处在于它不需要「代码 bug」：
// 一个下拉框点一下，就绕过了所有人工确认环节，而且没有任何记录能回答「谁在什么时候开的全自动」。
//
// 现在只有两条通路能开启全自动：设置页二次确认弹窗（写入 autoConsentAt），
// 而所有投递路径共用的唯一守卫 checkDeliveryGuards 会拒绝「auto 但没有 autoConsentAt」。
//
// 用法：node scripts/auto-mode-consent-regression.mjs   （EXIT 0 = 全通过，1 = 有失败）
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outfile = join(mkdtempSync(join(tmpdir(), 'bossclaw-autoconsent-')), 'bundle.cjs');
await build({
  stdin: {
    contents: "export { checkDeliveryGuards } from './src/lib/bossclaw/safety.ts';",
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
  const { checkDeliveryGuards } = mod.default || mod;

  // 一、未确认的全自动：必须被拦，且理由指向「二次确认」而不是别的原因
  const blocked = checkDeliveryGuards({ executionMode: 'auto'}, 'boss', []);
  ok('未二次确认的全自动被拒绝', blocked.ok === false, JSON.stringify(blocked));
  ok('拒绝原因是 auto-consent', blocked.ok === false && blocked.kind === 'auto-consent', JSON.stringify(blocked));
  ok('提示语明确指向设置页二次确认', blocked.ok === false && /二次确认/.test(blocked.msg), blocked.msg);

  // 二、确认过的全自动：不再被这道闸门拦（后续仍受冷却/时段/上限约束）
  const confirmed = checkDeliveryGuards({ executionMode: 'auto', autoConsentAt: Date.now()}, 'boss', []);
  ok('已确认的全自动不再被 auto-consent 拦', !(confirmed.ok === false && confirmed.kind === 'auto-consent'), JSON.stringify(confirmed));

  // 三、人工确认模式不受影响
  const review = checkDeliveryGuards({ executionMode: 'review'}, 'boss', []);
  ok('人工确认模式不被 auto-consent 拦', !(review.ok === false && review.kind === 'auto-consent'), JSON.stringify(review));

  // 四、接线守卫：设置页必须先确认再写入 auto，并在切回时清掉确认
  const settings = readFileSync(join(root, 'src/pages/Settings.tsx'), 'utf8');
  ok('设置页用 Modal.confirm 二次确认', /Modal\.confirm\(\{[\s\S]{0,400}开启「全自动投递」/.test(settings));
  ok('确认通过才写入 autoConsentAt', /executionMode: 'auto', autoConsentAt: Date\.now\(\)/.test(settings));
  ok('取消时回落 review', /cancelText: '保持人工确认'/.test(settings));
  ok('切回 review 清空确认时间戳', /executionMode: 'review', autoConsentAt: 0/.test(settings));
  ok('不存在「一键直接切 auto」的旧写法', !/onChange=\{\(v\) => setConfig\(\{ executionMode: v as 'auto' \| 'review' \}\)\}/.test(settings));

  const types = readFileSync(join(root, 'src/lib/bossclaw/types.ts'), 'utf8');
  ok('AppConfig 声明 autoConsentAt', /autoConsentAt\?:\s*number/.test(types));
} catch (e) {
  fails.push('运行或读取源码失败 → ' + String((e && e.message) || e));
} finally {
  try { rmSync(dirname(outfile), { recursive: true, force: true }); } catch { /* ignore */ }
}

if (fails.length) {
  console.error(`❌ auto-mode-consent-regression：${fails.length} 项失败 / ${pass} 项通过`);
  for (const f of fails) console.error('  · ' + f);
  process.exit(1);
}
console.log(`✅ auto-mode-consent-regression：${pass} 项全部通过`);
