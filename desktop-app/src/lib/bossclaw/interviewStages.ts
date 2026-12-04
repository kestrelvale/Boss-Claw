// 模拟面试「真实节奏」层（阶段 5.2）
//
// 定位：不改引擎（mockInterviewEngine.ts 已负责出题/追问/评分/报告），只补三类真实面试里
// 引擎没有显式建模的东西：
//   ① 开场白（icebreak 题之前的一句话，给候选人进入状态）；
//   ② 压力阶段规则（难度=stress 时，让追问从「要点深挖」转向「反例/边界/质疑」）；
//   ③ 结束反馈话术（报告页的收口与下一步建议）。
// 所有话术都在这里定义一次，页面与提示词都从这里取，避免两处各写一套而漂移。
import type { MockDifficulty } from './mockInterviewTypes';

export type InterviewStage = 'opening' | 'qa' | 'pressure' | 'closing';

/** 该难度下的阶段序列：只有「压力」难度才插入压力阶段。 */
export function stagePlan(difficulty: MockDifficulty): InterviewStage[] {
  return difficulty === 'stress' ? ['opening', 'qa', 'pressure', 'closing'] : ['opening', 'qa', 'closing'];
}

/** 开场白：一句入状态 + 一句流程说明（真实面试里 HR/面试官都会先说这两句）。 */
const OPENINGS: Record<MockDifficulty, string> = {
  basic: '我们开始吧，题目不难，你按自己的思路讲清就行，卡住了我会提示。',
  standard: '这次按真实面试的节奏走：我先问，你答完我会挑一个点继续问，最后留时间给你反问。',
  stress: '这次我会问得比较紧，也可能会质疑你的说法，不用紧张，按你知道的说清楚就可以。',
};

export function openingLine(difficulty: MockDifficulty): string {
  return OPENINGS[difficulty] || OPENINGS.standard;
}

/** 结束反馈话术：先给结论，再给一条可执行的下一步（不要空泛的「继续保持」）。 */
const CLOSINGS: Record<MockDifficulty, string> = {
  basic: '就到这里。把刚才答得含糊的两道题各写一遍要点，下次先讲结论再补细节。',
  standard: '就到这里。挑报告中「证据不足」的那一题，用 STAR 重新组织一遍再来一轮。',
  stress: '就到这里。压力部分不用在意语速，重点是把被质疑的那个数字和口径讲清楚。',
};

export function closingLine(difficulty: MockDifficulty): string {
  return CLOSINGS[difficulty] || CLOSINGS.standard;
}

/**
 * 压力阶段规则：拼到追问提示词后面。
 * 只在难度=stress 时返回内容，其它难度返回空串（不改原有行为）。
 * 注意：这里**不**放宽任何安全约束——不评价人格、不施压到辱骂、不假装知道候选人不知道的事。
 */
export const STRESS_RULE = `压力阶段追加规则（本次面试难度=压力）：
- 追问可以质疑，但只质疑「事实与口径」：给出一个反例或边界条件，问他这种情况下还成立吗。
- 禁止人身评价、禁止贬低经历、禁止连续两轮只质疑不认可（真面试也有来有回）。
- 每轮仍只问一个问题，20-40 字，口语化。`;

export function stageSystemSuffix(difficulty: MockDifficulty, stage: InterviewStage): string {
  if (difficulty !== 'stress') return '';
  if (stage !== 'pressure') return '';
  return '\n' + STRESS_RULE;
}

/** 当前应处于哪个阶段：阶段二（逆推/深挖）在 stress 下进入压力阶段。 */
export function stageForPhase(difficulty: MockDifficulty, phase: 1 | 2): InterviewStage {
  if (phase === 1) return 'qa';
  return difficulty === 'stress' ? 'pressure' : 'qa';
}
