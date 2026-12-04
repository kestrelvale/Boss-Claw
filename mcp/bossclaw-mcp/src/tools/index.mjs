// src/tools/index.mjs —— 工具汇总注册
// 分组：runtime（运行控制）/ control（应用控制）/ ops（外部可控通道）/ agent（代答）。
// 只面向「控制已安装应用」，不提供任何测试/开发类能力。
import { runtimeTools } from './runtime.mjs';
import { controlTools } from './control.mjs';
import { opsTools } from './ops.mjs';
import { agentTools } from './agent.mjs';
import { validateArgs, toolError } from '../validate.mjs';

/** 未包装的原始工具（测试与文档用） */
export const RAW_TOOL_GROUPS = [
  { group: 'runtime', title: '运行控制', tools: runtimeTools },
  { group: 'control', title: '应用控制', tools: controlTools },
  { group: 'ops', title: '外部可控通道', tools: opsTools },
  { group: 'agent', title: 'agent 代答', tools: agentTools },
];

/**
 * 统一结果包装：
 *  - 成功：data.ok = true（原样保留业务字段）
 *  - 失败：{ ok:false, error:{ code, message, detail? } }
 */
export function unifyResult(result, toolName) {
  if (typeof result === 'string') return { text: result, data: { ok: true }, isError: false };
  if (!result || typeof result !== 'object') {
    return { text: String(result ?? ''), data: { ok: true }, isError: false };
  }
  if (result.isError) {
    const detail = result.data && typeof result.data === 'object' ? result.data : {};
    if (detail.error && typeof detail.error.code === 'string') return result; // 已是统一结构
    const code = detail.unavailable ? 'BRIDGE_UNAVAILABLE' : 'TOOL_ERROR';
    return toolError(code, result.text || `${toolName} 执行失败`, Object.keys(detail).length ? detail : undefined);
  }
  const data = result.data;
  if (data && typeof data === 'object' && !Array.isArray(data) && data.ok === undefined) {
    return { ...result, data: { ok: true, ...data } };
  }
  return result;
}

/**
 * 给单个工具套上「schema 校验 → confirm 门禁 → 异常兜底 → 统一结果」四层。
 * 破坏性判定：requiresConfirm(args) 优先，其次静态 destructive:true。
 */
export function wrapTool(tool) {
  const requiresConfirm = (args) =>
    typeof tool.requiresConfirm === 'function' ? !!tool.requiresConfirm(args) : tool.destructive === true;

  return {
    ...tool,
    handler: async (args = {}) => {
      const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
      const checked = validateArgs(tool.inputSchema ?? { type: 'object' }, input);
      if (!checked.ok) {
        const first = checked.errors[0];
        const detail = first ? `${first.path} ${first.message}` : '入参不合法';
        return toolError('INVALID_ARGS', `${tool.name} 入参不合法：${detail}`, { tool: tool.name, errors: checked.errors });
      }
      if (requiresConfirm(input) && input.confirm !== true) {
        return toolError('CONFIRM_REQUIRED', `${tool.name} 是破坏性操作，必须在入参中显式传 confirm:true`, {
          tool: tool.name,
          requiresConfirm: true,
        });
      }
      try {
        return unifyResult(await tool.handler(input), tool.name);
      } catch (e) {
        return toolError('TOOL_ERROR', `${tool.name} 执行异常：${e?.message || e}`, { tool: tool.name });
      }
    },
  };
}

export const TOOL_GROUPS = RAW_TOOL_GROUPS.map((g) => ({ ...g, tools: g.tools.map(wrapTool) }));

export const allTools = TOOL_GROUPS.flatMap((g) => g.tools);

/** 校验：工具名唯一且格式合法（MCP 客户端普遍要求 ^[a-zA-Z0-9_-]{1,64}$） */
export function validateTools() {
  const seen = new Set();
  const problems = [];
  for (const t of allTools) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(t.name)) problems.push(`非法工具名：${t.name}`);
    if (seen.has(t.name)) problems.push(`工具名重复：${t.name}`);
    seen.add(t.name);
    if (typeof t.handler !== 'function') problems.push(`工具缺 handler：${t.name}`);
    if (!t.description || t.description.length < 20) problems.push(`工具描述过短：${t.name}`);
    if (!t.inputSchema || t.inputSchema.type !== 'object') problems.push(`工具缺 object 入参 schema：${t.name}`);
    else if (t.inputSchema.additionalProperties !== false) problems.push(`入参 schema 未关闭 additionalProperties：${t.name}`);
  }
  return { ok: problems.length === 0, problems, count: allTools.length };
}

/** 按名查找（测试 / 调试用） */
export function findTool(name) {
  return allTools.find((t) => t.name === name) ?? null;
}
