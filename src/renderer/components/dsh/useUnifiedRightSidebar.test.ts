import { describe, expect, test } from 'vitest';

import { computeUnifiedPromptPaddingRight } from './useUnifiedRightSidebar';

describe('computeUnifiedPromptPaddingRight', () => {
  test('returns rightbar width only when unified docked sidebar is expanded and legacy panel is closed', () => {
    expect(computeUnifiedPromptPaddingRight(false, { expanded: true, fullscreen: false, rightbarWidth: 480.4 })).toBe(480);
    expect(computeUnifiedPromptPaddingRight(true, { expanded: true, fullscreen: false, rightbarWidth: 480 })).toBe(0);
    expect(computeUnifiedPromptPaddingRight(false, { expanded: true, fullscreen: true, rightbarWidth: 900 })).toBe(0);
    expect(computeUnifiedPromptPaddingRight(false, { expanded: false, fullscreen: false, rightbarWidth: 480 })).toBe(0);
    expect(computeUnifiedPromptPaddingRight(false, undefined)).toBe(0);
  });
});
