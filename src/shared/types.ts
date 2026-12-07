// 前后端共用的类型。只放类型和无依赖的纯函数，前端会把这个文件打进 bundle。

export type ErrorCode =
  | 'INVALID_PATH'      // path 参数为空、不是绝对路径或目录不存在
  | 'BAD_REQUEST'       // 请求参数或请求体不合法
  | 'NOT_CONFIGURED'    // 无法确定仓库（非 git 仓库、无 remote、未手动配置）
  | 'UNSUPPORTED_HOST'  // remote 指向 GitLab、Gitee 等非 GitHub 平台
  | 'NO_TOKEN'          // 找不到可用的 token
  | 'GITHUB_ERROR'      // GitHub API 返回错误，status 字段为 GitHub 的 HTTP 状态码
  | 'NOT_IMPLEMENTED'   // 路由已注册，功能尚未实现
  | 'NOT_FOUND'
  | 'INTERNAL';

/**
 * 所有 RPC 的响应体。宿主的 api.rpc 遇到非 2xx 会丢弃响应体，
 * 所以预期内的错误一律用 HTTP 200 返回，错误信息放在这里。
 */
export type RpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: ErrorCode; error: string; status?: number };

export type HostKind = 'github' | 'ghe-cloud' | 'enterprise-candidate' | 'unsupported';

export interface RepoRef {
  host: string;
  owner: string;
  repo: string;
}

export type RepoSource = 'config' | 'remote';
export type TokenSource = 'config' | 'github-board' | 'gh-cli' | 'none';

export interface ResolvedRepoView extends RepoRef {
  source: RepoSource;
  /** 自动识别时使用的 remote 名称 */
  remoteName?: string;
  kind: HostKind;
  /** 仓库首页，如 https://github.com/owner/repo */
  webUrl: string;
}

export interface ProjectContext {
  resolved: boolean;
  /** resolved=false 时的错误码和原因 */
  code?: ErrorCode;
  reason?: string;
  repo?: ResolvedRepoView;
  /** 当前分支；不是 git 仓库或处于 detached HEAD 时为 null */
  branch: string | null;
  headSha: string | null;
  tokenSource: TokenSource;
}

/** GET /config 的返回值，永远不包含 token 本身 */
export interface ConfigView {
  exists: boolean;
  host?: string;
  owner?: string;
  repo?: string;
  hasToken: boolean;
  useGhCli: boolean;
}

/** PUT /config 的请求体。token 留空表示保留原值；owner/repo 留空表示回到自动识别 */
export interface ConfigInput {
  host?: string;
  owner?: string;
  repo?: string;
  token?: string;
  useGhCli?: boolean;
}

export interface SaveConfigResult {
  config: ConfigView;
  /** 本次是否把 .GitHubActions/ 追加进了项目的 .gitignore */
  gitignoreUpdated: boolean;
}

export type RunStatus =
  | 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending';

export type Conclusion =
  | 'success' | 'failure' | 'cancelled' | 'skipped' | 'timed_out' | 'action_required'
  | 'neutral' | 'stale' | 'startup_failure' | null;

/** GitHub run 列表接口允许的 status 过滤值 */
export const RUN_STATUS_FILTERS = [
  'completed', 'action_required', 'cancelled', 'failure', 'neutral', 'skipped', 'stale',
  'success', 'timed_out', 'in_progress', 'queued', 'requested', 'waiting', 'pending',
] as const;
export type RunStatusFilter = typeof RUN_STATUS_FILTERS[number];

export const ACTIVE_STATUSES: readonly string[] = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];

export function isActiveStatus(status: string | null | undefined): boolean {
  return !!status && ACTIVE_STATUSES.includes(status);
}

export interface Workflow {
  id: number;
  name: string;
  path: string;
  state: string;
  htmlUrl: string;
}

export interface Actor {
  login: string;
  avatarUrl: string;
}

export interface Run {
  id: number;
  name: string;
  displayTitle: string;
  workflowId: number;
  runNumber: number;
  runAttempt: number;
  event: string;
  status: RunStatus;
  conclusion: Conclusion;
  branch: string | null;
  headSha: string;
  actor: Actor | null;
  createdAt: string;
  updatedAt: string;
  runStartedAt: string | null;
  htmlUrl: string;
}

export interface RunList {
  totalCount: number;
  runs: Run[];
}

export interface Step {
  number: number;
  name: string;
  status: RunStatus;
  conclusion: Conclusion;
  startedAt: string | null;
  completedAt: string | null;
}

export interface Job {
  id: number;
  name: string;
  status: RunStatus;
  conclusion: Conclusion;
  startedAt: string | null;
  completedAt: string | null;
  htmlUrl: string;
  runnerName: string | null;
  steps: Step[];
}

export interface RunDetail {
  run: Run;
  jobs: Job[];
}
