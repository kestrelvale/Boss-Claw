// src/validate.mjs —— 入参校验（JSON Schema 子集）+ 统一错误结构
//
// 为什么手写而不引 ajv：本项目零运行时依赖（package.json dependencies 为空），
// 只需要覆盖 schema.mjs 能拼出来的关键字：type / enum / properties / required /
// additionalProperties / items / minimum / maximum / minItems / maxItems /
// minLength / maxLength / const。校验失败一律返回统一结构：
//   { ok:false, error:{ code, message, detail? } }

/** 统一错误结果（MCP tool result：text 给模型看，data 给客户端解析） */
export function toolError(code, message, detail) {
  const error = { code: String(code), message: String(message ?? '') };
  if (detail !== undefined) error.detail = detail;
  return {
    text: `[${error.code}] ${error.message}`,
    data: { ok: false, error },
    isError: true,
  };
}

/** 统一成功结果：data.ok = true，业务字段挂在 data 上 */
export function toolOk(text, data = {}) {
  return { text: String(text ?? ''), data: { ok: true, ...(data && typeof data === 'object' ? data : {}) }, isError: false };
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function typeOk(type, v) {
  switch (type) {
    case 'object':
      return isPlainObject(v);
    case 'array':
      return Array.isArray(v);
    case 'string':
      return typeof v === 'string';
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'boolean':
      return typeof v === 'boolean';
    case 'null':
      return v === null;
    default:
      return true; // 未知类型不拦（schema 写错的锅不该由调用方背）
  }
}

const same = (a, b) => {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
};

/**
 * 校验入参。返回 { ok, errors:[{ path, message }] }
 * path 形如 arguments.limit，方便调用方直接定位。
 */
export function validateArgs(schema, args) {
  const errors = [];
  const push = (path, message) => errors.push({ path, message });

  const visit = (sch, val, path) => {
    if (!sch || typeof sch !== 'object') return;

    if (sch.const !== undefined && !same(sch.const, val)) {
      push(path, `只接受常量 ${JSON.stringify(sch.const)}`);
    }
    if (Array.isArray(sch.enum) && !sch.enum.some((e) => same(e, val))) {
      push(path, `取值必须是 ${sch.enum.map((e) => JSON.stringify(e)).join(' / ')} 之一`);
    }
    if (sch.type && !typeOk(sch.type, val)) {
      push(path, `类型必须是 ${sch.type}`);
      return; // 类型不符就别继续深入，否则会刷一堆派生错误
    }

    if (typeof val === 'number') {
      if (typeof sch.minimum === 'number' && val < sch.minimum) push(path, `不能小于 ${sch.minimum}`);
      if (typeof sch.maximum === 'number' && val > sch.maximum) push(path, `不能大于 ${sch.maximum}`);
    }
    if (typeof val === 'string') {
      if (typeof sch.minLength === 'number' && val.length < sch.minLength) push(path, `长度不能小于 ${sch.minLength}`);
      if (typeof sch.maxLength === 'number' && val.length > sch.maxLength) push(path, `长度不能大于 ${sch.maxLength}`);
    }
    if (Array.isArray(val)) {
      if (typeof sch.minItems === 'number' && val.length < sch.minItems) push(path, `至少 ${sch.minItems} 项`);
      if (typeof sch.maxItems === 'number' && val.length > sch.maxItems) push(path, `最多 ${sch.maxItems} 项`);
      if (sch.items) val.forEach((item, i) => visit(sch.items, item, `${path}[${i}]`));
    }
    if (isPlainObject(val)) {
      const props = isPlainObject(sch.properties) ? sch.properties : {};
      for (const key of Array.isArray(sch.required) ? sch.required : []) {
        if (!Object.prototype.hasOwnProperty.call(val, key)) push(`${path}.${key}`, '必填字段缺失');
      }
      for (const [key, sub] of Object.entries(val)) {
        const where = `${path}.${key}`;
        if (Object.prototype.hasOwnProperty.call(props, key)) {
          visit(props[key], sub, where);
        } else if (sch.additionalProperties === false) {
          push(where, '不允许的字段（additionalProperties:false）');
        } else if (isPlainObject(sch.additionalProperties)) {
          visit(sch.additionalProperties, sub, where);
        }
      }
    }
  };

  visit(schema, args, 'arguments');
  return { ok: errors.length === 0, errors };
}
