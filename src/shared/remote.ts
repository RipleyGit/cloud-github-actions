// git remote URL 解析与主机分类。纯函数，无 IO，便于测试。
// 规则说明见 docs/项目到GitHub仓库的定位机制.md 第 3 节。

import type { HostKind, RepoRef } from './types';

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]+$/;

/**
 * 把 git remote URL 解析成 host/owner/repo。无法解析（本地路径、路径段数不对等）时返回 null。
 * URL 中的用户名和密码会被丢弃，调用方不得把原始 URL 写进日志。
 */
export function parseRemoteUrl(raw: string): RepoRef | null {
  const url = raw.trim();
  if (!url) return null;

  let host: string;
  let repoPath: string;

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    // https://、ssh://、git:// 等标准 URL
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (!['https:', 'http:', 'ssh:', 'git:', 'git+ssh:', 'ssh+git:'].includes(parsed.protocol)) return null;
    host = parsed.hostname;
    repoPath = decodeURIComponent(parsed.pathname);
  } else {
    // scp 风格：[user@]host:owner/repo.git
    const m = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(url);
    if (!m || !m[1] || !m[2]) return null;
    // 排除 Windows 盘符路径（C:\...）
    if (m[1].length === 1 || m[2].startsWith('\\')) return null;
    host = m[1];
    repoPath = m[2];
  }

  const segments = repoPath
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .split('/')
    .filter(Boolean);
  if (segments.length !== 2) return null;
  const [owner, repo] = segments as [string, string];
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === '.' || repo === '..') return null;

  return { host: host.toLowerCase(), owner, repo };
}

export interface HostInfo {
  kind: HostKind;
  apiBase: string | null;
  webBase: string | null;
}

// 已知的非 GitHub 平台。自建 GitLab 通常以 gitlab. 开头，一并识别。
const UNSUPPORTED_HOSTS = new Set([
  'gitlab.com', 'gitee.com', 'bitbucket.org', 'codeberg.org', 'gitea.com',
  'dev.azure.com', 'ssh.dev.azure.com', 'vs-ssh.visualstudio.com', 'e.coding.net',
]);

export function classifyHost(rawHost: string): HostInfo {
  const host = rawHost.toLowerCase();
  if (host === 'github.com' || host === 'www.github.com' || host === 'ssh.github.com') {
    return { kind: 'github', apiBase: 'https://api.github.com', webBase: 'https://github.com' };
  }
  if (host.endsWith('.ghe.com') && !host.startsWith('api.')) {
    return { kind: 'ghe-cloud', apiBase: `https://api.${host}`, webBase: `https://${host}` };
  }
  if (UNSUPPORTED_HOSTS.has(host) || host.startsWith('gitlab.')) {
    return { kind: 'unsupported', apiBase: null, webBase: null };
  }
  // 其他主机只能先当作 GHES 候选，第一次 API 请求成功才算确认
  return { kind: 'enterprise-candidate', apiBase: `https://${host}/api/v3`, webBase: `https://${host}` };
}

/** 不含点的主机名可能是 ~/.ssh/config 里的 Host 别名，需要用 ssh -G 解析真实主机 */
export function isSshAliasCandidate(host: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(host) && host !== 'localhost';
}

const HOST_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i;

export function isValidHost(host: string): boolean {
  return HOST_RE.test(host);
}

export function isValidOwner(owner: string): boolean {
  return OWNER_RE.test(owner);
}

export function isValidRepo(repo: string): boolean {
  return REPO_RE.test(repo) && repo !== '.' && repo !== '..';
}
