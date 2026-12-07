# cloud-github-actions

A [CloudCLI (claudecodeui)](https://github.com/siteboon/claudecodeui) plugin that adds a **GitHub Actions** tab to each project: workflows, runs on your current branch, jobs and steps. It also installs a `/gh-actions` skill so Claude can read failed CI logs and re-run jobs from chat.

> Status: **v0.3.0**. Workflows, runs, per-step logs, re-run / cancel and manual dispatch (with inputs).
> Phase 2: failure diagnosis with a "copy for Claude" button and jump-to-log-line, artifact download into the project,
> pending deployment approval, and a CI badge for the current commit.
> Dispatch, re-run, cancel and deployment approval are covered by mocked tests only so far.
> Design docs (Chinese): [docs/](docs/)

## Install

CloudCLI → **Settings → Plugins** → paste `https://github.com/RipleyGit/cloud-github-actions` → **Install**.

## How it finds the repository

1. `owner`/`repo` set in the tab's ⚙ settings (`<project>/.GitHubActions/config.json`), otherwise
2. the project's git remote (`origin`, then `upstream`), including SSH host aliases and GitHub Enterprise hosts.

Token lookup: the plugin's own config → the GitHub Issues plugin's `.GitHubBoard/github-sync.json` → `gh auth token` (opt-in).
Required permissions: classic PAT `repo`, or fine-grained Actions (read/write), Contents (read), Metadata (read),
plus Checks (read) for annotations in the failure diagnosis.
The config file holds a token; the plugin adds `.GitHubActions/` to the project's `.gitignore` automatically.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build     # writes dist/frontend.js and dist/backend.js — commit both
```

## License

MIT
