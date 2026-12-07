// 对 api.rpc 的类型化封装：自动带上 ?path=，把 {ok:false} 转成 RpcError 抛出。

import type {
  ConfigInput, ConfigView, ErrorCode, ProjectContext, RpcResult, RunDetail, RunList, SaveConfigResult, Workflow,
} from '../shared/types';
import type { PluginAPI } from './host';

export class RpcError extends Error {
  constructor(public readonly code: ErrorCode, message: string) {
    super(message);
  }
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type Params = Record<string, string | number | undefined>;

export function createClient(api: PluginAPI, projectPath: string) {
  const url = (p: string, params: Params = {}) => {
    const q = new URLSearchParams({ path: projectPath });
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') q.set(k, String(v));
    }
    return `${p}?${q}`;
  };

  async function call<T>(method: string, p: string, body?: unknown): Promise<T> {
    let raw: unknown;
    try {
      raw = await api.rpc(method, p, body);
    } catch (e) {
      // 走到这里说明宿主或插件进程本身出了问题（如 503：插件被禁用或后端没启动）
      throw new RpcError('INTERNAL', `插件后端不可用：${errorMessage(e)}`);
    }
    const res = raw as RpcResult<T> | null;
    if (!res || typeof res !== 'object' || !('ok' in res)) throw new RpcError('INTERNAL', '插件后端响应格式不正确');
    if (!res.ok) throw new RpcError(res.code, res.error);
    return res.data;
  }

  return {
    context: () => call<ProjectContext>('GET', url('/context')),
    getConfig: () => call<ConfigView>('GET', url('/config')),
    saveConfig: (input: ConfigInput) => call<SaveConfigResult>('PUT', url('/config'), input),
    workflows: () => call<Workflow[]>('GET', url('/workflows')),
    runs: (f: { workflow?: number; branch?: string; page?: number }) => call<RunList>('GET', url('/runs', f)),
    run: (id: number) => call<RunDetail>('GET', url(`/runs/${id}`)),
  };
}

export type Client = ReturnType<typeof createClient>;
