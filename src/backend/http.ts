// 手写的最小路由层，沿用 claude-github-issue 不引入 HTTP 框架的做法。
// 与参考项目的差异：不发 CORS 头、校验 path、预期内错误统一用 HTTP 200 返回。

import type http from 'http';
import path from 'path';
import { promises as fs } from 'fs';
import type { ErrorCode, RpcResult } from '../shared/types';

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    /** GitHub 返回的 HTTP 状态码（仅 GITHUB_ERROR） */
    public readonly status?: number,
  ) {
    super(message);
  }
}

export interface RequestContext {
  req: http.IncomingMessage;
  query: URLSearchParams;
  /** 路由正则的捕获组 */
  params: string[];
  /** 已校验的项目绝对路径；needsPath=false 的路由为空字符串 */
  projectPath: string;
  /** 读取并解析 JSON 请求体，空请求体返回 {} */
  body(): Promise<unknown>;
}

export interface Route {
  method: 'GET' | 'POST' | 'PUT';
  pattern: RegExp;
  /** 默认 true：要求 ?path= 为已存在的绝对路径目录 */
  needsPath?: boolean;
  handler(ctx: RequestContext): Promise<unknown>;
}

const MAX_BODY_BYTES = 1024 * 1024;

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json),
    'Cache-Control': 'no-store',
  });
  res.end(json);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new AppError('BAD_REQUEST', '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function validateProjectPath(raw: string | null): Promise<string> {
  if (!raw) throw new AppError('INVALID_PATH', '缺少 path 参数（当前没有选中项目？）');
  if (!path.isAbsolute(raw)) throw new AppError('INVALID_PATH', 'path 必须是绝对路径');
  const resolved = path.resolve(raw);
  try {
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) throw new Error('not a directory');
  } catch {
    throw new AppError('INVALID_PATH', '项目目录不存在');
  }
  return resolved;
}

function toErrorResult(e: unknown): RpcResult<never> {
  if (e instanceof AppError) {
    return { ok: false, code: e.code, error: e.message, ...(e.status ? { status: e.status } : {}) };
  }
  const message = e instanceof Error ? e.message : String(e);
  console.error('[cloud-github-actions] Unhandled error:', message);
  return { ok: false, code: 'INTERNAL', error: '插件后端内部错误' };
}

export function createRouter(routes: Route[]) {
  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', error: 'Bad URL' });
      return;
    }

    // 宿主在服务端转发 RPC，不需要 CORS；拒绝预检，浏览器里的其他页面就无法跨域调用写接口
    if (method === 'OPTIONS') {
      res.writeHead(405).end();
      return;
    }

    let params: string[] = [];
    const route = routes.find(r => {
      if (r.method !== method) return false;
      const m = r.pattern.exec(url.pathname);
      if (!m) return false;
      params = m.slice(1).map(v => v ?? '');
      return true;
    });
    if (!route) {
      sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: `No route for ${method} ${url.pathname}` });
      return;
    }

    let result: RpcResult<unknown>;
    try {
      if (method !== 'GET') {
        const contentType = String(req.headers['content-type'] ?? '');
        if (!contentType.toLowerCase().startsWith('application/json')) {
          sendJson(res, 415, { ok: false, code: 'BAD_REQUEST', error: 'Content-Type must be application/json' });
          return;
        }
      }
      const projectPath = route.needsPath === false ? '' : await validateProjectPath(url.searchParams.get('path'));
      const ctx: RequestContext = {
        req,
        query: url.searchParams,
        params,
        projectPath,
        async body() {
          const raw = await readBody(req);
          if (!raw.trim()) return {};
          try {
            return JSON.parse(raw) as unknown;
          } catch {
            throw new AppError('BAD_REQUEST', '请求体不是合法的 JSON');
          }
        },
      };
      result = { ok: true, data: await route.handler(ctx) };
    } catch (e) {
      result = toErrorResult(e);
    }
    sendJson(res, 200, result);
  };
}

/** 尚未实现的路由统一走这里，返回结构与正式实现一致，前端可以提前接入 */
export function notImplemented(feature: string): never {
  throw new AppError('NOT_IMPLEMENTED', `${feature}尚未实现（MVP 阶段开发）`);
}
