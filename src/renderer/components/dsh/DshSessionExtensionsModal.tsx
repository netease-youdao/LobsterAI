import { Squares2X2Icon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import {
  loadDshSessionExtensionSettings,
  saveDshSessionExtensionSettings,
  subscribeDshSessionExtensionSettings,
} from '@/services/dshSessionExtensions';
import { i18nService } from '@/services/i18n';

import {
  DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
  type DshSessionExtensionSettings,
} from '../../../shared/dshEngine/sessionExtensions';
import Modal from '../common/Modal';
import { SettingsSwitch } from '../settings/SettingsLayout';
import {
  SETTINGS_DESCRIPTION_TEXT,
  SETTINGS_ITEM_TITLE_TEXT,
  SETTINGS_META_TEXT,
} from '../settings/settingsTypography';

export interface DshSessionExtensionsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const DshSessionExtensionsModal: React.FC<DshSessionExtensionsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const t = (key: string) => i18nService.t(key);
  const [settings, setSettings] = useState<DshSessionExtensionSettings>(
    DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
  );

  useEffect(() => {
    if (!isOpen) return undefined;
    let active = true;
    void loadDshSessionExtensionSettings().then((loaded) => {
      if (active) setSettings(loaded);
    });
    const unsubscribe = subscribeDshSessionExtensionSettings((next) => {
      if (active) setSettings(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [isOpen]);

  const updateSettings = (next: DshSessionExtensionSettings) => {
    setSettings(next);
    void saveDshSessionExtensionSettings(next);
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      onEscape={onClose}
      overlayClassName="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
      className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-modal"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Squares2X2Icon className="h-4 w-4 text-secondary" />
          <h3 className="text-base font-semibold text-foreground">
            {t('dshSessionExtensionsTitle')}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('close')}
          className="rounded-lg p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-4 divide-y divide-border rounded-xl border border-border bg-surface-raised/30">
        {/* Master toggle */}
        <div className="flex items-start justify-between gap-4 px-4 py-3.5">
          <div className="min-w-0">
            <div className={`${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
              {t('dshSessionExtensionsEnableLabel')}
            </div>
            <p className={`mt-0.5 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
              {t('dshSessionExtensionsEnableDesc')}
            </p>
          </div>
          <div className="shrink-0 pt-0.5">
            <SettingsSwitch
              checked={settings.enabled}
              label={t('dshSessionExtensionsEnableLabel')}
              onClick={() => updateSettings({ ...settings, enabled: !settings.enabled })}
            />
          </div>
        </div>

        {/* Built-in Trajectory view */}
        <div className={`flex items-start justify-between gap-4 px-4 py-3.5 ${settings.enabled ? '' : 'opacity-60'}`}>
          <div className="min-w-0">
            <div className={`${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
              {t('dshSessionExtensionsTrajectoryLabel')}
            </div>
            <p className={`mt-0.5 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
              {t('dshSessionExtensionsTrajectoryDesc')}
            </p>
          </div>
          <div className="shrink-0 pt-0.5">
            <SettingsSwitch
              checked={settings.builtinViews.trajectory}
              disabled={!settings.enabled}
              label={t('dshSessionExtensionsTrajectoryLabel')}
              onClick={() => updateSettings({
                ...settings,
                builtinViews: {
                  ...settings.builtinViews,
                  trajectory: !settings.builtinViews.trajectory,
                },
              })}
            />
          </div>
        </div>

        {/* Built-in Stats view */}
        <div className={`flex items-start justify-between gap-4 px-4 py-3.5 ${settings.enabled ? '' : 'opacity-60'}`}>
          <div className="min-w-0">
            <div className={`${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
              {t('dshSessionExtensionsStatsLabel')}
            </div>
            <p className={`mt-0.5 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
              {t('dshSessionExtensionsStatsDesc')}
            </p>
          </div>
          <div className="shrink-0 pt-0.5">
            <SettingsSwitch
              checked={settings.builtinViews.stats}
              disabled={!settings.enabled}
              label={t('dshSessionExtensionsStatsLabel')}
              onClick={() => updateSettings({
                ...settings,
                builtinViews: {
                  ...settings.builtinViews,
                  stats: !settings.builtinViews.stats,
                },
              })}
            />
          </div>
        </div>

        <div className={`px-4 py-2.5 ${SETTINGS_META_TEXT} text-secondary`}>
          {t('dshSessionExtensionsPinHint')}
        </div>
      </div>
    </Modal>
  );
};

export default DshSessionExtensionsModal;
