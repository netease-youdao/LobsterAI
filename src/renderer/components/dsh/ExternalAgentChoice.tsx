import { useEffect, useState } from 'react';

import { coworkService } from '@/services/cowork';
import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';
import { store } from '@/store';

const t = (key: string) => i18nService.t(key);

export function ExternalAgentChoice({ sessionId, busy }: { sessionId: string; busy: boolean }) {
  const [choices, setChoices] = useState<Array<{ id: string; name: string }> | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void dshHostService.workbench.agentChoices(sessionId).then(options => {
      if (current) setChoices(options);
    }).catch(() => { if (current) setChoices([]); });
    return () => { current = false; };
  }, [attempt, sessionId]);
  if (choices === null) return null;

  const confirm = async (agentId: string) => {
    setSaving(true);
    const ok = await dshHostService.workbench.confirmAgent(sessionId, agentId).catch(() => false);
    if (ok) {
      setChoices(null);
      const isCurrent = () => store.getState().cowork.currentSession?.id === sessionId;
      if (isCurrent()) await coworkService.loadSession(sessionId, { isCurrent });
    } else setChoices([]);
    setSaving(false);
  };
  return (
    <div role="group" className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm">
      <span className="text-secondary">{t(choices.length ? 'workbenchAgentChoice' : 'workbenchAgentChoiceError')}</span>
      {choices.map(agent => (
        <button type="button" key={agent.id} disabled={saving || busy} onClick={() => void confirm(agent.id)}
          className="rounded-lg bg-surface-raised px-3 py-1 hover:bg-surface-hover disabled:opacity-50">{agent.name}</button>
      ))}
      {!choices.length && <button type="button" onClick={() => setAttempt(value => value + 1)}>{t('retry')}</button>}
    </div>
  );
}
