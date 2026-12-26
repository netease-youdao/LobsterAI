import { CheckIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useId, useMemo, useState } from 'react';

import { i18nService } from '@/services/i18n';

import type { CoworkWorktreeBranch } from '../../../shared/cowork/worktree';
import {
  PROMPT_MENU_ROW_CLASS,
  PROMPT_SUBMENU_POSITION_CLASS,
  type PromptMenuItemControl,
} from '../common/promptSubmenu';
import ForkBranchIcon from '../icons/ForkBranchIcon';
import SearchIcon from '../icons/SearchIcon';
import type { CoworkWorktreeControl } from './coworkWorktreeControl';

export interface CoworkWorktreeMenuItemProps {
  control: CoworkWorktreeControl;
  disabled?: boolean;
  menuItem: PromptMenuItemControl;
}

interface BranchGroups {
  current: CoworkWorktreeBranch[];
  remoteDefault: CoworkWorktreeBranch[];
  local: CoworkWorktreeBranch[];
  remotes: Array<[string, CoworkWorktreeBranch[]]>;
}

function groupBranches(branches: CoworkWorktreeBranch[]): BranchGroups {
  const current: CoworkWorktreeBranch[] = [];
  const remoteDefault: CoworkWorktreeBranch[] = [];
  const local: CoworkWorktreeBranch[] = [];
  const remotes = new Map<string, CoworkWorktreeBranch[]>();
  for (const branch of branches) {
    if (branch.isCurrent) {
      current.push(branch);
    } else if (branch.isRemoteDefault) {
      remoteDefault.push(branch);
    } else if (branch.scope === 'local') {
      local.push(branch);
    } else {
      const remote = branch.remote ?? '';
      const entries = remotes.get(remote) ?? [];
      entries.push(branch);
      remotes.set(remote, entries);
    }
  }
  return {
    current,
    remoteDefault,
    local,
    remotes: [...remotes.entries()].sort(([left], [right]) => left.localeCompare(right)),
  };
}

/** The add-menu row and submenu for starting a new session in a Git worktree. */
export const CoworkWorktreeMenuItem: React.FC<CoworkWorktreeMenuItemProps> = ({
  control,
  disabled = false,
  menuItem,
}) => {
  const t = (key: string) => i18nService.t(key);
  const searchId = useId();
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!menuItem.open) setQuery('');
  }, [menuItem.open]);

  const filteredBranches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return control.branches;
    return control.branches.filter(
      (branch) => branch.name.toLowerCase().includes(needle) || branch.ref.toLowerCase().includes(needle),
    );
  }, [control.branches, query]);
  const groups = useMemo(() => groupBranches(filteredBranches), [filteredBranches]);

  const openSubmenu = () => {
    if (!disabled) menuItem.onOpenChange(true);
  };

  const selectBase = (ref: string) => {
    control.onChangeBase(ref);
    if (!control.enabled) control.onChangeEnabled(true);
  };

  const renderBranch = (branch: CoworkWorktreeBranch) => {
    const selected = control.baseRef === branch.ref;
    return (
      <button
        key={branch.ref}
        type="button"
        role="menuitemradio"
        aria-checked={selected}
        onClick={() => selectBase(branch.ref)}
        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors ${
          selected ? 'bg-surface-raised text-foreground' : 'text-foreground hover:bg-surface-raised'
        }`}
      >
        <span className="min-w-0 flex-1 truncate">{branch.name}</span>
        {branch.isRemoteDefault && (
          <span className="shrink-0 rounded bg-surface-raised px-1.5 py-0.5 text-[10px] leading-none text-secondary">
            {t('coworkWorktreeRemoteDefaultTag')}
          </span>
        )}
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">
          {selected && <CheckIcon className="h-4 w-4 text-primary" strokeWidth={2.2} />}
        </span>
      </button>
    );
  };

  const section = (label: string, branches: CoworkWorktreeBranch[]) => (
    branches.length > 0 ? (
      <>
        <div className="px-2.5 pb-0.5 pt-1.5 text-[11px] font-medium text-secondary">{label}</div>
        {branches.map(renderBranch)}
      </>
    ) : null
  );

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={openSubmenu}
        onMouseEnter={openSubmenu}
        onFocus={openSubmenu}
        className={`${PROMPT_MENU_ROW_CLASS} ${menuItem.open ? 'bg-surface-raised' : 'hover:bg-surface-raised'}`}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={menuItem.open}
      >
        <ForkBranchIcon className="h-5 w-5 shrink-0 text-secondary" />
        <span className="min-w-0 flex-1 truncate">{t('coworkWorktreeLabel')}</span>
        {control.enabled && (
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
        )}
        <ChevronRightIcon className="h-4 w-4 shrink-0 text-secondary" />
      </button>

      {menuItem.open && (
        <div
          role="menu"
          aria-label={t('coworkWorktreeLabel')}
          className={`${PROMPT_SUBMENU_POSITION_CLASS[menuItem.side]} z-[60] flex w-80 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-popover`}
        >
          <div className="flex items-start gap-3 px-3 pb-2.5 pt-3">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium leading-5 text-foreground">
                {t('coworkWorktreeEnableLabel')}
              </div>
              <p className="mt-0.5 text-[11px] leading-4 text-secondary">
                {t('coworkWorktreeEnableHint')}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={control.enabled}
              aria-label={t('coworkWorktreeEnableLabel')}
              onClick={() => control.onChangeEnabled(!control.enabled)}
              className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                control.enabled ? 'bg-primary' : 'bg-neutral-300 dark:bg-neutral-600'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white shadow-subtle transition-transform ${
                  control.enabled ? 'translate-x-[18px]' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          <div className="border-t border-border" />
          <div className="px-3 pb-1.5 pt-2.5 text-[11px] font-medium text-secondary">
            {t('coworkWorktreeBaseBranch')}
          </div>
          <div className="px-3 pb-2">
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-secondary" />
              <input
                id={searchId}
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('coworkWorktreeSearchBranch')}
                aria-label={t('coworkWorktreeSearchBranch')}
                spellCheck={false}
                className="w-full rounded-lg border border-border bg-surface-raised/50 py-1.5 pl-8 pr-2 text-[13px] leading-5 text-foreground placeholder-secondary focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>
          </div>

          <div className="max-h-60 overflow-y-auto px-1.5 pb-1.5">
            {control.branches.length === 0 ? (
              <div className="px-2.5 py-3 text-xs text-secondary">
                {control.loadingBranches === false
                  ? t('coworkWorktreeNoBranches')
                  : t('coworkWorktreeLoadingBranches')}
              </div>
            ) : filteredBranches.length === 0 ? (
              <div className="px-2.5 py-3 text-xs text-secondary">
                {t('coworkWorktreeNoBranches')}
              </div>
            ) : (
              <>
                {section(t('coworkWorktreeCurrentBranch'), groups.current)}
                {section(t('coworkWorktreeRemoteDefault'), groups.remoteDefault)}
                {section(t('coworkWorktreeLocalBranches'), groups.local)}
                {groups.remotes.map(([remote, branches]) => (
                  <React.Fragment key={remote}>
                    {section(t('coworkWorktreeRemoteGroup').replace('{remote}', remote), branches)}
                  </React.Fragment>
                ))}
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
};

export default CoworkWorktreeMenuItem;
