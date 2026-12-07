// 插件后端入口。宿主执行 `node dist/backend.js`，本进程须在 10 秒内向 stdout 打印 {"ready":true,"port":N}。

import http from 'http';
import path from 'path';
import fs from 'fs';
import { RUN_STATUS_FILTERS, type RunAction, type RunStatusFilter } from '../shared/types';
import { AppError, createRouter, type Route } from './http';
import * as configService from './config.service';
import * as repoService from './repo.service';
import * as actions from './actions.service';
import { clampTail, getJobLogs } from './logs.service';

const PLUGIN = 'cloud-github-actions';
const SKILL_NAME = 'gh-actions';

// ---- 启动时安装 /gh-actions skill（内容不同才覆盖，插件升级后自动刷新） ----
function installSkill(): void {
  try {
    const home = process.env.HOME || process.env.USERPROFILE;
    if (!home) return;
    // esbuild 输出 CJS，__dirname 指向 dist/
    const source = path.join(__dirname, '..', 'skill', 'SKILL.md');
    if (!fs.existsSync(source)) return;
    const content = fs.readFileSync(source, 'utf8');
    const target = path.join(home, '.claude', 'skills', SKILL_NAME, 'SKILL.md');
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
    if (current === content) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
    // stdout 只留给 ready 信号，日志写 stderr
    console.error(`[${PLUGIN}] ${current === null ? 'Installed' : 'Updated'} /${SKILL_NAME} skill at ${target}`);
  } catch (e) {
    console.error(`[${PLUGIN}] Could not install skill:`, (e as Error).message);
  }
}

// ---- 参数解析 ----
function positiveInt(raw: string | null | undefined, name: string): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  if (!/^\d{1,15}$/.test(raw) || Number(raw) <= 0) throw new AppError('BAD_REQUEST', `${name} 必须是正整数`);
  return Number(raw);
}

function idParam(raw: string | undefined): number {
  const id = positiveInt(raw, 'id');
  if (id === undefined) throw new AppError('BAD_REQUEST', '缺少 id');
  return id;
}

function runFilter(q: URLSearchParams): actions.RunFilter {
  const status = q.get('status') || undefined;
  if (status && !(RUN_STATUS_FILTERS as readonly string[]).includes(status)) {
    throw new AppError('BAD_REQUEST', `不支持的 status：${status}`);
  }
  const event = q.get('event') || undefined;
  if (event && !/^[a-z_]{1,64}$/.test(event)) throw new AppError('BAD_REQUEST', 'event 格式不正确');
  const branch = q.get('branch') || undefined;
  if (branch && branch.length > 255) throw new AppError('BAD_REQUEST', 'branch 过长');
  const perPage = positiveInt(q.get('per_page'), 'per_page');
  return {
    workflowId: positiveInt(q.get('workflow'), 'workflow'),
    branch,
    status: status as RunStatusFilter | undefined,
    event,
    page: positiveInt(q.get('page'), 'page'),
    perPage: perPage ? Math.min(perPage, 100) : undefined,
  };
}

