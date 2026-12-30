import { XMarkIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';
import { useDispatch } from 'react-redux';

import { changeTeamInstall } from '../../features/enterpriseAccount/enterpriseAccountSlice';
import type { TeamCard } from '../../features/enterpriseAccount/teamSkills';
import { i18nService } from '../../services/i18n';
import { compareVersions } from '../../services/skill';
import CardToggle from '../common/CardToggle';
import Modal from '../common/Modal';
import SkillIconTile from './SkillIconTile';

interface Props {
  cards: TeamCard[];
  readOnly?: boolean;
}

export default function TeamSkillCards({ cards, readOnly }: Props) {
  const dispatch = useDispatch();
  const [selected, setSelected] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const detail = cards.find(card => card.skill.id === selected);
  const close = () => {
    setSelected(undefined);
    setConfirm(false);
  };
  const t = (key: string) => i18nService.t(key);

  const actions = ({ skill, installed, unavailable }: TeamCard) => {
    if (unavailable)
      return <span className="text-xs text-secondary">{t('skillTeamUnavailable')}</span>;
    const upgrade =
      installed &&
      compareVersions(skill.version.replace(/^v/, ''), installed.skill.version.replace(/^v/, '')) >
        0;
    if (readOnly)
      return installed ? (
        <span className="text-xs text-secondary">{t('skillAlreadyInstalled')}</span>
      ) : null;
    return (
      <div className="flex shrink-0 items-center gap-2">
        {(!installed || upgrade) && (
          <button
            type="button"
            className="rounded-lg bg-action px-3 py-1.5 text-xs font-semibold text-action-foreground hover:bg-action-hover"
            onClick={() => dispatch(changeTeamInstall({ id: skill.id, upgrade: true }))}
          >
            {t(upgrade ? 'skillUpgrade' : 'skillInstall')}
          </button>
        )}
        {installed && (
          <CardToggle
            isOn={installed.enabled}
            label={t(installed.enabled ? 'disable' : 'enable')}
            onToggle={() =>
              dispatch(changeTeamInstall({ id: skill.id, enabled: !installed.enabled }))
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
      <p className="text-xs text-muted">{t('skillTeamPreview')}</p>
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
                {detail.skill.department} · {detail.skill.version}
              </div>
            </div>
            <button type="button" onClick={close} aria-label={t('close')}>
              <XMarkIcon className="size-5" />
            </button>
          </div>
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
                  onClick={() => {
                    dispatch(changeTeamInstall({ id: detail.skill.id }));
                    close();
                  }}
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
