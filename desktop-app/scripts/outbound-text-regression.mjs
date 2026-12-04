// outbound-text-regression.mjs —— 出站文本闸门（问题 C2）回归断言
//
// 为什么需要它：2026-12-04 事故 A2 —— 手动把 executionMode 改成 auto 后，
// 20+ 位 HR 收到了字面量 `[object Object]`。根因是回复对象被直接 stringify 后发出去。
// 这类事故不会让 typecheck / build 报错：类型上它是一个合法 string。
//
// 所以闸门必须钉在「主进程唯一发文字入口」（jc:camoufox-call），并且逐条钉住
// 它能识别的 8 类脏文本 —— 少一类，事故就从那一类回来。
//
// 用法：node scripts/outbound-text-regression.mjs   （EXIT 0 = 全通过，1 = 有失败）
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const { validateOutboundText, extractText, MAX_TEXT } = require(join(root, 'electron/lib/outbound-text.cjs'));

let pass = 0;
const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; return; }
  fails.push(name + (detail ? '  → ' + detail : ''));
}
const reject = (label, text, code) => {
  const r = validateOutboundText(text);
  ok(label + ' 被拦下（' + code + '）', r.ok === false && r.code === code, JSON.stringify(r));
};
const accept = (label, text) => {
  const r = validateOutboundText(text);
  ok(label + ' 放行', r.ok === true, JSON.stringify(r));
  return r;
};

// ===== 一、事故原样重放：对象被 stringify 成字面量 =====
reject('事故 A2：字面量 [object Object]', '[object Object]', 'OBJECT_STRINGIFIED');
reject('事故 A2 变体：句子内嵌 [object Object]', '您好，[object Object] 方便聊聊吗', 'OBJECT_STRINGIFIED');

// ===== 二、其余脏文本类型 =====
reject('整段 JSON 对象', '{"text":"您好"}', 'JSON_TEXT');
reject('整段 JSON 数组', '[{"text":"您好"}]', 'JSON_TEXT');
reject('undefined 字面量', 'undefined', 'NULLISH');
reject('null 字面量', 'null', 'NULLISH');
reject('未替换模板', '您好 {{name}}，看到您的岗位', 'TEMPLATE_LEFT');
reject('空文本', '', 'EMPTY');
reject('纯空白', '   \n\t ', 'EMPTY');
reject('非字符串（数字）', 42, 'NOT_TEXT');
reject('非字符串（数组）', ['您好'], 'NOT_TEXT');
reject('单字（可能是误传）', '好', 'TOO_SHORT');
reject('句子中间夹 undefined', '您好 undefined 方便聊聊吗', 'NULLISH');
reject('超长文本', '好'.repeat(MAX_TEXT + 1), 'TOO_LONG');

// ===== 三、对象取字段：真正的修复路径 =====
ok('对象 {text} 能取出正确文本', extractText({ text: '您好，看到您在招前端' }) === '您好，看到您在招前端');
ok('对象 {content} 能取出', extractText({ content: '您好，看到您在招前端' }) === '您好，看到您在招前端');
ok('对象 {reply} 能取出', extractText({ reply: '您好，看到您在招前端' }) === '您好，看到您在招前端');
ok('嵌套对象不会被拼成 [object Object]',
  extractText({ message: { text: '您好，看到您在招前端' } }) === '您好，看到您在招前端',
  extractText({ message: { text: '您好，看到您在招前端' } }));
const objResult = accept('对象形态（而非字符串）也放行并返回纯文本', { text: '您好，看到您在招前端' });
ok('对象放行后返回的是 string', typeof objResult.text === 'string', typeof objResult.text);

// ===== 四、正常文本不许误伤（误伤比漏放更致命：HR 收不到消息）=====
accept('中文招呼语', '您好，我有 5 年前端经验，方便聊聊这个岗位吗？');
accept('带英文与符号', 'Hi! 我看到贵司在招 React 工程师，能约个时间吗？');
accept('带换行与列表', '您好：\n1. 5 年前端\n2. 熟悉 React\n方便聊聊吗？');
accept('含花括号但不是模板（已替换）', '您好，{前端} 岗位我很感兴趣');
accept('短句但合法', '方便聊聊吗？');

// ===== 五、主进程接线守卫：闸门必须挂在唯一入口上，不能只有函数没接线 =====
try {
  const main = readFileSync(join(root, 'electron/main.cjs'), 'utf8');
  ok('主进程引入出站校验', /require\('\.\/lib\/outbound-text\.cjs'\)/.test(main));
  ok('主进程调用 validateOutboundText', /validateOutboundText\(/.test(main));
  ok('只对 send / chat / chatWatch+send 校验', /action === 'send' \|\| action === 'chat'/.test(main));
  ok('chatWatch 只校验 send 子命令', /payload\.cmd === 'send'/.test(main));
  ok('拒绝时不发送（return ok:false）', /rejected: true/.test(main));
  ok('规范化后的文本回写 payload', /payload = Object\.assign\(\{\}, payload, \{ text: check\.text \}\)/.test(main));
} catch (e) {
  fails.push('主进程接线守卫读取失败 → ' + String((e && e.message) || e));
}

if (fails.length) {
  console.error(`❌ outbound-text-regression：${fails.length} 项失败 / ${pass} 项通过`);
  for (const f of fails) console.error('  · ' + f);
  process.exit(1);
}
console.log(`✅ outbound-text-regression：${pass} 项全部通过`);
