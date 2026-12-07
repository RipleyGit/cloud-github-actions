// GitHub REST 客户端：带 ETag 条件请求（304 不计入限额），可配置 apiBase 以支持 GHE。

import crypto from 'crypto';
import { AppError } from './http';

interface CacheEntry {
  etag: string;
  body: unknown;
}

/** 按插入/访问顺序淘汰的小型 LRU，存 GET 响应的 ETag 和 JSON */
export class EtagCache {
  private readonly map = new Map<string, CacheEntry>();

  constructor(private readonly max = 500) {}

  get(key: string): CacheEntry | undefined {
    const entry = this.map.get(key);
    if (entry) {
      this.map.delete(key);
      this.map.set(key, entry);
    }
    return entry;
  }

  set(key: string, entry: CacheEntry): void {
    this.map.delete(key);
    this.map.set(key, entry);
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }
}

export const sharedEtagCache = new EtagCache();

export interface GithubClientOptions {
  apiBase: string;
  token: string;
  fetchImpl?: typeof fetch;
  cache?: EtagCache;
  timeoutMs?: number;
}

export class GithubClient {
  private readonly fetchImpl: typeof fetch;
  private readonly cache: EtagCache;
  /** 缓存键带上 token 哈希，避免不同 token 之间共享响应 */
  private readonly tokenKey: string;

  constructor(private readonly opts: GithubClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.cache = opts.cache ?? sharedEtagCache;
    this.tokenKey = crypto.createHash('sha256').update(opts.token).digest('hex').slice(0, 16);
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.opts.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'cloud-github-actions-plugin',
      ...extra,
    };
  }

  /** GET 请求，命中 ETag 时返回缓存的 JSON */
  async get<T>(apiPath: string): Promise<T> {
    const url = this.opts.apiBase + apiPath;
    const key = `${this.tokenKey} ${url}`;
    const cached = this.cache.get(key);
    const res = await this.send(url, {
      method: 'GET',
      headers: this.headers(cached ? { 'If-None-Match': cached.etag } : undefined),
    });
    if (res.status === 304 && cached) return cached.body as T;
    if (!res.ok) throw await toGithubError(res);
    const body = (await res.json()) as T;
    const etag = res.headers.get('etag');
    if (etag) this.cache.set(key, { etag, body });
    return body;
  }

  /** 写请求。202/204 等无响应体的情况返回 null */
  async write<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', apiPath: string, body?: unknown): Promise<T | null> {
    const res = await this.send(this.opts.apiBase + apiPath, {
      method,
      headers: this.headers({ 'Content-Type': 'application/json' }),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw await toGithubError(res);
    const text = await res.text();
    return text ? (JSON.parse(text) as T) : null;
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15000) });
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      throw new AppError('GITHUB_ERROR', name === 'TimeoutError' ? '请求 GitHub 超时' : `无法连接 GitHub：${(e as Error).message}`);
    }
  }
}

async function toGithubError(res: Response): Promise<AppError> {
  let message = '';
  try {
    message = ((await res.json()) as { message?: string }).message ?? '';
  } catch { /* 响应体不是 JSON */ }

  if (res.status === 401) return new AppError('GITHUB_ERROR', 'token 无效或已过期', 401);
  if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    const when = reset ? new Date(reset * 1000).toLocaleTimeString() : '稍后';
    return new AppError('GITHUB_ERROR', `GitHub API 配额已用完，${when} 恢复`, res.status);
  }
  if (res.status === 404) return new AppError('GITHUB_ERROR', '资源不存在，或 token 没有该仓库的访问权限', 404);
  return new AppError('GITHUB_ERROR', `GitHub 返回 ${res.status}${message ? `：${message}` : ''}`, res.status);
}
