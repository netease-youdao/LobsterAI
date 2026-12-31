import { XMarkIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';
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
import SkillIconTile from './SkillIconTile';
import SkillSecurityReport from './SkillSecurityReport';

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
  const [busy, setBusy] = useState<{ id: string; toggling: boolean }>();
  const [error, setError] = useState('');
  const [review, setReview] = useState<{ request: TeamSkillRequest; result: TeamSkillResult }>();
  const [selected, setSelected] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const detail = cards.find(card => card.skill.id === selected);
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
    setBusy({
      id: request.id,
      toggling: request.action === TeamSkillAction.Enable || request.action === TeamSkillAction.Disable,
    });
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
    setBusy({ id: card.skill.id, toggling: false });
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
    if (busy?.id === skill.id && !busy.toggling) return <span className="text-xs text-muted">{t('loading')}</span>;
    if (unavailable)
      return <span className="text-xs text-secondary">{t('skillTeamUnavailable')}</span>;
    const upgrade = installed && !sameRelease(skill, installed.skill);
    const repair = installed?.enabled && !installed.runtimeId;
    const usable = installed?.runtimeId && available.find(item =>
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
            {t(upgrade ? 'skillUpgrade' : 'skillInstall')}
          </button>
        )}
        {usable && onUseSkill && !upgrade && (
          <button type="button" className="text-xs font-semibold text-action" disabled={!!busy}
            onClick={() => void handleUseInstalled(card, usable.id)}>
            {t('skillUse')}
          </button>
        )}
        {installed && !upgrade && !repair && (
          <CardToggle
            disabled={busy?.id === skill.id}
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
      <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
        {cards.map(card => (
          <div
            key={card.skill.id}
            className="group relative rounded-2xl border border-border bg-surface p-4 hover:bg-surface-raised/70"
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
            <p className="mb-3 line-clamp-2 min-h-[2.6em] break-words text-xs leading-relaxed text-secondary">
              {card.skill.description}
            </p>
            <div className="flex gap-2 text-xs text-muted">
              <span className="rounded bg-surface-raised px-1.5">{t('skillGroupTeam')}</span>
              <span className="min-w-0 flex-1 truncate">{card.skill.department}</span>
              <span>{card.installed?.skill.version ?? card.skill.version}</span>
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
      {detail && (
        <Modal
          onClose={close}
          onEscape={close}
          className="mx-4 max-h-[85vh] w-full max-w-md overflow-y-auto rounded-2xl border border-border bg-surface p-6"
        >
          <div className="flex items-center gap-3">
            <SkillIconTile />
            <div className="min-w-0 flex-1">
              <h3 className="break-words font-semibold">{detail.skill.name}</h3>
              <div className="text-xs text-secondary">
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
          <p className="my-5 whitespace-pre-wrap break-words text-sm text-secondary">
            {detail.skill.description}
          </p>
          <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
            {confirm ? (
              <>
                <span className="text-sm">{t('skillTeamRemoveConfirm')}</span>
                <button type="button" onClick={() => setConfirm(false)}>
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  className="text-red-500"
                  disabled={!!busy}
                  onClick={() => change(detail, TeamSkillAction.Remove)}
                >
                  {t('skillTeamUninstall')}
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
