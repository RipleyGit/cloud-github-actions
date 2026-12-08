# GitHub Actions 插件：可行性分析与实现方案

> 状态：设计稿 v0.1（2026-12-07）
> 参考实现：[szmidtpiotr/claude-github-issue](https://github.com/szmidtpiotr/claude-github-issue) v1.11.0
> 宿主：CloudCLI（[siteboon/claudecodeui](https://github.com/siteboon/claudecodeui)），插件契约核对基于 main 分支 `747a8e2`（2026-12-04）
> 相关文档：[项目到 GitHub 仓库的定位机制](./项目到GitHub仓库的定位机制.md)

## 1. 结论

可行。CloudCLI 的插件机制（一个前端 tab 加一个本地 Node 后端进程）足以承载 GitHub Actions 的查看和操作，架构可以沿用 claude-github-issue。和 issue 插件相比，Actions 插件有三点真正不同，方案需要专门处理：

1. **数据实时变化**：run 和 job 的状态在几分钟内持续更新，需要自适应轮询，并配合 ETag 控制 API 配额。
2. **日志体积大**：单个 job 的日志实测可达 4MB 以上，后端必须按 step 切分或只取尾部再返回。
3. **有写操作**：触发、取消、重跑会影响真实的 CI 资源，必须加确认，权限也要收紧。

## 2. 参考项目分析：claude-github-issue

### 2.1 插件契约（已在宿主源码中核实）

| 环节 | 机制 | 宿主源码 |
| --- | --- | --- |
| 声明 | `manifest.json` 声明 `name`、`entry`（前端）、`server`（后端）、`slot`。`name` 必须匹配 `^[a-zA-Z0-9_-]+$`，`slot` 目前只允许 `tab` | `server/modules/plugins/plugin-registry.service.ts` |
| 安装 | 设置页填入仓库 URL，宿主 `git clone` 到 `~/.claude-code-ui/plugins/<dir>`，**不执行构建** | 同上 |
| 前端加载 | 宿主带鉴权 fetch 入口 JS，转成 Blob URL 后 `import()`，再调用模块导出的 `mount(container, api)`，卸载时调用 `unmount(container)` | `src/modules/plugins/PluginTabContent.tsx` |
| 前端 API | `api.context`（`theme`、`project: {name, path}`、`session`）、`api.onContextChange(cb)`（返回取消订阅函数）、`api.rpc(method, path, body?)` | 同上 |
| 后端进程 | 宿主执行 `node <server>`，`cwd` 是插件目录。进程须在 10 秒内向 stdout 打印一行 `{"ready":true,"port":N}`，否则会被杀掉 | `server/modules/plugins/plugin-process.service.ts` |
| 后端环境变量 | 只有 `PATH`、`HOME`、`NODE_ENV`、`PLUGIN_NAME`（Windows 另有少量系统变量），不继承宿主的其他环境变量 | 同上 |
| RPC 转发 | `/api/plugins/:name/rpc/*` 被转发到 `http://127.0.0.1:<port>/*`，query 原样保留，请求体按 JSON 重新序列化，响应以 pipe 方式回传 | `server/modules/plugins/plugins.routes.ts` |
| 插件 secrets | `plugins.json` 里每个插件的 `secrets` 会以 `x-plugin-secret-<key>` 请求头传给后端，但宿主没有提供设置它的 UI | 同上 |
| WebSocket | `/plugin-ws/<name>` 被代理到插件的 `ws://127.0.0.1:<port>/ws`，用宿主 JWT 鉴权 | `server/modules/websocket/services/plugin-websocket-proxy.service.ts` |

宿主有两个限制会直接影响设计：

- **遇到非 2xx 响应，`api.rpc` 直接抛出 `RPC error ${status}`，响应体会丢失。** 因此预期内的错误（未配置、GitHub 返回 4xx 等）都要用 HTTP 200 返回，并在响应体里携带错误码。
- **`api.rpc` 固定调用 `res.json()`**，前端无法通过它接收 SSE 或流式数据。WebSocket 代理需要宿主的 JWT，插件只能去读宿主的 localStorage，属于 hack。所以 MVP 采用轮询。

### 2.2 开发规范（来自 CLAUDE.md 与代码）

- **构建**：前端用 Vite lib 模式输出单个 ESM 文件（`dist/frontend.js`），React 打进包内，必须使用 `jsxRuntime: 'classic'`（否则会与宿主的 React 冲突），`process.env` 定义为 `{}`，CSS 以 `?inline` 字符串注入 `<head>`。后端用 esbuild 打成 CJS、目标 node18，不依赖 HTTP 框架，路由手写。
- **`dist/` 必须提交**：宿主安装时不会构建，缺少 dist 时 RPC 会返回 503。
- **样式隔离**：所有 class 加统一前缀（issue 插件用 `cgi-`），深浅主题用根节点 class 加 CSS 变量切换。
- **配置**：按项目存放在 `<project>/.GitHubBoard/github-sync.json`。`GET /config` 只返回 `hasToken`，从不回传 token。保存时 token 留空表示保留原值。
- **缓存**：内存 TTL 缓存，按 `owner/repo` 共享，写操作后按前缀失效。
- **分层**：`server.ts` 负责路由，`*.service.ts` 负责业务，`github.service.ts` 是对 REST 的薄封装，`shared/` 放前后端共用的纯逻辑。
- **测试**：esbuild 打包 `tests/*.test.ts` 后用 `node:test` 运行，通过替换 `globalThis.fetch` 模拟 GitHub。
- **Skill 联动**：后端启动时把 `skill/SKILL.md` 复制到 `~/.claude/skills/<name>/SKILL.md`，内容不一致时覆盖，这样 Claude 对话里可以直接使用对应的 slash 命令。
- **发布**：源码和 dist 一起提交，经 PR 合并到 `main` 后执行 `gh release create vX.Y.Z`，版本号遵循 semver。

### 2.3 不照搬的地方

| issue 插件的做法 | 问题 | 本插件的做法 |
| --- | --- | --- |
| 响应头设置 `Access-Control-Allow-Origin: *` | 宿主在服务端转发请求，用不到 CORS。加了这个头，浏览器里任何网页都能读写 `127.0.0.1` 上的插件端口 | 不发 CORS 头，`OPTIONS` 一律拒绝。写接口要求 `Content-Type: application/json`，迫使跨域请求走预检，而预检会失败 |
| 信任任意 `path` 参数 | 可以对任意目录读写配置 | 校验 `path` 必须是已存在的绝对路径目录 |
| 出错时返回 500 | 前端只能看到 `RPC error 500` | 统一返回 200 加 `{ok:false, code, error}`，路由不存在才返回 404 |
| token 明文存放在项目目录，靠用户自己配 `.gitignore` | 容易被误提交 | 写配置时自动把 `.GitHubActions/` 追加到项目的 `.gitignore` |

## 3. GitHub Actions API 的关键事实

| 事实 | 对设计的影响 | 来源 |
| --- | --- | --- |
| 运行中 job 的 `GET /actions/jobs/{id}/logs` 结果不稳定：抽查 3 个 in_progress 的 job，1 个返回 404（"The specified blob does not exist"），2 个返回 200 | 运行中的日志只能靠"轮询 + 404 重试"获取。GitHub 网页上的实时日志走的是非公开通道，不能依赖 | 2026-12-07 在 nodejs/node 上实测 |
| 单个 job 的日志可达 4MB 以上 | 后端按 step 切分或只取尾部，前端折叠展示，不把整段塞进 DOM | 同上 |
| 日志、artifact 下载接口返回 302，跳转到带签名的 blob 地址 | 后端 `fetch` 自动跟随跳转即可。artifact 的签名地址大约 1 分钟过期 | REST 文档 |
| 每个 token 每小时 5000 次请求，返回 304 的条件请求不计入限额 | 所有 GET 都带 `If-None-Match` | 响应头实测带 ETag |
| dispatch 接口支持 `return_run_details: true`，会返回 200 和 run ID，不再是 204 | 触发后可以直接跳到对应的 run。GHES 等旧环境不支持该参数时，去掉参数重试 | [GitHub Changelog 2026-02-19](https://blog.github.com/changelog/2026-02-19-workflow-dispatch-api-now-returns-run-ids/) |
| job ID 就是 check run ID | 可以用 `/check-runs/{job_id}/annotations` 拿到结构化的错误和警告 | REST 文档 |

### 3.1 token 权限

- classic PAT：`repo`。只有修改 `.github/workflows/*` 文件时才需要 `workflow`，本插件不需要。
- fine-grained token：Actions（Read and write）、Contents（Read，用于读取 workflow YAML）、Metadata（Read）。
  二期的失败诊断要读 annotations，还需要 Checks（Read）；没有这项时诊断面板只显示失败 step 的日志尾部。
- 部署审批除了 token 权限，还要求当前用户是该 environment 的 required reviewer（GitHub 返回 `current_user_can_approve`）。
  fine-grained token 审批部署具体需要哪一项权限，还没有在真实仓库上确认；classic PAT 的 `repo` 足够。

## 4. 实现方案

### 4.1 架构映射

| issue 插件 | actions 插件 | 说明 |
| --- | --- | --- |
| `github.service.ts` | `backend/github.client.ts` | 增加 ETag 条件请求、可配置的 `apiBase`（GHES）、空响应（202/204）处理 |
| `issues.service.ts` | `backend/actions.service.ts` | workflows、runs、jobs、日志、写操作 |
| `config.service.ts` | `backend/config.service.ts` | 配置文件改为 `.GitHubActions/config.json`，回退读取 `.GitHubBoard/github-sync.json` |
| （无） | `backend/git.service.ts`、`backend/repo.service.ts` | 根据 git remote 自动识别仓库，见[定位机制](./项目到GitHub仓库的定位机制.md) |
| `ai.service.ts` | `backend/diagnose.ts`（纯函数）+ `actions.service.ts` 的 `diagnoseRun` | 失败诊断：annotations 加失败 step 的日志尾部，不调用 AI，整理成文本交给 Claude |
| `skill/SKILL.md`（`/github-task`） | `skill/SKILL.md`（`/gh-actions`） | 优先调用 `gh` CLI |
| 30 秒定时刷新 | 自适应轮询 | 见 4.4 |

### 4.2 后端路由

所有路由都带 `?path=<项目绝对路径>`，响应统一为 `{ok:true, data}` 或 `{ok:false, code, error}`。

| 方法与路径 | 作用 | 阶段 |
| --- | --- | --- |
| `GET /health` | 健康检查 | MVP |
| `GET /context` | 解析出的仓库、当前分支、HEAD、token 来源、网页地址 | MVP |
| `GET /config`、`PUT /config` | 读写配置，不回传 token | MVP |
| `GET /workflows` | workflow 列表 | MVP |
| `GET /runs?workflow=&branch=&status=&event=&page=` | run 列表 | MVP |
| `GET /runs/:id` | run 详情，含 jobs 和 steps | MVP |
| `GET /jobs/:id/logs?step=N&tail=2000` | 按 step 切分后的日志 | MVP |
| `GET /workflows/:id/inputs?ref=` | 解析 `on.workflow_dispatch.inputs` | MVP |
| `POST /workflows/:id/dispatch` | `{ref, inputs}`，带 `return_run_details` | MVP |
| `POST /runs/:id/rerun`、`/rerun-failed`、`/cancel`，`POST /jobs/:id/rerun` | 写操作 | MVP |
| `GET /jobs/:id/annotations` | 结构化的错误和警告 | 二期 |
| `GET /runs/:id/diagnosis` | 失败 job 的 annotations（已定位到 step 和行）、失败 step 日志尾部、给 Claude 的 markdown | 二期 |
| `GET /runs/:id/artifacts`，`POST /artifacts/:id/download` | 列出 artifact，下载到项目目录 | 二期 |
| `GET/POST /runs/:id/pending-deployments` | 部署审批 | 二期 |
| `GET /head-status?sha=` | 当前 HEAD 提交上每个 workflow 最新一次 run 的汇总 | 二期 |

**日志切分方法**：jobs API 返回每个 step 的 `started_at` 和 `completed_at`（精确到秒），日志每行以 ISO 时间戳开头。把每一行归到"`started_at` 不晚于该行时间的最后一个 step"，同一秒内的边界行可能归错，可以接受。处理时去掉 ANSI 转义，保留 `##[group]`、`##[error]`、`##[warning]` 标记供前端着色。已完成 job 的完整日志在内存里缓存（限制条数），切换 step 时不重复下载。

**dispatch inputs**：先用 contents API 读取 workflow 文件，再用 `yaml` 包解析（打进后端 bundle）。`on` 可能是字符串、数组或对象，三种都要处理。input 类型包括 string、boolean、choice、number、environment，所有值都转成字符串后提交。

### 4.3 前端 UI

- **布局**：顶栏显示仓库链接、当前分支、刷新和设置按钮；左栏是 workflow 列表；主区是 run 列表，默认筛选当前分支；点开 run 后在右侧打开详情面板。
- **run 详情**：job 列表，展开后是 step 树。点击 step 才加载这一段日志，失败的 step 默认展开。
- **写操作**：全部要求确认，force-cancel 和部署审批要二次确认。
- **dispatch 表单**：根据 inputs 类型动态生成控件，ref 默认填当前分支。

### 4.4 轮询与配额

| 场景 | 间隔 |
| --- | --- |
| 列表中有 queued 或 in_progress 的 run，且标签页可见 | 5 秒 |
| 打开了运行中的 run 详情 | 4 秒 |
| 没有运行中的 run | 30 秒 |
| 标签页隐藏（`document.hidden`） | 暂停 |

后端为所有 GET 维护一个 ETag 缓存，键是 `token 哈希 + URL`，有容量上限。返回 304 时直接用缓存的 JSON。

### 4.5 Skill：`/gh-actions`

和 Claude Code 结合时最有价值的场景是"CI 挂了，让 Claude 看日志并修代码"。Skill 优先调用 `gh` CLI：`gh run list --branch`、`gh run view --log-failed`、`gh run rerun --failed`、`gh run watch`、`gh workflow run -f key=val`。如果没装 `gh`，再回退到读取插件配置里的 token，用 curl 调用 REST。插件的失败诊断面板另有"复制给 Claude"按钮（二期已实现），把 annotations 和失败日志尾部整理成一段 prompt。

### 4.6 token 来源

按以下顺序查找，找到即停：

1. `.GitHubActions/config.json` 里的 `token`
2. `.GitHubBoard/github-sync.json` 里的 `token`（复用 issue 插件的配置，已配置过 issue 插件的项目不用再配一次）
3. `gh auth token --hostname <host>`：只有配置里 `useGhCli: true` 时才启用。这个 token 拥有 gh 账号的全部权限，所以必须由用户主动开启。宿主启动的后端进程 `PATH` 可能不含 Homebrew 等目录（桌面应用直接启动时），因此先试 `PATH` 里的 `gh`，再试 `/opt/homebrew/bin/gh`、`/usr/local/bin/gh`、`/usr/bin/gh`、`/home/linuxbrew/.linuxbrew/bin/gh`（Windows 按 `PATHEXT` 补后缀）

## 5. 分期计划

| 阶段 | 内容 | 粗略工作量（估计） |
| --- | --- | --- |
| 骨架 | 工程配置、插件契约、配置与仓库识别、ETag 客户端、workflow/run 列表和 run 详情 | 已完成 |
| MVP | 按 step 切分日志、rerun/cancel、带 inputs 的 dispatch、确认框、`/gh-actions` skill | 已完成（见第 7 节，写操作待真实仓库验证） |
| 二期 | 失败诊断（annotations + 复制给 Claude）、artifacts、部署审批、当前 HEAD 的 CI 状态提示 | 已完成（见 7.2 节，部署审批待真实仓库验证） |
| 三期 | caches 管理、用量统计、variables 管理、workflow 文件校验（actionlint） | 按需 |

secrets 管理需要先用 libsodium sealed box 加密再上传，复杂度和风险都更高，建议放到最后，或者不做。

## 6. 风险与待定事项

1. **宿主版本差异**：本机安装的 `cloude-agent-agycli` 插件使用了 `"type": "agent"`，而 upstream 的 `ALLOWED_TYPES` 只有 `react`、`module`。本地宿主很可能是 fork 或更新的版本，联调前需要在实际使用的宿主上核对插件契约。
2. **独立插件，还是并入 issue 插件**：建议做独立插件，各占一个 tab、独立发布，只共享配置文件（4.6 第 2 步）。
3. **API 配额**：多个项目同时打开时轮询会叠加，ETag 缓存和"隐藏时暂停"是必做项。
4. **GHES 识别**：非 github.com 的主机无法仅凭 URL 判断是否为 GitHub Enterprise Server，详见定位机制文档第 4 节。

## 7. 实现现状（MVP，2026-12-07）

| 模块 | 文件 | 状态 | 验证方式 |
| --- | --- | --- | --- |
| 插件声明与构建 | `manifest.json`、`vite.config.ts`、`package.json` | 完成 | 构建 |
| 后端入口、路由、ready 信号、skill 安装 | `src/backend/server.ts`、`src/backend/http.ts` | 完成 | curl |
| 配置读写、自动追加 `.gitignore` | `src/backend/config.service.ts` | 完成 | 单元测试 |
| git 信息与仓库识别 | `git.service.ts`、`repo.service.ts`、`src/shared/remote.ts` | 完成 | 单元测试 + 真实仓库 |
| ETag 客户端、日志下载（手动跟随 302） | `src/backend/github.client.ts` | 完成 | 单元测试 + 真实仓库 |
| workflows、runs、run 详情 | `src/backend/actions.service.ts` | 完成 | 真实仓库 |
| 按 step 切分日志 | `logs.parse.ts`、`logs.service.ts` | 完成 | 单元测试 + 真实日志 |
| workflow_dispatch 参数解析与校验 | `workflow-inputs.ts` | 完成 | 单元测试 + 真实 workflow |
| 手动触发、rerun、rerun-failed、cancel、单 job 重跑 | `actions.service.ts` | 完成 | **仅单元测试（模拟 GitHub）** |
| 前端：日志查看、确认框、dispatch 表单 | `LogViewer.tsx`、`ConfirmDialog.tsx`、`DispatchModal.tsx` | 完成 | 本地模拟宿主 + 浏览器 |
| 本地模拟宿主 | `scripts/dev-host.mjs` | 完成 | — |
| `/gh-actions` skill | `skill/SKILL.md` | 初版 | 未实测 |

验证用的真实仓库是 `cli/cli`（只读）。写操作没有对任何真实仓库执行过，需要在你自己的仓库上手动验证一次。
插件还没有装进 CloudCLI 宿主运行过；本地模拟宿主按宿主源码的契约实现（Blob 之外的部分一致：`mount(container, api)`、RPC 转发、ready 信号）。

### 7.1 日志切分的实测结果

`cli/cli` 的 build job（898 行，10 个 step）：每个 step 的首行都正确落在 `##[group]Run ...` 上，失败 step 的末行是 `Process completed with exit code 1.`，`Post job cleanup.` 和 `Cleaning up orphan processes` 分别归到 post 步骤和 Complete job。切分规则见 `src/backend/logs.parse.ts` 顶部注释。

### 7.2 二期实现现状（2026-12-07）

| 功能 | 文件 | 验证方式 |
| --- | --- | --- |
| 失败诊断：annotations、失败 step 日志尾部、"复制给 Claude" 的 markdown | `diagnose.ts`、`actions.service.ts`、`RunExtras.tsx` | 单元测试 + 真实仓库 |
| 从诊断"定位日志"：展开 job 和 step，滚动并高亮对应行 | `RunDetail.tsx`、`LogViewer.tsx` | 浏览器 |
| 日志默认滚到最后一条报错（没有报错时滚到底部） | `LogViewer.tsx` | 浏览器 |
| artifacts 列表、下载到 `.GitHubActions/artifacts/<runId>/`（不解压，上限 1GB） | `actions.service.ts`、`github.client.ts` | 真实仓库（58.9MB） |
| 部署审批：只允许审批 `current_user_can_approve` 的环境，确认后提交 | `actions.service.ts`、`RunExtras.tsx` | **仅单元测试（模拟 GitHub）** |
| 顶栏当前提交 CI 徽标（运行中 10 秒刷新，否则 60 秒） | `HeadBadge.tsx` | 单元测试 + 真实仓库 |

**annotation 定位**：annotation 的 `start_line` 和解析出的 job 日志行号不是同一套编号（实测 346 对 571），所以按消息文本匹配
`##[error]` / `##[warning]` 行。problem matcher 产生的 annotation 在日志里没有对应行，这类只显示、不提供"定位日志"。

**诊断面板的触发条件**：run 结论是 failure、timed_out 或 startup_failure。run 没有 job 时（例如 workflow 文件本身有错），面板提示没有失败的 job。
