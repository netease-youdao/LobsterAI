import { ArrowPathIcon, ComputerDesktopIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import { type BuiltinComputerUse, CUA_PANEL_ID, CuaPreviewIssue } from '../../../shared/computerUse/constants';
import { DSH_ECOSYSTEM_PARTITION } from '../../../shared/dshEngine/hostConstants';
import { WebUiSource } from '../../../shared/dshEngine/webUiDiagnostics';
import { OpenClawEnginePhase } from '../../../shared/openclawEngine/constants';
import { buildDshEmbeddedPluginUrl } from './pluginViewModel';
import { useDshEmbedUrl } from './useDshEmbedUrl';

const t = (key: string) => i18nService.t(key);
const previewIssueText = {
  [CuaPreviewIssue.Missing]: 'dshCuaPreviewMissing',
  [CuaPreviewIssue.Invalid]: 'dshCuaPreviewInvalid',
  [CuaPreviewIssue.Disabled]: 'dshCuaPreviewDisabled',
};

export function useComputerUse() {
  const [state, setState] = useState<BuiltinComputerUse | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const refresh = useCallback(async (enabled?: boolean) => {
    const id = ++request.current;
    setBusy(true);
    try {
      const next = await dshHostService.computerUse(enabled);
      if (id !== request.current) return;
      setState(next);
      setFailed(false);
    } catch {
      if (id === request.current) setFailed(true);
    } finally {
      if (id === request.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const unsubscribe = window.electron.openclaw.engine.onProgress(({ phase }) => {
      if (phase === OpenClawEnginePhase.Running) void refresh();
    });
    return unsubscribe;
  }, [refresh]);
  useEffect(() => {
    // A reconnect may not emit a new engine phase. Recover a failed read,
    // never replay an enable/disable action or a permission change.
    if (failed) return dshHostService.onConnectionChanged(() => void refresh());
  }, [failed, refresh]);
  return { available: !!state || failed, state, busy, failed, refresh };
}

function Permissions() {
  const { initialWebviewUrl, webviewMountKey, isLoadingUrl, loadError, fetchAuthenticatedUrl } =
    useDshEmbedUrl(base => buildDshEmbeddedPluginUrl(base, {
      panelId: CUA_PANEL_ID,
      theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
      language: i18nService.getLanguage() === 'en' ? 'en' : 'zh',
    }), WebUiSource.Permissions, CUA_PANEL_ID);
  return (
    <div className="h-[min(55vh,580px)] border-t border-border bg-background" data-cua-permissions>
      {loadError ? (
        <button type="button" className="m-4 text-xs text-primary" onClick={() => void fetchAuthenticatedUrl(true)}>
          {t('dshCuaUnavailable')} {t('retry')}
        </button>
      ) : isLoadingUrl || !initialWebviewUrl ? (
        <ArrowPathIcon className="mx-auto mt-5 h-4 w-4 animate-spin text-secondary" />
      ) : React.createElement('webview', {
        key: webviewMountKey, src: initialWebviewUrl, partition: DSH_ECOSYSTEM_PARTITION, className: 'h-full w-full',
      })}
    </div>
  );
}

export function BuiltinComputerUseCard({ cua, initiallyOpen }: { cua: ReturnType<typeof useComputerUse>; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(!!initiallyOpen);
  const { state, busy, failed, refresh } = cua;
  const enabled = !!state?.enabled;
  return (
    <section className="space-y-3" data-builtin-cua>
      <h4 className="px-0.5 text-xs font-semibold uppercase tracking-wider text-secondary">{t('dshBuiltinPlugins')}</h4>
      <div className="overflow-hidden rounded-2xl border border-border bg-surface">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary-muted text-primary">
            <ComputerDesktopIcon className="h-5 w-5" />
          </span>
          <div className="min-w-40 flex-1">
            <h5 className="text-sm font-medium text-foreground">{t('dshCuaTitle')}</h5>
            <p className="mt-0.5 text-xs leading-5 text-secondary">
              {t(failed ? 'dshCuaUnavailable' : enabled ? 'dshCuaDescription' : 'dshCuaOff')}
            </p>
            {enabled && !failed && state?.previewIssue && (
              <p role="status" data-cua-preview-issue={state.previewIssue} className="mt-1 text-xs leading-5 text-secondary">
                {t(previewIssueText[state.previewIssue])}
              </p>
            )}
          </div>
          {failed ? (
            <button type="button" disabled={busy} className="text-xs text-primary" onClick={() => void refresh()}>
              {t('retry')}
            </button>
          ) : enabled && (
            <button type="button" className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:bg-surface-raised"
              aria-expanded={open} onClick={() => setOpen(!open)}>
              {t(open ? 'dshCuaCollapse' : 'dshCuaManage')}
            </button>
          )}
          <button type="button" role="switch" aria-checked={enabled} aria-label={t('dshCuaTitle')}
            disabled={!state?.writable || busy || failed}
            onClick={() => { setOpen(false); void refresh(!enabled); }}
            className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 ${enabled ? 'bg-primary' : 'bg-secondary/40'}`}>
            <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${enabled ? 'translate-x-4' : ''}`} />
          </button>
        </div>
        {enabled && open && !failed && <Permissions />}
      </div>
    </section>
  );
}
