// reply-eq-prompt-regression.mjs —— 高情商回复提示词契约（阶段 5.1）回归断言
//
// 为什么需要它：情商规则是纯提示词约束，删掉不会让 typecheck/构建失败，
// 只会在线上悄悄变回「您好，很高兴认识您」的模板味，或者为了显得热情而编造简历里没有的经历。
// 这里把四条不可退让的约束钉住：接情绪、必须引用具体简历事实、被拒不争辩、不用油腻称呼。
//
// 用法：node scripts/reply-eq-prompt-regression.mjs   （EXIT 0 = 全通过，1 = 有失败）
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outfile = join(mkdtempSync(join(tmpdir(), 'bossclaw-eq-')), 'bundle.cjs');
await build({
  stdin: {
    contents: "export { REPLY_DECISION_SPEC } from './src/lib/bossclaw/greetings.ts';",
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent',
});

let pass = 0;
const fails = [];
const ok = (name, cond) => { if (cond) { pass += 1; console.log('  ✓ ' + name); } else { fails.push(name); console.log('  ✗ ' + name); } };

console.log('— 高情商回复提示词 —');
try {
  const mod = await import('file://' + outfile);
  const spec = String((mod.default || mod).REPLY_DECISION_SPEC || '');
  ok('提示词非空', spec.length > 500);
  ok('要求先接情绪再答事实', /先接情绪再答事实/.test(spec));
  ok('要求点出简历里真实存在的具体名称/数字', /必须点出简历里真实存在的具体名称或数字/.test(spec));
  ok('被拒时不许争辩/追问原因', /不争辩、不追问原因/.test(spec));
  ok('禁用油腻称呼与语气词', /「亲」「宝子」「哈哈」/.test(spec));
  // 「不得编造」的原始句在 REPLY_SYSTEM_PROMPT_BASE（另一段），这里守住决策契约里的等价表述
  ok('仍保留「简历里没有的一律不编」约束', /简历里没有的一律不提、不编/.test(spec));
  ok('仍保留长度口径 15-40 字', /15-40 字/.test(spec));
} finally {
  try { rmSync(dirname(outfile), { recursive: true, force: true }); } catch {}
}
console.log('');
if (fails.length) { console.log('存在失败：' + pass + ' 通过 / ' + fails.length + ' 失败'); process.exit(1); }
console.log('✅ reply-eq-prompt-regression：' + pass + ' 项全部通过');
