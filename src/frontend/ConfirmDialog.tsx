import React, { useState } from 'react';
import { errorMessage } from './rpc';

export interface ConfirmRequest {
  title: string;
  message: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** 抛错时对话框保持打开并显示错误 */
  action(): Promise<void>;
}

/** 所有写操作（重跑、取消、触发）执行前的确认框 */
export const ConfirmDialog: React.FC<{ request: ConfirmRequest; onClose(): void }> = ({ request, onClose }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await request.action();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <div className="cga-modal" role="alertdialog" aria-modal="true" aria-label={request.title}>
      <div className="cga-modal__body cga-modal__body--small">
        <h2>{request.title}</h2>
        <div className="cga-confirm__message">{request.message}</div>
        {error && <div className="cga-notice cga-notice--error">{error}</div>}
        <footer className="cga-modal__foot">
          <button className="cga-btn cga-btn--ghost" onClick={onClose} disabled={busy}>取消</button>
          <button
            className={`cga-btn ${request.danger ? 'cga-btn--danger' : 'cga-btn--primary'}`}
            onClick={confirm}
            disabled={busy}
            autoFocus
          >
            {busy ? '处理中…' : request.confirmLabel}
          </button>
        </footer>
      </div>
    </div>
  );
};
