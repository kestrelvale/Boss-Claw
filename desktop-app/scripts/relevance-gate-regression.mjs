// relevance-gate-regression.mjs —— 跟聊会话相关性闸门（问题 C1）回归断言
//
// 为什么需要它：旧实现「只要会话里有新消息就生成回复」，于是：
//   · 从没投过的陌生会话（贷款、刷单、代开发票、广告合作）也会被 AI 认真搭话；
//   · 投递记录对不上的会话说得越多，暴露自身信息越多，也越像机器人在群发。
// 闸门规则很轻（纯字符串判断，不调模型），但顺序错了结果就反了：
//   空消息 → 黑产话术 → 匹配到已投递岗位 → 用户显式放行 → 其余一律不回。
//
// 用法：node scripts/relevance-gate-regression.mjs   （EXIT 0 = 全通过，1 = 有失败）
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outfile = join(mkdtempSync(join(tmpdir(), 'bossclaw-relevance-')), 'bundle.cjs');
await build({
  stdin: {
    contents: "export { relevanceGate } from './src/lib/bossclaw/relevance.ts';",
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
  const { relevanceGate } = (await import('file://' + outfile)).default
    ? (await import('file://' + outfile)).default
    : await import('file://' + outfile);

  const call = (input) => relevanceGate(input);

  // ===== 一、黑产 / 广告话术：无论是否匹配都必须拦 =====
  const spam = [
    '您好，需要贷款吗？当天放款',
    '有没有兴趣做刷单兼职，日结',
    '我司可以代开发票，返点高',
    '想和贵司做商务合作，投放广告',
  ];
  for (const msg of spam) {
    const r = call({ matched: true, hrMessage: msg });
    ok('黑产话术被拦：' + msg.slice(0, 8), r.allow === false && r.reason === 'spam_like', JSON.stringify(r));
  }
  const spamUnmatched = call({ matched: false, hrMessage: '需要贷款吗' , allowUnmatched: true });
  ok('黑产话术优先于「用户放行未匹配」', spamUnmatched.allow === false, JSON.stringify(spamUnmatched));

  // ===== 二、空消息：不回复（否则会对着空气说话）=====
  for (const empty of ['', '   ', '\n\t']) {
    const r = call({ matched: true, hrMessage: empty });
    ok('空消息被拦：' + JSON.stringify(empty), r.allow === false && r.reason === 'empty_message', JSON.stringify(r));
  }

  // ===== 三、匹配到已投递岗位：放行 =====
  const matched = call({ matched: true, hrMessage: '方便发一份简历吗？' });
  ok('匹配会话放行', matched.allow === true && matched.reason === 'matched_job', JSON.stringify(matched));

  // ===== 四、未匹配：默认拦，显式放行才通 =====
  const unmatched = call({ matched: false, hrMessage: '方便发一份简历吗？' });
  ok('未匹配会话默认拦截', unmatched.allow === false && unmatched.reason === 'unmatched_blocked', JSON.stringify(unmatched));
  ok('拦截时给出可读原因', typeof unmatched.detail === 'string' && unmatched.detail.length > 0, unmatched.detail);
  const allowed = call({ matched: false, hrMessage: '方便发一份简历吗？', allowUnmatched: true });
  ok('用户显式允许后放行', allowed.allow === true && allowed.reason === 'unmatched_allowed', JSON.stringify(allowed));

  // ===== 五、接线守卫（只有函数、没接线 = 功能不存在）=====
  const store = readFileSync(join(root, 'src/store/useAutoChatStore.ts'), 'utf8');
  ok('跟聊引擎引入 relevanceGate', /import \{ relevanceGate \} from '@\/lib\/bossclaw\/relevance'/.test(store));
  const gateIdx = store.indexOf('const gate = relevanceGate(');
  // 文件里 generateReply 有两处调用（单会话路径在更前面），这里只比较闸门之后的那一处
  const replyIdx = gateIdx > 0 ? store.indexOf('const reply = await generateReply(', gateIdx) : -1;
  ok('闸门在生成回复之前执行', gateIdx > 0 && replyIdx > gateIdx, 'gate=' + gateIdx + ' reply=' + replyIdx);
  ok('闸门拦住时 continue（不继续发送）', /if \(!gate\.allow\) \{[\s\S]{0,300}continue;/.test(store));
  ok('放行条件读取 chatWatch.replyUnmatched', /allowUnmatched: Boolean\(\(c0 as any\)\?\.chatWatch\?\.replyUnmatched\)/.test(store));

  const defaults = readFileSync(join(root, 'src/lib/bossclaw/defaults.ts'), 'utf8');
  ok('默认值 replyUnmatched: false（默认只回已投递会话）', /chatWatch:\s*\{\s*replyUnmatched:\s*false/.test(defaults));

  const types = readFileSync(join(root, 'src/lib/bossclaw/types.ts'), 'utf8');
  ok('AppConfig 声明 chatWatch 字段', /chatWatch\?:\s*\{\s*replyUnmatched\?:\s*boolean\s*\}/.test(types));
} catch (e) {
  fails.push('运行或读取源码失败 → ' + String((e && e.message) || e));
} finally {
  try { rmSync(dirname(outfile), { recursive: true, force: true }); } catch { /* ignore */ }
}

if (fails.length) {
  console.error(`❌ relevance-gate-regression：${fails.length} 项失败 / ${pass} 项通过`);
  for (const f of fails) console.error('  · ' + f);
  process.exit(1);
}
console.log(`✅ relevance-gate-regression：${pass} 项全部通过`);
