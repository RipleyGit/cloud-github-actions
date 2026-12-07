"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/backend/server.ts
var import_http4 = __toESM(require("http"));
var import_path3 = __toESM(require("path"));
var import_fs3 = __toESM(require("fs"));

// src/shared/types.ts
var RUN_STATUS_FILTERS = [
  "completed",
  "action_required",
  "cancelled",
  "failure",
  "neutral",
  "skipped",
  "stale",
  "success",
  "timed_out",
  "in_progress",
  "queued",
  "requested",
  "waiting",
  "pending"
];

// src/backend/http.ts
var import_path = __toESM(require("path"));
var import_fs = require("fs");
var AppError = class extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
};
var MAX_BODY_BYTES = 1024 * 1024;
function sendJson(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(json),
    "Cache-Control": "no-store"
  });
  res.end(json);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new AppError("BAD_REQUEST", "\u8BF7\u6C42\u4F53\u8FC7\u5927"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
async function validateProjectPath(raw) {
  if (!raw) throw new AppError("INVALID_PATH", "\u7F3A\u5C11 path \u53C2\u6570\uFF08\u5F53\u524D\u6CA1\u6709\u9009\u4E2D\u9879\u76EE\uFF1F\uFF09");
  if (!import_path.default.isAbsolute(raw)) throw new AppError("INVALID_PATH", "path \u5FC5\u987B\u662F\u7EDD\u5BF9\u8DEF\u5F84");
  const resolved = import_path.default.resolve(raw);
  try {
    const stat = await import_fs.promises.stat(resolved);
    if (!stat.isDirectory()) throw new Error("not a directory");
  } catch {
    throw new AppError("INVALID_PATH", "\u9879\u76EE\u76EE\u5F55\u4E0D\u5B58\u5728");
  }
  return resolved;
}
function toErrorResult(e) {
  if (e instanceof AppError) {
    return { ok: false, code: e.code, error: e.message, ...e.status ? { status: e.status } : {} };
  }
  const message = e instanceof Error ? e.message : String(e);
  console.error("[cloud-github-actions] Unhandled error:", message);
  return { ok: false, code: "INTERNAL", error: "\u63D2\u4EF6\u540E\u7AEF\u5185\u90E8\u9519\u8BEF" };
}
function createRouter(routes2) {
  return async (req, res) => {
    const method = req.method ?? "GET";
    let url;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      sendJson(res, 400, { ok: false, code: "BAD_REQUEST", error: "Bad URL" });
      return;
    }
    if (method === "OPTIONS") {
      res.writeHead(405).end();
      return;
    }
    let params = [];
    const route = routes2.find((r) => {
      if (r.method !== method) return false;
      const m = r.pattern.exec(url.pathname);
      if (!m) return false;
      params = m.slice(1).map((v) => v ?? "");
      return true;
    });
    if (!route) {
      sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: `No route for ${method} ${url.pathname}` });
      return;
    }
    let result;
    try {
      if (method !== "GET") {
        const contentType = String(req.headers["content-type"] ?? "");
        if (!contentType.toLowerCase().startsWith("application/json")) {
          sendJson(res, 415, { ok: false, code: "BAD_REQUEST", error: "Content-Type must be application/json" });
          return;
        }
      }
      const projectPath = route.needsPath === false ? "" : await validateProjectPath(url.searchParams.get("path"));
      const ctx = {
        req,
        query: url.searchParams,
        params,
        projectPath,
        async body() {
          const raw = await readBody(req);
          if (!raw.trim()) return {};
          try {
            return JSON.parse(raw);
          } catch {
            throw new AppError("BAD_REQUEST", "\u8BF7\u6C42\u4F53\u4E0D\u662F\u5408\u6CD5\u7684 JSON");
          }
        }
      };
      result = { ok: true, data: await route.handler(ctx) };
    } catch (e) {
      result = toErrorResult(e);
    }
    sendJson(res, 200, result);
  };
}
function notImplemented(feature) {
  throw new AppError("NOT_IMPLEMENTED", `${feature}\u5C1A\u672A\u5B9E\u73B0\uFF08MVP \u9636\u6BB5\u5F00\u53D1\uFF09`);
}

// src/backend/config.service.ts
var import_path2 = __toESM(require("path"));
var import_fs2 = require("fs");

