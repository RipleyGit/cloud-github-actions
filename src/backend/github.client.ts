// GitHub REST 客户端：带 ETag 条件请求（304 不计入限额），可配置 apiBase 以支持 GHE。

import crypto from 'crypto';
import fs from 'fs';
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

  /**
   * 下载日志文本。GitHub 返回 302 跳转到带签名的 blob 地址，这里手动跟随跳转，
   * 第二个请求不带 Authorization，避免把 token 发给其他主机。
   * 日志尚未生成（运行中的 job 常见 404）时返回 null；超过 maxBytes 时只保留尾部。
   */
  async getLogText(apiPath: string, maxBytes: number): Promise<{ text: string; truncatedHead: boolean } | null> {
    let res = await this.send(this.opts.apiBase + apiPath, {
      method: 'GET',
      headers: this.headers(),
      redirect: 'manual',
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || !/^https:\/\//i.test(location)) {
        throw new AppError('GITHUB_ERROR', 'GitHub 返回了无效的日志下载地址');
      }
      res = await this.send(location, { method: 'GET', redirect: 'follow' });
    }
    if (res.status === 404) return null;
    if (res.status === 410) throw new AppError('GITHUB_ERROR', '日志已过期，GitHub 不再保留', 410);
    if (!res.ok) throw await toGithubError(res);
    return readTail(res, maxBytes);
  }

  /**
   * 把需要跳转到签名地址的二进制内容（artifact zip）流式写入 destFile。
   * 先写 destFile.part，完成后再改名；超过 maxBytes 时中止并删除临时文件。跳转后的请求不带 token。
   */
  async downloadToFile(apiPath: string, destFile: string, maxBytes: number): Promise<number> {
    let res = await this.send(this.opts.apiBase + apiPath, { method: 'GET', headers: this.headers(), redirect: 'manual' }, 60000);
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || !/^https:\/\//i.test(location)) throw new AppError('GITHUB_ERROR', 'GitHub 返回了无效的下载地址');
      res = await this.send(location, { method: 'GET', redirect: 'follow' }, 10 * 60000);
    }
    if (res.status === 410) throw new AppError('GITHUB_ERROR', 'artifact 已过期，GitHub 不再保留', 410);
    if (!res.ok) throw await toGithubError(res);
    if (!res.body) throw new AppError('GITHUB_ERROR', 'GitHub 返回了空内容');

    const tmp = `${destFile}.part`;
    const out = fs.createWriteStream(tmp, { mode: 0o600 });
    let bytes = 0;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > maxBytes) {
          await reader.cancel();
          throw new AppError('BAD_REQUEST', `artifact 超过 ${Math.round(maxBytes / 1024 / 1024)} MB，请在 GitHub 网页下载`);
        }
        if (!out.write(value)) await new Promise<void>(r => out.once('drain', () => r()));
      }
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
      await fs.promises.rename(tmp, destFile);
      return bytes;
    } catch (e) {
      out.destroy();
      await fs.promises.rm(tmp, { force: true });
      throw e;
    }
  }

  private async send(url: string, init: RequestInit, timeoutMs = this.opts.timeoutMs ?? 15000): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      throw new AppError('GITHUB_ERROR', name === 'TimeoutError' ? '请求 GitHub 超时' : `无法连接 GitHub：${(e as Error).message}`);
    }
  }
}

/** 读取响应体，超过 maxBytes 时丢弃开头部分，只保留尾部 */
async function readTail(res: Response, maxBytes: number): Promise<{ text: string; truncatedHead: boolean }> {
  if (!res.body) return { text: '', truncatedHead: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncatedHead = false;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    while (size > maxBytes && chunks.length > 1) {
      size -= (chunks.shift() as Uint8Array).length;
      truncatedHead = true;
    }
  }
  let buf = Buffer.concat(chunks);
  if (buf.length > maxBytes) {
    buf = buf.subarray(buf.length - maxBytes);
    truncatedHead = true;
  }
  let text = buf.toString('utf8');
  // 截断后第一行通常不完整，丢掉
  if (truncatedHead) text = text.slice(text.indexOf('\n') + 1);
  return { text, truncatedHead };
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
  if (res.status === 403 && /resource not accessible/i.test(message)) {
    return new AppError('GITHUB_ERROR', 'token 没有执行此操作的权限（需要 Actions 写权限）', 403);
  }
  if (res.status === 404) return new AppError('GITHUB_ERROR', '资源不存在，或 token 没有该仓库的访问权限', 404);
  return new AppError('GITHUB_ERROR', `GitHub 返回 ${res.status}${message ? `：${message}` : ''}`, res.status);
}
