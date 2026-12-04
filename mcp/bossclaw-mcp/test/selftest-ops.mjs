// test/selftest-ops.mjs —— 外部可控通道的纯函数自检（不依赖 Electron / 控制桥）
//
// 分层：
//   1) validateArgs：纯 JSON Schema 子集校验
//   2) createOpsTools({ call: mock })：工具 handler 与 mock 桥交互
//   3) wrapTool：schema 校验 → confirm 门禁 → 异常兜底 → 统一错误结构
//
// 用法：node test/selftest-ops.mjs   （退出码 0 = 全绿）

import { createOpsTools } from '../src/tools/ops.mjs';
import { createControlTools } from '../src/tools/control.mjs';
import { wrapTool, validateTools, allTools } from '../src/tools/index.mjs';
import { validateArgs } from '../src/validate.mjs';

let pass = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) pass += 1;
  else failures.push(`✗ ${name}${extra ? ` —— ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`);
}

// ---------------------------------------------------------------------------
// 假桥：只用内存数据，完全不联网
// ---------------------------------------------------------------------------
const RUN_LOGS = [
  { time: 't1', level: 'info', msg: '采集开始' },
  { time: 't2', level: 'error', msg: '网络错误' },
  { time: 't3', level: 'success', msg: '采集完成' },
];
const CHAT_LOGS = [
  { id: 'c1', time: 't1', level: 'info', stage: 'greet', msg: '发送招呼语' },
  { id: 'c2', time: 't2', level: 'error', msg: 'HR 未回复' },
  { id: 'c3', time: 't3', level: 'stage', stage: 'reply', msg: '巡检一次' },
];
const STATE = {
  at: 1700000000000,
  app: { bossLoggedIn: true, engineStatus: 'ok', bridgeStatus: 'ok', activeRoute: 'workbench', currentAction: 'collect', autoAssist: true, pausedUntil: null, pauseRemainMin: 0 },
  settings: {
    config: { executionMode: 'review', maxActionsPerMinute: 6, betweenJobsSeconds: 20, chatWatch: { replyUnmatched: true }, model: { apiKey: 'sk-***' } },
    safetyLimits: { MAX_ACTIONS_PER_MINUTE: 8 },
  },
  data: {
    pendingTotal: 12,
    pendingCounts: { queued: 10, sent: 2 },
    taskRunCounts: { done: 3 },
    logs: { count: 40, tail: RUN_LOGS },
    chatLogs: { count: CHAT_LOGS.length, tail: CHAT_LOGS },
  },
  schedule: { entries: [{ id: 's1', enabled: true }, { id: 's2', enabled: false }] },
  autochat: { chatRunning: false, activeChatId: null, progress: null },
  engine: { engineMode: 'camoufox' },
};

function makeMock(overrides = {}) {
  const calls = [];
  const call = async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === 'GET' && path === '/state') return { ok: true, status: 200, data: { ok: true, state: STATE } };
    if (method === 'POST' && path === '/action') {
      const action = body?.action;
      const params = body?.params ?? {};
      if (overrides[action]) return overrides[action](params, calls);
      switch (action) {
        case 'autochatWatch':
          if (params.on === undefined) return { ok: true, status: 200, data: { applied: true, message: '跟聊监听运行中', next: { watchRunning: true } } };
          return { ok: true, status: 200, data: { applied: true, message: params.on ? '已开启 AI 跟聊监听' : '已关闭 AI 跟聊监听', next: { watchRunning: !!params.on } } };
        case 'autochatStart':
          return { ok: true, status: 200, data: { applied: true, message: '后台自动沟通已启动', next: { chatRunning: true } } };
        case 'autochatStop':
          return { ok: true, status: 200, data: { applied: true, message: '已停止自动沟通', next: { chatRunning: false } } };
        case 'engineStatus':
          return { ok: true, status: 200, data: { applied: true, message: '引擎探测完成', next: { camoufox: { available: true }, cloak: { available: false } } } };
        case 'patchConfig':
          return { ok: true, status: 200, data: { applied: true, message: `已修改 ${Object.keys(params.patch || {}).join(', ')}`, previous: { maxActionsPerMinute: 6 }, next: params.patch } };
        case 'appDataFull':
          return { ok: true, status: 200, data: { applied: true, next: { sections: { chatLogs: { items: CHAT_LOGS } }, counts: { chatLogs: CHAT_LOGS.length } } } };
        case 'uiClick':
          return { ok: true, status: 200, data: { applied: false, message: 'uiClick 未匹配到元素：采集' } };
        default:
          return { ok: true, status: 200, data: { applied: true, message: `mock ${action}` } };
      }
    }
    return { ok: false, status: 404, error: 'not found' };
  };
  return { call, calls };
}

function build(overrides) {
  const mock = makeMock(overrides);
  const tools = createOpsTools({ call: mock.call }).map(wrapTool);
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  return { mock, tools, byName };
}

const isUnifiedError = (r) =>
  !!r && r.isError === true && r.data && r.data.ok === false && r.data.error && typeof r.data.error.code === 'string' && typeof r.data.error.message === 'string' && r.data.error.message.length > 0;

/** 断言一次调用的统一错误结构 + 错误码 */
function expectError(name, result, code) {
  check(`${name} 返回统一错误结构`, isUnifiedError(result), result?.data ?? result);
  if (code) check(`${name} error.code = ${code}`, result?.data?.error?.code === code, result?.data?.error?.code);
}

// ===========================================================================
// 1) validateArgs 纯函数层
// ===========================================================================
{
  const schema = {
    type: 'object',
    properties: { n: { type: 'integer', minimum: 1, maximum: 8 }, s: { type: 'string', enum: ['a', 'b'] } },
    required: ['n'],
    additionalProperties: false,
  };
  check('validateArgs 合法入参通过', validateArgs(schema, { n: 3, s: 'a' }).ok === true);
  const missing = validateArgs(schema, {});
  check('validateArgs 缺必填被拒', !missing.ok && missing.errors.some((e) => e.path === 'arguments.n' && e.message.includes('必填')));
  const badType = validateArgs(schema, { n: '3' });
  check('validateArgs 类型错被拒', !badType.ok && badType.errors.some((e) => e.message.includes('integer')));
  const badRange = validateArgs(schema, { n: 99 });
  check('validateArgs 超上限被拒', !badRange.ok && badRange.errors.some((e) => e.message.includes('大于 8')));
  const badEnum = validateArgs(schema, { n: 1, s: 'c' });
  check('validateArgs 枚举外被拒', !badEnum.ok && badEnum.errors.some((e) => e.path === 'arguments.s'));
  const extra = validateArgs(schema, { n: 1, x: 1 });
  check('validateArgs 多余字段被拒（additionalProperties:false）', !extra.ok && extra.errors.some((e) => e.path === 'arguments.x'));
  const arrSchema = { type: 'object', properties: { list: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2 } }, additionalProperties: false };
  check('validateArgs 空数组被拒', !validateArgs(arrSchema, { list: [] }).ok);
  check('validateArgs 数组元素类型错被拒', !validateArgs(arrSchema, { list: ['a', 2] }).ok);
}

// ===========================================================================
// 2.a) schema 拒绝非法入参
// ===========================================================================
{
  const { byName, mock } = build();
  const cases = [
    ['bossclaw_logs limit=0', 'bossclaw_logs', { limit: 0 }],
    ['bossclaw_logs limit 超上限', 'bossclaw_logs', { limit: 501 }],
    ['bossclaw_logs limit 非整数', 'bossclaw_logs', { limit: 1.5 }],
    ['bossclaw_logs limit 字符串', 'bossclaw_logs', { limit: '20' }],
    ['bossclaw_logs source 非法', 'bossclaw_logs', { source: 'system' }],
    ['bossclaw_logs level 非法', 'bossclaw_logs', { level: 'debug' }],
    ['bossclaw_logs 多余字段', 'bossclaw_logs', { limit: 5, foo: 1 }],
    ['bossclaw_delivery_start platforms 非法', 'bossclaw_delivery_start', { platforms: ['linkedin'], confirm: true }],
    ['bossclaw_delivery_start maxCount 超范围', 'bossclaw_delivery_start', { maxCount: 999, confirm: true }],
    ['bossclaw_delivery_start confirm 非布尔', 'bossclaw_delivery_start', { confirm: 'yes' }],
    ['bossclaw_autochat_watch on 非法', 'bossclaw_autochat_watch', { on: 'start' }],
    ['bossclaw_collect_trigger label 空串', 'bossclaw_collect_trigger', { label: '' }],
    ['bossclaw_config_update 缺 patch', 'bossclaw_config_update', {}],
    ['bossclaw_config_update patch 空对象', 'bossclaw_config_update', { patch: {} }],
    ['bossclaw_config_update 白名单外字段', 'bossclaw_config_update', { patch: { maxDailySent: 100 } }],
    ['bossclaw_config_update 超安全上限', 'bossclaw_config_update', { patch: { maxActionsPerMinute: 99 } }],
    ['bossclaw_config_update 低于安全下限', 'bossclaw_config_update', { patch: { betweenJobsSeconds: 3 } }],
    ['bossclaw_config_update executionMode 非法值', 'bossclaw_config_update', { patch: { executionMode: 'turbo' } }],
    ['bossclaw_config_get keys 非数组', 'bossclaw_config_get', { keys: 'executionMode' }],
    ['bossclaw_state logLimit 越界', 'bossclaw_state', { logLimit: 21 }],
  ];
  for (const [name, toolName, args] of cases) {
    const r = await byName[toolName].handler(args);
    expectError(name, r, 'INVALID_ARGS');
  }
  check('非法入参一次都没打到控制桥', mock.calls.length === 0, mock.calls);
}

// ===========================================================================
// 2.b) 缺 confirm 被拒（且不执行）
// ===========================================================================
{
  const { byName, mock } = build();
  let r = await byName.bossclaw_delivery_start.handler({});
  expectError('bossclaw_delivery_start 缺 confirm', r, 'CONFIRM_REQUIRED');
  r = await byName.bossclaw_delivery_start.handler({ confirm: false });
  expectError('bossclaw_delivery_start confirm:false', r, 'CONFIRM_REQUIRED');
  r = await byName.bossclaw_delivery_start.handler({ platforms: ['boss'], confirm: false });
  expectError('bossclaw_delivery_start 带平台但 confirm:false', r, 'CONFIRM_REQUIRED');
  check('缺 confirm 未触发 autochatStart', mock.calls.length === 0, mock.calls);

  r = await byName.bossclaw_autochat_watch.handler({ on: 'on' });
  expectError('autochat_watch 开监听缺 confirm', r, 'CONFIRM_REQUIRED');
  check('开监听缺 confirm 未触发动作', mock.calls.length === 0, mock.calls);

  r = await byName.bossclaw_config_update.handler({ patch: { executionMode: 'auto' } });
  expectError('config_update 改 executionMode 缺 confirm', r, 'CONFIRM_REQUIRED');
  check('改 executionMode 缺 confirm 未触发 patchConfig', mock.calls.length === 0, mock.calls);

  // 带 confirm 后：仍被受保护字段拦下，且不落地
  r = await byName.bossclaw_config_update.handler({ patch: { executionMode: 'auto' }, confirm: true });
  expectError('config_update 带 confirm 改 executionMode', r, 'CONFIG_FIELD_PROTECTED');
  check('受保护字段未触发 patchConfig', mock.calls.length === 0, mock.calls);

  // 非破坏性路径不需要 confirm
  r = await byName.bossclaw_autochat_watch.handler({ on: 'off' });
  check('autochat_watch off 不需 confirm 且成功', r.isError === false && r.data.ok === true, r.data);
  r = await byName.bossclaw_autochat_watch.handler({});
  check('autochat_watch 缺 on 默认查状态', r.data.ok === true && r.data.watchRunning === true, r.data);
  check('autochat_watch 两次调用都打到桥', mock.calls.length === 2, mock.calls.length);

  // 补 confirm 后正常执行
  const b2 = build();
  r = await b2.byName.bossclaw_delivery_start.handler({ platforms: ['boss'], maxCount: 5, confirm: true });
  check('带 confirm 的投递成功', r.isError === false && r.data.ok === true, r.data);
  const startCall = b2.mock.calls.find((c) => c.body?.action === 'autochatStart');
  check('投递参数透传到 autochatStart', !!startCall && startCall.body.params.platforms[0] === 'boss' && startCall.body.params.maxCount === 5, startCall?.body);
  check('confirm 字段未透传给应用', !!startCall && !('confirm' in startCall.body.params), startCall?.body);

  // 通用逃生口 bossclaw_app_action 同样受门禁：发送类动作缺 confirm 必须被拦
  const ctlCalls = [];
  const ctlCall = async (method, path, body) => {
    ctlCalls.push({ method, path, body });
    return { ok: true, status: 200, data: { applied: true, message: 'mock ' + (body && body.action), next: {} } };
  };
  const ctl = Object.fromEntries(createControlTools({ call: ctlCall }).map((t) => [t.name, wrapTool(t)]));
  const b3 = { byName: ctl, mock: { calls: ctlCalls } };
  r = await b3.byName.bossclaw_app_action.handler({ action: 'deliverySendNow', params: { greeting: 'hi' } });
  expectError('app_action deliverySendNow 缺 confirm', r, 'CONFIRM_REQUIRED');
  r = await b3.byName.bossclaw_app_action.handler({ action: 'autochatStep', params: {} });
  expectError('app_action autochatStep 缺 confirm', r, 'CONFIRM_REQUIRED');
  r = await b3.byName.bossclaw_app_action.handler({ action: 'pendingApprove', params: { id: 'p1' } });
  expectError('app_action pendingApprove 缺 confirm', r, 'CONFIRM_REQUIRED');
  r = await b3.byName.bossclaw_app_action.handler({ action: 'autochatWatch', params: { on: true } });
  expectError('app_action autochatWatch on=true 缺 confirm', r, 'CONFIRM_REQUIRED');
  check('app_action 发送类动作缺 confirm 一次都没打到桥', b3.mock.calls.length === 0, b3.mock.calls);

  r = await b3.byName.bossclaw_app_action.handler({ action: 'deliveryDraft', params: { greeting: 'hi' } });
  check('app_action deliveryDraft（不发送）不需 confirm', r.isError === false && r.data.ok === true, r.data);
  r = await b3.byName.bossclaw_app_action.handler({ action: 'autochatWatch', params: { on: false } });
  check('app_action autochatWatch on=false 不需 confirm', r.isError === false, r.data);

  r = await b3.byName.bossclaw_app_action.handler({ action: 'deliverySendNow', params: { greeting: 'hi' }, confirm: true });
  check('app_action 带 confirm 的发送成功', r.isError === false && r.data.ok === true, r.data);
  const sendCall = b3.mock.calls.find((c) => c.body?.action === 'deliverySendNow');
  check('app_action 带 confirm 后动作已下发', !!sendCall && sendCall.body.params.greeting === 'hi', sendCall?.body);
  check('app_action confirm 未混入 params', !!sendCall && !('confirm' in sendCall.body.params), sendCall?.body);
}

// ===========================================================================
// 2.c) 错误结构统一（桥不可用 / 应用拒绝 / handler 抛异常 / 兼容旧 fail）
// ===========================================================================
{
  const { byName } = build({
    autochatStart: () => ({ ok: true, status: 200, data: { applied: false, message: '全自动未开启（executionMode 为 review）' } }),
  });
  let r = await byName.bossclaw_delivery_start.handler({ confirm: true });
  expectError('应用拒绝 → APP_REFUSED', r, 'APP_REFUSED');
  check('APP_REFUSED detail 带 action', r.data.error.detail?.action === 'autochatStart', r.data.error.detail);

  const down = build({
    autochatStop: () => ({ ok: false, status: 0, unavailable: true, error: '应用内控制桥未开启。' }),
  });
  r = await down.byName.bossclaw_delivery_stop.handler({});
  expectError('控制桥不可用 → BRIDGE_UNAVAILABLE', r, 'BRIDGE_UNAVAILABLE');
  check('BRIDGE_UNAVAILABLE 带 hint', typeof r.data.error.detail?.hint === 'string' && r.data.error.detail.hint.length > 0, r.data.error.detail);

  const httpErr = build({ engineStatus: () => ({ ok: false, status: 500, error: '内部错误' }) });
  r = await httpErr.byName.bossclaw_patrol.handler({});
  expectError('桥返回 500 → BRIDGE_UNAVAILABLE', r, 'BRIDGE_UNAVAILABLE');

  // handler 抛异常 → TOOL_ERROR（不向上冒泡）
  const boom = wrapTool({ name: 'bossclaw_boom', description: '测试用工具：handler 直接抛异常，验证兜底', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, handler: () => { throw new Error('炸了'); } });
  r = await boom.handler({});
  expectError('handler 抛异常 → TOOL_ERROR', r, 'TOOL_ERROR');
  check('TOOL_ERROR 带原始异常信息', r.data.error.message.includes('炸了'), r.data.error.message);

  // 旧版 fail() 结果（isError + unavailable）→ 也归一
  const legacy = wrapTool({ name: 'bossclaw_legacy', description: '测试用工具：返回旧版 fail() 结果，验证归一', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, handler: async () => ({ text: '旧版失败文本', data: { unavailable: true }, isError: true }) });
  r = await legacy.handler({});
  expectError('旧版 fail() 结果归一为统一结构', r, 'BRIDGE_UNAVAILABLE');
  check('旧版失败文本保留在 message', r.data.error.message.includes('旧版失败文本'), r.data.error.message);

  const all = build();
  const sampleNames = ['bossclaw_state', 'bossclaw_logs', 'bossclaw_config_get', 'bossclaw_patrol'];
  for (const n of sampleNames) {
    const res = await all.byName[n].handler({});
    check(`${n} 成功结果 data.ok === true`, res.isError === false && res.data.ok === true, res.data?.ok);
  }
}

// ===========================================================================
// 2.d) 业务语义抽查（状态 / 日志 / 配置 / 巡检 / 采集缺口）
// ===========================================================================
{
  const { byName } = build();
  let r = await byName.bossclaw_state.handler({});
  const st = r.data.state;
  check('state 读到登录态', st.login.bossLoggedIn === true, st.login);
  check('state 读到队列长度', st.queue.pendingTotal === 12 && st.queue.pendingByStatus.queued === 10, st.queue);
  check('state 读到最近错误', Array.isArray(st.recentErrors) && st.recentErrors.length === 1 && st.recentErrors[0].level === 'error', st.recentErrors);
  check('state 读到跟聊监听态（走 autochatWatch 只读分支）', st.tasks.watchRunning === true, st.tasks);
  // 摘要刻意只挑安全字段，不整包透传 config：确保没有任何 model/apiKey 字段
  const stJson = JSON.stringify(st);
  check('state 摘要不含 apiKey / model 字段', !/apiKey|"model"/.test(stJson), 'no-secret');

  r = await byName.bossclaw_logs.handler({ source: 'run', limit: 2 });
  check('logs run 只取最近 2 条', r.data.run.items.length === 2 && r.data.run.items[1].msg === '采集完成', r.data.run);
  r = await byName.bossclaw_logs.handler({ source: 'run', level: 'error' });
  check('logs 按 level 过滤', r.data.run.items.length === 1 && r.data.run.items[0].msg === '网络错误', r.data.run);
  r = await byName.bossclaw_logs.handler({ source: 'chat', limit: 10 });
  check('logs chat 走 appDataFull', r.data.chat.items.length === 3 && r.data.chat.items[2].stage === 'reply', r.data.chat);
  r = await byName.bossclaw_logs.handler({ source: 'both', limit: 10 });
  check('logs both 两源都返回', !!r.data.run && !!r.data.chat, r.data);

  r = await byName.bossclaw_config_get.handler({ keys: ['executionMode', 'maxActionsPerMinute'] });
  check('config_get 按 keys 过滤', Object.keys(r.data.config).length === 2 && r.data.config.executionMode === 'review', r.data.config);
  check('config_get 列出白名单', Array.isArray(r.data.patchable) && r.data.patchable.includes('maxActionsPerMinute'), r.data.patchable);
  check('config_get 列出受保护字段', r.data.protected.includes('executionMode'), r.data.protected);

  r = await byName.bossclaw_config_update.handler({ patch: { maxActionsPerMinute: 4 } });
  check('config_update 白名单字段成功', r.data.ok === true && r.data.applied === true, r.data);

  r = await byName.bossclaw_config_update.handler({ patch: { chatWatch: { replyUnmatched: false } } });
  check('config_update 合并 chatWatch 保留原字段', r.data.next?.chatWatch?.replyUnmatched === false, r.data.next);

  r = await byName.bossclaw_patrol.handler({});
  check('patrol 返回引擎探测结果', !!r.data.engines?.camoufox && r.data.engines.camoufox.available === true, r.data.engines);

  r = await byName.bossclaw_collect_trigger.handler({});
  expectError('collect_trigger 无可用通道 → UI_TARGET_NOT_FOUND', r, 'UI_TARGET_NOT_FOUND');
  check('UI_TARGET_NOT_FOUND 给出替代说明', typeof r.data.error.detail?.hint === 'string', r.data.error.detail);
}

// ===========================================================================
// 3) tool 列表完整性
// ===========================================================================
{
  const v = validateTools();
  check('validateTools 全绿', v.ok === true, v.problems);
  check('工具总数 = 注册表长度', allTools.length === v.count, `${allTools.length} vs ${v.count}`);

  const required = [
    'bossclaw_state',
    'bossclaw_delivery_start',
    'bossclaw_delivery_stop',
    'bossclaw_autochat_watch',
    'bossclaw_patrol',
    'bossclaw_collect_trigger',
    'bossclaw_logs',
    'bossclaw_config_get',
    'bossclaw_config_update',
  ];
  const names = new Set(allTools.map((t) => t.name));
  const missing = required.filter((n) => !names.has(n));
  check('四类能力的 9 个工具全部注册', missing.length === 0, missing);

  for (const t of allTools) {
    const s = t.inputSchema;
    check(`${t.name} schema 是 object 且关闭 additionalProperties`, s?.type === 'object' && s.additionalProperties === false, s);
    check(`${t.name} 描述长度 >= 20`, typeof t.description === 'string' && t.description.length >= 20);
  }
  for (const n of required) {
    const t = allTools.find((x) => x.name === n);
    check(`${n} 有严格 schema（properties 是对象）`, !!t && t.inputSchema.properties && typeof t.inputSchema.properties === 'object');
  }

  const destructive = allTools.filter((t) => t.destructive === true || typeof t.requiresConfirm === 'function');
  check('存在破坏性工具且都声明 confirm 字段', destructive.length >= 2 && destructive.every((t) => !!t.inputSchema.properties.confirm), destructive.map((t) => t.name));
  check('delivery_start 标注 destructive', allTools.find((t) => t.name === 'bossclaw_delivery_start')?.annotations?.destructiveHint === true);

  // 只读工具不该被误标 destructive
  const readOnly = ['bossclaw_state', 'bossclaw_logs', 'bossclaw_config_get', 'bossclaw_patrol'];
  check('只读工具 destructiveHint 为 false', readOnly.every((n) => allTools.find((t) => t.name === n)?.annotations?.destructiveHint === false), readOnly);
}

// ===========================================================================
console.log(`\n通过 ${pass} 项，失败 ${failures.length} 项`);
if (failures.length) {
  console.log(failures.join('\n'));
  process.exit(1);
}
console.log('✓ selftest-ops 全绿');
