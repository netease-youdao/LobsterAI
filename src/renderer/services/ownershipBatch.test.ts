import {
  OwnershipBatchScope,
  OwnershipBatchStatus,
  OwnershipErrorCode,
  OwnershipLegacyPromptDecision,
} from '@shared/ownership/constants';
import type {
  LegacyOwnershipSummary,
  OwnershipBatchCommitResult,
  OwnershipBatchPreview,
} from '@shared/ownership/types';
import { RemoteInitializationFailure } from '@shared/remote/constants';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => {
  let accountGeneration = 1;
  let isLoggedIn = true;
  const storeListeners = new Set<() => void>();
  return {
    getAccountGeneration: () => accountGeneration,
    setAccountGeneration: (value: number) => {
      accountGeneration = value;
      storeListeners.forEach(listener => listener());
    },
    setIsLoggedIn: (value: boolean) => { isLoggedIn = value; },
    storeListeners,
    store: {
      getState: () => ({ auth: { accountGeneration, isLoggedIn } }),
      subscribe: (listener: () => void) => {
        storeListeners.add(listener);
        return () => { storeListeners.delete(listener); };
      },
    },
    getSnapshot: vi.fn(),
    refreshRemote: vi.fn(async () => undefined),
    submitRemote: vi.fn(async () => true),
  };
});

vi.mock('../store', () => ({ store: harness.store }));
vi.mock('./remoteSettings', () => ({
  remoteSettingsService: {
    submit: harness.submitRemote,
    getSnapshot: harness.getSnapshot,
    refresh: harness.refreshRemote,
  },
}));

import { i18nService } from './i18n';
import {
  EnableRemoteCloudSyncOutcome,
  LegacyBatchModalMode,
  ownershipBatchService,
  resolveDefaultBatchScope,
} from './ownershipBatch';

const makeSummary = (overrides: Partial<LegacyOwnershipSummary> = {}): LegacyOwnershipSummary => ({
  account: { partition: 'p-1', label: 'Alice', scopeLabel: 'Personal' },
  accountGeneration: '1',
  isEnterpriseScope: false,
  unassociatedSessionCount: 5,
  recent30DaysSessionCount: 3,
  unassociatedAgentCount: 1,
  decision: null,
  shouldPrompt: false,
  ...overrides,
});

const makePreview = (overrides: Partial<OwnershipBatchPreview> = {}): OwnershipBatchPreview => ({
  scope: OwnershipBatchScope.AllLegacy,
  planId: 'plan-1',
  planVersion: 'v1',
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
      agentName: 'Main',
      isDefault: true,
      isAnonymousAgent: false,
      willAssociateAgent: false,
      deferredByCapability: false,
      taskCount: 1,
      tasks: [{ id: 's1', title: 'Task 1', agentId: 'main', agentName: 'Main', updatedAt: 100, subtaskCount: 0 }],
    },
    {
      agentId: 'writer',
      agentName: 'Writer',
      isDefault: false,
      isAnonymousAgent: true,
      willAssociateAgent: true,
      deferredByCapability: false,
      taskCount: 1,
      tasks: [{ id: 's2', title: 'Task 2', agentId: 'writer', agentName: 'Writer', updatedAt: 200, subtaskCount: 0 }],
    },
  ],
  ...overrides,
});

const makeCommitResult = (overrides: Partial<OwnershipBatchCommitResult> = {}): OwnershipBatchCommitResult => ({
  status: OwnershipBatchStatus.Completed,
  batchOperationId: 'op-1',
  requestId: 'req-1',
  accountPartition: 'p-1',
  committedSessionIds: ['s1', 's2'],
  committedAgentIds: ['writer'],
  deferredAgentIds: [],
  skippedBusySessionIds: [],
  skippedIneligibleCount: 0,
  ...overrides,
});

