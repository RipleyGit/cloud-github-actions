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

// ---- 日志 ----

export type LogLineKind = 'plain' | 'group' | 'endgroup' | 'error' | 'warning' | 'notice' | 'debug' | 'command';

export interface LogLine {
  /** 在整个 job 日志中的行号，从 1 开始 */
  n: number;
  kind: LogLineKind;
  /** 已去掉时间戳、ANSI 转义和 ##[xxx] 前缀 */
  text: string;
}

export type JobLogs =
  | {
    ready: true;
    jobStatus: RunStatus;
    /** 请求的 step；null 表示整个 job */
    step: number | null;
    lines: LogLine[];
    /** 该 step（或整个 job）的总行数 */
    totalLines: number;
    /** 只返回了尾部 tail 行 */
    truncated: boolean;
    /** 每个 step 分到的行数，用于前端展示 */
    steps: Array<{ number: number; lineCount: number }>;
  }
  | {
    ready: false;
    jobStatus: RunStatus;
    reason: string;
    retryAfterMs: number;
  };

// ---- 手动触发（workflow_dispatch） ----

export type DispatchInputType = 'string' | 'boolean' | 'choice' | 'number' | 'environment';

export interface DispatchInput {
  name: string;
  type: DispatchInputType;
  description?: string;
  required: boolean;
  /** 统一转成字符串；布尔值为 'true' / 'false' */
  default?: string;
  /** type 为 choice 时的可选值 */
  options?: string[];
}

export interface WorkflowInputs {
  workflowId: number;
  /** 读取 workflow 文件时使用的 ref */
  ref: string;
  dispatchable: boolean;
  /** dispatchable=false 时的原因 */
  reason?: string;
  inputs: DispatchInput[];
}

export interface DispatchRequest {
  ref: string;
  inputs?: Record<string, string | number | boolean>;
}

export interface DispatchResult {
  /** 找到的新 run；GitHub 尚未创建出 run 或无法确定时为 null */
  runId: number | null;
}

export type RunAction = 'rerun' | 'rerun-failed' | 'cancel';

// ---- 失败诊断 ----

export type AnnotationLevel = 'failure' | 'warning' | 'notice';

export interface Annotation {
  level: AnnotationLevel;
  title: string;
  message: string;
  /** 只在指向仓库中真实文件时存在（runner 自身的报错 path 为 ".github"，不返回） */
  file?: string;
  fileLine?: number;
  /** 定位到的 step 和日志行号（整份 job 日志里的行号）；定位失败时为空 */
  step?: number;
  line?: number;
}

export interface FailedStepSummary {
  number: number;
  name: string;
  /** 失败 step 日志的最后若干行 */
  tail: LogLine[];
}

export interface JobDiagnosis {
  jobId: number;
  jobName: string;
  conclusion: Conclusion;
  htmlUrl: string;
  annotations: Annotation[];
  failedSteps: FailedStepSummary[];
  /** 日志拿不到时的说明 */
  logNote?: string;
}

export interface RunDiagnosis {
  jobs: JobDiagnosis[];
  /** 整理好的失败上下文，可直接粘贴给 Claude */
  markdown: string;
}

// ---- artifacts ----

export interface Artifact {
  id: number;
  name: string;
  sizeInBytes: number;
  expired: boolean;
  expiresAt: string | null;
  /** GitHub 网页上的下载地址（需要浏览器已登录 GitHub） */
  htmlUrl: string;
}

export interface ArtifactDownloadResult {
  /** 保存到的文件，相对项目根目录 */
  relativePath: string;
  bytes: number;
}

// ---- 部署审批 ----

export interface PendingDeployment {
  environmentId: number;
  environmentName: string;
  environmentUrl: string | null;
  waitTimer: number;
  waitTimerStartedAt: string | null;
  currentUserCanApprove: boolean;
  reviewers: string[];
}

export interface ReviewRequest {
  environmentIds: number[];
  state: 'approved' | 'rejected';
  comment: string;
}

// ---- 当前提交的 CI 状态 ----

export interface HeadStatus {
  sha: string;
  total: number;
  success: number;
  failure: number;
  active: number;
  other: number;
  /** 当前提交在 GitHub 上没有任何 run（通常是还没 push） */
  none: boolean;
}
