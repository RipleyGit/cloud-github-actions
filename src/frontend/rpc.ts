// 对 api.rpc 的类型化封装：自动带上 ?path=，把 {ok:false} 转成 RpcError 抛出。

import type {
  Artifact, ArtifactDownloadResult, ConfigInput, ConfigView, DispatchRequest, DispatchResult, ErrorCode, HeadStatus,
  JobLogs, PendingDeployment, ProjectContext, ReviewRequest, RpcResult, RunAction, RunDetail, RunDiagnosis, RunList,
  SaveConfigResult, Workflow, WorkflowInputs,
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
    jobLogs: (jobId: number, step?: number, tail?: number) =>
      call<JobLogs>('GET', url(`/jobs/${jobId}/logs`, { step, tail })),
    workflowInputs: (workflowId: number, ref: string) =>
      call<WorkflowInputs>('GET', url(`/workflows/${workflowId}/inputs`, { ref })),
    // 写操作带上 {} 请求体，确保宿主转发时带 Content-Type 和 Content-Length
    dispatch: (workflowId: number, req: DispatchRequest) =>
      call<DispatchResult>('POST', url(`/workflows/${workflowId}/dispatch`), req),
    runAction: (runId: number, action: RunAction) =>
      call<{ accepted: true }>('POST', url(`/runs/${runId}/${action}`), {}),
    rerunJob: (jobId: number) => call<{ accepted: true }>('POST', url(`/jobs/${jobId}/rerun`), {}),
    diagnosis: (runId: number) => call<RunDiagnosis>('GET', url(`/runs/${runId}/diagnosis`)),
    artifacts: (runId: number) => call<Artifact[]>('GET', url(`/runs/${runId}/artifacts`)),
    downloadArtifact: (id: number) => call<ArtifactDownloadResult>('POST', url(`/artifacts/${id}/download`), {}),
    pendingDeployments: (runId: number) => call<PendingDeployment[]>('GET', url(`/runs/${runId}/pending-deployments`)),
    reviewDeployments: (runId: number, req: ReviewRequest) =>
      call<{ accepted: true }>('POST', url(`/runs/${runId}/pending-deployments`), req),
    headStatus: (sha: string) => call<HeadStatus>('GET', url('/head-status', { sha })),
  };
}

export type Client = ReturnType<typeof createClient>;