// src/shared/remote.ts
var OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
var REPO_RE = /^[A-Za-z0-9._-]+$/;
function parseRemoteUrl(raw) {
  const url = raw.trim();
  if (!url) return null;
  let host;
  let repoPath;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (!["https:", "http:", "ssh:", "git:", "git+ssh:", "ssh+git:"].includes(parsed.protocol)) return null;
    host = parsed.hostname;
    repoPath = decodeURIComponent(parsed.pathname);
  } else {
    const m = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(url);
    if (!m || !m[1] || !m[2]) return null;
    if (m[1].length === 1 || m[2].startsWith("\\")) return null;
    host = m[1];
    repoPath = m[2];
  }
  const segments = repoPath.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/i, "").split("/").filter(Boolean);
  if (segments.length !== 2) return null;
  const [owner, repo] = segments;
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === "." || repo === "..") return null;
  return { host: host.toLowerCase(), owner, repo };
}
var UNSUPPORTED_HOSTS = /* @__PURE__ */ new Set([
  "gitlab.com",
  "gitee.com",
  "bitbucket.org",
  "codeberg.org",
  "gitea.com",
  "dev.azure.com",
  "ssh.dev.azure.com",
  "vs-ssh.visualstudio.com",
  "e.coding.net"
]);
function classifyHost(rawHost) {
  const host = rawHost.toLowerCase();
  if (host === "github.com" || host === "www.github.com" || host === "ssh.github.com") {
    return { kind: "github", apiBase: "https://api.github.com", webBase: "https://github.com" };
  }
  if (host.endsWith(".ghe.com") && !host.startsWith("api.")) {
    return { kind: "ghe-cloud", apiBase: `https://api.${host}`, webBase: `https://${host}` };
  }
  if (UNSUPPORTED_HOSTS.has(host) || host.startsWith("gitlab.")) {
    return { kind: "unsupported", apiBase: null, webBase: null };
  }
  return { kind: "enterprise-candidate", apiBase: `https://${host}/api/v3`, webBase: `https://${host}` };
}
function isSshAliasCandidate(host) {
  return /^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(host) && host !== "localhost";
}
var HOST_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i;
function isValidHost(host) {
  return HOST_RE.test(host);
}
function isValidOwner(owner) {
  return OWNER_RE.test(owner);
}
function isValidRepo(repo) {
  return REPO_RE.test(repo) && repo !== "." && repo !== "..";
}

// src/backend/git.service.ts
var import_child_process = require("child_process");
var GIT_TIMEOUT_MS = 3e3;
function run(cmd, args, timeout = GIT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    (0, import_child_process.execFile)(cmd, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      resolve(err ? null : String(stdout).trim());
    });
  });
}
function getToplevel(dir) {
  return run("git", ["-C", dir, "rev-parse", "--show-toplevel"]).then((v) => v || null);
}
async function listRemotes(root) {
  const out = await run("git", ["-C", root, "remote"]);
  return out ? out.split("\n").map((s) => s.trim()).filter(Boolean) : [];
}
function pickRemote(remotes) {
  if (remotes.includes("origin")) return "origin";
  if (remotes.includes("upstream")) return "upstream";
  return remotes[0] ?? null;
}
var REMOTE_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;
async function getRemoteUrl(root, name) {
  if (!REMOTE_NAME_RE.test(name)) return null;
  return await run("git", ["-C", root, "remote", "get-url", name]) || null;
}
async function getCurrentBranch(root) {
  return await run("git", ["-C", root, "symbolic-ref", "--short", "-q", "HEAD"]) || null;
}
async function getHeadSha(root) {
  const sha = await run("git", ["-C", root, "rev-parse", "HEAD"]);
  return sha && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}
async function resolveSshAlias(alias) {
  if (!isSshAliasCandidate(alias)) return null;
  const out = await run("ssh", ["-G", alias]);
  if (!out) return null;
  const line = out.split("\n").find((l) => l.toLowerCase().startsWith("hostname "));
  const host = line?.slice("hostname ".length).trim().toLowerCase();
  return host && host !== alias.toLowerCase() ? host : null;
}
async function ghAuthToken(host) {
  const token = await run("gh", ["auth", "token", "--hostname", host], 5e3);
  return token && !/\s/.test(token) ? token : null;
}

