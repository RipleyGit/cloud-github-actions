// 读取项目的本地 git 信息。一律用 execFile 加参数数组调用，不经过 shell。

import { execFile } from 'child_process';
import path from 'path';
import { isSshAliasCandidate } from '../shared/remote';

const GIT_TIMEOUT_MS = 3000;

/** 执行命令并返回去掉首尾空白的 stdout；命令失败、超时或找不到时返回 null */
function run(cmd: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<string | null> {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      resolve(err ? null : String(stdout).trim());
    });
  });
}

/** 仓库根目录（兼容子目录和 worktree）；不是 git 仓库时返回 null */
export function getToplevel(dir: string): Promise<string | null> {
  return run('git', ['-C', dir, 'rev-parse', '--show-toplevel']).then(v => v || null);
}

export async function listRemotes(root: string): Promise<string[]> {
  const out = await run('git', ['-C', root, 'remote']);
  return out ? out.split('\n').map(s => s.trim()).filter(Boolean) : [];
}

/** 优先 origin，其次 upstream，再其次第一个 remote */
export function pickRemote(remotes: string[]): string | null {
  if (remotes.includes('origin')) return 'origin';
  if (remotes.includes('upstream')) return 'upstream';
  return remotes[0] ?? null;
}

const REMOTE_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;

export async function getRemoteUrl(root: string, name: string): Promise<string | null> {
  // remote 名称以 - 开头会被当成命令行选项，这里直接拒绝
  if (!REMOTE_NAME_RE.test(name)) return null;
  return (await run('git', ['-C', root, 'remote', 'get-url', name])) || null;
}

/**
 * 当前分支；detached HEAD 时 symbolic-ref 以非 0 退出，返回 null。
 * 不用 `git branch --show-current`：它需要 git 2.22+，旧版本（如 macOS 自带的一些版本）没有这个选项。
 */
export async function getCurrentBranch(root: string): Promise<string | null> {
  return (await run('git', ['-C', root, 'symbolic-ref', '--short', '-q', 'HEAD'])) || null;
}

export async function getHeadSha(root: string): Promise<string | null> {
  const sha = await run('git', ['-C', root, 'rev-parse', 'HEAD']);
  return sha && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

/** 用 ssh -G 把 ~/.ssh/config 里的 Host 别名解析成真实主机名；失败返回 null */
export async function resolveSshAlias(alias: string): Promise<string | null> {
  if (!isSshAliasCandidate(alias)) return null;
  const out = await run('ssh', ['-G', alias]);
  if (!out) return null;
  const line = out.split('\n').find(l => l.toLowerCase().startsWith('hostname '));
  const host = line?.slice('hostname '.length).trim().toLowerCase();
  return host && host !== alias.toLowerCase() ? host : null;
}

/** 常见安装路径，PATHEXT 后缀在 Windows 上补全 */
const GH_FALLBACK_PATHS = [
  '/opt/homebrew/bin/gh',
  '/usr/local/bin/gh',
  '/usr/bin/gh',
  '/home/linuxbrew/.linuxbrew/bin/gh',
];

/** 在 PATH 之外也找一下 gh；返回可执行文件路径，找不到返回 null */
function ghCandidates(): string[] {
  if (process.platform === 'win32') {
    const exts = (process.env.PATHEXT ?? '.EXE').split(';').filter(Boolean).map(e => e.toLowerCase());
    const dirs = GH_FALLBACK_PATHS.flatMap(p => [
      ...exts.map(e => path.join(p, `gh${e}`)),
      path.join(p, 'gh.exe'),
    ]);
    return ['gh', ...dirs];
  }
  return ['gh', ...GH_FALLBACK_PATHS];
}

/**
 * 读取 gh CLI 为指定主机保存的 token；未安装 gh 或未登录时返回 null。
 * 宿主启动的进程 PATH 可能很精简（桌面应用直接启动时不含 Homebrew 目录），所以找不到 gh 时再试常见安装路径。
 */
export async function ghAuthToken(host: string): Promise<string | null> {
  for (const cmd of ghCandidates()) {
    const token = await run(cmd, ['auth', 'token', '--hostname', host], 5000);
    if (token && !/\s/.test(token)) return token;
  }
  return null;
}
