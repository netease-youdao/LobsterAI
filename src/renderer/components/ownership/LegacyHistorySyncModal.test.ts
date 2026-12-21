import {
  OwnershipBatchBusyReason,
  OwnershipBatchIneligibleReason,
  OwnershipBatchScope,
  OwnershipBatchStatus,
  OwnershipErrorCode,
  OwnershipTargetKind,
} from '@shared/ownership/constants';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { BatchOwnershipPanelState } from '../../services/ownershipBatch';

const harness = vi.hoisted(() => ({
  panel: null as BatchOwnershipPanelState | null,
  confirmEnableBoth: vi.fn(async () => true),
  close: vi.fn(),
  dismissOrClose: vi.fn(async () => undefined),
  commit: vi.fn(async () => null),
  enableWithoutHistory: vi.fn(async () => undefined),
  recheckPreview: vi.fn(async () => undefined),
  recheckRemoteInitialization: vi.fn(async () => true),
  switchScope: vi.fn(async () => undefined),
  setIncludeAnonymousAgents: vi.fn(async () => undefined),
  buttons: [] as React.ButtonHTMLAttributes<HTMLButtonElement>[],
}));

vi.mock('../../services/auth', () => ({ authService: { login: vi.fn() } }));
vi.mock('../../services/ownershipBatch', () => ({
  LegacyBatchModalMode: {
    EnableCloudSync: 'enable_cloud_sync',
    ConfirmEnableBoth: 'confirm_enable_both',
    AutoPrompt: 'auto_prompt',
    Manual: 'manual',
  },
  resolveDefaultSyncAgentCount: (
    summary: {
      isEnterpriseScope?: boolean;
      syncableAgentCount?: number;
      unassociatedAgentCount?: number;
      syncableLocalOnlyOwnedAgentCount?: number;
      localOnlyOwnedAgentCount?: number;
    } | null | undefined,
    includeAnonymousAgents?: boolean,
  ) => {
    if (!summary) return 0;
    const includeAnon = includeAnonymousAgents ?? !summary.isEnterpriseScope;
    if (includeAnon) return summary.syncableAgentCount ?? summary.unassociatedAgentCount ?? 0;
    return summary.syncableLocalOnlyOwnedAgentCount ?? summary.localOnlyOwnedAgentCount ?? 0;
  },
  ownershipBatchService: {
    getSequence: () => 1,
    subscribePanel: () => () => undefined,
    getPanelSnapshot: () => harness.panel,
    confirmEnableBoth: harness.confirmEnableBoth,
    close: harness.close,
    dismissOrClose: harness.dismissOrClose,
    commit: harness.commit,
    enableWithoutHistory: harness.enableWithoutHistory,
    recheckPreview: harness.recheckPreview,
    recheckRemoteInitialization: harness.recheckRemoteInitialization,
    switchScope: harness.switchScope,
    setIncludeAnonymousAgents: harness.setIncludeAnonymousAgents,
    setCustomizing: vi.fn(),
    toggleAgentGroupSelection: vi.fn(),
    toggleAgentOnlySelection: vi.fn(),
    toggleTaskSelection: vi.fn(),
  },
}));
vi.mock('../common/Modal', () => ({
  default: ({ children }: { children: React.ReactNode }) => React.createElement('div', { 'data-modal': 'true' }, children),
}));
vi.mock('react/jsx-dev-runtime', async importOriginal => {
  const original = await importOriginal<typeof import('react/jsx-dev-runtime')>();
  const jsxDEV: typeof original.jsxDEV = (...args) => {
    const element = original.jsxDEV(...args);
    if (element.type === 'button') {
      harness.buttons.push(element.props as React.ButtonHTMLAttributes<HTMLButtonElement>);
    }
    return element;
  };
  return { ...original, jsxDEV };
});

import { i18nService } from '../../services/i18n';
import { LegacyBatchModalMode } from '../../services/ownershipBatch';
import LegacyHistorySyncModal, { resolveSkippedDetailsExpanded } from './LegacyHistorySyncModal';

