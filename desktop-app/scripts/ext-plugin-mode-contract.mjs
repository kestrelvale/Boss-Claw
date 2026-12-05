// 插件模式合同：插件只做「手」，评分/招呼语/回复/面试出题必须在主程序。
// 断言都是结构合同 —— 谁把模型调用搬回插件、或把面试出题挪出主程序，这里立刻红。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(new URL('.', import.meta.url).pathname, '..', '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

let pass = 0;
const fails = [];
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); }
  else { fails.push(name); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
};

const cr = read('desktop-app/src/lib/controlRuntime.ts');
const panel = read('extension/src/sidepanel.html');
const mode = read('extension/src/bridge-mode.js');
const manifest = JSON.parse(read('extension/manifest.json'));

console.log('插件模式合同（界面在插件、决策与出题在主程序）');

ok('主程序有 extScore（评分/招呼语走主程序）', /extScore: async \(\{ job, resumeText \}\)/.test(cr));
ok('extScore 用主程序自己的 analyzeJob，不另写一套评分', /extScore:[\s\S]{0,600}?await analyzeJob\(/.test(cr));
ok('extScore 把分数写回队列（analysis 字段，不新增平行字段）', /updatePending\(hit\.id, \{ analysis: out as never \}\)/.test(cr));

ok('主程序有 extInterviewStart', /extInterviewStart: async \(\{ jobTitle, company, jdText, jobId, role, difficulty \}\)/.test(cr));
ok('出题要求 JD（没 JD 不出题）', /extInterviewStart:[\s\S]{0,400}?缺少 JD 原文/.test(cr));
ok('出题走 mockInterviewEngine 的 store.startInterview', /newDraft\([\s\S]{0,600}?startInterview\(\)/.test(cr));
ok('主程序有 extInterviewAnswer 且走 submitAnswer', /extInterviewAnswer:[\s\S]{0,300}?submitAnswer\(text\)/.test(cr));
ok('主程序有 extInterviewFinish 且走 finishInterview', /extInterviewFinish:[\s\S]{0,300}?finishInterview\(\)/.test(cr));
ok('面试快照只回单题+进度+报告（插件不需要会话内部结构）', /function mockSessionSnapshot[\s\S]{0,900}?question: q \? \{[^}]*\} : null/.test(cr));
ok('主程序复用同一个面试 store（没有第二套会话）', /import \{ useMockInterviewStore \} from '@\/store\/useMockInterviewStore'/.test(cr));

ok('侧边栏有插件模式区', /id="bmSection"/.test(panel));
ok('侧边栏插件模式覆盖采集/队列/回复/面试', ['bmCollect', 'bmPull', 'bmReplyBtn', 'bmIvStart'].every((id) => panel.includes('id="' + id + '"')));
ok('侧边栏先加载 bridge.js 再加载 bridge-mode.js', panel.indexOf('src="bridge.js"') < panel.indexOf('src="bridge-mode.js"'));
ok('侧边栏的默认面板就是它（不再分两个面板）', manifest.side_panel.default_path === 'src/sidepanel.html');

ok('插件评分调 extScore（不在插件里调模型）', /B\.action\('extScore'/.test(mode));
ok('插件回复调 extReply', /B\.action\('extReply'/.test(mode));
ok('插件出题/作答/报告调 extInterview*', /extInterviewStart/.test(mode) && /extInterviewAnswer/.test(mode) && /extInterviewFinish/.test(mode));
ok('插件不存模型密钥（bridge-mode 里不出现 apiKey）', !/apiKey/.test(mode));
ok('插件只对当前标签页执行 DOM 动作', /type: 'bc:exec'/.test(mode) && /zhipin\.com/.test(mode));
ok('插件采集结果交回主程序队列（ext_ 前缀，避免撞号）', /'ext_' \+ c\.id/.test(mode));
ok('侧边栏保留原有 F-01~F-13 能力（不只是插件模式）', ['parseResume', 'collect', 'companyName', 'recon', 'probe', 'funnel'].every((id) => panel.includes('id="' + id + '"')));

console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fails.length + ' 项');
if (fails.length) {
  for (const f of fails) console.log('  ✗ ' + f);
  process.exit(1);
}
