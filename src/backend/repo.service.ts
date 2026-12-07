// 本地项目路径 → GitHub 仓库 + token 的解析。流程见 docs/项目到GitHub仓库的定位机制.md 第 2 节。

import type { ErrorCode, ProjectContext, RepoRef, RepoSource, TokenSource } from '../shared/types';
import { classifyHost, isSshAliasCandidate, parseRemoteUrl, type HostInfo } from '../shared/remote';
import * as git from './git.service';
import * as configService from './config.service';
import { AppError } from './http';
import { GithubClient } from './github.client';

export interface ResolvedRepo {
  ref: RepoRef;
  source: RepoSource;
  remoteName?: string;
  host: HostInfo;
}

interface ResolveFailure {
  code: ErrorCode;
  reason: string;
}

interface LocalGitInfo {
  root: string | null;
  branch: string | null;
  headSha: string | null;
}

async function readLocalGit(projectPath: string): Promise<LocalGitInfo> {
  const root = await git.getToplevel(projectPath);
  if (!root) return { root: null, branch: null, headSha: null };
  const [branch, headSha] = await Promise.all([git.getCurrentBranch(root), git.getHeadSha(root)]);
  return { root, branch, headSha };
}

async function resolveRepo(
  config: configService.PluginConfig | null,
  root: string | null,
): Promise<ResolvedRepo | ResolveFailure> {
  // 1. 手动配置优先
  if (config?.owner && config.repo) {
    const ref = { host: config.host ?? 'github.com', owner: config.owner, repo: config.repo };
    return { ref, source: 'config', host: classifyHost(ref.host) };
  }
  // 2. git remote 自动识别
  if (!root) return { code: 'NOT_CONFIGURED', reason: '项目目录不是 git 仓库，请在设置中手动填写仓库' };
  const remoteName = git.pickRemote(await git.listRemotes(root));
  if (!remoteName) return { code: 'NOT_CONFIGURED', reason: '仓库没有配置 remote，请在设置中手动填写仓库' };
  const url = await git.getRemoteUrl(root, remoteName);
  const parsed = url ? parseRemoteUrl(url) : null;
  if (!parsed) return { code: 'NOT_CONFIGURED', reason: `无法解析 remote "${remoteName}" 的地址，请在设置中手动填写仓库` };

  let host = parsed.host;
  if (isSshAliasCandidate(host)) {
    const real = await git.resolveSshAlias(host);
    if (!real) return { code: 'NOT_CONFIGURED', reason: `无法解析 SSH 主机别名 "${host}"，请在设置中手动填写仓库` };
    host = real;
  }
  const info = classifyHost(host);
  if (info.kind === 'unsupported') {
    return { code: 'UNSUPPORTED_HOST', reason: `remote "${remoteName}" 指向 ${host}，该仓库不在 GitHub 上` };
  }
  return { ref: { ...parsed, host }, source: 'remote', remoteName, host: info };
}

async function resolveToken(
  projectPath: string,
  config: configService.PluginConfig | null,
  repo: ResolvedRepo,
): Promise<{ token: string | null; source: TokenSource }> {
  if (config?.token) return { token: config.token, source: 'config' };
  // issue 插件只支持 github.com，它的 token 不能用于其他主机
  if (repo.host.kind === 'github') {
    const board = await configService.readBoardToken(projectPath);
    if (board) return { token: board, source: 'github-board' };
  }
  if (config?.useGhCli) {
    const gh = await git.ghAuthToken(repo.ref.host);
    if (gh) return { token: gh, source: 'gh-cli' };
  }
  return { token: null, source: 'none' };
}

function isFailure(r: ResolvedRepo | ResolveFailure): r is ResolveFailure {
  return 'code' in r;
}

/** GET /context：解析结果 + 本地分支信息，不发起 GitHub 请求 */
export async function buildContext(projectPath: string): Promise<ProjectContext> {
  const [config, local] = await Promise.all([configService.readConfig(projectPath), readLocalGit(projectPath)]);
  const repo = await resolveRepo(config, local.root);
  const base = { branch: local.branch, headSha: local.headSha };
  if (isFailure(repo)) {
    return { resolved: false, code: repo.code, reason: repo.reason, tokenSource: 'none', ...base };
  }
  const { source: tokenSource } = await resolveToken(projectPath, config, repo);
  return {
    resolved: true,
    repo: {
      ...repo.ref,
      source: repo.source,
      remoteName: repo.remoteName,
      kind: repo.host.kind,
      webUrl: `${repo.host.webBase}/${repo.ref.owner}/${repo.ref.repo}`,
    },
    tokenSource,
    ...base,
  };
}

export interface RepoSession {
  repo: ResolvedRepo;
  client: GithubClient;
  /** 形如 /repos/owner/repo 的 API 路径前缀 */
  repoPath: string;
}

/** 需要调用 GitHub 的路由使用：解析失败或没有 token 时抛出 AppError */
export async function openSession(projectPath: string): Promise<RepoSession> {
  const config = await configService.readConfig(projectPath);
  const root = config?.owner && config.repo ? null : await git.getToplevel(projectPath);
  const repo = await resolveRepo(config, root);
  if (isFailure(repo)) throw new AppError(repo.code, repo.reason);
  if (!repo.host.apiBase) throw new AppError('UNSUPPORTED_HOST', '该仓库不在 GitHub 上');
  const { token } = await resolveToken(projectPath, config, repo);
  if (!token) throw new AppError('NO_TOKEN', '没有可用的 GitHub token，请在设置中填写');
  const { owner, repo: name } = repo.ref;
  return {
    repo,
    client: new GithubClient({ apiBase: repo.host.apiBase, token }),
    repoPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
  };
}
