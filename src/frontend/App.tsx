import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isActiveStatus, type ProjectContext, type RunList as RunListData, type Workflow } from '../shared/types';
import { useApi } from './ApiContext';
import type { HostContext } from './host';
import { createClient, errorMessage } from './rpc';
import { usePolling } from './usePolling';
import { WorkflowList } from './WorkflowList';
import { RunList } from './RunList';
import { RunDetail } from './RunDetail';
import { SettingsModal } from './SettingsModal';
import { ConfirmDialog, type ConfirmRequest } from './ConfirmDialog';
import { DispatchModal } from './DispatchModal';
import { HeadBadge } from './HeadBadge';

// 轮询间隔，见设计文档 4.4 节
const RUNS_ACTIVE_MS = 5000;
const RUNS_IDLE_MS = 30000;
const CONTEXT_MS = 30000;
const WORKFLOWS_MS = 60000;

export const App: React.FC = () => {
  const api = useApi();
  const [hostCtx, setHostCtx] = useState<HostContext>(api.context);
  useEffect(() => api.onContextChange(next => setHostCtx(next ?? api.context)), [api]);

  const projectPath = hostCtx.project?.path ?? '';
  const theme = hostCtx.theme === 'light' ? 'light' : 'dark';
  const client = useMemo(() => createClient(api, projectPath), [api, projectPath]);

  const [pctx, setPctx] = useState<ProjectContext | null>(null);
  const [ctxError, setCtxError] = useState<string | null>(null);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [selectedWorkflow, setSelectedWorkflow] = useState<number | null>(null);
  const [onlyCurrentBranch, setOnlyCurrentBranch] = useState(true);
  const [runs, setRuns] = useState<RunListData | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<number | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [showDispatch, setShowDispatch] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const runsSeq = useRef(0);

  // 切换项目时清空所有状态
  useEffect(() => {
    setPctx(null);
    setCtxError(null);
    setWorkflows([]);
    setSelectedWorkflow(null);
    setRuns(null);
    setRunsError(null);
    setSelectedRun(null);
    setConfirmReq(null);
    setShowDispatch(false);
  }, [projectPath]);

  const loadContext = useCallback(async () => {
    if (!projectPath) return;
    try {
      setPctx(await client.context());
      setCtxError(null);
    } catch (e) {
      setCtxError(errorMessage(e));
    }
  }, [client, projectPath]);
  usePolling(loadContext, CONTEXT_MS, [loadContext, refreshKey]);

  const ready = !!pctx?.resolved && pctx.tokenSource !== 'none';
  const branch = onlyCurrentBranch ? pctx?.branch ?? undefined : undefined;

  const loadWorkflows = useCallback(async () => {
    if (!ready) return;
    try {
      setWorkflows(await client.workflows());
    } catch (e) {
      setRunsError(errorMessage(e));
    }
  }, [client, ready]);
  usePolling(loadWorkflows, WORKFLOWS_MS, [loadWorkflows, refreshKey]);

  const loadRuns = useCallback(async () => {
    if (!ready) return;
    // 丢弃过期请求的结果，避免切换筛选后旧数据覆盖新数据
    const mine = ++runsSeq.current;
    try {
      const next = await client.runs({ workflow: selectedWorkflow ?? undefined, branch });
      if (mine === runsSeq.current) {
        setRuns(next);
        setRunsError(null);
      }
    } catch (e) {
      if (mine === runsSeq.current) setRunsError(errorMessage(e));
    }
  }, [client, ready, selectedWorkflow, branch]);
  // 切换 workflow 或分支筛选时先清空列表，避免在新标题下显示旧筛选的数据
  useEffect(() => {
    setRuns(null);
    setRunsError(null);
  }, [selectedWorkflow, branch]);

  const hasActive = runs?.runs.some(r => isActiveStatus(r.status)) ?? false;
  usePolling(loadRuns, hasActive ? RUNS_ACTIVE_MS : RUNS_IDLE_MS, [loadRuns, refreshKey]);

  const currentWorkflow = workflows.find(w => w.id === selectedWorkflow) ?? null;

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const settings = showSettings && (
    <SettingsModal
      client={client}
      context={pctx}
      onClose={() => setShowSettings(false)}
      onSaved={msg => {
        setShowSettings(false);
        setToast(msg);
        setRuns(null);
        setRefreshKey(k => k + 1);
      }}
    />
  );

  let body: React.ReactNode;
  if (!projectPath) {
    body = <div className="cga-empty">请先在左侧选择一个项目</div>;
  } else if (ctxError) {
    body = <div className="cga-notice cga-notice--error">{ctxError}</div>;
  } else if (!pctx) {
    body = <div className="cga-empty">加载中…</div>;
  } else if (!pctx.resolved) {
    body = (
      <div className="cga-notice">
        <p>{pctx.reason}</p>
        <button className="cga-btn cga-btn--primary" onClick={() => setShowSettings(true)}>打开设置</button>
      </div>
    );
  } else if (pctx.tokenSource === 'none') {
    body = (
      <div className="cga-notice">
        <p>已识别仓库 <code>{pctx.repo?.owner}/{pctx.repo?.repo}</code>，还需要一个 GitHub token 才能读取 Actions。</p>
        <button className="cga-btn cga-btn--primary" onClick={() => setShowSettings(true)}>填写 token</button>
      </div>
    );
  } else {
    body = (
      <div className="cga-layout">
        <WorkflowList workflows={workflows} selected={selectedWorkflow} onSelect={setSelectedWorkflow} />
        <main className="cga-main">
          {currentWorkflow && (
            <div className="cga-toolbar">
              <span className="cga-toolbar__title">{currentWorkflow.name}</span>
              <code className="cga-muted">{currentWorkflow.path}</code>
              <button
                className="cga-btn cga-btn--primary cga-toolbar__action"
                onClick={() => setShowDispatch(true)}
                disabled={currentWorkflow.state !== 'active'}
                title={currentWorkflow.state !== 'active' ? 'workflow 已禁用' : '手动触发（workflow_dispatch）'}
              >
                ▶ 手动触发
              </button>
            </div>
          )}
          <RunList data={runs} error={runsError} selected={selectedRun} onSelect={setSelectedRun} />
        </main>
        {selectedRun !== null && (
          <RunDetail
            client={client}
            runId={selectedRun}
            onClose={() => setSelectedRun(null)}
            confirm={setConfirmReq}
            notify={msg => {
              setToast(msg);
              void loadRuns();
            }}
          />
        )}
      </div>
    );
  }

  const dispatch = showDispatch && currentWorkflow && (
    <DispatchModal
      client={client}
      workflow={currentWorkflow}
      defaultRef={pctx?.branch ?? ''}
      onClose={() => setShowDispatch(false)}
      onDispatched={runId => {
        setShowDispatch(false);
        setToast(runId ? '已触发，正在打开新的 run' : '已触发，新的 run 稍后会出现在列表中');
        if (runId) setSelectedRun(runId);
        void loadRuns();
      }}
    />
  );

  const repo = pctx?.repo;
  return (
    <div className={`cga-root cga-${theme}`}>
      <header className="cga-header">
        <div className="cga-header__repo">
          {repo ? (
            <>
              <a href={`${repo.webUrl}/actions`} target="_blank" rel="noreferrer">{repo.owner}/{repo.repo}</a>
              <span className="cga-tag" title={repo.source === 'remote' ? `来自 git remote ${repo.remoteName}` : '来自插件设置'}>
                {repo.source === 'remote' ? `remote: ${repo.remoteName}` : '手动配置'}
              </span>
            </>
          ) : (
            <span>GitHub Actions</span>
          )}
        </div>
        {ready && (
          <label className="cga-check" title={pctx?.branch ? undefined : '当前不在任何分支上（detached HEAD）'}>
            <input
              type="checkbox"
              checked={onlyCurrentBranch && !!pctx?.branch}
              disabled={!pctx?.branch}
              onChange={e => setOnlyCurrentBranch(e.target.checked)}
            />
            只看当前分支{pctx?.branch && <code>{pctx.branch}</code>}
          </label>
        )}
        {ready && pctx?.headSha && <HeadBadge client={client} sha={pctx.headSha} refreshKey={refreshKey} />}
        <div className="cga-header__actions">
          {ready && <button className="cga-btn" onClick={() => setRefreshKey(k => k + 1)}>刷新</button>}
          {projectPath && <button className="cga-btn" onClick={() => setShowSettings(true)} aria-label="设置">⚙</button>}
        </div>
      </header>
      {toast && <div className="cga-toast" role="status">{toast}</div>}
      {body}
      {settings}
      {dispatch}
      {confirmReq && <ConfirmDialog request={confirmReq} onClose={() => setConfirmReq(null)} />}
    </div>
  );
};
