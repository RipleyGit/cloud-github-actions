import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { DispatchInput, Workflow, WorkflowInputs } from '../shared/types';
import type { Client } from './rpc';
import { errorMessage } from './rpc';

interface Props {
  client: Client;
  workflow: Workflow;
  defaultRef: string;
  onClose(): void;
  onDispatched(runId: number | null): void;
}

function initialValues(inputs: DispatchInput[]): Record<string, string> {
  const v: Record<string, string> = {};
  for (const i of inputs) {
    v[i.name] = i.default ?? (i.type === 'boolean' ? 'false' : i.type === 'choice' ? i.options?.[0] ?? '' : '');
  }
  return v;
}

const InputField: React.FC<{ input: DispatchInput; value: string; onChange(v: string): void }> = ({ input, value, onChange }) => {
  const label = (
    <span>
      {input.name}{input.required && <span className="cga-text-error"> *</span>}
      {input.description && <span className="cga-muted"> — {input.description}</span>}
    </span>
  );
  if (input.type === 'boolean') {
    return (
      <label className="cga-check">
        <input type="checkbox" checked={value === 'true'} onChange={e => onChange(e.target.checked ? 'true' : 'false')} />
        {label}
      </label>
    );
  }
  if (input.type === 'choice' && input.options?.length) {
    return (
      <label>
        {label}
        <select value={value} onChange={e => onChange(e.target.value)}>
          {input.options.map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      </label>
    );
  }
  return (
    <label>
      {label}
      <input
        type={input.type === 'number' ? 'number' : 'text'}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={input.type === 'environment' ? '环境名称' : undefined}
      />
    </label>
  );
};

/** 手动触发 workflow。表单底部的说明加"确认触发"按钮即为这一写操作的确认步骤 */
export const DispatchModal: React.FC<Props> = ({ client, workflow, defaultRef, onClose, onDispatched }) => {
  const [ref, setRef] = useState(defaultRef);
  const [loadedRef, setLoadedRef] = useState<string | null>(null);
  const [spec, setSpec] = useState<WorkflowInputs | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const loadSpec = useCallback(async (r: string) => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const next = await client.workflowInputs(workflow.id, r);
      if (mine !== seq.current) return;
      setSpec(next);
      setValues(initialValues(next.inputs));
      setLoadedRef(r);
    } catch (e) {
      if (mine === seq.current) {
        setSpec(null);
        setError(errorMessage(e));
      }
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [client, workflow.id]);

  useEffect(() => {
    if (defaultRef) void loadSpec(defaultRef);
  }, [defaultRef, loadSpec]);

  const refChanged = ref.trim() !== loadedRef;
  const canSubmit = !!spec?.dispatchable && !refChanged && !loading && !submitting;

  const submit = async () => {
    if (!spec) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await client.dispatch(workflow.id, { ref: spec.ref, inputs: values });
      onDispatched(res.runId);
    } catch (e) {
      setError(errorMessage(e));
      setSubmitting(false);
    }
  };

  return (
    <div className="cga-modal" role="dialog" aria-modal="true" aria-label="手动触发 workflow">
      <div className="cga-modal__body">
        <h2>手动触发：{workflow.name}</h2>
        <p className="cga-muted"><code>{workflow.path}</code></p>

        <section className="cga-field-group">
          <label>
            分支或 tag
            <div className="cga-row cga-row--inline">
              <input
                value={ref}
                onChange={e => setRef(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && ref.trim()) void loadSpec(ref.trim()); }}
                placeholder="main"
              />
              <button className="cga-btn" onClick={() => void loadSpec(ref.trim())} disabled={!ref.trim() || loading}>
                {loading ? '读取中…' : '读取参数'}
              </button>
            </div>
          </label>
          {refChanged && ref.trim() && <p className="cga-muted">修改 ref 后请点"读取参数"，参数以该 ref 上的 workflow 文件为准。</p>}
        </section>

        {spec && !spec.dispatchable && <div className="cga-notice">{spec.reason}</div>}
        {spec?.dispatchable && (
          <section className="cga-field-group">
            <h3>参数</h3>
            {spec.inputs.length === 0 && <p className="cga-muted">这个 workflow 没有参数。</p>}
            {spec.inputs.map(i => (
              <InputField
                key={i.name}
                input={i}
                value={values[i.name] ?? ''}
                onChange={v => setValues(prev => ({ ...prev, [i.name]: v }))}
              />
            ))}
          </section>
        )}

        {error && <div className="cga-notice cga-notice--error">{error}</div>}
        <footer className="cga-modal__foot">
          {spec?.dispatchable && !refChanged && (
            <span className="cga-muted cga-modal__hint">将在 <code>{spec.ref}</code> 上运行，会消耗 Actions 分钟数</span>
          )}
          <button className="cga-btn cga-btn--ghost" onClick={onClose} disabled={submitting}>取消</button>
          <button className="cga-btn cga-btn--primary" onClick={submit} disabled={!canSubmit}>
            {submitting ? '触发中…' : '确认触发'}
          </button>
        </footer>
      </div>
    </div>
  );
};
