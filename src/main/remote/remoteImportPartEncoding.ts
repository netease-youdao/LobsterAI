import { stableJson } from './canonical';

export const ImportPartEncodingVersion = 2;

/** The import endpoint re-encodes strings with Jackson before verifying each part. */
export function importSnapshotJson(value: unknown): string {
  // Consume escaped backslashes as pairs so literal text such as "\\u001b" stays intact.
  return stableJson(value).replace(/\\\\|\\u(00[01][a-f])/gu, (escape: string, controlCode?: string) =>
    controlCode ? `\\u${controlCode.toUpperCase()}` : escape);
}
