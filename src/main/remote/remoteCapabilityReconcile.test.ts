import { describe, expect, test } from 'vitest';

import { capabilityDeclarationDiffers } from './remoteCapabilityReconcile';

describe('capabilityDeclarationDiffers', () => {
  test('ignores ordering and duplicate declarations', () => {
    expect(capabilityDeclarationDiffers(['b', 'a'], ['a', 'b', 'a'])).toBe(false);
  });
  test('detects a capability the service record is missing or has extra', () => {
    expect(capabilityDeclarationDiffers(['session.read'], ['session.read', 'agent_catalog_v1'])).toBe(true);
    expect(capabilityDeclarationDiffers(['session.read', 'stale'], ['session.read'])).toBe(true);
    expect(capabilityDeclarationDiffers([], ['session.read'])).toBe(true);
  });
  test('treats an unreadable declaration as unknown rather than a mismatch', () => {
    expect(capabilityDeclarationDiffers(undefined, ['session.read'])).toBe(false);
    expect(capabilityDeclarationDiffers('session.read', ['session.read'])).toBe(false);
    expect(capabilityDeclarationDiffers([1], ['session.read'])).toBe(false);
  });
});
