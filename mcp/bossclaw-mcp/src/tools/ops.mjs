// src/tools/ops.mjs —— 外部可控通道：状态读取 / 核心操作 / 日志 / 配置
//
// 全部通过 electron/control-bridge.cjs 的 HTTP 通道（/state、/action）与主程序通信，
// 不直接读写 userData、不触碰渲染层内部状态。应用侧动作白名单见
// desktop-app/src/lib/controlRuntime.ts 的 handlers（未知动作会被它拒绝）。
//
// 破坏性工具（真实发送 / 改执行模式）带 destructive 注解，并在 handler 外层统一要求
// 显式 confirm:true —— 见 src/tools/index.mjs 的 wrapTools()。

import { controlCall } from '../context.mjs';
import { str, num, bool, arr, obj, enumStr, READ_ONLY, WRITE_LOCAL, DESTRUCTIVE } from '../schema.mjs';
import { toolError, toolOk } from '../validate.mjs';

/** 控制桥不可用时的统一提示（与 context.mjs controlCall 的 unavailable 语义一致） */
const BRIDGE_HINT =
  '控制桥未开启：先调用 bossclaw_app_start（会以 BOSSCLAW_CONTROL=1 启动应用），或手动以 BOSSCLAW_CONTROL=1 启动应用。';

const LOG_LEVELS = ['info', 'warn', 'error', 'success', 'stage'];
const STATE_LOG_TAIL = 20; // /state 只暴露最近 20 条运行日志 / 聊天日志（controlRuntime.ts:163-164）

/** 桥层失败 → 统一错误结构 */
function bridgeFailure(res) {
  return toolError('BRIDGE_UNAVAILABLE', res?.error || '控制桥请求失败', {
    unavailable: !!res?.unavailable,
    status: typeof res?.status === 'number' ? res.status : null,
    hint: BRIDGE_HINT,
  });
}

/** 渲染层返回 applied:false（应用主动拒绝）→ 统一错误结构 */
function refused(res, action) {
  const body = res?.data;
  if (body && body.applied === false) {
    return toolError('APP_REFUSED', body.message || `应用拒绝了动作 ${action}`, {
      action,
      next: body.next ?? null,
    });
  }
  return null;
}

function pickLogs(list, level, limit) {
  const all = Array.isArray(list) ? list.filter((e) => e && typeof e === 'object') : [];
  const byLevel = level ? all.filter((e) => String(e.level) === level) : all;
  const items = byLevel.slice(-limit);
  return { matched: byLevel.length, visible: all.length, items, truncated: byLevel.length > items.length };
}

/** 可由 MCP 更新的配置字段（白名单）。上限依据：limits.ts 的 SAFETY_LIMITS */
const PATCHABLE = {
  maxActionsPerMinute: num('每分钟最大动作数（安全上限 8）', { type: 'integer', minimum: 1, maximum: 8 }),
  betweenJobsSeconds: num('两次投递之间的间隔秒数（安全下限 15）', { type: 'integer', minimum: 15, maximum: 3600 }),
  attachmentDelaySeconds: num('发送附件后的等待秒数', { type: 'integer', minimum: 0, maximum: 600 }),
  analysisConcurrency: num('AI 分析并发数', { type: 'integer', minimum: 1, maximum: 8 }),
  listAutoScroll: bool('岗位列表自动滚动'),
  collectSpeedMs: num('采集节流间隔毫秒', { type: 'integer', minimum: 200, maximum: 10000 }),
  maxJobsPerRun: num('单次运行最多处理岗位数', { type: 'integer', minimum: 1, maximum: 100 }),
  chatWatch: obj({ replyUnmatched: bool('对未匹配的 HR 回复也自动回') }, []),
  executionMode: enumStr('执行模式（受保护，仅能由用户在应用设置页切换）', ['auto', 'review']),
};

/** 受保护的配置字段：schema 允许出现（好给出明确错误码），但拒绝落地 */
const PROTECTED_FIELDS = new Set(['executionMode']);

