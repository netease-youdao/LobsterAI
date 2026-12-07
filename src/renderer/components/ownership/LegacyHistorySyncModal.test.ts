import { OwnershipBatchScope } from '@shared/ownership/constants';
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
  ownershipBatchService: {
    subscribePanel: () => () => undefined,
    getPanelSnapshot: () => harness.panel,
    confirmEnableBoth: harness.confirmEnableBoth,
    close: harness.close,
    dismissOrClose: harness.dismissOrClose,
    commit: harness.commit,
    enableWithoutHistory: harness.enableWithoutHistory,
    switchScope: vi.fn(),
    setCustomizing: vi.fn(),
    toggleAgentGroupSelection: vi.fn(),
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
import LegacyHistorySyncModal from './LegacyHistorySyncModal';

const renderModal = () => {
  harness.buttons.length = 0;
  const html = renderToStaticMarkup(React.createElement(LegacyHistorySyncModal));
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
});
