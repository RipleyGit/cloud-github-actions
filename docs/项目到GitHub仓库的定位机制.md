# 项目到 GitHub 仓库的定位机制

> 状态：设计稿 v0.1（2026-12-07）
> 相关文档：[GitHub Actions 插件：可行性分析与实现方案](./GitHub-Actions插件可行性分析与实现方案.md)

要回答的问题：用户从 CloudCLI 的某个项目进入 Actions 标签页时，插件怎么知道该展示 GitHub 上哪个仓库、哪条分支的流水线。

## 1. 插件拿到的只有本地路径

宿主通过 `api.context.project` 传给插件两个字段（见宿主源码 `src/modules/plugins/PluginTabContent.tsx`）：

```ts
project: {
  name: string; // 宿主数据库里的 projectId，对插件来说是不透明的稳定 ID
  path: string; // 项目的本地绝对路径，取值为 fullPath || path || ''，可能为空字符串
} | null
```

GitHub 侧并不知道本地路径，所以插件必须自己完成"本地路径 → `host/owner/repo`"的映射。claude-github-issue 完全依赖配置文件：用户在设置里手动填写 owner 和 repo。本插件在此基础上增加了根据 git remote 自动识别的能力，手动配置保留，用来覆盖自动识别的结果。

## 2. 解析流程

前端每次 RPC 都把 `api.context.project.path` 作为 `?path=` 参数传给后端，后端每次请求都重新解析，不需要在前端维护任何映射：

```text
path 为空或不是已存在的绝对路径目录 → 返回 INVALID_PATH

1. .GitHubActions/config.json 显式写了 owner 和 repo   → 使用配置（source = config）
2. 否则执行 git -C <path> rev-parse --show-toplevel    → 找到仓库根目录
   执行 git -C <根目录> remote                          → 选择 remote：
        有 origin   → 用 origin
        有 upstream → 用 upstream
        其他情况    → 用第一个 remote
   执行 git -C <根目录> remote get-url <remote>         → 解析 URL（source = remote）
3. 不是 git 仓库、没有 remote、URL 无法解析，或者主机明确不是 GitHub
   → 返回 resolved=false 和原因，前端打开设置表单，让用户手动填写
4. 用户保存后写入 config.json，下次走第 1 步
```

后端进程继承了宿主的 `PATH` 和 `HOME`，所以能找到 `git` 并读到用户的 git 配置。git 命令一律用 `execFile` 加参数数组调用，不经过 shell，并设置超时。

## 3. remote URL 解析规则

实现位于 `src/shared/remote.ts`，测试位于 `tests/remote.test.ts`。

| remote 形式 | 解析结果 |
| --- | --- |
| `https://github.com/owner/repo.git` | github.com / owner / repo |
| `https://user:xxxx@github.com/owner/repo` | 同上，丢弃 URL 里的凭据，并且不写进日志 |
| `git@github.com:owner/repo.git`（scp 风格） | 同上 |
| `ssh://git@github.com:22/owner/repo.git` | 同上 |
| `git://github.com/owner/repo.git` | 同上 |
| 主机名大小写不同，或结尾带 `/` | 主机名转成小写，去掉结尾的 `/` 和 `.git` |

解析得到 `host` 之后，再推导出 API 地址和网页地址：

| host | apiBase | webBase | kind |
| --- | --- | --- | --- |
| `github.com` | `https://api.github.com` | `https://github.com` | `github` |
| `<sub>.ghe.com`（GHE.com 数据驻留） | `https://api.<sub>.ghe.com` | `https://<sub>.ghe.com` | `ghe-cloud` |
| `gitlab.com`、`gitee.com`、`bitbucket.org` 等已知的非 GitHub 主机 | 无 | 无 | `unsupported` |
| 其他主机 | `https://<host>/api/v3` | `https://<host>` | `enterprise-candidate` |

有了 `owner/repo` 之后：

- 网页：`{webBase}/{owner}/{repo}/actions`，run 详情是 `{webBase}/{owner}/{repo}/actions/runs/{runId}`。实际跳转时优先使用 API 返回的 `html_url`。
- API：`{apiBase}/repos/{owner}/{repo}/actions/...`

## 4. 边界情况

| 情况 | 处理 |
| --- | --- |
| 项目目录不是 git 仓库 | 自动识别失败，走手动配置 |
| 项目是 monorepo 的子目录 | `--show-toplevel` 会向上找到仓库根目录，使用根目录的 remote。GitHub 不按子目录区分 workflow，插件也不区分 |
| git worktree | `--show-toplevel` 返回 worktree 自己的目录，remote 和当前分支都能正常取到 |
| fork | 默认使用 origin，也就是 fork 本身。如果想看上游仓库的 CI，在设置里手动填写上游的 owner/repo |
| SSH 别名（`~/.ssh/config` 里配置了 `Host gh`，remote 写成 `gh:owner/repo`） | 主机名不含点时，执行 `ssh -G <别名>` 读取 `hostname` 字段得到真实主机名（如 `github.com`）。读取失败时按无法识别处理 |
| 自建 GHES | 单看 URL 无法确认 `git.mycorp.com` 是不是 GHES，所以只标记为 `enterprise-candidate`。第一次 API 请求成功就算确认，失败时提示用户在设置里检查主机和 token |
| 远程仓库在 GitLab、Gitee 等平台 | 返回 `UNSUPPORTED_HOST`，提示"该仓库不在 GitHub 上"，不去拼接错误的 API 地址 |
| 切换项目 | 宿主触发 `onContextChange(ctx)`，前端用新的 `path` 重新请求全部数据，状态按项目自然隔离 |

## 5. 定位到具体流水线：分支与提交

确定仓库只是第一步，进入页面后默认展示哪些 run，还要看本地的 git 状态：

1. `git symbolic-ref --short -q HEAD` 取得当前分支，run 列表默认按 `branch=<当前分支>` 过滤，打开页面就能看到"我这个分支的 CI 状态"。处于 detached HEAD 时命令以非 0 退出，此时不按分支过滤。不用 `git branch --show-current`，因为它需要 git 2.22 以上，开发机上的旧版本 git 没有这个选项（已实测）。
2. `git rev-parse HEAD` 取得当前提交，与 run 的 `head_sha` 比对，可以精确标出"当前这个提交的 CI 结果"（二期功能）。

这些命令都只读本地数据，执行很快，每次请求 `/context` 时重新获取，不做缓存。

## 6. 与 claude-github-issue 的差异

| 方面 | claude-github-issue | 本插件 |
| --- | --- | --- |
| 仓库来源 | 只能手动配置 | 手动配置优先，其次自动识别 git remote |
| 配置文件 | `.GitHubBoard/github-sync.json` | `.GitHubActions/config.json`，token 可以回退读取 `.GitHubBoard` 的配置 |
| 主机 | 只支持 github.com | github.com、GHE.com，以及经确认的 GHES |
| 分支感知 | 无 | 默认按当前分支过滤 |
