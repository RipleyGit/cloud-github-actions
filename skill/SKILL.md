---
name: gh-actions
description: Inspect and operate GitHub Actions for the current project — list recent workflow runs, show why a run failed (failed job logs), re-run failed jobs, cancel a run, trigger a workflow_dispatch workflow, and watch a run until it finishes. Use when the user invokes /gh-actions or asks things like "CI 挂了吗", "为什么 CI 失败", "看下 Actions", "重跑失败的 job", "触发部署 workflow", "why did CI fail", "check the build", "rerun failed jobs", "is CI green on this branch".
---

# gh-actions skill

Work with the GitHub Actions runs of the repository in the current working directory.
Installed by the **cloud-github-actions** CloudCLI plugin.

## 1. Pick a tool

Prefer the `gh` CLI. It already knows the repo from the git remote and handles auth:

```bash
gh --version >/dev/null 2>&1 && gh auth status >/dev/null 2>&1 && echo GH_OK
```

If `GH_OK` is not printed, use the REST fallback in section 4.

## 2. Common tasks with gh

```bash
BRANCH=$(git symbolic-ref --short -q HEAD)

# Recent runs on the current branch (status, workflow, event, age)
gh run list --branch "$BRANCH" --limit 10

# Details of one run: jobs and steps
gh run view <run-id>

# Why did it fail? Only the logs of failed steps
gh run view <run-id> --log-failed | tail -n 200

# Watch a running run until it finishes (exit code reflects the result)
gh run watch <run-id> --exit-status

# List workflows, then trigger a workflow_dispatch workflow with inputs
gh workflow list
gh workflow run <workflow-file-or-name> --ref "$BRANCH" -f key=value
```

### Write operations — confirm first

Re-running, cancelling and dispatching use real CI minutes and can deploy things.
**Always show the user which run / workflow / ref you are about to act on and get an explicit "yes" before running:**

```bash
gh run rerun <run-id> --failed   # re-run only failed jobs
gh run rerun <run-id>            # re-run everything
gh run cancel <run-id>
```

## 3. Diagnosing a failure

1. `gh run list --branch "$BRANCH" --limit 5` → pick the latest failed run.
2. `gh run view <run-id>` → find the failed job and step.
3. `gh run view <run-id> --log-failed | tail -n 300` → read the error.
4. Explain the root cause, point to the file and line in this repo, propose (or apply, if the user asked) a fix.
5. Offer to re-run failed jobs after the fix is pushed (requires confirmation).

Keep log excerpts short in the reply — quote only the lines that show the error.

## 4. REST fallback (no gh)

The plugin stores a token in `.GitHubActions/config.json` (or `.GitHubBoard/github-sync.json`).
**Never print the token.** Read it into a variable without echoing:

```bash
CFG=.GitHubActions/config.json; [ -f "$CFG" ] || CFG=.GitHubBoard/github-sync.json
TOKEN=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1])).get('token',''))" "$CFG")
REMOTE=$(git remote get-url origin)
SLUG=$(python3 -c "import re,sys;m=re.search(r'github\.com[:/]([^/]+)/([^/]+?)(?:\.git)?/?$',sys.argv[1]);print(f'{m[1]}/{m[2]}' if m else '')" "$REMOTE")
API=https://api.github.com/repos/$SLUG
H=(-H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")

curl -s "${H[@]}" "$API/actions/runs?branch=$(git symbolic-ref --short -q HEAD)&per_page=10" \
  | python3 -c "import json,sys;[print(r['id'],r['status'],r['conclusion'],r['name'],r['head_branch']) for r in json.load(sys.stdin)['workflow_runs']]"
curl -s "${H[@]}" "$API/actions/runs/<run-id>/jobs" \
  | python3 -c "import json,sys;[print(j['id'],j['name'],j['conclusion']) for j in json.load(sys.stdin)['jobs']]"
curl -sL "${H[@]}" "$API/actions/jobs/<job-id>/logs" | tail -n 200
```

Write operations (confirm first): `POST $API/actions/runs/<id>/rerun-failed-jobs`, `POST $API/actions/runs/<id>/cancel`,
`POST $API/actions/workflows/<id>/dispatches` with body `{"ref":"<branch>","inputs":{...}}`.

If the repo is not on github.com (e.g. GitHub Enterprise), ask the user for the API base URL instead of guessing.
