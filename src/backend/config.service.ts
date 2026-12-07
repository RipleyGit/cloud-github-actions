// 按项目读写 <project>/.GitHubActions/config.json。
// token 回退读取 claude-github-issue 的 .GitHubBoard/github-sync.json，见设计文档 4.6 节。

import path from 'path';
import { promises as fs } from 'fs';
import type { ConfigInput, ConfigView, SaveConfigResult } from '../shared/types';
import { isValidHost, isValidOwner, isValidRepo } from '../shared/remote';
import { AppError } from './http';
import { getToplevel } from './git.service';

export const CONFIG_DIR = '.GitHubActions';
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const BOARD_FILE = path.join('.GitHubBoard', 'github-sync.json');

export interface PluginConfig {
  /** 与 owner/repo 一起使用，默认 github.com */
  host?: string;
  owner?: string;
  repo?: string;
  token?: string;
  /** 允许回退到 `gh auth token`（gh 账号的全部权限），默认关闭 */
  useGhCli?: boolean;
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export async function readConfig(projectPath: string): Promise<PluginConfig | null> {
  const raw = await readJson(path.join(projectPath, CONFIG_FILE));
  if (!raw) return null;
  return {
    host: str(raw.host)?.toLowerCase(),
    owner: str(raw.owner),
    repo: str(raw.repo),
    token: str(raw.token),
    useGhCli: raw.useGhCli === true,
  };
}

/** claude-github-issue 保存的 token（只用于 github.com） */
export async function readBoardToken(projectPath: string): Promise<string | null> {
  const raw = await readJson(path.join(projectPath, BOARD_FILE));
  return str(raw?.token) ?? null;
}

export function toView(config: PluginConfig | null): ConfigView {
  return {
    exists: !!config,
    host: config?.host,
    owner: config?.owner,
    repo: config?.repo,
    hasToken: !!config?.token,
    useGhCli: config?.useGhCli === true,
  };
}

function validateInput(input: unknown): ConfigInput {
  if (!input || typeof input !== 'object') throw new AppError('BAD_REQUEST', '请求体必须是对象');
  const i = input as Record<string, unknown>;
  const out: ConfigInput = {};
  for (const key of ['host', 'owner', 'repo', 'token'] as const) {
    if (i[key] !== undefined && typeof i[key] !== 'string') throw new AppError('BAD_REQUEST', `${key} 必须是字符串`);
    out[key] = (i[key] as string | undefined)?.trim();
  }
  if (i.useGhCli !== undefined && typeof i.useGhCli !== 'boolean') throw new AppError('BAD_REQUEST', 'useGhCli 必须是布尔值');
  out.useGhCli = i.useGhCli as boolean | undefined;

  if (out.host && !isValidHost(out.host)) throw new AppError('BAD_REQUEST', 'host 格式不正确，例如 github.com');
  if (out.owner && !isValidOwner(out.owner)) throw new AppError('BAD_REQUEST', 'owner 格式不正确');
  if (out.repo && !isValidRepo(out.repo)) throw new AppError('BAD_REQUEST', 'repo 格式不正确');
  if (!!out.owner !== !!out.repo) throw new AppError('BAD_REQUEST', 'owner 和 repo 需要同时填写，或同时留空（自动识别）');
  if (out.token && (/\s/.test(out.token) || out.token.length > 512)) throw new AppError('BAD_REQUEST', 'token 格式不正确');
  return out;
}

export async function writeConfig(projectPath: string, rawInput: unknown): Promise<SaveConfigResult> {
  const input = validateInput(rawInput);
  const file = path.join(projectPath, CONFIG_FILE);
  // 保留本插件不认识的字段
  const existing = (await readJson(file)) ?? {};
  const next: Record<string, unknown> = { ...existing };

  const setOrDelete = (key: string, value: string | undefined) => {
    if (value) next[key] = value;
    else delete next[key];
  };
  if (input.owner !== undefined || input.repo !== undefined) {
    setOrDelete('owner', input.owner);
    setOrDelete('repo', input.repo);
    // host 只在手动指定仓库时有意义；默认 github.com 不写入
    setOrDelete('host', input.owner && input.host && input.host.toLowerCase() !== 'github.com' ? input.host.toLowerCase() : undefined);
  }
  // token 留空表示保留原值（设置页拿不到已保存的 token）
  if (input.token) next.token = input.token;
  if (input.useGhCli !== undefined) next.useGhCli = input.useGhCli;

  await fs.mkdir(path.join(projectPath, CONFIG_DIR), { recursive: true });
  await fs.writeFile(file, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  const gitignoreUpdated = await ensureGitignored(projectPath);
  return { config: toView(await readConfig(projectPath)), gitignoreUpdated };
}

/**
 * 配置文件里有 token，项目是 git 仓库时把 .GitHubActions/ 追加到 <project>/.gitignore。
 * 已有等价规则时不改动。返回是否写入了新规则。
 */
export async function ensureGitignored(projectPath: string): Promise<boolean> {
  if (!(await getToplevel(projectPath))) return false;
  const file = path.join(projectPath, '.gitignore');
  let content = '';
  try {
    content = await fs.readFile(file, 'utf8');
  } catch { /* 文件不存在 */ }
  const variants = new Set([CONFIG_DIR, `${CONFIG_DIR}/`, `/${CONFIG_DIR}`, `/${CONFIG_DIR}/`]);
  if (content.split(/\r?\n/).some(line => variants.has(line.trim()))) return false;
  const prefix = content && !content.endsWith('\n') ? '\n' : '';
  await fs.appendFile(file, `${prefix}# GitHub Actions 插件配置（含 token），不要提交\n${CONFIG_DIR}/\n`, 'utf8');
  return true;
}
