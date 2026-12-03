import { useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { i18nService } from '../../services/i18n';
import { cancelWecomAuthorization, reauthorizeWecom } from '../../services/wecomRecovery';
import type { RootState } from '../../store';

interface Props {
  sessionId: string;
  taskBusy: boolean;
  onContinue: (prompt: string) => boolean | void | Promise<boolean | void>;
}

export function WecomRecoveryNotice({ sessionId, taskBusy, onContinue }: Props) {
  const recovery = useSelector((state: RootState) => state.mcp.wecomRecovery);
  const task = recovery?.tasks.find(item => item.sessionId === sessionId);
  const pending = useRef(false);
  const cancelled = useRef(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  if (!task) return null;
  const expired = recovery?.expired;
  const t = (key: string) => i18nService.t(key);
  const act = async () => {
    if (pending.current) return;
    pending.current = true;
    cancelled.current = false;
    setWorking(true);
    setError('');
    try {
      if (expired) {
        await reauthorizeWecom();
      } else if (!taskBusy) {
        await onContinue(t('wecomResumePrompt'));
      }
    } catch (err) {
      if (!cancelled.current) setError(err instanceof Error ? err.message : t('mcpUpdateFailed'));
    } finally {
      pending.current = false;
      setWorking(false);
    }
  };
  const cancel = async () => {
    cancelled.current = true;
    try {
      await cancelWecomAuthorization();
    } catch (err) {
      cancelled.current = false;
      setError(err instanceof Error ? err.message : t('mcpUpdateFailed'));
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
      <span role="status">{t(expired ? 'wecomAuthorizationExpired' : 'wecomAuthorizationRestored')}</span>
      <button type="button" className="text-primary underline disabled:opacity-50"
        disabled={working || (!expired && taskBusy)} onClick={() => void act()}>
        {t(expired ? (working ? 'wecomAwaitingScan' : 'wecomReauthorize') : 'wecomContinueSending')}
      </button>
      {working && expired && <button type="button" onClick={() => void cancel()}>{t('cancel')}</button>}
      {error && <span role="alert" className="text-red-500">{error}</span>}
    </div>
  );
}