// src/backend/config.service.ts
var CONFIG_DIR = ".GitHubActions";
var CONFIG_FILE = import_path2.default.join(CONFIG_DIR, "config.json");
var BOARD_FILE = import_path2.default.join(".GitHubBoard", "github-sync.json");
async function readJson(file) {
  try {
    const parsed = JSON.parse(await import_fs2.promises.readFile(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
var str = (v) => typeof v === "string" && v.trim() ? v.trim() : void 0;
async function readConfig(projectPath) {
  const raw = await readJson(import_path2.default.join(projectPath, CONFIG_FILE));
  if (!raw) return null;
  return {
    host: str(raw.host)?.toLowerCase(),
    owner: str(raw.owner),
    repo: str(raw.repo),
    token: str(raw.token),
    useGhCli: raw.useGhCli === true
  };
}
async function readBoardToken(projectPath) {
  const raw = await readJson(import_path2.default.join(projectPath, BOARD_FILE));
  return str(raw?.token) ?? null;
}
function toView(config) {
  return {
    exists: !!config,
    host: config?.host,
    owner: config?.owner,
    repo: config?.repo,
    hasToken: !!config?.token,
    useGhCli: config?.useGhCli === true
  };
}
function validateInput(input) {
  if (!input || typeof input !== "object") throw new AppError("BAD_REQUEST", "\u8BF7\u6C42\u4F53\u5FC5\u987B\u662F\u5BF9\u8C61");
  const i = input;
  const out = {};
  for (const key of ["host", "owner", "repo", "token"]) {
    if (i[key] !== void 0 && typeof i[key] !== "string") throw new AppError("BAD_REQUEST", `${key} \u5FC5\u987B\u662F\u5B57\u7B26\u4E32`);
    out[key] = i[key]?.trim();
  }
  if (i.useGhCli !== void 0 && typeof i.useGhCli !== "boolean") throw new AppError("BAD_REQUEST", "useGhCli \u5FC5\u987B\u662F\u5E03\u5C14\u503C");
  out.useGhCli = i.useGhCli;
  if (out.host && !isValidHost(out.host)) throw new AppError("BAD_REQUEST", "host \u683C\u5F0F\u4E0D\u6B63\u786E\uFF0C\u4F8B\u5982 github.com");
  if (out.owner && !isValidOwner(out.owner)) throw new AppError("BAD_REQUEST", "owner \u683C\u5F0F\u4E0D\u6B63\u786E");
  if (out.repo && !isValidRepo(out.repo)) throw new AppError("BAD_REQUEST", "repo \u683C\u5F0F\u4E0D\u6B63\u786E");
  if (!!out.owner !== !!out.repo) throw new AppError("BAD_REQUEST", "owner \u548C repo \u9700\u8981\u540C\u65F6\u586B\u5199\uFF0C\u6216\u540C\u65F6\u7559\u7A7A\uFF08\u81EA\u52A8\u8BC6\u522B\uFF09");
  if (out.token && (/\s/.test(out.token) || out.token.length > 512)) throw new AppError("BAD_REQUEST", "token \u683C\u5F0F\u4E0D\u6B63\u786E");
  return out;
}
async function writeConfig(projectPath, rawInput) {
  const input = validateInput(rawInput);
  const file = import_path2.default.join(projectPath, CONFIG_FILE);
  const existing = await readJson(file) ?? {};
  const next = { ...existing };
  const setOrDelete = (key, value) => {
    if (value) next[key] = value;
    else delete next[key];
  };
  if (input.owner !== void 0 || input.repo !== void 0) {
    setOrDelete("owner", input.owner);
    setOrDelete("repo", input.repo);
    setOrDelete("host", input.owner && input.host && input.host.toLowerCase() !== "github.com" ? input.host.toLowerCase() : void 0);
  }
  if (input.token) next.token = input.token;
  if (input.useGhCli !== void 0) next.useGhCli = input.useGhCli;
  await import_fs2.promises.mkdir(import_path2.default.join(projectPath, CONFIG_DIR), { recursive: true });
  await import_fs2.promises.writeFile(file, JSON.stringify(next, null, 2) + "\n", { encoding: "utf8", mode: 384 });
  const gitignoreUpdated = await ensureGitignored(projectPath);
  return { config: toView(await readConfig(projectPath)), gitignoreUpdated };
}
async function ensureGitignored(projectPath) {
  if (!await getToplevel(projectPath)) return false;
  const file = import_path2.default.join(projectPath, ".gitignore");
  let content = "";
  try {
    content = await import_fs2.promises.readFile(file, "utf8");
  } catch {
  }
  const variants = /* @__PURE__ */ new Set([CONFIG_DIR, `${CONFIG_DIR}/`, `/${CONFIG_DIR}`, `/${CONFIG_DIR}/`]);
  if (content.split(/\r?\n/).some((line) => variants.has(line.trim()))) return false;
  const prefix = content && !content.endsWith("\n") ? "\n" : "";
  await import_fs2.promises.appendFile(file, `${prefix}# GitHub Actions \u63D2\u4EF6\u914D\u7F6E\uFF08\u542B token\uFF09\uFF0C\u4E0D\u8981\u63D0\u4EA4
${CONFIG_DIR}/
`, "utf8");
  return true;
}

// src/backend/github.client.ts
var import_crypto = __toESM(require("crypto"));
var EtagCache = class {
  constructor(max = 500) {
    this.max = max;
  }
  map = /* @__PURE__ */ new Map();
  get(key) {
    const entry = this.map.get(key);
    if (entry) {
      this.map.delete(key);
      this.map.set(key, entry);
    }
    return entry;
  }
  set(key, entry) {
    this.map.delete(key);
    this.map.set(key, entry);
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== void 0) this.map.delete(oldest);
    }
  }
  get size() {
    return this.map.size;
  }
};
var sharedEtagCache = new EtagCache();
var GithubClient = class {
  constructor(opts) {
    this.opts = opts;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.cache = opts.cache ?? sharedEtagCache;
    this.tokenKey = import_crypto.default.createHash("sha256").update(opts.token).digest("hex").slice(0, 16);
  }
  fetchImpl;
  cache;
  /** 缓存键带上 token 哈希，避免不同 token 之间共享响应 */
  tokenKey;
  headers(extra) {
    return {
      Authorization: `Bearer ${this.opts.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "cloud-github-actions-plugin",
      ...extra
    };
  }
  /** GET 请求，命中 ETag 时返回缓存的 JSON */
  async get(apiPath) {
    const url = this.opts.apiBase + apiPath;
    const key = `${this.tokenKey} ${url}`;
    const cached = this.cache.get(key);
    const res = await this.send(url, {
      method: "GET",
      headers: this.headers(cached ? { "If-None-Match": cached.etag } : void 0)
    });
    if (res.status === 304 && cached) return cached.body;
    if (!res.ok) throw await toGithubError(res);
    const body = await res.json();
    const etag = res.headers.get("etag");
    if (etag) this.cache.set(key, { etag, body });
    return body;
  }
  /** 写请求。202/204 等无响应体的情况返回 null */
  async write(method, apiPath, body) {
    const res = await this.send(this.opts.apiBase + apiPath, {
      method,
      headers: this.headers({ "Content-Type": "application/json" }),
      ...body !== void 0 ? { body: JSON.stringify(body) } : {}
    });
    if (!res.ok) throw await toGithubError(res);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  async send(url, init) {
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15e3) });
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      throw new AppError("GITHUB_ERROR", name === "TimeoutError" ? "\u8BF7\u6C42 GitHub \u8D85\u65F6" : `\u65E0\u6CD5\u8FDE\u63A5 GitHub\uFF1A${e.message}`);
    }
  }
};
async function toGithubError(res) {
  let message = "";
  try {
    message = (await res.json()).message ?? "";
  } catch {
  }
  if (res.status === 401) return new AppError("GITHUB_ERROR", "token \u65E0\u6548\u6216\u5DF2\u8FC7\u671F", 401);
  if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const when = reset ? new Date(reset * 1e3).toLocaleTimeString() : "\u7A0D\u540E";
    return new AppError("GITHUB_ERROR", `GitHub API \u914D\u989D\u5DF2\u7528\u5B8C\uFF0C${when} \u6062\u590D`, res.status);
  }
  if (res.status === 404) return new AppError("GITHUB_ERROR", "\u8D44\u6E90\u4E0D\u5B58\u5728\uFF0C\u6216 token \u6CA1\u6709\u8BE5\u4ED3\u5E93\u7684\u8BBF\u95EE\u6743\u9650", 404);
  return new AppError("GITHUB_ERROR", `GitHub \u8FD4\u56DE ${res.status}${message ? `\uFF1A${message}` : ""}`, res.status);
}

// src/backend/repo.service.ts
async function readLocalGit(projectPath) {
  const root = await getToplevel(projectPath);
  if (!root) return { root: null, branch: null, headSha: null };
  const [branch, headSha] = await Promise.all([getCurrentBranch(root), getHeadSha(root)]);
  return { root, branch, headSha };
}
async function resolveRepo(config, root) {
  if (config?.owner && config.repo) {
    const ref = { host: config.host ?? "github.com", owner: config.owner, repo: config.repo };
    return { ref, source: "config", host: classifyHost(ref.host) };
  }
  if (!root) return { code: "NOT_CONFIGURED", reason: "\u9879\u76EE\u76EE\u5F55\u4E0D\u662F git \u4ED3\u5E93\uFF0C\u8BF7\u5728\u8BBE\u7F6E\u4E2D\u624B\u52A8\u586B\u5199\u4ED3\u5E93" };
  const remoteName = pickRemote(await listRemotes(root));
  if (!remoteName) return { code: "NOT_CONFIGURED", reason: "\u4ED3\u5E93\u6CA1\u6709\u914D\u7F6E remote\uFF0C\u8BF7\u5728\u8BBE\u7F6E\u4E2D\u624B\u52A8\u586B\u5199\u4ED3\u5E93" };
  const url = await getRemoteUrl(root, remoteName);
  const parsed = url ? parseRemoteUrl(url) : null;
  if (!parsed) return { code: "NOT_CONFIGURED", reason: `\u65E0\u6CD5\u89E3\u6790 remote "${remoteName}" \u7684\u5730\u5740\uFF0C\u8BF7\u5728\u8BBE\u7F6E\u4E2D\u624B\u52A8\u586B\u5199\u4ED3\u5E93` };
  let host = parsed.host;
  if (isSshAliasCandidate(host)) {
    const real = await resolveSshAlias(host);
    if (!real) return { code: "NOT_CONFIGURED", reason: `\u65E0\u6CD5\u89E3\u6790 SSH \u4E3B\u673A\u522B\u540D "${host}"\uFF0C\u8BF7\u5728\u8BBE\u7F6E\u4E2D\u624B\u52A8\u586B\u5199\u4ED3\u5E93` };
    host = real;
  }
  const info = classifyHost(host);
  if (info.kind === "unsupported") {
    return { code: "UNSUPPORTED_HOST", reason: `remote "${remoteName}" \u6307\u5411 ${host}\uFF0C\u8BE5\u4ED3\u5E93\u4E0D\u5728 GitHub \u4E0A` };
  }
  return { ref: { ...parsed, host }, source: "remote", remoteName, host: info };
}
async function resolveToken(projectPath, config, repo) {
  if (config?.token) return { token: config.token, source: "config" };
  if (repo.host.kind === "github") {
    const board = await readBoardToken(projectPath);
    if (board) return { token: board, source: "github-board" };
  }
  if (config?.useGhCli) {
    const gh = await ghAuthToken(repo.ref.host);
    if (gh) return { token: gh, source: "gh-cli" };
  }
  return { token: null, source: "none" };
}
function isFailure(r) {
  return "code" in r;
}
async function buildContext(projectPath) {
  const [config, local] = await Promise.all([readConfig(projectPath), readLocalGit(projectPath)]);
  const repo = await resolveRepo(config, local.root);
  const base = { branch: local.branch, headSha: local.headSha };
  if (isFailure(repo)) {
    return { resolved: false, code: repo.code, reason: repo.reason, tokenSource: "none", ...base };
  }
  const { source: tokenSource } = await resolveToken(projectPath, config, repo);
  return {
    resolved: true,
    repo: {
      ...repo.ref,
      source: repo.source,
      remoteName: repo.remoteName,
      kind: repo.host.kind,
      webUrl: `${repo.host.webBase}/${repo.ref.owner}/${repo.ref.repo}`
    },
    tokenSource,
    ...base
  };
}
async function openSession(projectPath) {
  const config = await readConfig(projectPath);
  const root = config?.owner && config.repo ? null : await getToplevel(projectPath);
  const repo = await resolveRepo(config, root);
  if (isFailure(repo)) throw new AppError(repo.code, repo.reason);
  if (!repo.host.apiBase) throw new AppError("UNSUPPORTED_HOST", "\u8BE5\u4ED3\u5E93\u4E0D\u5728 GitHub \u4E0A");
  const { token } = await resolveToken(projectPath, config, repo);
  if (!token) throw new AppError("NO_TOKEN", "\u6CA1\u6709\u53EF\u7528\u7684 GitHub token\uFF0C\u8BF7\u5728\u8BBE\u7F6E\u4E2D\u586B\u5199");
  const { owner, repo: name } = repo.ref;
  return {
    repo,
    client: new GithubClient({ apiBase: repo.host.apiBase, token }),
    repoPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
  };
}

// src/backend/actions.service.ts
function mapWorkflow(w) {
  return { id: w.id, name: w.name, path: w.path, state: w.state, htmlUrl: w.html_url };
}
function mapRun(r) {
  return {
    id: r.id,
    name: r.name ?? "",
    displayTitle: r.display_title ?? r.name ?? "",
    workflowId: r.workflow_id,
    runNumber: r.run_number,
    runAttempt: r.run_attempt ?? 1,
    event: r.event,
    status: r.status,
    conclusion: r.conclusion ?? null,
    branch: r.head_branch ?? null,
    headSha: r.head_sha,
    actor: r.actor ? { login: r.actor.login, avatarUrl: r.actor.avatar_url } : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    runStartedAt: r.run_started_at ?? null,
    htmlUrl: r.html_url
  };
}
function mapStep(s) {
  return {
    number: s.number,
    name: s.name,
    status: s.status,
    conclusion: s.conclusion ?? null,
    startedAt: s.started_at ?? null,
    completedAt: s.completed_at ?? null
  };
}
function mapJob(j) {
  return {
    id: j.id,
    name: j.name,
    status: j.status,
    conclusion: j.conclusion ?? null,
    startedAt: j.started_at ?? null,
    completedAt: j.completed_at ?? null,
    htmlUrl: j.html_url,
    runnerName: j.runner_name ?? null,
    steps: Array.isArray(j.steps) ? j.steps.map(mapStep) : []
  };
}
async function listWorkflows(s) {
  const res = await s.client.get(`${s.repoPath}/actions/workflows?per_page=100`);
  return (res.workflows ?? []).map(mapWorkflow);
}
async function listRuns(s, f) {
  const q = new URLSearchParams({ per_page: String(f.perPage ?? 30), page: String(f.page ?? 1) });
  if (f.branch) q.set("branch", f.branch);
  if (f.status) q.set("status", f.status);
  if (f.event) q.set("event", f.event);
  const base = f.workflowId ? `${s.repoPath}/actions/workflows/${f.workflowId}/runs` : `${s.repoPath}/actions/runs`;
  const res = await s.client.get(`${base}?${q}`);
  return { totalCount: res.total_count ?? 0, runs: (res.workflow_runs ?? []).map(mapRun) };
}
async function getRunDetail(s, runId) {
  const [run2, jobs] = await Promise.all([
    s.client.get(`${s.repoPath}/actions/runs/${runId}`),
    s.client.get(`${s.repoPath}/actions/runs/${runId}/jobs?filter=latest&per_page=100`)
  ]);
  return { run: mapRun(run2), jobs: (jobs.jobs ?? []).map(mapJob) };
}

// src/backend/server.ts
var PLUGIN = "cloud-github-actions";
var SKILL_NAME = "gh-actions";
function installSkill() {
  try {
    const home = process.env.HOME || process.env.USERPROFILE;
    if (!home) return;
    const source = import_path3.default.join(__dirname, "..", "skill", "SKILL.md");
    if (!import_fs3.default.existsSync(source)) return;
    const content = import_fs3.default.readFileSync(source, "utf8");
    const target = import_path3.default.join(home, ".claude", "skills", SKILL_NAME, "SKILL.md");
    const current = import_fs3.default.existsSync(target) ? import_fs3.default.readFileSync(target, "utf8") : null;
    if (current === content) return;
    import_fs3.default.mkdirSync(import_path3.default.dirname(target), { recursive: true });
    import_fs3.default.writeFileSync(target, content, "utf8");
    console.error(`[${PLUGIN}] ${current === null ? "Installed" : "Updated"} /${SKILL_NAME} skill at ${target}`);
  } catch (e) {
    console.error(`[${PLUGIN}] Could not install skill:`, e.message);
  }
}
function positiveInt(raw, name) {
  if (raw === null || raw === void 0 || raw === "") return void 0;
  if (!/^\d{1,15}$/.test(raw) || Number(raw) <= 0) throw new AppError("BAD_REQUEST", `${name} \u5FC5\u987B\u662F\u6B63\u6574\u6570`);
  return Number(raw);
}
function idParam(raw) {
  const id = positiveInt(raw, "id");
  if (id === void 0) throw new AppError("BAD_REQUEST", "\u7F3A\u5C11 id");
  return id;
}
function runFilter(q) {
  const status = q.get("status") || void 0;
  if (status && !RUN_STATUS_FILTERS.includes(status)) {
    throw new AppError("BAD_REQUEST", `\u4E0D\u652F\u6301\u7684 status\uFF1A${status}`);
  }
  const event = q.get("event") || void 0;
  if (event && !/^[a-z_]{1,64}$/.test(event)) throw new AppError("BAD_REQUEST", "event \u683C\u5F0F\u4E0D\u6B63\u786E");
  const branch = q.get("branch") || void 0;
  if (branch && branch.length > 255) throw new AppError("BAD_REQUEST", "branch \u8FC7\u957F");
  const perPage = positiveInt(q.get("per_page"), "per_page");
  return {
    workflowId: positiveInt(q.get("workflow"), "workflow"),
    branch,
    status,
    event,
    page: positiveInt(q.get("page"), "page"),
    perPage: perPage ? Math.min(perPage, 100) : void 0
  };
}
var routes = [
  { method: "GET", pattern: /^\/health$/, needsPath: false, handler: async () => ({ plugin: PLUGIN }) },
  { method: "GET", pattern: /^\/context$/, handler: async ({ projectPath }) => buildContext(projectPath) },
  {
    method: "GET",
    pattern: /^\/config$/,
    handler: async ({ projectPath }) => toView(await readConfig(projectPath))
  },
  {
    method: "PUT",
    pattern: /^\/config$/,
    handler: async ({ projectPath, body }) => writeConfig(projectPath, await body())
  },
  {
    method: "GET",
    pattern: /^\/workflows$/,
    handler: async ({ projectPath }) => listWorkflows(await openSession(projectPath))
  },
  {
    method: "GET",
    pattern: /^\/runs$/,
    handler: async ({ projectPath, query }) => {
      const filter = runFilter(query);
      return listRuns(await openSession(projectPath), filter);
    }
  },
  {
    method: "GET",
    pattern: /^\/runs\/(\d+)$/,
    handler: async ({ projectPath, params }) => {
      const id = idParam(params[0]);
      return getRunDetail(await openSession(projectPath), id);
    }
  },
  // ---- MVP 阶段实现：先注册路由，返回统一的 NOT_IMPLEMENTED ----
  { method: "GET", pattern: /^\/jobs\/(\d+)\/logs$/, handler: async () => notImplemented("\u65E5\u5FD7\u67E5\u770B") },
  { method: "GET", pattern: /^\/workflows\/(\d+)\/inputs$/, handler: async () => notImplemented("\u8BFB\u53D6 workflow_dispatch \u53C2\u6570") },
  { method: "POST", pattern: /^\/workflows\/(\d+)\/dispatch$/, handler: async () => notImplemented("\u624B\u52A8\u89E6\u53D1 workflow") },
  { method: "POST", pattern: /^\/runs\/(\d+)\/(rerun|rerun-failed|cancel)$/, handler: async () => notImplemented("\u91CD\u8DD1\u4E0E\u53D6\u6D88") },
  { method: "POST", pattern: /^\/jobs\/(\d+)\/rerun$/, handler: async () => notImplemented("\u91CD\u8DD1\u5355\u4E2A job") }
];
installSkill();
var server = import_http4.default.createServer(createRouter(routes));
server.listen(0, "127.0.0.1", () => {
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  process.stdout.write(JSON.stringify({ ready: true, port }) + "\n");
});
server.on("error", (err) => {
  console.error(`[${PLUGIN}] Server error:`, err.message);
  process.exit(1);
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