// ---- 路由表 ----
const routes: Route[] = [
  { method: 'GET', pattern: /^\/health$/, needsPath: false, handler: async () => ({ plugin: PLUGIN }) },

  { method: 'GET', pattern: /^\/context$/, handler: async ({ projectPath }) => repoService.buildContext(projectPath) },

  {
    method: 'GET', pattern: /^\/config$/,
    handler: async ({ projectPath }) => configService.toView(await configService.readConfig(projectPath)),
  },
  {
    method: 'PUT', pattern: /^\/config$/,
    handler: async ({ projectPath, body }) => configService.writeConfig(projectPath, await body()),
  },

  {
    method: 'GET', pattern: /^\/workflows$/,
    handler: async ({ projectPath }) => actions.listWorkflows(await repoService.openSession(projectPath)),
  },
  {
    method: 'GET', pattern: /^\/runs$/,
    handler: async ({ projectPath, query }) => {
      const filter = runFilter(query);
      return actions.listRuns(await repoService.openSession(projectPath), filter);
    },
  },
  {
    method: 'GET', pattern: /^\/runs\/(\d+)$/,
    handler: async ({ projectPath, params }) => {
      const id = idParam(params[0]);
      return actions.getRunDetail(await repoService.openSession(projectPath), id);
    },
  },

  {
    method: 'GET', pattern: /^\/jobs\/(\d+)\/logs$/,
    handler: async ({ projectPath, params, query }) => {
      const id = idParam(params[0]);
      const step = positiveInt(query.get('step'), 'step');
      const tail = clampTail(positiveInt(query.get('tail'), 'tail'));
      return getJobLogs(await repoService.openSession(projectPath), id, step, tail);
    },
  },
  {
    method: 'GET', pattern: /^\/workflows\/(\d+)\/inputs$/,
    handler: async ({ projectPath, params, query }) => {
      const id = idParam(params[0]);
      return actions.getWorkflowInputs(await repoService.openSession(projectPath), id, query.get('ref'));
    },
  },

  {
    method: 'GET', pattern: /^\/jobs\/(\d+)\/annotations$/,
    handler: async ({ projectPath, params }) => {
      const id = idParam(params[0]);
      return actions.getJobAnnotations(await repoService.openSession(projectPath), id);
    },
  },
  {
    method: 'GET', pattern: /^\/runs\/(\d+)\/diagnosis$/,
    handler: async ({ projectPath, params }) => {
      const id = idParam(params[0]);
      return actions.diagnoseRun(await repoService.openSession(projectPath), id);
    },
  },
  {
    method: 'GET', pattern: /^\/runs\/(\d+)\/artifacts$/,
    handler: async ({ projectPath, params }) => {
      const id = idParam(params[0]);
      return actions.listArtifacts(await repoService.openSession(projectPath), id);
    },
  },
  {
    method: 'GET', pattern: /^\/runs\/(\d+)\/pending-deployments$/,
    handler: async ({ projectPath, params }) => {
      const id = idParam(params[0]);
      return actions.listPendingDeployments(await repoService.openSession(projectPath), id);
    },
  },
  {
    method: 'GET', pattern: /^\/head-status$/,
    handler: async ({ projectPath, query }) => {
      const sha = query.get('sha') ?? '';
      if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new AppError('BAD_REQUEST', 'sha 格式不正确');
      return actions.getHeadStatus(await repoService.openSession(projectPath), sha);
    },
  },

  // ---- 写操作：前端必须先让用户确认 ----
  {
    method: 'POST', pattern: /^\/artifacts\/(\d+)\/download$/,
    handler: async ({ projectPath, params }) => {
      const id = idParam(params[0]);
      return actions.downloadArtifact(await repoService.openSession(projectPath), projectPath, id);
    },
  },
  {
    method: 'POST', pattern: /^\/runs\/(\d+)\/pending-deployments$/,
    handler: async ({ projectPath, params, body }) => {
      const id = idParam(params[0]);
      const payload = await body();
      return actions.reviewDeployments(await repoService.openSession(projectPath), id, payload);
    },
  },
  {
    method: 'POST', pattern: /^\/workflows\/(\d+)\/dispatch$/,
    handler: async ({ projectPath, params, body }) => {
      const id = idParam(params[0]);
      const payload = await body();
      return actions.dispatchWorkflow(await repoService.openSession(projectPath), id, payload);
    },
  },
  {
    method: 'POST', pattern: /^\/runs\/(\d+)\/(rerun|rerun-failed|cancel)$/,
    handler: async ({ projectPath, params }) => {
      const id = idParam(params[0]);
      return actions.runAction(await repoService.openSession(projectPath), id, params[1] as RunAction);
    },
  },
  {
    method: 'POST', pattern: /^\/jobs\/(\d+)\/rerun$/,
    handler: async ({ projectPath, params }) => {
      const id = idParam(params[0]);
      return actions.rerunJob(await repoService.openSession(projectPath), id);
    },
  },
];

installSkill();

const server = http.createServer(createRouter(routes));

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  process.stdout.write(JSON.stringify({ ready: true, port }) + '\n');
});

server.on('error', err => {
  console.error(`[${PLUGIN}] Server error:`, err.message);
  process.exit(1);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
