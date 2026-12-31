import {
  ArrowPathIcon, ArrowsRightLeftIcon, BuildingOffice2Icon, CheckIcon, ChevronRightIcon, PlusIcon,
} from '@heroicons/react/24/outline';
import { EnterpriseMemberRole } from '@shared/enterpriseAccount/constants';
import type { AccountSwitchRequest } from '@shared/enterpriseAccount/types';
import { useSelector } from 'react-redux';

import { FlyoutPanel, useAnchoredFlyout } from '../../../components/AccountMenuMoreEntry';
import { getAccountMenuDisplayName, maskPhoneLikeAccountName } from '../../../components/accountMenuState';
import UserAvatarIcon from '../../../components/icons/UserAvatarIcon';
import { i18nService } from '../../../services/i18n';
import type { RootState } from '../../../store';
import { selectEnterpriseAccountContext, selectIsEnterpriseAccount } from '../selectors';
import { switchIdentities } from '../switchMenu';
import type { useAccountIdentities } from '../useAccountIdentities';

export type SwitchChoice = AccountSwitchRequest & { name: string };

interface Props {
  data: ReturnType<typeof useAccountIdentities>;
  onSelect: (choice: SwitchChoice) => void;
  onClose: () => void;
}

const row = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-surface-raised';

export function AccountSwitchEntry({ data, onSelect, onClose }: Props) {
  const context = useSelector(selectEnterpriseAccountContext);
  const enterprise = useSelector(selectIsEnterpriseAccount);
  const user = useSelector((state: RootState) => state.auth.user);
  const teams = switchIdentities(data.identities, context);
  const flyout = useAnchoredFlyout([teams.length, data.loading, data.failed].join(':'), true);
  const keepEntry = data.loading && (data.pendingRows > 0 || flyout.open);
  if (!enterprise && !teams.length && !data.failed && !keepEntry) return null;
  const missingRows = Math.max(0, data.pendingRows - teams.length);
  const t = i18nService.t.bind(i18nService);
  const title = t('accountSwitchMenu');
  const personalName = getAccountMenuDisplayName({
    userPhone: user?.phone, userNickname: user?.phone ? null : user?.nickname, fallback: t('myAccount'),
  });
  const options = [
    { id: null, name: personalName, subtitle: t('accountSwitchPersonal'), checked: !enterprise },
    ...teams.map(team => {
      const member = maskPhoneLikeAccountName(team.memberName) || maskPhoneLikeAccountName(user?.nickname);
      const admin = team.role === EnterpriseMemberRole.SuperAdmin;
      return {
        id: team.enterpriseId,
        name: team.enterpriseName,
        subtitle: admin && member ? t('accountSwitchAdmin').replace('{name}', () => member)
          : member || t(admin ? 'enterpriseAccountRoleSuperAdmin' : 'enterpriseAccountRoleMember'),
        checked: context?.enterpriseId === team.enterpriseId,
      };
    }),
  ];
  return (
    <>
      <button
        ref={flyout.triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={flyout.open}
        onMouseEnter={flyout.show}
        onMouseLeave={flyout.scheduleHide}
        onBlur={flyout.handleBlur}
        onClick={event => {
          if (event.detail === 0) flyout.showAndFocus();
          else flyout.show();
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') flyout.hide();
          if (event.key === 'ArrowRight') {
            event.preventDefault();
            flyout.showAndFocus();
          }
        }}
        className={`flex cursor-pointer items-center gap-2 py-2 text-left text-foreground transition-colors hover:bg-surface-raised ${
          context ? 'w-full px-4 text-sm' : 'mx-2 w-[calc(100%-1rem)] rounded-lg px-2 text-[13px]'
        } ${flyout.open ? 'bg-surface-raised' : ''}`}
      >
        <ArrowsRightLeftIcon className={`h-4 w-4 shrink-0 ${context ? 'text-secondary' : 'text-foreground'}`} aria-hidden />
        <span className="flex-1">{title}</span>
        <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-secondary" aria-hidden />
      </button>
      {flyout.open && (
        <FlyoutPanel flyout={flyout} label={title} sizeClassName="w-[17rem] max-w-[calc(100vw-1rem)]">
          <div
            onKeyDown={event => {
              if (event.key === 'ArrowLeft') {
                flyout.hide();
                flyout.triggerRef.current?.focus();
                return;
              }
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
              event.preventDefault();
              const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
              const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
              buttons[(at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
            }}
          >
            <div className="max-h-[min(24rem,calc(100vh-6rem))] overflow-y-auto overscroll-contain">
              {options.map(option => (
                <button
                  type="button" role="menuitemradio" aria-checked={option.checked}
                  key={option.id ?? 'personal'} className={row}
                  onClick={() => option.checked ? onClose() : onSelect({
                    browser: false, enterpriseId: option.id,
                    name: option.id === null ? t('accountSwitchPersonal') : option.name,
                  })}
                >
                  {option.id !== null ? (
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
                      <BuildingOffice2Icon className="h-[18px] w-[18px]" aria-hidden />
                    </span>
                  ) : user?.avatarUrl ? (
                    <img src={user.avatarUrl} className="h-8 w-8 shrink-0 rounded-full" alt="" />
                  ) : <UserAvatarIcon className="h-8 w-8 shrink-0 text-secondary" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" title={option.name}>{option.name}</span>
                    <span className="block truncate text-xs text-secondary" title={option.subtitle}>{option.subtitle}</span>
                  </span>
                  {option.checked && (data.loading && !missingRows
                    ? <ArrowPathIcon className="h-4 w-4 shrink-0 motion-safe:animate-spin text-secondary" aria-hidden />
                    : <CheckIcon className="h-4 w-4 shrink-0 text-primary" strokeWidth={2.2} aria-hidden />)}
                </button>
              ))}
              {Array.from({ length: Math.min(7, missingRows) }, (_, index) => (
                <div key={index} className="flex items-center gap-2.5 px-2.5 py-2" aria-hidden>
                  <span className="h-8 w-8 rounded-full bg-surface-raised" />
                  <span className="flex h-[calc(var(--lobster-leading-sm)+var(--lobster-leading-xs))] flex-col justify-center gap-1.5">
                    <span className="h-3 w-24 rounded bg-surface-raised" />
                    <span className="h-2.5 w-16 rounded bg-surface-raised" />
                  </span>
                </div>
              ))}
              {data.failed && (
                <button role="menuitem" type="button" onClick={data.retry} className={row}>
                  <ArrowPathIcon className="h-4 w-4 text-secondary" aria-hidden />
                  {t('accountSwitchRetryList')}
                </button>
              )}
            </div>
            <div className="mx-2 my-1 border-t border-border" />
            <button type="button" role="menuitem" className={row} onClick={() => onSelect({ browser: true, name: t('accountSwitchOther') })}>
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface-raised">
                <PlusIcon className="h-4 w-4" aria-hidden />
              </span>
              {t('accountSwitchOther')}
            </button>
          </div>
        </FlyoutPanel>
      )}
    </>
  );
}
