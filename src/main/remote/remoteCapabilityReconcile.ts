/** Minimum spacing between reads of the service's stored capability declaration. */
export const CAPABILITY_RECONCILE_INTERVAL_MS = 5 * 60 * 1000;

/**
 * The service only updates a device's stored capabilities through the settings PATCH, and registering an
 * already known installation ignores the declaration. Compare it as a set so ordering or duplicates never
 * cause a republish. An unreadable declaration is not evidence of a mismatch.
 */
export function capabilityDeclarationDiffers(stored: unknown, advertised: readonly string[]): boolean {
  if (!Array.isArray(stored) || !stored.every(item => typeof item === 'string')) return false;
  const expected = new Set(advertised);
  const actual = new Set<string>(stored);
  if (expected.size !== actual.size) return true;
  for (const capability of expected) if (!actual.has(capability)) return true;
  return false;
}
