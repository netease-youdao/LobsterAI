import {
  ArrowRightStartOnRectangleIcon,
  BuildingOffice2Icon,
  ChartBarIcon,
  ChevronRightIcon,
  QuestionMarkCircleIcon,
} from '@heroicons/react/24/outline';
import { type ReactNode, useLayoutEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';

import { EnterpriseMemberRole } from '../../../../shared/enterpriseAccount/constants';
import type {
  EnterpriseAccountContext,
  EnterpriseAccountIdentity,
} from '../../../../shared/enterpriseAccount/types';
import { FeedbackUiEvent } from '../../../../shared/feedback/constants';
import { AccountConnectionNotice } from '../../../components/AccountConnectionNotice';
import { getAccountConnectionState } from '../../../components/accountConnectionState';
import { FlyoutPanel, useAnchoredFlyout } from '../../../components/AccountMenuMoreEntry';
import { getAccountMenuDisplayName } from '../../../components/accountMenuState';
import LogoutConfirmDialog from '../../../components/LogoutConfirmDialog';
import { authService } from '../../../services/auth';
import {
  getEnterpriseMemberProfileUrl,
  getEnterpriseOverviewUrl,
} from '../../../services/endpoints';
import { i18nService } from '../../../services/i18n';
import type { RootState } from '../../../store';
import { resolveEnterpriseAdminIdentities } from '../administrativeIdentities';
import { logEnterpriseAccountDiagnostic } from '../diagnostics';
import { useAccountIdentities } from '../useAccountIdentities';
import { AccountSwitchEntry, type SwitchChoice } from './AccountSwitchEntry';

interface EnterpriseAccountMenuProps {
  context: EnterpriseAccountContext;
  onSwitch: (choice: SwitchChoice) => void;
  onClose: () => void;
}

interface MenuActionProps {
  icon: ReactNode;
  label: string;
  onClick: () => void | Promise<void>;
}

const MenuAction = ({ icon, label, onClick }: MenuActionProps) => (
  <button
    type="button"
    onClick={() => void onClick()}
    className="flex w-full cursor-pointer items-center gap-2 px-4 py-2 text-left text-sm text-foreground transition-colors hover:bg-surface-raised"
  >
    {icon}
    <span>{label}</span>
  </button>
);

const actionIconClassName = 'h-4 w-4 shrink-0 text-secondary';

const formatCredits = (credits: number): string => (
  Number.isInteger(credits) ? String(credits) : credits.toFixed(2)
);

export const EnterpriseAccountMenu = ({
  context,
  onSwitch,
  onClose,
}: EnterpriseAccountMenuProps) => {
  const user = useSelector((state: RootState) => state.auth.user);
  const accessState = useSelector((state: RootState) => state.auth.accessState);
  const connectionState = useSelector((state: RootState) => getAccountConnectionState(state.auth));
  const isSuperAdmin = context.role === EnterpriseMemberRole.SuperAdmin;
  const accountName = getAccountMenuDisplayName({
    fallback: context.enterpriseName,
    userNickname: user?.nickname,
    userPhone: user?.phone,
  });
  const identityData = useAccountIdentities();
  const { identities } = identityData;
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const adminIdentities = useMemo(
    () => resolveEnterpriseAdminIdentities(context, identities),
    [context, identities],
  );

  const flyout = useAnchoredFlyout(String(adminIdentities.length));
  const { hide, open } = flyout;
  useLayoutEffect(() => {
    if (!adminIdentities.length && open) hide();
  }, [adminIdentities.length, hide, open]);

  const openPortalUrl = async (url: string, action: string) => {
    logEnterpriseAccountDiagnostic('debug', action);
    try {
      await window.electron.shell.openExternal(url);
      onClose();
    } catch (error) {
      logEnterpriseAccountDiagnostic('warn', `${action} failed`, error);
    }
  };

  const handleLogout = async () => {
    logEnterpriseAccountDiagnostic('debug', 'logging out from enterprise account menu');
    setLoggingOut(true);
    try {
      await authService.logout();
      onClose();
    } catch (error) {
      logEnterpriseAccountDiagnostic('warn', 'enterprise account logout failed', error);
    } finally {
      setLoggingOut(false);
      setLogoutConfirmOpen(false);
    }
  };

  const openEnterpriseIdentity = async (identity: EnterpriseAccountIdentity) => {
    await openPortalUrl(
      getEnterpriseOverviewUrl(identity.enterpriseId),
      `opening enterprise ${identity.enterpriseId} from administrator identity list`,
    );
  };

  const enterpriseFlyout = flyout.open && adminIdentities.length > 0 && (
    <FlyoutPanel flyout={flyout} label={i18nService.t('enterpriseAccountChooseEnterprise')}
      sizeClassName="w-[15rem] max-w-[calc(100vw-1rem)]">
      <div className="px-2.5 pb-1.5 pt-1 text-xs font-medium text-secondary">
        {i18nService.t('enterpriseAccountChooseEnterprise')}
      </div>
      <div className="max-h-[min(18rem,calc(100vh-4rem))] overflow-y-auto">
        {adminIdentities.map(identity => {
          const isCurrentEnterprise = identity.enterpriseId === context.enterpriseId;
          return (
            <button
              key={identity.enterpriseId}
              type="button"
              role="menuitem"
              onClick={() => void openEnterpriseIdentity(identity)}
              className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                isCurrentEnterprise
                  ? 'bg-surface-raised'
                  : 'hover:bg-surface-raised'
              }`}
            >
              <strong className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {identity.enterpriseName}
              </strong>
              <span className="shrink-0 text-xs font-medium text-primary">
                {i18nService.t('enterpriseAccountEnter')}
              </span>
            </button>
          );
        })}
      </div>
    </FlyoutPanel>
  );

  return (
    <>
      <div data-account-menu className="absolute bottom-full left-[-0.5rem] z-50 mb-1 max-h-[calc(100vh-3rem)] w-[15.5rem] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-border bg-surface shadow-popover popover-enter">
        <div className="border-b border-border px-4 py-3">
          <div className="truncate text-sm font-medium text-foreground">
            {accountName}
          </div>
          {connectionState && (
            <AccountConnectionNotice state={connectionState} className="mt-2 w-full text-xs" />
          )}
          <div className="mt-1 line-clamp-2 break-words text-xs text-secondary">
            {i18nService.t('enterpriseAccountBelongsTo').replace('{name}', context.enterpriseName)}
          </div>
          <span className={`mt-2 inline-flex rounded px-1.5 py-0.5 text-[10px] font-medium ${
            isSuperAdmin
              ? 'bg-primary/10 text-primary'
              : 'bg-surface-raised text-secondary'
          }`}>
            {i18nService.t(
              isSuperAdmin
                ? 'enterpriseAccountRoleSuperAdmin'
                : 'enterpriseAccountRoleMember',
            )}
          </span>
        </div>

        <div className="border-b border-border px-4 py-2.5">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="text-secondary">{i18nService.t('enterpriseAccountQuota')}</span>
            <strong className="min-w-0 break-all text-right font-medium tabular-nums text-foreground">
              {formatCredits(context.memberQuota.remaining)}
              <span className="font-normal text-secondary">
                {' / '}{formatCredits(context.memberQuota.limit)} {i18nService.t('authCreditsUnit')}
              </span>
            </strong>
          </div>
        </div>

        <div className="border-b border-border py-1">
          {adminIdentities.length > 0 ? (
            <button
              ref={flyout.triggerRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={flyout.open}
              onMouseEnter={flyout.show}
              onMouseLeave={flyout.scheduleHide}
              onBlur={flyout.handleBlur}
              onClick={event => event.detail === 0 ? flyout.showAndFocus() : flyout.show()}
              onKeyDown={event => {
                if (event.key === 'ArrowRight') {
                  event.preventDefault();
                  flyout.showAndFocus();
                }
                if (event.key === 'Escape') flyout.hide();
              }}
              className={`flex w-full cursor-pointer items-center gap-2 px-4 py-2 text-left text-sm text-foreground transition-colors hover:bg-surface-raised ${
                flyout.open ? 'bg-surface-raised' : ''
              }`}
            >
              <BuildingOffice2Icon className={actionIconClassName} />
              <span className="min-w-0 flex-1 truncate">
                {i18nService.t('enterpriseAccountManagement')}
              </span>
              <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
            </button>
          ) : null}
          <MenuAction
            icon={<ChartBarIcon className={actionIconClassName} />}
            label={i18nService.t('authUsageOverview')}
            onClick={() => openPortalUrl(
              getEnterpriseMemberProfileUrl(context.enterpriseId),
              'opening usage overview from enterprise account menu',
            )}
          />
        </div>

        <div className="border-b border-border py-1">
          <MenuAction
            icon={<QuestionMarkCircleIcon className={actionIconClassName} />}
            label={i18nService.t('feedbackTitle')}
            onClick={() => {
              onClose();
              window.dispatchEvent(new Event(FeedbackUiEvent.Open));
            }}
          />
        </div>

        <div className="py-1">
          <AccountSwitchEntry data={identityData} onSelect={onSwitch} onClose={onClose} />
          <MenuAction
            icon={<ArrowRightStartOnRectangleIcon className={actionIconClassName} />}
            label={i18nService.t('authLogout')}
            onClick={() => setLogoutConfirmOpen(true)}
          />
        </div>
      </div>
      {enterpriseFlyout}
      {logoutConfirmOpen && (
        <LogoutConfirmDialog
          isLoggingOut={loggingOut}
          loginRequired={Boolean(accessState?.loginRequired)}
          onCancel={() => setLogoutConfirmOpen(false)}
          onConfirm={() => void handleLogout()}
        />
      )}
    </>
  );
};
