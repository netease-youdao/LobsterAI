import { XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';

import { sameRelease, TeamSkillAction, type TeamSkillRequest, type TeamSkillResult } from '../../../shared/enterpriseAccount/skillPolicy';
import { refreshEnterpriseAccountContext } from '../../features/enterpriseAccount/context';
import { logEnterpriseAccountDiagnostic } from '../../features/enterpriseAccount/diagnostics';
import { selectEnterpriseAccountContext } from '../../features/enterpriseAccount/selectors';
import type { TeamCard } from '../../features/enterpriseAccount/teamSkills';
import { i18nService } from '../../services/i18n';
import { skillService } from '../../services/skill';
import { store } from '../../store';
import { setSkills } from '../../store/slices/skillSlice';
import CardToggle from '../common/CardToggle';
import Modal from '../common/Modal';
import PendingActionLabel from '../common/PendingActionLabel';
import SkillIconTile from './SkillIconTile';
import SkillSecurityReport from './SkillSecurityReport';

const SkillAction = { ...TeamSkillAction, Use: 'use' } as const;

interface Props {
  cards: TeamCard[];
  readOnly?: boolean;
  onUseSkill?: (id: string) => void;
}

function captureAccount({ enterpriseId, memberId }: Pick<TeamSkillRequest, 'enterpriseId' | 'memberId'>) {
  const generation = store.getState().auth.accountGeneration;
  return () => {
    const { auth, enterpriseAccount: { context } } = store.getState();
    return auth.accountGeneration === generation && context?.enterpriseId === enterpriseId && context.memberId === memberId;
  };
}

export default function TeamSkillCards({ cards, readOnly, onUseSkill }: Props) {
  const account = useSelector(selectEnterpriseAccountContext);
  const available = useSelector((state: ReturnType<typeof store.getState>) => state.skill.skills);
  const [busy, setBusy] = useState<{ id: string; action: typeof SkillAction[keyof typeof SkillAction] }>();
  const [error, setError] = useState('');
  const [review, setReview] = useState<{ request: TeamSkillRequest; result: TeamSkillResult }>();
  const [selected, setSelected] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const detail = cards.find(card => card.skill.id === selected);
  useEffect(() => {
    // A policy refresh can remove a skill while its confirmation dialog is open.
    if (selected && !detail) {
      setSelected(undefined);
      setConfirm(false);
    }
  }, [selected, detail]);
  const close = () => {
    setSelected(undefined);
    setConfirm(false);
  };
  const t = (key: string) => i18nService.t(key);

  const submit = async (request: TeamSkillRequest) => {
    if (busy || readOnly) return;
    const current = captureAccount(request);
    if (!current()) return;
    const started = Date.now();
    logEnterpriseAccountDiagnostic('debug', `[TeamSkills] Request action=${request.action}`);
    setBusy({ id: request.id, action: request.action });
    setError('');
    try {
      const result = await window.electron.skills.team(request);
      const status = result.success ? 'ok' : result.confirmation ? 'review' : result.blocked ? 'blocked' : 'failed';
      logEnterpriseAccountDiagnostic(status === 'failed' ? 'warn' : 'debug',
        `[TeamSkills] Response action=${request.action} result=${status} ms=${Date.now() - started}`);
      if (!current()) return;
      if (result.report && result.confirmation) {
        setReview({ request, result });
        return;
      }
      if (!result.success) setError(t(result.blocked ? 'skillTeamBlocked' : 'skillTeamFailed'));
      else if (request.action === TeamSkillAction.Remove) close();
      await refreshEnterpriseAccountContext({ shouldApply: current });
      if (!current()) return;
      const skills = await skillService.loadSkills();
      if (current()) store.dispatch(setSkills(skills));
    } catch {
      logEnterpriseAccountDiagnostic('warn',
        `[TeamSkills] Operation failed action=${request.action} ms=${Date.now() - started}`);
      if (current()) setError(t('skillTeamFailed'));
    } finally {
      setBusy(undefined);
    }
  };

  const handleUseInstalled = async (card: TeamCard, runtimeId: string) => {
    if (busy || !onUseSkill || !account || readOnly) return;
    const current = captureAccount(account);
    if (!current()) return;
    setBusy({ id: card.skill.id, action: SkillAction.Use });
    setError('');
    try {
      const updated = await refreshEnterpriseAccountContext({ shouldApply: current });
      if (!current()) return;
      const installed = updated?.teamInstalls?.find(item => item.runtimeId === runtimeId);
      if (!installed?.enabled || !sameRelease(card.skill, installed.skill)) {
        logEnterpriseAccountDiagnostic('warn', '[TeamSkills] Selection unavailable after policy refresh');
        setError(t('skillTeamUnavailable'));
        return;
      }
      close();
      onUseSkill(runtimeId);
      logEnterpriseAccountDiagnostic('debug', '[TeamSkills] Selection passed to task composer');
    } catch {
      logEnterpriseAccountDiagnostic('warn', '[TeamSkills] Failed to select installed skill');
      if (current()) setError(t('skillTeamFailed'));
    } finally {
      setBusy(undefined);
    }
  };

  const change = (card: TeamCard, action: TeamSkillRequest['action']) => {
    const skill = action === TeamSkillAction.Install ? card.skill : card.installed?.skill;
    if (!account || !skill?.sha256 || !skill.releaseId) return setError(t('skillTeamFailed'));
    void submit({
      enterpriseId: account.enterpriseId, memberId: account.memberId, action,
      id: skill.id, version: skill.version, releaseId: skill.releaseId, sha256: skill.sha256,
    });
  };

  const actions = (card: TeamCard) => {
    const { skill, installed, unavailable } = card;
    const pending = busy?.id === skill.id ? busy.action : undefined;
    if (unavailable)
      return <span className="text-xs text-secondary">{t('skillTeamUnavailable')}</span>;
    const upgrade = installed && !sameRelease(skill, installed.skill);
    const repair = installed?.enabled && !installed.runtimeId;
    const usable = installed?.enabled && installed.runtimeId && available.find(item =>
      item.isTeam && item.id === installed.runtimeId && item.userInvocable !== false && item.enabled);
    if (readOnly)
      return installed ? (
        <span className="text-xs text-secondary">{t('skillAlreadyInstalled')}</span>
      ) : null;
    return (
      <div className="flex shrink-0 items-center gap-2">
        {(!installed || upgrade || repair) && (
          <button
            type="button"
            className="rounded-lg bg-action px-3 py-1.5 text-xs font-semibold text-action-foreground hover:bg-action-hover"
            disabled={!!busy}
            onClick={() => change(card, TeamSkillAction.Install)}
          >
            <PendingActionLabel pending={pending === SkillAction.Install} progress={t('loading')}
              label={t(upgrade ? 'skillUpgrade' : 'skillInstall')} />
          </button>
        )}
        {installed && onUseSkill && !upgrade && !repair && (
          <button type="button" className={`text-xs font-semibold text-action ${usable ? '' : 'invisible'}`}
            disabled={!usable || !!busy}
            onClick={() => { if (usable) void handleUseInstalled(card, usable.id); }}>
            <PendingActionLabel pending={pending === SkillAction.Use} progress={t('loading')} label={t('skillUse')} />
          </button>
        )}
        {installed && !upgrade && !repair && (
          <CardToggle
            disabled={pending === SkillAction.Enable || pending === SkillAction.Disable}
            locked={!!busy}
            isOn={installed.enabled}
            label={t(installed.enabled ? 'disable' : 'enable')}
            onToggle={() =>
              change(card, installed.enabled ? TeamSkillAction.Disable : TeamSkillAction.Enable)
            }
          />
        )}
      </div>
    );
  };

  if (!cards.length) return null;
  return (
    <>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(280px,100%),1fr))] gap-4">
        {cards.map(card => (
          <div
            key={card.skill.id}
            className="group relative min-w-0 rounded-2xl border border-border bg-surface p-4 hover:bg-surface-raised/70"
          >
            <div className="mb-3 flex items-center gap-2.5">
              <SkillIconTile />
              <button
                type="button"
                className="min-w-0 flex-1 truncate text-left text-sm font-semibold text-foreground after:absolute after:inset-0 after:rounded-2xl"
                onClick={() => {
                  setSelected(card.skill.id);
                  setConfirm(false);
                }}
              >
                {card.skill.name}
              </button>
              <div className="relative">{actions(card)}</div>
            </div>
            <p className="mb-3 line-clamp-2 h-[3.25em] break-words text-xs leading-relaxed text-secondary">
              {card.skill.description}
            </p>
            <div className="flex gap-2 text-xs text-muted">
              <span className="shrink-0 rounded bg-surface-raised px-1.5">{t('skillGroupTeam')}</span>
              <span className="min-w-0 flex-1 truncate">{card.skill.department}</span>
              <span className="max-w-[45%] truncate">{card.installed?.skill.version ?? card.skill.version}</span>
            </div>
          </div>
        ))}
      </div>
      {error && !detail && <p role="alert" className="text-sm text-red-500">{error}</p>}
      {review?.result.report && (
        <SkillSecurityReport report={review.result.report} onAction={action => {
          setReview(undefined);
          if (action !== 'cancel') void submit({
            ...review.request, confirmation: review.result.confirmation, installDisabled: action === 'installDisabled',
          });
        }} />
      )}
      {detail && !review && (
        <Modal
          onClose={close}
          onEscape={close}
          className="mx-4 flex max-h-[85vh] min-w-0 w-full max-w-md flex-col overflow-y-auto rounded-2xl border border-border bg-surface p-6"
        >
          <div className="flex shrink-0 items-center gap-3">
            <SkillIconTile />
            <div className="min-w-0 flex-1">
              <h3 className="line-clamp-2 break-words font-semibold" title={detail.skill.name}>{detail.skill.name}</h3>
              <div className="truncate text-xs text-secondary">
                {[detail.skill.department, detail.skill.version].filter(Boolean).join(' · ')}
              </div>
            </div>
            <button type="button" onClick={close} aria-label={t('close')}>
              <XMarkIcon className="size-5" />
            </button>
          </div>
          {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
          {detail.installed && (
            <p className="mt-4 text-xs text-secondary">
              {t('skillAlreadyInstalled')} · {detail.installed.skill.version}
            </p>
          )}
          <p className="my-5 min-h-[2.5rem] overflow-y-auto whitespace-pre-wrap break-words text-sm text-secondary">
            {detail.skill.description}
          </p>
          <div className="flex min-h-[45px] shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            {confirm ? (
              <>
                <span className="mr-auto min-w-0 break-words text-sm">{t('skillTeamRemoveConfirm')}</span>
                <button type="button" disabled={!!busy} onClick={() => setConfirm(false)}>
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  className="text-red-500"
                  disabled={!!busy}
                  onClick={() => change(detail, TeamSkillAction.Remove)}
                >
                  <PendingActionLabel pending={busy?.action === SkillAction.Remove} progress={t('loading')}
                    label={t('skillTeamUninstall')} />
                </button>
              </>
            ) : (
              <>
                {actions(detail)}
                {detail.installed && !readOnly && (
                  <button
                    type="button"
                    className="text-sm text-red-500"
                    disabled={!!busy}
                    onClick={() => setConfirm(true)}
                  >
                    {t('skillTeamUninstall')}
                  </button>
                )}
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
