import type { LegacyOwnershipSummary } from '@shared/ownership/types';
import {
  RemoteConnectionStatus,
  RemoteInitializationFailure,
  type RemoteSettingsState,
  RemoteSyncStatus,
} from '@shared/remote/constants';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  snapshot: { state: null as RemoteSettingsState | null, busy: false, error: null as string | null },
  buttons: [] as React.ButtonHTMLAttributes<HTMLButtonElement>[],
}));

vi.mock('../../services/remoteSettings', () => ({
  remoteSettingsService: {
    getSnapshot: () => harness.snapshot,
  },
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
import { APP_SHOW_TOAST_EVENT, type ToastEventDetail } from '../Toast';
import {
  RemoteCloudSyncConfirmCard,
  RemoteConfirmVariant,
} from './RemoteCloudSyncConfirmCard';
import {
  notifyRemoteEnabledWithCloudSync,
  resolveEnableRemoteErrorKey,
} from './remoteCloudSyncFlow';

const makeState = (overrides: Partial<RemoteSettingsState> = {}): RemoteSettingsState => ({
  accountEpoch: 'epoch-a',
  stateRevision: 1,
  enabled: true,
  cloudSyncEnabled: true,
  remoteControlEnabled: false,
  connected: true,
  keepAwakeEnabled: false,
  keepAwakeActive: false,
  name: 'Workstation',
  hostName: 'Workstation',
  owner: { userId: 'user-a', scopeKey: 'personal' },
  workspaces: [],
  accessRequests: [],
  connectionStatus: RemoteConnectionStatus.Online,
  settingsSyncStatus: RemoteSyncStatus.Synced,
  ...overrides,
});

const makeSummary = (overrides: Partial<LegacyOwnershipSummary> = {}): LegacyOwnershipSummary => ({
  account: { partition: 'p-1', label: 'Alice', scopeLabel: '个人空间' },
  accountGeneration: '1',
  isEnterpriseScope: false,
  unassociatedSessionCount: 0,
  recent30DaysSessionCount: 0,
  unassociatedAgentCount: 0,
  decision: null,
  shouldPrompt: false,
  ...overrides,
});

beforeEach(() => {
  harness.snapshot = { state: makeState(), busy: false, error: null };
  harness.buttons.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('RemoteCloudSyncConfirmCard', () => {
  test('renders reassuring sync boundaries, target account, and invokes confirm/cancel actions', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const html = renderToStaticMarkup(React.createElement(RemoteCloudSyncConfirmCard, {
      variant: RemoteConfirmVariant.Popover,
      summary: makeSummary(),
      submitting: false,
      onConfirm,
      onCancel,
    }));

    expect(html).toContain(i18nService.t('remoteRequiresCloudSyncTitle'));
    expect(html).toContain(i18nService.t('remoteRequiresCloudSyncDesc'));
    expect(html).toContain(i18nService.t('remoteConfirmSyncContent'));
    expect(html).toContain(i18nService.t('remoteConfirmLocalFilesSafe'));
    expect(html).toContain(i18nService.t('remoteConfirmPrivacyControl'));
    expect(html).toContain('Alice');
    expect(html).toContain('个人空间');
    expect(html).not.toContain(i18nService.t('remoteConfirmEnterpriseHint'));

    const cancelBtn = harness.buttons.find(btn => btn.children === i18nService.t('cancel'));
    const confirmBtn = harness.buttons.find(btn => btn.children === i18nService.t('remoteEnableBoth'));
    expect(cancelBtn?.disabled).toBe(false);
    expect(confirmBtn?.disabled).toBe(false);
    cancelBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    confirmBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  test('renders enterprise workspace badge, warning, error alert, and submitting state', () => {
    const html = renderToStaticMarkup(React.createElement(RemoteCloudSyncConfirmCard, {
      variant: RemoteConfirmVariant.Settings,
      summary: makeSummary({
        account: { partition: 'p-2', label: 'Alice', scopeLabel: 'Acme Corp' },
        isEnterpriseScope: true,
      }),
      submitting: true,
      error: 'remoteSaveFailed',
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
    }));

    expect(html).toContain(i18nService.t('cloudSyncBatchEnterpriseBadge'));
    expect(html).toContain(i18nService.t('remoteConfirmEnterpriseHint'));
    expect(html).toContain(i18nService.t('remoteSaveFailed'));
    expect(harness.buttons.find(btn => btn.children === i18nService.t('saving'))?.disabled).toBe(true);
    expect(harness.buttons.find(btn => btn.children === i18nService.t('cancel'))?.disabled).toBe(true);
  });

  test('omits target account footer cleanly when summary is unavailable', () => {
    const html = renderToStaticMarkup(React.createElement(RemoteCloudSyncConfirmCard, {
      variant: RemoteConfirmVariant.Popover,
      summary: null,
      submitting: false,
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
    }));

    expect(html).toContain(i18nService.t('remoteConfirmPrivacyControl'));
    expect(html).not.toContain(i18nService.t('remoteConfirmTargetAccount'));
  });
});

describe('notifyRemoteEnabledWithCloudSync', () => {
  test('dispatches toast confirming both phone connection and cloud sync are enabled', () => {
    const dispatched: CustomEvent<ToastEventDetail>[] = [];
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn((event: Event) => {
        dispatched.push(event as CustomEvent<ToastEventDetail>);
        return true;
      }),
    });

    notifyRemoteEnabledWithCloudSync();
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].type).toBe(APP_SHOW_TOAST_EVENT);
    expect(dispatched[0].detail).toEqual({
      message: i18nService.t('remoteEnabledBothToast'),
    });
  });
});

describe('resolveEnableRemoteErrorKey', () => {
  test('prioritizes initialization failure, then remote error, then generic fallback', () => {
    harness.snapshot = {
      state: makeState({ initializationFailure: RemoteInitializationFailure.IdentityUnreadable }),
      busy: false,
      error: 'remoteSaveFailed',
    };
    expect(resolveEnableRemoteErrorKey()).toBe('remoteLocalIdentityUnreadable');

    harness.snapshot = { state: makeState(), busy: false, error: 'remoteSettingsUnconfirmed' };
    expect(resolveEnableRemoteErrorKey()).toBe('remoteSettingsUnconfirmed');

    harness.snapshot = { state: makeState(), busy: false, error: null };
    expect(resolveEnableRemoteErrorKey()).toBe('remoteSaveFailed');
  });
});
