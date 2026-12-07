import React, { useEffect, useState } from 'react';
import type { ConfigView, ProjectContext } from '../shared/types';
import type { Client } from './rpc';
import { errorMessage } from './rpc';

interface Props {
  client: Client;
  context: ProjectContext | null;
  onClose(): void;
  onSaved(message: string): void;
}

const TOKEN_SOURCE_LABEL: Record<string, string> = {
  config: '本插件配置',
  'github-board': 'GitHub Issues 插件的配置（.GitHubBoard）',
  'gh-cli': 'gh CLI 登录账号',
  none: '未找到',
};

export const SettingsModal: React.FC<Props> = ({ client, context, onClose, onSaved }) => {
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [host, setHost] = useState('');
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState('');
  const [token, setToken] = useState('');
  const [useGhCli, setUseGhCli] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    client.getConfig()
      .then(c => {
        setConfig(c);
        setHost(c.host ?? '');
        setOwner(c.owner ?? '');
        setRepo(c.repo ?? '');
        setUseGhCli(c.useGhCli);
      })
      .catch(e => setError(errorMessage(e)));
  }, [client]);

  const detected = context?.repo?.source === 'remote' ? context.repo : null;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await client.saveConfig({ host, owner, repo, token, useGhCli });
      onSaved(res.gitignoreUpdated ? '已保存，并已把 .GitHubActions/ 加入项目的 .gitignore' : '已保存');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="cga-modal" role="dialog" aria-modal="true" aria-label="设置">
      <div className="cga-modal__body">
        <h2>GitHub Actions 设置</h2>

        <section className="cga-field-group">
          <h3>仓库</h3>
          <p className="cga-muted">
            {detected
              ? <>已从 remote <code>{detected.remoteName}</code> 识别为 <code>{detected.host}/{detected.owner}/{detected.repo}</code>。</>
              : context?.reason ?? '未自动识别到仓库。'}
            {' '}owner 和 repo 都留空表示使用自动识别的结果。
          </p>
          <div className="cga-row">
            <label>主机<input value={host} onChange={e => setHost(e.target.value)} placeholder="github.com" /></label>
            <label>Owner<input value={owner} onChange={e => setOwner(e.target.value)} placeholder={detected?.owner ?? 'owner'} /></label>
            <label>Repo<input value={repo} onChange={e => setRepo(e.target.value)} placeholder={detected?.repo ?? 'repo'} /></label>
          </div>
        </section>

        <section className="cga-field-group">
          <h3>Token</h3>
          <p className="cga-muted">
            当前使用：{TOKEN_SOURCE_LABEL[context?.tokenSource ?? 'none']}。
            需要的权限：classic PAT 选 <code>repo</code>；fine-grained token 选 Actions 读写、Contents 只读、Metadata 只读。
          </p>
          <label>
            Personal Access Token
            <input
              type="password"
              value={token}
              onChange={e => setToken(e.target.value)}
              placeholder={config?.hasToken ? '已保存，留空保持不变' : 'ghp_… 或 github_pat_…'}
              autoComplete="off"
            />
          </label>
          <label className="cga-check">
            <input type="checkbox" checked={useGhCli} onChange={e => setUseGhCli(e.target.checked)} />
            没有填写 token 时使用 gh CLI 的登录 token（会获得 gh 账号的全部权限）
          </label>
          <p className="cga-muted">配置保存在项目的 <code>.GitHubActions/config.json</code>，会自动加入 .gitignore。</p>
        </section>

        {error && <div className="cga-notice cga-notice--error">{error}</div>}
        <footer className="cga-modal__foot">
          <button className="cga-btn cga-btn--ghost" onClick={onClose}>取消</button>
          <button className="cga-btn cga-btn--primary" onClick={save} disabled={saving || !config}>
            {saving ? '保存中…' : '保存'}
          </button>
        </footer>
      </div>
    </div>
  );
};
