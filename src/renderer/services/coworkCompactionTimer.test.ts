import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import AssistantTurnBlock from '../components/cowork/AssistantTurnBlock';
import { buildConversationTurns, buildDisplayItems } from '../components/cowork/messageDisplayUtils';
import { store } from '../store';
import { resetAccountSessionData } from '../store/accountSessionBoundary';
import { getManualCompactionStartedAt, setContextMaintenance } from '../store/slices/coworkSlice';
import { coworkService } from './cowork';
import { i18nService } from './i18n';

const sessionId = 'idle-session';
const click = Date.UTC(2026, 11, 7, 12);

function pendingRequest() {
  let resolve!: (result: { success: boolean }) => void;
  const promise = new Promise<{ success: boolean }>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(click);
  store.dispatch(resetAccountSessionData());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderTurn() {
  const state = store.getState().cowork;
  const startedAt = getManualCompactionStartedAt(state, sessionId);
  const [turn] = buildConversationTurns(buildDisplayItems([
    { id: 'question', type: 'user', timestamp: click - 8 * 3_600_000, content: 'Hi' },
    { id: 'answer', type: 'assistant', timestamp: click - 7 * 3_600_000, content: 'Hello' },
  ]));
  return renderToStaticMarkup(React.createElement(Provider, {
    store,
    children: React.createElement(AssistantTurnBlock, {
      turn,
      showActivityIndicator: startedAt !== undefined || state.contextMaintenanceSessionIds.includes(sessionId),
      activityStatusOverride: i18nService.t('coworkContextMaintenanceRunning'),
      activityStartedAt: startedAt,
    }),
  }));
}

test.each([129_000, 131_000])('preserves the click time when maintenance starts after %i ms', async delay => {
  const reply = pendingRequest();
  const compactContext = vi.fn((_sessionId: string, _startedAt: number) => reply.promise);
  vi.stubGlobal('window', { electron: { cowork: { compactContext } } });
  const pending = coworkService.compactContext(sessionId);
  const startedAt = compactContext.mock.calls[0][1];
  expect(startedAt).toBe(click);
  const manualRequest = { requestId: 'first', startedAt };
  vi.advanceTimersByTime(delay);
  store.dispatch(setContextMaintenance({ sessionId, active: true, manualRequest }));
  vi.advanceTimersByTime(132_000 - delay);
  expect(store.getState().cowork.compactingSessionIds).not.toContain(sessionId);
  expect(renderTurn()).toContain('>2m 12s</span>');
  store.dispatch(setContextMaintenance({ sessionId, active: false, manualRequest }));
  reply.resolve({ success: false });
  await pending;
  expect(getManualCompactionStartedAt(store.getState().cowork, sessionId)).toBeUndefined();
});

test.each([false, true])('a late end cannot clear the retry (starts overlap: %s)', async overlap => {
  const first = pendingRequest();
  const retry = pendingRequest();
  const compactContext = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
  vi.stubGlobal('window', { electron: { cowork: { compactContext } } });
  const firstResult = coworkService.compactContext(sessionId);
  vi.advanceTimersByTime(131_000);
  const retryResult = coworkService.compactContext(sessionId);
  const oldRequest = { requestId: 'first', startedAt: compactContext.mock.calls[0][1] };
  const newRequest = { requestId: 'retry', startedAt: compactContext.mock.calls[1][1] };
  store.dispatch(setContextMaintenance({ sessionId, active: true, manualRequest: oldRequest }));
  if (overlap) store.dispatch(setContextMaintenance({ sessionId, active: true, manualRequest: newRequest }));
  store.dispatch(setContextMaintenance({ sessionId, active: false, manualRequest: oldRequest }));
  first.resolve({ success: false });
  await firstResult;
  if (!overlap) store.dispatch(setContextMaintenance({ sessionId, active: true, manualRequest: newRequest }));
  vi.advanceTimersByTime(2000);
  expect(store.getState().cowork.compactingSessionIds).toContain(sessionId);
  expect(renderTurn()).toContain('>2s</span>');
  vi.advanceTimersByTime(128_000);
  expect(store.getState().cowork.compactingSessionIds).not.toContain(sessionId);
  expect(renderTurn()).toContain('>2m 10s</span>');
  store.dispatch(setContextMaintenance({ sessionId, active: false, manualRequest: newRequest }));
  retry.resolve({ success: false });
  await retryResult;
  expect(getManualCompactionStartedAt(store.getState().cowork, sessionId)).toBeUndefined();
});
