// workflow_dispatch 参数：从 workflow YAML 中解析，并校验用户提交的值。纯函数，无 IO。

import YAML from 'yaml';
import type { DispatchInput, DispatchInputType } from '../shared/types';
import { AppError } from './http';

export interface ParsedDispatch {
  dispatchable: boolean;
  reason?: string;
  inputs: DispatchInput[];
}

const INPUT_TYPES: DispatchInputType[] = ['string', 'boolean', 'choice', 'number', 'environment'];

function asString(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return undefined;
}

/** 解析 workflow 文件内容，找出 on.workflow_dispatch.inputs */
export function parseDispatchInputs(yamlText: string): ParsedDispatch {
  let doc: unknown;
  try {
    doc = YAML.parse(yamlText);
  } catch (e) {
    return { dispatchable: false, reason: `workflow 文件无法解析：${(e as Error).message}`, inputs: [] };
  }
  if (!doc || typeof doc !== 'object') return { dispatchable: false, reason: 'workflow 文件为空', inputs: [] };

  const d = doc as Record<string, unknown>;
  // YAML 1.2 下 `on` 是字符串键；兼容按 YAML 1.1 写成 true 的情况
  const on = d.on ?? d.true;
  const notDispatchable = { dispatchable: false, reason: '该 workflow 没有声明 workflow_dispatch，不能手动触发', inputs: [] };

  if (typeof on === 'string') return on === 'workflow_dispatch' ? { dispatchable: true, inputs: [] } : notDispatchable;
  if (Array.isArray(on)) return on.includes('workflow_dispatch') ? { dispatchable: true, inputs: [] } : notDispatchable;
  if (!on || typeof on !== 'object' || !('workflow_dispatch' in on)) return notDispatchable;

  const wd = (on as Record<string, unknown>).workflow_dispatch;
  const rawInputs = wd && typeof wd === 'object' ? (wd as Record<string, unknown>).inputs : undefined;
  if (!rawInputs || typeof rawInputs !== 'object') return { dispatchable: true, inputs: [] };

  const inputs: DispatchInput[] = [];
  for (const [name, specRaw] of Object.entries(rawInputs as Record<string, unknown>)) {
    const spec = (specRaw && typeof specRaw === 'object' ? specRaw : {}) as Record<string, unknown>;
    const type = INPUT_TYPES.includes(spec.type as DispatchInputType) ? spec.type as DispatchInputType : 'string';
    const input: DispatchInput = {
      name,
      type,
      required: spec.required === true,
    };
    const description = asString(spec.description);
    if (description) input.description = description;
    const def = asString(spec.default);
    if (def !== undefined) input.default = def;
    if (type === 'choice' && Array.isArray(spec.options)) {
      input.options = spec.options.map(asString).filter((o): o is string => o !== undefined);
    }
    inputs.push(input);
  }
  return { dispatchable: true, inputs };
}

/**
 * 校验并规范化用户提交的 inputs：拒绝未声明的键，检查必填、choice、boolean、number，
 * 所有值转成字符串。值为空字符串的可选参数会被省略，让 GitHub 使用默认值。
 */
export function validateDispatchValues(specs: DispatchInput[], raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('BAD_REQUEST', 'inputs 必须是对象');
  const values = raw as Record<string, unknown>;

  const known = new Set(specs.map(s => s.name));
  const unknown = Object.keys(values).filter(k => !known.has(k));
  if (unknown.length) throw new AppError('BAD_REQUEST', `workflow 没有声明这些参数：${unknown.join('、')}`);

  const out: Record<string, string> = {};
  const errors: string[] = [];
  for (const spec of specs) {
    const v = values[spec.name];
    if (v !== undefined && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
      errors.push(`${spec.name} 的值类型不正确`);
      continue;
    }
    const s = v === undefined ? '' : String(v);
    if (s === '') {
      if (spec.required && spec.default === undefined) errors.push(`${spec.name} 为必填`);
      continue;
    }
    if (spec.type === 'boolean' && s !== 'true' && s !== 'false') errors.push(`${spec.name} 必须是 true 或 false`);
    else if (spec.type === 'number' && !Number.isFinite(Number(s))) errors.push(`${spec.name} 必须是数字`);
    else if (spec.type === 'choice' && spec.options && !spec.options.includes(s)) {
      errors.push(`${spec.name} 必须是以下之一：${spec.options.join('、')}`);
    }
    out[spec.name] = s;
  }
  if (errors.length) throw new AppError('BAD_REQUEST', errors.join('；'));
  return out;
}

const REF_RE = /^[A-Za-z0-9._/-]{1,255}$/;

export function validateRef(ref: unknown): string {
  if (typeof ref !== 'string' || !REF_RE.test(ref) || ref.includes('..') || ref.startsWith('/') || ref.startsWith('-')) {
    throw new AppError('BAD_REQUEST', 'ref 格式不正确，应为分支名或 tag 名');
  }
  return ref;
}