describe('ownershipBatchService', () => {
  let getLegacySummary: ReturnType<typeof vi.fn>;
  let previewBatch: ReturnType<typeof vi.fn>;
  let commitBatch: ReturnType<typeof vi.fn>;
  let dismissLegacyPrompt: ReturnType<typeof vi.fn>;
  let dispatchEvent: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    ownershipBatchService.close();
    harness.setIsLoggedIn(true);
    harness.getSnapshot.mockReset().mockReturnValue({ state: { owner: { userId: 'A', scopeKey: 'personal' }, accountEpoch: 'epoch-1' }, error: null });
    harness.refreshRemote.mockReset().mockResolvedValue(undefined);
    harness.submitRemote.mockReset().mockResolvedValue(true);
    getLegacySummary = vi.fn(async () => ({ success: true, data: makeSummary() }));
    previewBatch = vi.fn(async () => ({ success: true, data: makePreview() }));
    commitBatch = vi.fn(async () => ({ success: true, data: makeCommitResult() }));
    dismissLegacyPrompt = vi.fn(async () => ({
      success: true,
      data: { decision: OwnershipLegacyPromptDecision.Dismissed },
    }));
    dispatchEvent = vi.fn();
    vi.stubGlobal('window', {
      dispatchEvent,
      electron: {
        ownership: {
          getLegacySummary,
          previewBatch,
          commitBatch,
          dismissLegacyPrompt,
          onChanged: () => () => undefined,
          onBatchProgress: () => () => undefined,
        },
      },
    });
  });

  afterEach(() => {
    ownershipBatchService.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens EnableCloudSync consent modal when undecided legacy history exists, and enables directly otherwise', async () => {
    const enabled = await ownershipBatchService.requestEnableCloudSync({ alsoEnableRemoteControl: true });
    expect(enabled).toBe(false);
    expect(harness.submitRemote).not.toHaveBeenCalled();
    expect(ownershipBatchService.getPanelSnapshot()).toMatchObject({
      mode: LegacyBatchModalMode.EnableCloudSync,
      alsoEnableRemoteControl: true,
      scope: OwnershipBatchScope.Recent7Days,
    });

    // Cancelling EnableCloudSync closes without dismissing prompt or enabling cloud sync
    ownershipBatchService.close();
    expect(dismissLegacyPrompt).not.toHaveBeenCalled();
    expect(harness.submitRemote).not.toHaveBeenCalled();

    // When no legacy history exists, enables directly
    getLegacySummary.mockResolvedValueOnce({
      success: true,
      data: makeSummary({ unassociatedSessionCount: 0, unassociatedAgentCount: 0 }),
    });
    const direct = await ownershipBatchService.requestEnableCloudSync({ alsoEnableRemoteControl: true });
    expect(direct).toBe(true);
    expect(harness.submitRemote).toHaveBeenCalledWith({
      cloudSyncEnabled: true,
      remoteControlEnabled: true,
    });
  });

  it('enables cloud sync, syncs custom agent configs via AgentsOnly, and dismisses prompt when choosing enableWithoutHistory', async () => {
    await ownershipBatchService.requestEnableCloudSync();
    previewBatch.mockResolvedValueOnce({
      success: true,
      data: makePreview({
        scope: OwnershipBatchScope.AgentsOnly,
        planId: 'plan-agents-only',
        eligibleSessionCount: 0,
        eligibleAgentCount: 1,
      }),
    });
    commitBatch.mockResolvedValueOnce({
      success: true,
      data: makeCommitResult({
        committedSessionIds: [],
        committedAgentIds: ['writer'],
      }),
    });
    await ownershipBatchService.enableWithoutHistory();
    expect(harness.submitRemote).toHaveBeenCalledWith({ cloudSyncEnabled: true });
    expect(previewBatch).toHaveBeenLastCalledWith({
      scope: OwnershipBatchScope.AgentsOnly,
      includeAnonymousAgents: true,
      includeItems: false,
    });
    expect(commitBatch).toHaveBeenCalledWith(expect.objectContaining({ planId: 'plan-agents-only' }));
    expect(dismissLegacyPrompt).toHaveBeenCalledWith({ accountGeneration: '1' });
    expect(ownershipBatchService.getPanelSnapshot()).toBeNull();
  });

  it('in enterprise space, does not claim anonymous agents by default in enableWithoutHistory unless opted in', async () => {
    getLegacySummary.mockResolvedValueOnce({
      success: true,
      data: makeSummary({
        isEnterpriseScope: true,
        unassociatedAgentCount: 2,
        syncableAgentCount: 2,
        syncableLocalOnlyOwnedAgentCount: 0,
        syncableAnonymousAgentCount: 2,
      }),
    });
    previewBatch.mockResolvedValueOnce({
      success: true,
      data: makePreview({ isEnterpriseScope: true, eligibleAgentCount: 0 }),
    });
    await ownershipBatchService.requestEnableCloudSync();
    expect(ownershipBatchService.getPanelSnapshot()?.includeAnonymousAgents).toBe(false);

    await ownershipBatchService.enableWithoutHistory();
    expect(harness.submitRemote).toHaveBeenCalledWith({ cloudSyncEnabled: true });
    expect(commitBatch).not.toHaveBeenCalled();
    expect(dismissLegacyPrompt).toHaveBeenCalledWith({ accountGeneration: '1' });

    // Opting into anonymous agents in enterprise space refreshes preview and commits AgentsOnly with includeAnonymousAgents=true
    getLegacySummary.mockResolvedValueOnce({
      success: true,
      data: makeSummary({
        isEnterpriseScope: true,
        unassociatedAgentCount: 2,
        syncableAgentCount: 2,
        syncableLocalOnlyOwnedAgentCount: 0,
        syncableAnonymousAgentCount: 2,
      }),
    });
    previewBatch
      .mockResolvedValueOnce({
        success: true,
        data: makePreview({ isEnterpriseScope: true, eligibleAgentCount: 0 }),
      })
      .mockResolvedValueOnce({
        success: true,
        data: makePreview({ isEnterpriseScope: true, planId: 'plan-ent-anon', eligibleAgentCount: 2 }),
      })
      .mockResolvedValueOnce({
        success: true,
        data: makePreview({
          scope: OwnershipBatchScope.AgentsOnly,
          isEnterpriseScope: true,
          planId: 'plan-ent-agents-only',
          eligibleSessionCount: 0,
          eligibleAgentCount: 2,
        }),
      });
    commitBatch.mockResolvedValueOnce({
      success: true,
      data: makeCommitResult({ committedSessionIds: [], committedAgentIds: ['writer', 'designer'] }),
    });

    await ownershipBatchService.requestEnableCloudSync();
    await ownershipBatchService.setIncludeAnonymousAgents(true);
    expect(previewBatch).toHaveBeenCalledWith({
      scope: OwnershipBatchScope.Recent7Days,
      includeAnonymousAgents: true,
      includeItems: false,
    });
    await ownershipBatchService.enableWithoutHistory();
    expect(previewBatch).toHaveBeenLastCalledWith({
      scope: OwnershipBatchScope.AgentsOnly,
      includeAnonymousAgents: true,
      includeItems: false,
    });
    expect(commitBatch).toHaveBeenCalledWith(expect.objectContaining({ planId: 'plan-ent-agents-only' }));
  });

  it('keeps cloud sync enabled and dismisses prompt when AgentsOnly finds all agents busy or deferred', async () => {
    await ownershipBatchService.requestEnableCloudSync();
    previewBatch.mockResolvedValueOnce({
      success: true,
      data: makePreview({
        scope: OwnershipBatchScope.AgentsOnly,
        planId: '',
        eligible: false,
        eligibleSessionCount: 0,
        eligibleAgentCount: 0,
        skippedBusyCount: 1,
        reason: OwnershipErrorCode.ResourceBusy,
      }),
    });
    await ownershipBatchService.enableWithoutHistory();
    expect(harness.submitRemote).toHaveBeenCalledWith({ cloudSyncEnabled: true });
    expect(commitBatch).not.toHaveBeenCalled();
    expect(dismissLegacyPrompt).toHaveBeenCalledWith({ accountGeneration: '1' });
    expect(ownershipBatchService.getPanelSnapshot()).toBeNull();
  });

  it.each(['enableWithoutHistory', 'commit'] as const)('shows the credential failure and allows retry for %s', async action => {
    await ownershipBatchService.requestEnableCloudSync({ alsoEnableRemoteControl: true });
    harness.submitRemote.mockResolvedValue(false);
    harness.getSnapshot.mockReturnValue({ state: { owner: { userId: 'A' }, initializationFailure: RemoteInitializationFailure.IdentityUnreadable } });
    await ownershipBatchService[action]();
    expect(ownershipBatchService.getPanelSnapshot()?.error).toEqual({ messageKey: 'remoteLocalIdentityUnreadable' });
    harness.getSnapshot.mockReturnValue({ state: null });
    await ownershipBatchService[action]();
    expect(ownershipBatchService.getPanelSnapshot()?.error).toBe(OwnershipErrorCode.LocalCommitFailed);
    expect(commitBatch).not.toHaveBeenCalled();
    expect(dismissLegacyPrompt).not.toHaveBeenCalled();
    harness.submitRemote.mockResolvedValue(true);
    await ownershipBatchService[action]();
    expect(ownershipBatchService.getPanelSnapshot()).toBeNull();
  });

  it('skips the previewed history batch when credential recovery enabled new tasks only', async () => {
    await ownershipBatchService.requestEnableCloudSync();
    harness.getSnapshot.mockReturnValue({ state: { recoveryNewTasksOnly: true } });
    await ownershipBatchService.commit();
    expect(commitBatch).not.toHaveBeenCalled();
    expect(dismissLegacyPrompt).toHaveBeenCalledWith({ accountGeneration: '1' });
    expect(ownershipBatchService.getPanelSnapshot()).toBeNull();
  });

  it('commits explicit phone remote history consent after an earlier credential recovery', async () => {
    harness.getSnapshot.mockReturnValue({
      state: { owner: { userId: 'A', scopeKey: 'personal' }, accountEpoch: 'epoch-1', recoveryNewTasksOnly: true },
    });
    const result = await ownershipBatchService.prepareEnableRemoteWithCloudSync();
    expect(result.outcome).toBe(EnableRemoteCloudSyncOutcome.LegacyModalOpened);
    await ownershipBatchService.commit();
    expect(commitBatch).toHaveBeenCalledWith(expect.objectContaining({ planId: 'plan-1' }));
    expect(dismissLegacyPrompt).not.toHaveBeenCalled();
  });

  it('abandons history consent when the account changes during the settings refresh', async () => {
    const stop = ownershipBatchService.start();
    try {
      await ownershipBatchService.requestEnableCloudSync({ alsoEnableRemoteControl: true });
      harness.getSnapshot.mockReturnValue({ state: null });
      harness.refreshRemote.mockImplementationOnce(async () => {
        harness.setAccountGeneration(harness.getAccountGeneration() + 1);
        harness.getSnapshot.mockReturnValue({
          state: { owner: { userId: 'B', scopeKey: 'personal' }, accountEpoch: 'epoch-2' },
        });
      });
      await ownershipBatchService.commit();
      expect(harness.refreshRemote).toHaveBeenCalledOnce();
      expect(harness.submitRemote).not.toHaveBeenCalled();
      expect(commitBatch).not.toHaveBeenCalled();
      expect(dismissLegacyPrompt).not.toHaveBeenCalled();
      expect(ownershipBatchService.getPanelSnapshot()).toBeNull();
    } finally {
      stop();
    }
  });

  it('abandons a direct enable request when the account changes during the summary lookup', async () => {
    getLegacySummary.mockImplementationOnce(async () => {
      harness.setAccountGeneration(harness.getAccountGeneration() + 1);
      return { success: true, data: makeSummary() };
    });
    expect(await ownershipBatchService.requestEnableCloudSync()).toBe(false);
    expect(harness.submitRemote).not.toHaveBeenCalled();
    expect(ownershipBatchService.getPanelSnapshot()).toBeNull();
  });

  it('a later explicit manual history request still commits the new preview', async () => {
    harness.getSnapshot.mockReturnValue({ state: { recoveryNewTasksOnly: true } });
    await ownershipBatchService.openBatch({ mode: LegacyBatchModalMode.Manual });
    const result = await ownershipBatchService.commit();
    expect(harness.submitRemote).not.toHaveBeenCalled();
    expect(commitBatch).toHaveBeenCalledOnce();
    expect(result?.status).toBe(OwnershipBatchStatus.Completed);
  });

  it('enables cloud sync + commits batch + closes cleanly when all items succeed, and keeps modal open on partial results', async () => {
    await ownershipBatchService.requestEnableCloudSync({ alsoEnableRemoteControl: true });
    const result = await ownershipBatchService.commit();
    expect(harness.submitRemote).toHaveBeenCalledWith({
      cloudSyncEnabled: true,
      remoteControlEnabled: true,
    });
    expect(commitBatch).toHaveBeenCalledOnce();
    expect(result?.status).toBe(OwnershipBatchStatus.Completed);
    expect(ownershipBatchService.getPanelSnapshot()).toBeNull();

    // Partial result keeps result panel open so user sees skipped/deferred details
    commitBatch.mockResolvedValueOnce({
      success: true,
      data: makeCommitResult({
        status: OwnershipBatchStatus.Partial,
        skippedBusySessionIds: ['s2'],
      }),
    });
    await ownershipBatchService.openBatch({ mode: LegacyBatchModalMode.Manual });
    await ownershipBatchService.commit();
    expect(ownershipBatchService.getPanelSnapshot()?.result?.skippedBusySessionIds).toEqual(['s2']);
  });

  it('starts custom selection empty and re-previews Selected scope when user picks items before committing', async () => {
    await ownershipBatchService.openBatch({ mode: LegacyBatchModalMode.Manual, customizing: true });
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual([]);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual([]);

    ownershipBatchService.toggleTaskSelection('s2'); // select s2 + its anonymous custom agent writer
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual(['s2']);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual(['writer']);

    previewBatch.mockResolvedValueOnce({
      success: true,
      data: makePreview({ scope: OwnershipBatchScope.Selected, planId: 'plan-selected' }),
    });
    await ownershipBatchService.commit();
    expect(previewBatch).toHaveBeenLastCalledWith({
      scope: OwnershipBatchScope.Selected,
      sessionIds: ['s2'],
      agentIds: ['writer'],
      includeItems: false,
    });
    expect(commitBatch).toHaveBeenCalledWith(expect.objectContaining({ planId: 'plan-selected' }));
  });

  it('toggles a zero-task custom agent group both on and back off from an empty custom default', async () => {
    previewBatch.mockResolvedValueOnce({
      success: true,
      data: makePreview({
        eligibleSessionCount: 0,
        eligibleAgentCount: 1,
        groups: [
          {
            agentId: 'solo',
            agentName: 'Solo',
            isDefault: false,
            isAnonymousAgent: true,
            willAssociateAgent: true,
            deferredByCapability: false,
            taskCount: 0,
            tasks: [],
          },
        ],
      }),
    });
    await ownershipBatchService.openBatch({ mode: LegacyBatchModalMode.Manual, customizing: true });
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual([]);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual([]);

    ownershipBatchService.toggleAgentGroupSelection('solo');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual(['solo']);

    ownershipBatchService.toggleAgentGroupSelection('solo');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual([]);

    ownershipBatchService.toggleAgentGroupSelection('solo');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual(['solo']);
  });

  it('opens ConfirmEnableBoth modal only after checking summary (no loading flash), shows save errors, and retries cleanly', async () => {
    const observedModes: Array<string | null> = [];
    const unsubscribe = ownershipBatchService.subscribePanel(() => {
      observedModes.push(ownershipBatchService.getPanelSnapshot()?.mode ?? null);
    });
    try {
      getLegacySummary.mockResolvedValueOnce({
        success: true,
        data: makeSummary({ unassociatedSessionCount: 0, unassociatedAgentCount: 0 }),
      });
      const started = await ownershipBatchService.requestEnableCloudSync({
        alsoEnableRemoteControl: true,
        requireConfirmation: true,
      });
      expect(started).toBe(false);
      expect(harness.submitRemote).not.toHaveBeenCalled();
      expect(observedModes).toEqual([LegacyBatchModalMode.ConfirmEnableBoth]);
      expect(ownershipBatchService.getPanelSnapshot()).toMatchObject({
        mode: LegacyBatchModalMode.ConfirmEnableBoth,
        alsoEnableRemoteControl: true,
        loading: false,
        committing: false,
        summary: expect.objectContaining({
          account: { partition: 'p-1', label: 'Alice', scopeLabel: 'Personal' },
        }),
      });
    } finally {
      unsubscribe();
    }

    // Submission failure keeps the modal open with the remote save error so the user can retry
    harness.submitRemote.mockResolvedValueOnce(false);
    harness.getSnapshot.mockReturnValue({
      state: { owner: { userId: 'A', scopeKey: 'personal' }, accountEpoch: 'epoch-1' },
      error: 'remoteSaveFailed',
    });
    expect(await ownershipBatchService.confirmEnableBoth()).toBe(false);
    expect(ownershipBatchService.getPanelSnapshot()).toMatchObject({
      mode: LegacyBatchModalMode.ConfirmEnableBoth,
      committing: false,
      error: { messageKey: 'remoteSaveFailed' },
    });

    // Missing snapshot state refreshes before submitting and closes with toast on success
    harness.getSnapshot.mockReturnValue({ state: null, error: null });
    harness.submitRemote.mockResolvedValueOnce(true);
    expect(await ownershipBatchService.confirmEnableBoth()).toBe(true);
    expect(harness.refreshRemote).toHaveBeenCalledOnce();
    expect(harness.submitRemote).toHaveBeenLastCalledWith({
      cloudSyncEnabled: true,
      remoteControlEnabled: true,
    });
    expect(ownershipBatchService.getPanelSnapshot()).toBeNull();
    expect(dispatchEvent).toHaveBeenCalledOnce();
  });

  it('transitions requireConfirmation directly into EnableCloudSync modal without flashing ConfirmEnableBoth when legacy history exists', async () => {
    const observedModes: Array<string | null> = [];
    const unsubscribe = ownershipBatchService.subscribePanel(() => {
      observedModes.push(ownershipBatchService.getPanelSnapshot()?.mode ?? null);
    });
    try {
      const started = await ownershipBatchService.requestEnableCloudSync({
        alsoEnableRemoteControl: true,
        requireConfirmation: true,
      });
      expect(started).toBe(false);
      expect(harness.submitRemote).not.toHaveBeenCalled();
      expect(observedModes).not.toContain(LegacyBatchModalMode.ConfirmEnableBoth);
      expect(ownershipBatchService.getPanelSnapshot()).toMatchObject({
        mode: LegacyBatchModalMode.EnableCloudSync,
        alsoEnableRemoteControl: true,
        scope: OwnershipBatchScope.Recent7Days,
        loading: false,
      });
    } finally {
      unsubscribe();
    }
  });

  it('prepareEnableRemoteWithCloudSync returns NeedsInlineConfirm without opening any modal when no undecided legacy history exists', async () => {
    const onBeforeOpenModal = vi.fn();
    getLegacySummary.mockResolvedValueOnce({
      success: true,
      data: makeSummary({ unassociatedSessionCount: 0, unassociatedAgentCount: 0 }),
    });

    const result = await ownershipBatchService.prepareEnableRemoteWithCloudSync({ onBeforeOpenModal });
    expect(result.outcome).toBe(EnableRemoteCloudSyncOutcome.NeedsInlineConfirm);
    expect(result.summary?.account).toEqual({ partition: 'p-1', label: 'Alice', scopeLabel: 'Personal' });
    expect(onBeforeOpenModal).not.toHaveBeenCalled();
    expect(previewBatch).not.toHaveBeenCalled();
    expect(ownershipBatchService.getPanelSnapshot()).toBeNull();
  });

  it('prepareEnableRemoteWithCloudSync preloads preview, invokes onBeforeOpenModal, and opens EnableCloudSync without flashing', async () => {
    const events: string[] = [];
    const unsubscribe = ownershipBatchService.subscribePanel(() => {
      const snap = ownershipBatchService.getPanelSnapshot();
      events.push(`panel:${snap?.mode ?? 'null'}:${snap?.loading ?? false}`);
    });
    try {
      const result = await ownershipBatchService.prepareEnableRemoteWithCloudSync({
        onBeforeOpenModal: () => {
          events.push('beforeOpen');
        },
      });
      expect(result.outcome).toBe(EnableRemoteCloudSyncOutcome.LegacyModalOpened);
      expect(events).toEqual([
        'beforeOpen',
        `panel:${LegacyBatchModalMode.EnableCloudSync}:false`,
      ]);
      expect(ownershipBatchService.getPanelSnapshot()).toMatchObject({
        mode: LegacyBatchModalMode.EnableCloudSync,
        alsoEnableRemoteControl: true,
        loading: false,
        selectedSessionIds: [],
        selectedAgentIds: [],
        preview: expect.objectContaining({ planId: 'plan-1' }),
      });
    } finally {
      unsubscribe();
    }
  });

  it('prepareEnableRemoteWithCloudSync aborts cleanly if caller becomes invalid while checking', async () => {
    const onBeforeOpenModal = vi.fn();
    const result = await ownershipBatchService.prepareEnableRemoteWithCloudSync({
      isStillValid: () => false,
      onBeforeOpenModal,
    });
    expect(result).toEqual({ outcome: EnableRemoteCloudSyncOutcome.Aborted, summary: null });
    expect(onBeforeOpenModal).not.toHaveBeenCalled();
    expect(ownershipBatchService.getPanelSnapshot()).toBeNull();
  });

  it('auto-prompt dismissOrClose calls dismissLegacyPrompt, and accountGeneration change clears open panel', async () => {
    const stop = ownershipBatchService.start();
    try {
      await ownershipBatchService.openBatch({ mode: LegacyBatchModalMode.AutoPrompt });
      await ownershipBatchService.dismissOrClose();
      expect(dismissLegacyPrompt).toHaveBeenCalledWith({ accountGeneration: '1' });

      await ownershipBatchService.openBatch({ mode: LegacyBatchModalMode.Manual });
      expect(ownershipBatchService.getPanelSnapshot()).not.toBeNull();
      harness.setAccountGeneration(harness.getAccountGeneration() + 1);
      expect(ownershipBatchService.getPanelSnapshot()).toBeNull();
    } finally {
      stop();
    }
  });

  it('requests includeItems lazily, caches scope switches within one modal session, and syncs custom agent selection on task toggle', async () => {
    previewBatch
      .mockResolvedValueOnce({
        success: true,
        data: makePreview({ scope: OwnershipBatchScope.Recent7Days, planId: 'plan-7d-summary', groups: undefined }),
      })
      .mockResolvedValueOnce({
        success: true,
        data: makePreview({ scope: OwnershipBatchScope.Recent30Days, planId: 'plan-30d', groups: undefined }),
      })
      .mockResolvedValueOnce({
        success: true,
        data: makePreview({ scope: OwnershipBatchScope.AllLegacy, planId: 'plan-all-items' }),
      });

    await ownershipBatchService.openBatch({ mode: LegacyBatchModalMode.Manual });
    expect(previewBatch).toHaveBeenCalledTimes(1);
    expect(previewBatch).toHaveBeenLastCalledWith({
      scope: OwnershipBatchScope.Recent7Days,
      includeItems: false,
    });

    // Clicking the already active scope is a no-op
    await ownershipBatchService.switchScope(OwnershipBatchScope.Recent7Days, false);
    expect(previewBatch).toHaveBeenCalledTimes(1);

    // Switching to Recent30Days fetches once
    await ownershipBatchService.switchScope(OwnershipBatchScope.Recent30Days, false);
    expect(previewBatch).toHaveBeenCalledTimes(2);
    expect(previewBatch).toHaveBeenLastCalledWith({
      scope: OwnershipBatchScope.Recent30Days,
      includeItems: false,
    });

    // Switching back to Recent7Days hits cache (no extra IPC!)
    await ownershipBatchService.switchScope(OwnershipBatchScope.Recent7Days, false);
    expect(previewBatch).toHaveBeenCalledTimes(2);
    expect(ownershipBatchService.getPanelSnapshot()?.preview?.planId).toBe('plan-7d-summary');

    // Entering custom selection loads items once with nothing pre-selected, then switching Recent30d -> Custom hits cache!
    await ownershipBatchService.switchScope(OwnershipBatchScope.AllLegacy, true);
    expect(previewBatch).toHaveBeenCalledTimes(3);
    expect(previewBatch).toHaveBeenLastCalledWith({
      scope: OwnershipBatchScope.AllLegacy,
      includeItems: true,
    });
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual([]);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual([]);

    // Selecting and unselecting writer's task keeps selectedAgentIds in sync
    ownershipBatchService.toggleTaskSelection('s2');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual(['s2']);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual(['writer']);
    ownershipBatchService.toggleTaskSelection('s2');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual([]);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual([]);
    ownershipBatchService.toggleTaskSelection('s2');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual(['s2']);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual(['writer']);

    // Switching to Recent30Days and back to Custom hits cache with zero extra IPC calls and preserves user selection
    await ownershipBatchService.switchScope(OwnershipBatchScope.Recent30Days, false);
    await ownershipBatchService.switchScope(OwnershipBatchScope.AllLegacy, true);
    expect(previewBatch).toHaveBeenCalledTimes(3);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual(['s2']);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual(['writer']);
  });

  it('treats permanently ineligible-only legacy history as not requiring the legacy consent modal', async () => {
    getLegacySummary.mockResolvedValueOnce({
      success: true,
      data: makeSummary({
        unassociatedSessionCount: 35,
        unassociatedAgentCount: 6,
        syncableSessionCount: 0,
        syncableAgentCount: 0,
        ineligibleSessionCount: 35,
        ineligibleAgentCount: 6,
      }),
    });

    const enabled = await ownershipBatchService.requestEnableCloudSync();
    expect(enabled).toBe(true);
    expect(ownershipBatchService.getPanelSnapshot()).toBeNull();
    expect(harness.submitRemote).toHaveBeenCalledWith({ cloudSyncEnabled: true });
  });

  it('keeps a custom agent selected in selectedAgentIds when only a subset of its tasks remain checked', async () => {
    previewBatch.mockResolvedValueOnce({
      success: true,
      data: makePreview({
        planId: 'plan-partial-agent',
        eligibleSessionCount: 2,
        eligibleAgentCount: 1,
        groups: [
          {
            agentId: 'writer',
            agentName: 'Writer',
            isDefault: false,
            isAnonymousAgent: true,
            willAssociateAgent: true,
            deferredByCapability: false,
            taskCount: 2,
            tasks: [
              { id: 'w1', title: 'W1', agentId: 'writer', agentName: 'Writer', updatedAt: 200, subtaskCount: 0 },
              { id: 'w2', title: 'W2', agentId: 'writer', agentName: 'Writer', updatedAt: 100, subtaskCount: 0 },
            ],
          },
        ],
      }),
    });

    await ownershipBatchService.openBatch({
      mode: LegacyBatchModalMode.Manual,
      scope: OwnershipBatchScope.AllLegacy,
      customizing: true,
    });
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual([]);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual([]);

    // Select the whole custom agent group, then uncheck 1 of 2 tasks -> writer remains selected for w1
    ownershipBatchService.toggleAgentGroupSelection('writer');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual(['w1', 'w2']);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual(['writer']);

    ownershipBatchService.toggleTaskSelection('w2');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual(['w1']);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual(['writer']);

    // Uncheck the last task -> writer is removed from selectedAgentIds
    ownershipBatchService.toggleTaskSelection('w1');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual([]);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual([]);

    // Toggle agent-only selection -> keeps tasks empty while selecting only writer
    ownershipBatchService.toggleAgentOnlySelection('writer');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual([]);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual(['writer']);

    // Toggling agent-only again deselects writer cleanly
    ownershipBatchService.toggleAgentOnlySelection('writer');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual([]);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual([]);

    // Switching from full group selection to agent-only clears group tasks and retains writer
    ownershipBatchService.toggleAgentGroupSelection('writer');
    ownershipBatchService.toggleAgentOnlySelection('writer');
    expect(ownershipBatchService.getPanelSnapshot()?.selectedSessionIds).toEqual([]);
    expect(ownershipBatchService.getPanelSnapshot()?.selectedAgentIds).toEqual(['writer']);
  });

  it('shows agent-specific completion toast when committing custom agents without tasks or alongside tasks', async () => {
    commitBatch.mockResolvedValueOnce({
      success: true,
      data: makeCommitResult({
        committedSessionIds: [],
        committedAgentIds: ['blog-publisher'],
      }),
    });
    await ownershipBatchService.openBatch({ mode: LegacyBatchModalMode.Manual });
    await ownershipBatchService.commit();
    const firstToast = dispatchEvent.mock.calls[dispatchEvent.mock.calls.length - 1]?.[0] as CustomEvent<{ message: string }> | undefined;
    expect(firstToast?.detail.message).toBe(
      i18nService.t('cloudSyncBatchCompletedToastAgentsOnly').replace('{agents}', '1'),
    );

    commitBatch.mockResolvedValueOnce({
      success: true,
      data: makeCommitResult({
        committedSessionIds: ['s1', 's2'],
        committedAgentIds: ['blog-publisher'],
      }),
    });
    await ownershipBatchService.openBatch({ mode: LegacyBatchModalMode.Manual });
    await ownershipBatchService.commit();
    const secondToast = dispatchEvent.mock.calls[dispatchEvent.mock.calls.length - 1]?.[0] as CustomEvent<{ message: string }> | undefined;
    expect(secondToast?.detail.message).toBe(
      i18nService.t('cloudSyncBatchCompletedToastWithAgents')
        .replace('{count}', '2')
        .replace('{agents}', '1'),
    );
  });

  it('coalesces concurrent refreshSummary calls while allowing forced refreshes', async () => {
    let resolveFirst!: (value: { success: true; data: LegacyOwnershipSummary }) => void;
    getLegacySummary.mockImplementationOnce(
      () => new Promise(resolve => { resolveFirst = resolve; }),
    );

    const p1 = ownershipBatchService.refreshSummary();
    const p2 = ownershipBatchService.refreshSummary();
    expect(getLegacySummary).toHaveBeenCalledTimes(1);

    resolveFirst({ success: true, data: makeSummary({ unassociatedSessionCount: 4 }) });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1?.unassociatedSessionCount).toBe(4);
    expect(r2?.unassociatedSessionCount).toBe(4);

    // Forced refresh starts a new IPC call even if another refresh is in flight
    let resolveSecond!: (value: { success: true; data: LegacyOwnershipSummary }) => void;
    getLegacySummary.mockImplementationOnce(
      () => new Promise(resolve => { resolveSecond = resolve; }),
    );
    const p3 = ownershipBatchService.refreshSummary();
    const p4 = ownershipBatchService.refreshSummary({ force: true });
    expect(getLegacySummary).toHaveBeenCalledTimes(3);
    resolveSecond({ success: true, data: makeSummary({ unassociatedSessionCount: 5 }) });
    await Promise.all([p3, p4]);
  });

  it('recheckPreview bypasses preview cache and refreshes a blocked preview to eligible', async () => {
    previewBatch
      .mockResolvedValueOnce({
        success: true,
        data: makePreview({
          scope: OwnershipBatchScope.AllLegacy,
          planId: '',
          planVersion: '',
          eligible: false,
          reason: OwnershipErrorCode.ResourceBusy,
          eligibleSessionCount: 0,
          eligibleAgentCount: 0,
          skippedBusyCount: 2,
          groups: undefined,
        }),
      })
      .mockResolvedValueOnce({
        success: true,
        data: makePreview({
          scope: OwnershipBatchScope.AllLegacy,
          planId: 'plan-fresh',
          planVersion: 'v-fresh',
          eligible: true,
          eligibleSessionCount: 0,
          eligibleAgentCount: 2,
          skippedBusyCount: 0,
          groups: undefined,
        }),
      });

    await ownershipBatchService.openBatch({ mode: LegacyBatchModalMode.Manual });
    expect(ownershipBatchService.getPanelSnapshot()).toMatchObject({
      error: OwnershipErrorCode.ResourceBusy,
      preview: expect.objectContaining({ eligible: false, skippedBusyCount: 2 }),
    });

    await ownershipBatchService.recheckPreview();
    expect(previewBatch).toHaveBeenCalledTimes(2);
    expect(ownershipBatchService.getPanelSnapshot()).toMatchObject({
      error: undefined,
      loading: false,
      loadingItems: false,
      preview: expect.objectContaining({ eligible: true, planId: 'plan-fresh', eligibleAgentCount: 2 }),
    });
  });

  it('tracks remoteInitializationFailed and clears it when recheckRemoteInitialization recovers', async () => {
    await ownershipBatchService.requestEnableCloudSync({ alsoEnableRemoteControl: true });
    harness.submitRemote.mockResolvedValueOnce(false);
    harness.getSnapshot.mockReturnValue({
      state: { owner: { userId: 'A', scopeKey: 'personal' }, accountEpoch: 'epoch-1', initializationFailure: RemoteInitializationFailure.DependencyUnavailable },
    });

    await ownershipBatchService.commit();
    expect(ownershipBatchService.getPanelSnapshot()).toMatchObject({
      error: { messageKey: 'remoteLocalInitializationFailed' },
      remoteInitializationFailed: true,
    });
    expect(ownershipBatchService.getPanelSnapshot()?.recheckingRemote).toBeFalsy();

    // Recheck while still failing keeps the error and retryable flag visible.
    harness.submitRemote.mockResolvedValueOnce(true);
    const stillBroken = await ownershipBatchService.recheckRemoteInitialization();
    expect(stillBroken).toBe(false);
    expect(harness.submitRemote).toHaveBeenLastCalledWith({ retry: true });
    expect(ownershipBatchService.getPanelSnapshot()).toMatchObject({
      error: { messageKey: 'remoteLocalInitializationFailed' },
      remoteInitializationFailed: true,
      recheckingRemote: false,
    });

    // Recheck after recovery clears the initialization error so the user can proceed.
    harness.submitRemote.mockImplementationOnce(async () => {
      harness.getSnapshot.mockReturnValue({
        state: { owner: { userId: 'A', scopeKey: 'personal' }, accountEpoch: 'epoch-1' },
      });
      return true;
    });
    const recovered = await ownershipBatchService.recheckRemoteInitialization();
    expect(recovered).toBe(true);
    expect(ownershipBatchService.getPanelSnapshot()).toMatchObject({
      error: undefined,
      remoteInitializationFailed: false,
      recheckingRemote: false,
    });
  });

  it('resolveDefaultBatchScope picks Recent7Days, falls back to Recent30Days, keeps Recent7Days for default-syncable agents, and falls back to custom when empty', () => {
    expect(resolveDefaultBatchScope(makeSummary({ recent7DaysSessionCount: 4, recent30DaysSessionCount: 10 }))).toEqual({
      scope: OwnershipBatchScope.Recent7Days,
      customizing: false,
    });
    expect(resolveDefaultBatchScope(makeSummary({ recent7DaysSessionCount: 0, recent30DaysSessionCount: 5 }))).toEqual({
      scope: OwnershipBatchScope.Recent30Days,
      customizing: false,
    });
    expect(resolveDefaultBatchScope(makeSummary({
      recent7DaysSessionCount: 0,
      recent30DaysSessionCount: 0,
      unassociatedAgentCount: 2,
      syncableAgentCount: 2,
    }))).toEqual({
      scope: OwnershipBatchScope.Recent7Days,
      customizing: false,
    });
    expect(resolveDefaultBatchScope(makeSummary({
      recent7DaysSessionCount: 0,
      recent30DaysSessionCount: 0,
      unassociatedAgentCount: 0,
      syncableAgentCount: 0,
    }))).toEqual({
      scope: OwnershipBatchScope.AllLegacy,
      customizing: true,
    });
    expect(resolveDefaultBatchScope(makeSummary({
      isEnterpriseScope: true,
      recent7DaysSessionCount: 0,
      recent30DaysSessionCount: 0,
      unassociatedAgentCount: 2,
      syncableAgentCount: 2,
      syncableLocalOnlyOwnedAgentCount: 0,
      syncableAnonymousAgentCount: 2,
    }))).toEqual({
      scope: OwnershipBatchScope.AllLegacy,
      customizing: true,
    });
  });
});