const renderModal = (onOpenTask?: (sessionId: string) => Promise<void> | void) => {
  harness.buttons.length = 0;
  const html = renderToStaticMarkup(React.createElement(LegacyHistorySyncModal, { onOpenTask }));
  const button = (key: string) => harness.buttons.find(props => props.children === i18nService.t(key));
  return { html, button };
};

beforeEach(() => {
  vi.clearAllMocks();
  harness.panel = null;
});

describe('LegacyHistorySyncModal unified enable-both flow', () => {
  test('renders reassuring confirmation details, target account, and error in ConfirmEnableBoth mode, and invokes confirmEnableBoth', () => {
    harness.panel = {
      mode: LegacyBatchModalMode.ConfirmEnableBoth,
      scope: OwnershipBatchScope.AllLegacy,
      alsoEnableRemoteControl: true,
      summary: {
        account: { partition: 'p-1', label: 'Alice', scopeLabel: 'Acme Corp' },
        accountGeneration: '1',
        isEnterpriseScope: true,
        unassociatedSessionCount: 0,
        recent30DaysSessionCount: 0,
        unassociatedAgentCount: 0,
        decision: null,
        shouldPrompt: false,
      },
      customizing: false,
      selectedSessionIds: [],
      selectedAgentIds: [],
      loading: false,
      committing: false,
      error: { messageKey: 'remoteSaveFailed' },
    };
    const { html, button } = renderModal();
    expect(html).toContain(i18nService.t('remoteRequiresCloudSyncTitle'));
    expect(html).toContain(i18nService.t('remoteRequiresCloudSyncDesc'));
    expect(html).toContain(i18nService.t('remoteConfirmSyncContent'));
    expect(html).toContain(i18nService.t('remoteConfirmLocalFilesSafe'));
    expect(html).toContain(i18nService.t('remoteConfirmPrivacyControl'));
    expect(html).toContain('Alice');
    expect(html).toContain('Acme Corp');
    expect(html).toContain(i18nService.t('remoteConfirmEnterpriseHint'));
    expect(html).toContain(i18nService.t('remoteSaveFailed'));
    const enableButton = button('remoteEnableBoth');
    expect(enableButton?.disabled).toBe(false);
    enableButton?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.confirmEnableBoth).toHaveBeenCalledOnce();
    const cancelButton = button('cancel');
    expect(cancelButton?.disabled).toBe(false);
    cancelButton?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.close).toHaveBeenCalledOnce();
  });

  test('disables ConfirmEnableBoth actions while committing and shows saving copy', () => {
    harness.panel = {
      mode: LegacyBatchModalMode.ConfirmEnableBoth,
      scope: OwnershipBatchScope.AllLegacy,
      alsoEnableRemoteControl: true,
      customizing: false,
      selectedSessionIds: [],
      selectedAgentIds: [],
      loading: false,
      committing: true,
    };
    const { button } = renderModal();
    expect(button('saving')?.disabled).toBe(true);
    expect(button('cancel')?.disabled).toBe(true);
  });

  test('explains the combined cloud sync + remote access activation inside EnableCloudSync legacy modal', () => {
    harness.panel = {
      mode: LegacyBatchModalMode.EnableCloudSync,
      scope: OwnershipBatchScope.AllLegacy,
      alsoEnableRemoteControl: true,
      customizing: false,
      selectedSessionIds: [],
      selectedAgentIds: [],
      loading: false,
      committing: false,
      preview: {
        scope: OwnershipBatchScope.AllLegacy,
        planId: 'plan-1',
        planVersion: 'v1',
        accountGeneration: '1',
        expiresAt: Date.now() + 60_000,
        account: { partition: 'p-1', label: 'Alice', scopeLabel: 'Personal' },
        isEnterpriseScope: false,
        eligible: true,
        eligibleSessionCount: 3,
        eligibleSubtaskCount: 0,
        eligibleAgentCount: 0,
        deferredAgentCount: 0,
        skippedBusyCount: 0,
        skippedIneligibleCount: 0,
        groups: [],
      },
    };
    const { html } = renderModal();
    expect(html).toContain(i18nService.t('cloudSyncBatchEnableBothModalTitle'));
    expect(html).toContain(i18nService.t('cloudSyncBatchEnableBothNotice'));
  });

  test('shows busy skipped details with View task action while keeping permanently ineligible legacy records silent', async () => {
    harness.panel = {
      mode: LegacyBatchModalMode.Manual,
      scope: OwnershipBatchScope.AllLegacy,
      customizing: false,
      selectedSessionIds: [],
      selectedAgentIds: [],
      loading: false,
      committing: false,
      preview: {
        scope: OwnershipBatchScope.AllLegacy,
        planId: 'plan-2',
        planVersion: 'v2',
        accountGeneration: '1',
        expiresAt: Date.now() + 60_000,
        account: { partition: 'p-1', label: '185****9128', scopeLabel: '个人空间' },
        isEnterpriseScope: false,
        eligible: true,
        eligibleSessionCount: 2421,
        eligibleSubtaskCount: 41,
        eligibleAgentCount: 8,
        deferredAgentCount: 0,
        skippedBusyCount: 1,
        skippedIneligibleCount: 41,
        skippedIneligibleSessionCount: 35,
        skippedIneligibleAgentCount: 6,
        skippedBusyItems: [
          {
            kind: OwnershipTargetKind.Task,
            id: 'busy-1',
            title: 'Deploy Check',
            agentId: 'main',
            agentName: 'main',
            reason: OwnershipBatchBusyReason.WaitingApproval,
            updatedAt: 1000,
          },
        ],
        skippedIneligibleItems: [
          {
            kind: OwnershipTargetKind.Agent,
            id: 'agent-x',
            title: 'Legacy Helper',
            agentId: 'agent-x',
            agentName: 'Legacy Helper',
            reason: OwnershipBatchIneligibleReason.ForeignOwnership,
            updatedAt: 900,
          },
        ],
      },
    };
    const { html } = renderModal();
    expect(html).toContain('2,421');
    expect(html).toContain('8');
    expect(html).toContain(i18nService.t('cloudSyncBatchSummaryBackgroundReassurance'));
    expect(html).toContain(i18nService.t('cloudSyncBatchViewDetails'));
    expect(html).toContain(i18nService.t('cloudSyncBatchSkippedSummaryBusyOnly').replace('{busy}', '1'));
    // Collapsed by default so users are not overwhelmed, and ineligible counts/items are never surfaced
    expect(html).not.toContain('Deploy Check');
    expect(html).not.toContain('Legacy Helper');
    expect(html).not.toContain(i18nService.t('cloudSyncBatchIneligibleReasonForeign'));

    // When there are only ineligible records and no busy tasks, no skipped disclosure is shown at all
    harness.panel = {
      ...harness.panel,
      preview: {
        ...harness.panel.preview!,
        skippedBusyCount: 0,
        skippedBusyItems: [],
      },
    };
    const ineligibleOnlyPreview = renderModal();
    expect(ineligibleOnlyPreview.html).not.toContain(i18nService.t('cloudSyncBatchViewDetails'));
    expect(ineligibleOnlyPreview.html).not.toContain('Legacy Helper');

    // When all items are blocked by busy tasks (eligible === false), busy details auto-expand with a View task button
    const onOpenTask = vi.fn(async () => undefined);
    harness.panel = {
      ...harness.panel,
      preview: {
        ...harness.panel.preview!,
        skippedBusyCount: 1,
        skippedBusyItems: [
          {
            kind: OwnershipTargetKind.Task,
            id: 'busy-1',
            title: 'Deploy Check',
            agentId: 'main',
            agentName: 'main',
            reason: OwnershipBatchBusyReason.WaitingApproval,
            updatedAt: 1000,
          },
        ],
        eligible: false,
        eligibleSessionCount: 0,
        eligibleAgentCount: 0,
        reason: OwnershipErrorCode.ResourceBusy,
      },
    };
    const blocked = renderModal(onOpenTask);
    expect(blocked.html).toContain('Deploy Check');
    expect(blocked.html).toContain(i18nService.t('cloudSyncBatchBusyReasonWaitingApproval'));
    expect(blocked.html).not.toContain('Legacy Helper');
    expect(blocked.html).not.toContain(i18nService.t('cloudSyncBatchIneligibleReasonForeign'));
    const viewBtn = blocked.button('cloudSyncBatchViewTask');
    expect(viewBtn).toBeDefined();
    await (viewBtn?.onClick as unknown as () => Promise<void>)();
    expect(onOpenTask).toHaveBeenCalledWith('busy-1');
    expect(harness.close).toHaveBeenCalledOnce();
  });

  test('reflects selected custom Agents in customizing summary/button and committed Agents in result summary', () => {
    harness.panel = {
      mode: LegacyBatchModalMode.Manual,
      scope: OwnershipBatchScope.AllLegacy,
      customizing: true,
      selectedSessionIds: ['s1'],
      selectedAgentIds: ['writer'],
      loading: false,
      committing: false,
      preview: {
        scope: OwnershipBatchScope.AllLegacy,
        planId: 'plan-custom',
        planVersion: 'v-custom',
        accountGeneration: '1',
        expiresAt: Date.now() + 60_000,
        account: { partition: 'p-1', label: 'Alice', scopeLabel: 'Personal' },
        isEnterpriseScope: false,
        eligible: true,
        eligibleSessionCount: 2,
        eligibleSubtaskCount: 0,
        eligibleAgentCount: 1,
        deferredAgentCount: 0,
        skippedBusyCount: 0,
        skippedIneligibleCount: 0,
        groups: [],
      },
    };
    const both = renderModal();
    expect(both.html).toContain(
      i18nService.t('cloudSyncBatchSummarySelectedSessionsAndAgents')
        .replace('{sessions}', '1')
        .replace('{agents}', '1'),
    );

    harness.panel = { ...harness.panel, selectedSessionIds: [], selectedAgentIds: ['writer'] };
    const agentsOnly = renderModal();
    expect(agentsOnly.html).toContain(
      i18nService.t('cloudSyncBatchSummarySelectedAgentsOnly').replace('{agents}', '1'),
    );
    expect(agentsOnly.html).toContain(
      i18nService.t('cloudSyncBatchActionSyncSelectedAgents').replace('{count}', '1'),
    );

    harness.panel = {
      ...harness.panel,
      customizing: false,
      result: {
        status: OwnershipBatchStatus.Completed,
        batchOperationId: 'batch-1',
        requestId: 'req-1',
        accountPartition: 'p-1',
        committedSessionIds: ['s1', 's2'],
        committedAgentIds: ['writer'],
        deferredAgentIds: [],
        skippedBusySessionIds: [],
        skippedIneligibleCount: 14,
      },
    };
    const resultView = renderModal();
    expect(resultView.html).toContain(i18nService.t('cloudSyncBatchResultTitle'));
    expect(resultView.html).not.toContain(i18nService.t('cloudSyncBatchResultPartialTitle'));
    expect(resultView.html).not.toContain(
      i18nService.t('cloudSyncBatchResultSkippedIneligible').replace('{count}', '14'),
    );
    expect(resultView.html).toContain(
      i18nService.t('cloudSyncBatchResultSummaryWithAgents')
        .replace('{committed}', '2')
        .replace('{agents}', '1'),
    );
  });

  test('renders 0 selected summary and disables submit when customizing starts unselected', () => {
    harness.panel = {
      mode: LegacyBatchModalMode.Manual,
      scope: OwnershipBatchScope.AllLegacy,
      customizing: true,
      selectedSessionIds: [],
      selectedAgentIds: [],
      loading: false,
      committing: false,
      preview: {
        scope: OwnershipBatchScope.AllLegacy,
        planId: 'plan-custom-empty',
        planVersion: 'v-custom-empty',
        accountGeneration: '1',
        expiresAt: Date.now() + 60_000,
        account: { partition: 'p-1', label: 'Alice', scopeLabel: 'Personal' },
        isEnterpriseScope: false,
        eligible: true,
        eligibleSessionCount: 2,
        eligibleSubtaskCount: 0,
        eligibleAgentCount: 1,
        deferredAgentCount: 0,
        skippedBusyCount: 0,
        skippedIneligibleCount: 0,
        groups: [
          {
            agentId: 'main',
            agentName: 'main',
            isDefault: true,
            isAnonymousAgent: false,
            willAssociateAgent: false,
            deferredByCapability: false,
            taskCount: 2,
            tasks: [
              { id: 's1', title: 'Task 1', agentId: 'main', agentName: 'main', updatedAt: 200, subtaskCount: 0 },
              { id: 's2', title: 'Task 2', agentId: 'main', agentName: 'main', updatedAt: 100, subtaskCount: 0 },
            ],
          },
        ],
      },
    };
    const { html } = renderModal();
    const zeroSelectedButtonLabel = i18nService.t('cloudSyncBatchActionSyncSelected').replace('{count}', '0');
    const submitButton = harness.buttons.find(props => props.children === zeroSelectedButtonLabel);
    expect(html).toContain(i18nService.t('cloudSyncBatchSummarySelectedCount').replace('{count}', '0'));
    expect(html).toContain(
      i18nService.t('cloudSyncBatchAgentGroupSelectedTasks')
        .replace('{selected}', '0')
        .replace('{total}', '2'),
    );
    expect(submitButton?.disabled).toBe(true);
  });

  test('allows collapsing and re-expanding busy skipped details when preview is ineligible', () => {
    const blockedPreview = { eligible: false, skippedBusyCount: 4 };
    const eligiblePreview = { eligible: true, skippedBusyCount: 4 };

    // Ineligible preview with busy items starts expanded by default, but can be collapsed and re-expanded
    expect(resolveSkippedDetailsExpanded(null, blockedPreview)).toBe(true);
    const afterCollapse = !resolveSkippedDetailsExpanded(null, blockedPreview);
    expect(afterCollapse).toBe(false);
    expect(resolveSkippedDetailsExpanded(afterCollapse, blockedPreview)).toBe(false);
    const afterReExpand = !resolveSkippedDetailsExpanded(afterCollapse, blockedPreview);
    expect(afterReExpand).toBe(true);
    expect(resolveSkippedDetailsExpanded(afterReExpand, blockedPreview)).toBe(true);

    // Eligible preview with busy items starts collapsed by default, and toggles normally
    expect(resolveSkippedDetailsExpanded(null, eligiblePreview)).toBe(false);
    expect(resolveSkippedDetailsExpanded(true, eligiblePreview)).toBe(true);
    expect(resolveSkippedDetailsExpanded(false, eligiblePreview)).toBe(false);
  });

  test('surfaces deferred custom agents notice when eligible is false due to missing server capability', () => {
    harness.panel = {
      mode: LegacyBatchModalMode.Manual,
      scope: OwnershipBatchScope.AllLegacy,
      customizing: false,
      selectedSessionIds: [],
      selectedAgentIds: [],
      loading: false,
      committing: false,
      preview: {
        scope: OwnershipBatchScope.AllLegacy,
        planId: '',
        planVersion: '',
        accountGeneration: '1',
        expiresAt: Date.now() + 60_000,
        account: { partition: 'p-1', label: 'Alice', scopeLabel: 'Personal' },
        isEnterpriseScope: false,
        eligible: false,
        reason: OwnershipErrorCode.NotAssociable,
        eligibleSessionCount: 0,
        eligibleSubtaskCount: 0,
        eligibleAgentCount: 0,
        deferredAgentCount: 2,
        skippedBusyCount: 0,
        skippedIneligibleCount: 0,
      },
    };
    const { html } = renderModal();
    expect(html).toContain(
      i18nService.t('cloudSyncBatchDeferredAgentsOnlyHint').replace('{count}', '2'),
    );
    expect(html).not.toContain(i18nService.t('cloudSyncBatchNoItems'));
  });

  test('renders agent-only label for zero-task custom agents and agent-only option for custom agents with tasks', () => {
    harness.panel = {
      mode: LegacyBatchModalMode.Manual,
      scope: OwnershipBatchScope.AllLegacy,
      customizing: true,
      selectedSessionIds: [],
      selectedAgentIds: ['writer'],
      loading: false,
      committing: false,
      preview: {
        scope: OwnershipBatchScope.AllLegacy,
        planId: 'plan-custom-agents',
        planVersion: 'v-custom-agents',
        accountGeneration: '1',
        expiresAt: Date.now() + 60_000,
        account: { partition: 'p-1', label: 'Alice', scopeLabel: 'Personal' },
        isEnterpriseScope: false,
        eligible: true,
        eligibleSessionCount: 1,
        eligibleSubtaskCount: 0,
        eligibleAgentCount: 2,
        deferredAgentCount: 0,
        skippedBusyCount: 0,
        skippedIneligibleCount: 0,
        groups: [
          {
            agentId: 'blog',
            agentName: '博客自动发布',
            isDefault: false,
            isAnonymousAgent: true,
            willAssociateAgent: true,
            deferredByCapability: false,
            taskCount: 0,
            tasks: [],
          },
          {
            agentId: 'writer',
            agentName: '写作助手',
            isDefault: false,
            isAnonymousAgent: true,
            willAssociateAgent: true,
            deferredByCapability: false,
            taskCount: 1,
            tasks: [
              { id: 'w1', title: 'Draft 1', agentId: 'writer', agentName: '写作助手', updatedAt: 200, subtaskCount: 0 },
            ],
          },
        ],
      },
    };
    const { html } = renderModal();
    expect(html).toContain('博客自动发布');
    expect(html).toContain(i18nService.t('cloudSyncBatchAgentConfigOnly'));
    expect(html).toContain(i18nService.t('cloudSyncBatchKindAgentBadge'));
    expect(html).toContain(i18nService.t('cloudSyncBatchAgentOnlyOption'));
    expect(html).toContain(i18nService.t('cloudSyncBatchAgentOnlySelected'));
  });

  test('renders non-contradictory blocked copy, PendingRecovery label, agent blocker attribution with View task, and Recheck button when fully blocked', async () => {
    const onOpenTask = vi.fn(async () => undefined);
    harness.panel = {
      mode: LegacyBatchModalMode.Manual,
      scope: OwnershipBatchScope.AllLegacy,
      customizing: false,
      selectedSessionIds: [],
      selectedAgentIds: [],
      loading: false,
      committing: false,
      error: OwnershipErrorCode.ResourceBusy,
      preview: {
        scope: OwnershipBatchScope.AllLegacy,
        planId: '',
        planVersion: '',
        accountGeneration: '1',
        expiresAt: Date.now() + 60_000,
        account: { partition: 'p-1', label: '186****4819', scopeLabel: '个人空间' },
        isEnterpriseScope: false,
        eligible: false,
        reason: OwnershipErrorCode.ResourceBusy,
        eligibleSessionCount: 0,
        eligibleSubtaskCount: 0,
        eligibleAgentCount: 0,
        deferredAgentCount: 0,
        skippedBusyCount: 1,
        skippedIneligibleCount: 0,
        skippedBusyItems: [
          {
            kind: OwnershipTargetKind.Agent,
            id: 'cyber-cat',
            title: '赛博铲屎官',
            agentId: 'cyber-cat',
            agentName: '赛博铲屎官',
            reason: OwnershipBatchBusyReason.PendingRecovery,
            updatedAt: 1000,
            blockingSessionId: 'sess-blocker-1',
            blockingSessionTitle: '旧版未确认任务',
            blockingAgentId: 'main',
            blockingAgentName: 'Main',
          },
        ],
      },
    };

    const { html, button } = renderModal(onOpenTask);
    expect(html).toContain(i18nService.t('cloudSyncBatchBlockedSummaryBusyOnly').replace('{busy}', '1'));
    expect(html).toContain(i18nService.t('cloudSyncBatchBlockedBusySectionDesc'));
    expect(html).not.toContain(i18nService.t('cloudSyncBatchSkippedSummaryBusyOnly').replace('{busy}', '1'));
    expect(html).not.toContain(i18nService.t('cloudSyncBatchSkippedBusySectionDesc'));
    expect(html).toContain(i18nService.t('cloudSyncBatchBusyReasonPendingRecovery'));
    expect(html).toContain(i18nService.t('cloudSyncBatchBlockedByTask').replace('{title}', '旧版未确认任务'));

    const viewBtn = button('cloudSyncBatchViewTask');
    expect(viewBtn).toBeDefined();
    await (viewBtn?.onClick as unknown as () => Promise<void>)();
    expect(onOpenTask).toHaveBeenCalledWith('sess-blocker-1');
    expect(harness.close).toHaveBeenCalledOnce();

    const recheckBtn = button('cloudSyncBatchActionRecheck');
    expect(recheckBtn).toBeDefined();
    recheckBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.recheckPreview).toHaveBeenCalledOnce();
  });

  test('renders a clickable local recheck action when remote initialization fails in EnableCloudSync and ConfirmEnableBoth modes', () => {
    harness.panel = {
      mode: LegacyBatchModalMode.EnableCloudSync,
      scope: OwnershipBatchScope.AllLegacy,
      alsoEnableRemoteControl: true,
      customizing: false,
      selectedSessionIds: [],
      selectedAgentIds: [],
      loading: false,
      committing: false,
      remoteInitializationFailed: true,
      error: { messageKey: 'remoteLocalInitializationFailed' },
      preview: {
        scope: OwnershipBatchScope.AllLegacy,
        planId: 'plan-1',
        planVersion: 'v1',
        accountGeneration: '1',
        expiresAt: Date.now() + 60_000,
        account: { partition: 'p-1', label: '156****1756', scopeLabel: '个人空间' },
        isEnterpriseScope: false,
        eligible: true,
        eligibleSessionCount: 77,
        eligibleSubtaskCount: 0,
        eligibleAgentCount: 0,
        deferredAgentCount: 0,
        skippedBusyCount: 0,
        skippedIneligibleCount: 0,
      },
    };
    const { html, button } = renderModal();
    expect(html).toContain(i18nService.t('remoteLocalInitializationFailed'));
    const recheckBtn = button('remoteLocalRecheck');
    expect(recheckBtn).toBeDefined();
    expect(recheckBtn?.disabled).toBe(false);
    recheckBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.recheckRemoteInitialization).toHaveBeenCalledOnce();

    harness.panel = {
      ...harness.panel,
      mode: LegacyBatchModalMode.ConfirmEnableBoth,
      recheckingRemote: true,
    };
    const busyRender = renderModal();
    const busyBtn = busyRender.button('remoteLocalRechecking');
    expect(busyBtn?.disabled).toBe(true);
    expect(busyRender.button('remoteEnableBoth')?.disabled).toBe(true);
    expect(busyRender.button('cancel')?.disabled).toBe(true);
  });

  test('renders Recent7Days, Recent30Days, and Custom scope radios without an All Legacy radio option', () => {
    harness.panel = {
      mode: LegacyBatchModalMode.Manual,
      scope: OwnershipBatchScope.Recent7Days,
      customizing: false,
      selectedSessionIds: [],
      selectedAgentIds: [],
      loading: false,
      committing: false,
      preview: {
        scope: OwnershipBatchScope.Recent7Days,
        planId: 'plan-7d',
        planVersion: 'v1',
        accountGeneration: '1',
        expiresAt: Date.now() + 60_000,
        account: { partition: 'p-1', label: 'Alice', scopeLabel: '个人空间' },
        isEnterpriseScope: false,
        eligible: true,
        eligibleSessionCount: 5,
        eligibleSubtaskCount: 0,
        eligibleAgentCount: 0,
        deferredAgentCount: 0,
        skippedBusyCount: 0,
        skippedIneligibleCount: 0,
      },
    };
    const { html, button } = renderModal();
    expect(html).toContain(i18nService.t('cloudSyncBatchScopeRecent7d'));
    expect(html).toContain(i18nService.t('cloudSyncBatchScopeRecent30d'));
    expect(html).toContain(i18nService.t('cloudSyncBatchScopeCustom'));
    expect(html).not.toContain(i18nService.t('cloudSyncBatchScopeAll'));

    const btn30d = button('cloudSyncBatchScopeRecent30d');
    expect(btn30d).toBeDefined();
    btn30d?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.switchScope).toHaveBeenCalledWith(OwnershipBatchScope.Recent30Days, false);
  });

  test('renders agent-aware enable-only copy in personal space and explicit anonymous-agent opt-in checkbox in enterprise space', () => {
    // Personal space with unsynced custom agents -> secondary action explicitly mentions Agents
    harness.panel = {
      mode: LegacyBatchModalMode.EnableCloudSync,
      scope: OwnershipBatchScope.Recent7Days,
      customizing: false,
      includeAnonymousAgents: true,
      selectedSessionIds: [],
      selectedAgentIds: [],
      loading: false,
      committing: false,
      summary: {
        account: { partition: 'p-1', label: 'Alice', scopeLabel: '个人空间' },
        accountGeneration: '1',
        isEnterpriseScope: false,
        unassociatedSessionCount: 5,
        recent7DaysSessionCount: 2,
        recent30DaysSessionCount: 5,
        unassociatedAgentCount: 2,
        syncableSessionCount: 5,
        syncableAgentCount: 2,
        syncableLocalOnlyOwnedAgentCount: 0,
        syncableAnonymousAgentCount: 2,
        decision: null,
        shouldPrompt: false,
      },
      preview: {
        scope: OwnershipBatchScope.Recent7Days,
        planId: 'plan-pers',
        planVersion: 'v1',
        accountGeneration: '1',
        expiresAt: Date.now() + 60_000,
        account: { partition: 'p-1', label: 'Alice', scopeLabel: '个人空间' },
        isEnterpriseScope: false,
        eligible: true,
        eligibleSessionCount: 2,
        eligibleSubtaskCount: 0,
        eligibleAgentCount: 2,
        deferredAgentCount: 0,
        skippedBusyCount: 0,
        skippedIneligibleCount: 0,
      },
    };
    const personal = renderModal();
    expect(personal.html).toContain(i18nService.t('cloudSyncBatchActionEnableWithAgentsOnly'));
    expect(personal.html).not.toContain('未归属自定义助手');

    // Enterprise space with 1 enterprise-owned agent and 2 anonymous agents (unchecked by default)
    harness.panel = {
      ...harness.panel,
      includeAnonymousAgents: false,
      summary: {
        ...harness.panel.summary!,
        account: { partition: 'e-1', label: 'Alice', scopeLabel: 'ACME Corp' },
        isEnterpriseScope: true,
        unassociatedAgentCount: 3,
        syncableAgentCount: 3,
        syncableLocalOnlyOwnedAgentCount: 1,
        syncableAnonymousAgentCount: 2,
      },
      preview: {
        ...harness.panel.preview!,
        account: { partition: 'e-1', label: 'Alice', scopeLabel: 'ACME Corp' },
        isEnterpriseScope: true,
        eligibleAgentCount: 1,
      },
    };
    const enterprise = renderModal();
    expect(enterprise.html).toContain(i18nService.t('cloudSyncBatchActionEnableWithOwnedAgentsOnly'));
    expect(enterprise.html).toContain(
      i18nService.t('cloudSyncBatchEnterpriseIncludeAnonymousAgents').replace('{count}', '2'),
    );
  });
});
