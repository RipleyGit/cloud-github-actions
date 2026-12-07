# cloud-github-actions — Agent Context

CloudCLI（siteboon/claudecodeui）插件：在项目工作区增加一个 GitHub Actions 标签页。
设计文档：[docs/GitHub-Actions插件可行性分析与实现方案.md](docs/GitHub-Actions插件可行性分析与实现方案.md)、
[docs/项目到GitHub仓库的定位机制.md](docs/项目到GitHub仓库的定位机制.md)。

## 插件契约（不要破坏）

- `manifest.json` 声明 `entry: dist/frontend.js`、`server: dist/backend.js`、`slot: tab`。
- **`dist/` 必须提交**。宿主 git clone 后直接使用 dist，不执行构建。根目录 `.gitignore` 里有 `!/dist/` 例外规则，不要删。
- 前端导出 `mount(container, api)` / `unmount(container)`；`vite.config.ts` 里 `jsxRuntime: 'classic'` 不能改，每个 TSX 文件都要 `import React`。
- 后端启动后 10 秒内向 stdout 打印 `{"ready":true,"port":N}`。stdout 只用于这一行，日志一律写 stderr。
- 宿主的 `api.rpc` 遇到非 2xx 会丢弃响应体：预期内错误用 HTTP 200 + `{ok:false, code, error}` 返回（见 `src/shared/types.ts` 的 `RpcResult`）。
- 后端不发 CORS 头，写接口要求 `Content-Type: application/json`，所有路由（除 `/health`）校验 `?path=`。
- CSS class 统一 `cga-` 前缀。
- 永远不要把 token 返回给前端或写进日志。

## 目录

```text
src/shared/    前后端共用：types.ts（API 类型）、remote.ts（remote URL 解析，纯函数）
src/backend/   server.ts（路由表）、http.ts（路由层与错误约定）、config.service.ts、
               git.service.ts、repo.service.ts（路径→仓库+token）、github.client.ts（ETag）、actions.service.ts、
               logs.parse.ts / logs.service.ts（日志切分）、workflow-inputs.ts、diagnose.ts（失败诊断纯函数）
src/frontend/  index.tsx（mount）、App.tsx、rpc.ts（类型化 RPC）、usePolling.ts、各组件、styles.css
tests/         node:test，`npm test` 用 esbuild 打包后运行
skill/SKILL.md /gh-actions skill，后端启动时安装到 ~/.claude/skills/gh-actions/
```

## 开发流程

```bash
npm install
npm run typecheck && npm test && npm run build   # 提交前三项都要通过
git add src dist ...                              # 源码和 dist 一起提交
```

新增路由：在 `server.ts` 的 `routes` 里登记，业务放 `*.service.ts`，前端在 `rpc.ts` 加对应方法。
未实现的功能用 `notImplemented()`，保持统一的错误结构。

## 本地调试

```bash
npm run build && node scripts/dev-host.mjs <项目路径> [端口]   # 默认 http://127.0.0.1:5174/
```

`scripts/dev-host.mjs` 模拟宿主：启动 dist/backend.js、转发 /rpc/*、调用 mount(container, api)。

## 当前进度

MVP 和二期已完成：日志按 step 切分、dispatch、rerun/cancel、确认框；失败诊断（annotations 按文本定位到日志行、
"复制给 Claude"）、artifacts 下载、部署审批、当前提交 CI 徽标。dispatch、rerun/cancel、部署审批只有模拟 GitHub 的
单元测试，没有对真实仓库执行过。现状见设计文档 7.2 节，三期见第 5 节。
`npm test` 不访问网络，写操作的测试一律用模拟 fetch。
