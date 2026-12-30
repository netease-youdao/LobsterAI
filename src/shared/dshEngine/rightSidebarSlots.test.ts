import { describe, expect, test } from 'vitest';

import { BlankDocumentKind } from '../artifactPreview/blankDocument';
import {
  clampSlotRectToContainer,
  isUnifiedRightSidebarEnabled,
  RightSidebarAgentBrowserCommand,
  RightSidebarGuideAction,
  RightSidebarSlotLifecycleEvent,
  sanitizeAgentBrowserCommand,
  sanitizeCloseConfirmRequest,
  sanitizeGuideInvokeRequest,
  sanitizeGuideQueryRequest,
  sanitizeRightSidebarLayout,
  sanitizeSlotBoundsReport,
  sanitizeSlotLifecycleReport,
} from './rightSidebarSlots';

const VALID_UUID = '123e4567-e89b-12d3-a456-426614174000';

describe('rightSidebarSlots shared contracts', () => {
  test('feature flag defaults on and disables when env equals 1', () => {
    expect(isUnifiedRightSidebarEnabled({})).toBe(true);
    expect(isUnifiedRightSidebarEnabled({ LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE: '0' })).toBe(true);
    expect(isUnifiedRightSidebarEnabled({ LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE: '1' })).toBe(false);
  });

  test('sanitizeRightSidebarLayout normalizes collapsed and fullscreen states', () => {
    expect(sanitizeRightSidebarLayout({ expanded: false, fullscreen: true, rightbarWidth: 420 })).toEqual({
      expanded: false,
      fullscreen: false,
      rightbarWidth: 0,
    });
    expect(sanitizeRightSidebarLayout({ expanded: true, fullscreen: true, rightbarWidth: 480.6 })).toEqual({
      expanded: true,
      fullscreen: true,
      rightbarWidth: 481,
    });
    expect(sanitizeRightSidebarLayout({ expanded: true, fullscreen: false, rightbarWidth: -1 })).toBeNull();
  });

  test('only a completed normal-width drag updates the shared preference', () => {
    const drag = { expanded: true, fullscreen: false, rightbarWidth: 490, userResized: true };
    expect(sanitizeRightSidebarLayout(drag)).toEqual(drag);
    for (const change of [{ expanded: false }, { fullscreen: true }, { rightbarWidth: 0 }, { userResized: 1 }]) {
      expect(sanitizeRightSidebarLayout({ ...drag, ...change })?.userResized).toBeUndefined();
    }
  });

  test('sanitizeSlotBoundsReport drops bounds when invisible and rejects invalid tokens', () => {
    expect(sanitizeSlotBoundsReport({
      sessionId: 'dsh-1',
      slotToken: VALID_UUID,
      tabId: 'tab-1',
      occurrenceId: 'occ-1',
      bounds: { x: 400, y: 40, width: 500, height: 600 },
      visible: false,
      isFloating: false,
    })).toEqual({
      sessionId: 'dsh-1',
      slotToken: VALID_UUID,
      tabId: 'tab-1',
      occurrenceId: 'occ-1',
      bounds: null,
      visible: false,
      isFloating: false,
    });
    expect(sanitizeSlotBoundsReport({
      sessionId: 'dsh-1',
      slotToken: 'not-a-uuid',
      tabId: 'tab-1',
      occurrenceId: 'occ-1',
      bounds: null,
      visible: true,
      isFloating: false,
    })).toBeNull();
  });

  test('sanitizeSlotLifecycleReport and sanitizeCloseConfirmRequest validate enums and tokens', () => {
    expect(sanitizeSlotLifecycleReport({
      sessionId: 's1',
      slotToken: VALID_UUID,
      tabId: 't1',
      occurrenceId: 'o1',
      event: RightSidebarSlotLifecycleEvent.Refresh,
    })?.event).toBe(RightSidebarSlotLifecycleEvent.Refresh);
    expect(sanitizeSlotLifecycleReport({
      sessionId: 's1',
      slotToken: VALID_UUID,
      tabId: 't1',
      occurrenceId: 'o1',
      event: 'invalid',
    })).toBeNull();
    expect(sanitizeCloseConfirmRequest({ sessionId: 's1', slotToken: VALID_UUID, tabId: 't1' })).toEqual({
      sessionId: 's1',
      slotToken: VALID_UUID,
      tabId: 't1',
    });
  });

  test('sanitizeGuideQueryRequest, sanitizeGuideInvokeRequest, and sanitizeAgentBrowserCommand guard untrusted input', () => {
    expect(sanitizeGuideQueryRequest({ requestId: 'r1', sessionId: 's1', query: 'report' })).toEqual({
      requestId: 'r1',
      sessionId: 's1',
      query: 'report',
    });
    expect(sanitizeGuideQueryRequest({ requestId: 'r1', sessionId: 's1', query: 'a\0b' })).toBeNull();
    expect(sanitizeGuideInvokeRequest({
      sessionId: 's1',
      action: RightSidebarGuideAction.CreateBlankDocument,
      blankKind: BlankDocumentKind.Word,
    })).toEqual({
      sessionId: 's1',
      action: RightSidebarGuideAction.CreateBlankDocument,
      blankKind: BlankDocumentKind.Word,
    });
    expect(sanitizeGuideInvokeRequest({
      sessionId: 's1',
      action: RightSidebarGuideAction.OpenItem,
      itemToken: 'bad',
    })).toBeNull();
    expect(sanitizeAgentBrowserCommand({
      sessionId: 's1',
      slotToken: VALID_UUID,
      command: RightSidebarAgentBrowserCommand.Navigate,
      url: 'https://example.com',
    })?.command).toBe(RightSidebarAgentBrowserCommand.Navigate);
  });

  test('clampSlotRectToContainer translates to window coordinates and prevents escape outside container', () => {
    const container = { x: 260, y: 0, width: 1000, height: 700 };
    expect(clampSlotRectToContainer(container, { x: 500, y: 40, width: 480, height: 640 })).toEqual({
      x: 760,
      y: 40,
      width: 480,
      height: 640,
    });
    // Malicious negative x/y attempting to cover left sidebar or titlebar gets clamped inside container.
    expect(clampSlotRectToContainer(container, { x: -200, y: -50, width: 400, height: 300 })).toEqual({
      x: 260,
      y: 0,
      width: 200,
      height: 250,
    });
    // Completely outside container returns null.
    expect(clampSlotRectToContainer(container, { x: 1100, y: 0, width: 200, height: 200 })).toBeNull();
  });
});