export function createOpsTools({ call = controlCall } = {}) {
  if (typeof call !== 'function') throw new TypeError('createOpsTools({ call }) 需要一个 call(method, path, body, timeoutMs) 函数');

  const getState = () => call('GET', '/state', undefined, 15000);
  const act = (action, params) => call('POST', '/action', { action, params: params ?? {} }, 30000);

  /** 读跟聊监听态：/state 快照没有 watchRunning 字段，只能调 autochatWatch（只读分支） */
  async function readWatch() {
    const res = await act('autochatWatch', {});
    if (!res?.ok) return { watchRunning: null, error: res?.error || '读取跟聊监听状态失败' };
    const body = res.data ?? {};
    if (body.applied === false) return { watchRunning: null, error: body.message || '读取跟聊监听状态失败' };
    return { watchRunning: body.next?.watchRunning ?? null, error: null };
  }

  const tools = [
    // ===== 一、读取当前状态 =====
    {
      name: 'bossclaw_state',
      title: '读取当前状态',
      description:
        '读取运行中应用的实时状态：登录态、引擎状态、运行中任务（投递 / 跟聊监听）、队列长度、最近错误。只读，无副作用。',
      annotations: READ_ONLY,
      inputSchema: obj(
        {
          includeLogs: bool('是否附带最近运行日志（默认 true）', { default: true }),
          logLimit: num('附带日志条数（1-20；/state 快照只暴露最近 20 条）', {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            default: 10,
          }),
          logLevel: enumStr('只看指定 level 的日志', ['info', 'warn', 'error', 'success']),
        },
        [],
      ),
      handler: async (args) => {
        const res = await getState();
        if (!res?.ok) return bridgeFailure(res);
        const state = res.data?.state ?? {};
        const app = state.app ?? {};
        const data = state.data ?? {};
        const auto = state.autochat ?? {};
        const cfg = state.settings?.config ?? {};
        const watch = await readWatch();

        const includeLogs = args.includeLogs !== false;
        const logLimit = Number(args.logLimit) || 10;
        const logLevel = args.logLevel;
        const runLogs = includeLogs ? pickLogs(data.logs?.tail, logLevel, logLimit) : null;
        const errors = includeLogs ? pickLogs(data.logs?.tail, 'error', logLimit) : null;
        const schedules = Array.isArray(state.schedule?.entries) ? state.schedule.entries : [];

        const summary = {
          at: state.at ?? null,
          login: {
            bossLoggedIn: !!app.bossLoggedIn,
            engineStatus: app.engineStatus ?? null,
            bridgeStatus: app.bridgeStatus ?? null,
          },
          runtime: {
            activeRoute: app.activeRoute ?? null,
            currentAction: app.currentAction ?? null,
            autoAssist: !!app.autoAssist,
            pausedUntil: app.pausedUntil ?? null,
            pauseRemainMin: app.pauseRemainMin ?? null,
            engineMode: state.engine?.engineMode ?? null,
          },
          tasks: {
            deliveryRunning: !!auto.chatRunning,
            activeChatId: auto.activeChatId ?? null,
            progress: auto.progress ?? null,
            watchRunning: watch.watchRunning,
            watchError: watch.error,
          },
          queue: {
            pendingTotal: data.pendingTotal ?? 0,
            pendingByStatus: data.pendingCounts ?? {},
            taskRunByStatus: data.taskRunCounts ?? {},
            scheduleTotal: schedules.length,
            scheduleEnabled: schedules.filter((e) => !!e?.enabled).length,
          },
          recentErrors: errors ? errors.items : null,
          logs: runLogs
            ? { count: data.logs?.count ?? 0, level: logLevel ?? null, matched: runLogs.matched, truncated: runLogs.truncated, items: runLogs.items }
            : null,
          counts: { logs: data.logs?.count ?? 0, chatLogs: data.chatLogs?.count ?? 0 },
          config: {
            executionMode: cfg.executionMode ?? null,
            maxActionsPerMinute: cfg.maxActionsPerMinute ?? null,
            betweenJobsSeconds: cfg.betweenJobsSeconds ?? null,
            chatWatch: cfg.chatWatch ?? null,
            pausedUntil: cfg.pausedUntil ?? null,
          },
          safetyLimits: state.settings?.safetyLimits ?? null,
        };

        const running = summary.tasks.deliveryRunning ? '投递运行中' : '投递未运行';
        const watching = watch.watchRunning === null ? '监听态未知' : watch.watchRunning ? '跟聊监听运行中' : '跟聊监听未运行';
        const text = `${app.bossLoggedIn ? '已登录' : '未登录'}｜${running}｜${watching}｜队列 ${summary.queue.pendingTotal} 条｜执行模式 ${summary.config.executionMode ?? '未知'}`;
        return toolOk(text, { state: summary });
      },
    },

    // ===== 二、触发核心操作 =====
    {
      name: 'bossclaw_delivery_start',
      title: '开始批量投递',
      description:
        '开始后台自动沟通（真实发送招呼语，持续处理待投递队列）。破坏性操作，必须传 confirm:true；应用侧还要求 executionMode 为 auto 且不在冷却期，否则返回 APP_REFUSED。',
      annotations: DESTRUCTIVE,
      destructive: true,
      inputSchema: obj(
        {
          platforms: arr('限定平台（不传=全部已启用平台）', enumStr('平台', ['boss', 'liepin', 'zhaopin', 'job51']), {
            minItems: 1,
            maxItems: 4,
          }),
          maxCount: num('本次最多处理多少个岗位', { type: 'integer', minimum: 1, maximum: 200 }),
          confirm: bool('破坏性操作确认，必须为 true 才会真正发送'),
        },
        [],
      ),
      handler: async (args) => {
        const params = {};
        if (args.platforms) params.platforms = args.platforms;
        if (args.maxCount != null) params.maxCount = args.maxCount;
        const res = await act('autochatStart', params);
        if (!res?.ok) return bridgeFailure(res);
        const bad = refused(res, 'autochatStart');
        if (bad) return bad;
        const body = res.data ?? {};
        return toolOk(body.message || '后台自动沟通已启动', { applied: true, message: body.message ?? null, next: body.next ?? null });
      },
    },
    {
      name: 'bossclaw_delivery_stop',
      title: '停止批量投递',
      description: '停止后台自动沟通（不影响已投递记录与跟聊监听）。幂等：未在运行时同样返回成功。',
      annotations: WRITE_LOCAL,
      inputSchema: obj({}, []),
      handler: async () => {
        const res = await act('autochatStop', {});
        if (!res?.ok) return bridgeFailure(res);
        const bad = refused(res, 'autochatStop');
        if (bad) return bad;
        const body = res.data ?? {};
        return toolOk(body.message || '已停止后台自动沟通', { applied: true, message: body.message ?? null, next: body.next ?? null });
      },
    },
    {
      name: 'bossclaw_autochat_watch',
      title: '跟聊监听开关',
      description:
        '读取或切换 AI 跟聊监听（常驻巡检 HR 回复并自动回）。on=on 为破坏性操作（会真实自动回复），必须 confirm:true；on=status 只读。',
      annotations: DESTRUCTIVE,
      // 只有「开启监听」是破坏性的；查状态 / 关闭不需要 confirm
      requiresConfirm: (args) => String(args.on ?? 'status') === 'on',
      inputSchema: obj(
        {
          on: enumStr('status=只读查询；on=开启监听；off=关闭监听', ['status', 'on', 'off']),
          confirm: bool('开启监听（真实自动回复）时必须为 true'),
        },
        [],
      ),
      handler: async (args) => {
        const want = String(args.on ?? 'status');
        if (want === 'status') {
          const w = await readWatch();
          if (w.watchRunning === null) return toolError('APP_REFUSED', w.error || '读取跟聊监听状态失败', { action: 'autochatWatch' });
          return toolOk(w.watchRunning ? '跟聊监听运行中' : '跟聊监听未运行', { watchRunning: w.watchRunning });
        }
        const res = await act('autochatWatch', { on: want === 'on' });
        if (!res?.ok) return bridgeFailure(res);
        const bad = refused(res, 'autochatWatch');
        if (bad) return bad;
        const body = res.data ?? {};
        return toolOk(body.message || (want === 'on' ? '已开启跟聊监听' : '已关闭跟聊监听'), {
          applied: true,
          message: body.message ?? null,
          next: body.next ?? null,
        });
      },
    },
    {
      name: 'bossclaw_patrol',
      title: '触发一次巡检',
      description: '触发一次引擎巡检：探测 camoufox / cloak 两个浏览器引擎的可用性，并回报当前队列与冷却状态。只探测，不发送。',
      annotations: READ_ONLY,
      inputSchema: obj({}, []),
      handler: async () => {
        const res = await act('engineStatus', {});
        if (!res?.ok) return bridgeFailure(res);
        const bad = refused(res, 'engineStatus');
        if (bad) return bad;
        const engines = res.data?.next ?? {};
        const st = await getState();
        const queue = st?.ok
          ? {
              pendingTotal: st.data?.state?.data?.pendingTotal ?? 0,
              pendingByStatus: st.data?.state?.data?.pendingCounts ?? {},
              pausedUntil: st.data?.state?.app?.pausedUntil ?? null,
              executionMode: st.data?.state?.settings?.config?.executionMode ?? null,
            }
          : null;
        const parts = Object.entries(engines).map(([k, v]) => `${k}=${v?.available ?? v?.ok ?? JSON.stringify(v)}`);
        return toolOk(`巡检完成：${parts.join('，') || '无引擎结果'}`, { engines, queue, patrolAt: Date.now() });
      },
    },
    {
      name: 'bossclaw_collect_trigger',
      title: '触发一次采集',
      description:
        '触发一次岗位列表采集。控制桥没有专用采集动作（见 README「缺口」），这里通过 uiClick 点击工作台「采集 / 隐身采集 / 搜索采集」按钮尽力触发；需要应用停在工作台页且按钮可见，否则返回 UI_TARGET_NOT_FOUND。',
      annotations: WRITE_LOCAL,
      inputSchema: obj(
        {
          label: str('按钮文案提示（默认「采集」，子串匹配）', { minLength: 1, maxLength: 20 }),
        },
        [],
      ),
      handler: async (args) => {
        const label = String(args.label || '采集');
        const res = await act('uiClick', { scope: 'app', label, index: 0 });
        if (!res?.ok) return bridgeFailure(res);
        const body = res.data ?? {};
        if (body.applied === false) {
          return toolError('UI_TARGET_NOT_FOUND', body.message || `未找到可点击的「${label}」按钮`, {
            action: 'uiClick',
            label,
            hint: '请确认应用停在工作台页且采集按钮可见（采集 N 平台 / 隐身采集 / 搜索采集），或由用户在界面点击采集。',
          });
        }
        const st = await getState();
        const queue = st?.ok
          ? { pendingTotal: st.data?.state?.data?.pendingTotal ?? 0, currentAction: st.data?.state?.app?.currentAction ?? null }
          : null;
        return toolOk(body.message || `已点击「${label}」`, { clicked: true, message: body.message ?? null, queue });
      },
    },

    // ===== 三、获取日志 =====
    {
      name: 'bossclaw_logs',
      title: '获取最近日志',
      description:
        '读取最近 N 条运行日志（run）或聊天日志（chat）。控制桥快照只暴露最近 20 条运行日志，需要更多请用 chat 源或直接读应用内日志面板。',
      annotations: READ_ONLY,
      inputSchema: obj(
        {
          source: enumStr('日志来源', ['run', 'chat', 'both']),
          limit: num('返回条数（1-500）', { type: 'integer', minimum: 1, maximum: 500, default: 50 }),
          level: enumStr('按 level 过滤', LOG_LEVELS),
        },
        [],
      ),
      handler: async (args) => {
        const source = String(args.source || 'run');
        const limit = Number(args.limit) || 50;
        const level = args.level;
        const out = { source, level: level ?? null, limit };

        if (source === 'run' || source === 'both') {
          const res = await getState();
          if (!res?.ok) return bridgeFailure(res);
          const data = res.data?.state?.data ?? {};
          const picked = pickLogs(data.logs?.tail, level, Math.min(limit, STATE_LOG_TAIL));
          out.run = {
            total: data.logs?.count ?? 0,
            matched: picked.matched,
            items: picked.items,
            // 注意：通道上限，不是调用方参数错
            cappedBy: STATE_LOG_TAIL,
            note: (data.logs?.count ?? 0) > STATE_LOG_TAIL ? `控制桥 /state 只带最近 ${STATE_LOG_TAIL} 条运行日志` : null,
          };
        }
        if (source === 'chat' || source === 'both') {
          const res = await act('appDataFull', { sections: ['chatLogs'], maxLogs: limit });
          if (!res?.ok) return bridgeFailure(res);
          const bad = refused(res, 'appDataFull');
          if (bad) return bad;
          const body = res.data?.next ?? {};
          const items = body.sections?.chatLogs?.items ?? [];
          const picked = pickLogs(items, level, limit);
          out.chat = {
            total: body.counts?.chatLogs ?? items.length,
            matched: picked.matched,
            items: picked.items,
            truncated: picked.truncated,
          };
        }

        const bits = [];
        if (out.run) bits.push(`运行日志 ${out.run.matched}/${out.run.total}`);
        if (out.chat) bits.push(`聊天日志 ${out.chat.matched}/${out.chat.total}`);
        return toolOk(`${bits.join('｜')}${level ? `（level=${level}）` : ''}`, out);
      },
    },

    // ===== 四、查询与更新配置 =====
    {
      name: 'bossclaw_config_get',
      title: '读取配置',
      description: '读取应用当前 settings.config（apiKey 已由桥掩码），并列出 MCP 允许更新的白名单字段与受保护字段。只读。',
      annotations: READ_ONLY,
      inputSchema: obj(
        {
          keys: arr('只返回这些字段（不传=全部）', str('字段名', { minLength: 1, maxLength: 64 }), { maxItems: 64 }),
        },
        [],
      ),
      handler: async (args) => {
        const res = await getState();
        if (!res?.ok) return bridgeFailure(res);
        const cfg = res.data?.state?.settings?.config ?? {};
        let config = cfg;
        if (Array.isArray(args.keys) && args.keys.length) {
          config = {};
          for (const k of args.keys) config[k] = Object.prototype.hasOwnProperty.call(cfg, k) ? cfg[k] : null;
        }
        return toolOk(`配置 ${Object.keys(config).length} 个字段`, {
          config,
          patchable: Object.keys(PATCHABLE),
          protected: [...PROTECTED_FIELDS],
          safetyLimits: res.data?.state?.settings?.safetyLimits ?? null,
        });
      },
    },
    {
      name: 'bossclaw_config_update',
      title: '更新配置（白名单）',
      description:
        '按白名单更新配置字段：maxActionsPerMinute(≤8)、betweenJobsSeconds(≥15)、attachmentDelaySeconds、analysisConcurrency、listAutoScroll、collectSpeedMs、maxJobsPerRun、chatWatch.replyUnmatched。executionMode 受保护：即使带 confirm 也只返回 CONFIG_FIELD_PROTECTED（只能由用户在应用设置页切换）。',
      annotations: DESTRUCTIVE,
      // executionMode 是破坏性字段：出现即要求 confirm（随后仍会被 PROTECTED 拦下）
      requiresConfirm: (args) => {
        const patch = args?.patch;
        return !!patch && typeof patch === 'object' && Object.prototype.hasOwnProperty.call(patch, 'executionMode');
      },
      inputSchema: obj(
        {
          patch: obj(PATCHABLE, [], { minProperties: 1 }),
          confirm: bool('修改 executionMode 等破坏性字段时必须为 true'),
        },
        ['patch'],
      ),
      handler: async (args) => {
        const patch = { ...(args.patch ?? {}) };
        const keys = Object.keys(patch);
        if (!keys.length) {
          return toolError('INVALID_ARGS', 'patch 至少包含一个可修改字段', { allowed: Object.keys(PATCHABLE) });
        }
        const protectedKeys = keys.filter((k) => PROTECTED_FIELDS.has(k));
        if (protectedKeys.length) {
          return toolError('CONFIG_FIELD_PROTECTED', `字段 ${protectedKeys.join(', ')} 不允许经 MCP 修改`, {
            fields: protectedKeys,
            hint: 'executionMode 只能由用户在应用设置页「执行模式」中切换（controlRuntime 的 CONFIG_DENY 亦会跳过该字段）。',
            allowed: Object.keys(PATCHABLE).filter((k) => !PROTECTED_FIELDS.has(k)),
          });
        }
        if (patch.chatWatch) {
          const st = await getState();
          if (!st?.ok) return bridgeFailure(st);
          const current = st.data?.state?.settings?.config?.chatWatch;
          patch.chatWatch = { ...(current && typeof current === 'object' ? current : {}), ...patch.chatWatch };
        }
        const res = await act('patchConfig', { patch });
        if (!res?.ok) return bridgeFailure(res);
        const body = res.data ?? {};
        if (body.applied === false) {
          return toolError('APP_REFUSED', body.message || '应用拒绝了配置更新', {
            action: 'patchConfig',
            skipped: body.next?.skipped ?? [],
            keys,
          });
        }
        return toolOk(body.message || `已更新 ${keys.join(', ')}`, {
          applied: true,
          message: body.message ?? null,
          previous: body.previous ?? null,
          next: body.next ?? null,
        });
      },
    },
  ];

  return tools;
}

/** 默认实例：走真实控制桥 */
export const opsTools = createOpsTools();
