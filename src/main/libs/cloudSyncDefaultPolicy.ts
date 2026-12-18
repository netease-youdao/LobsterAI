import type Database from 'better-sqlite3';

import { AuthAccessPolicy, AuthAccessPolicyStoreKey } from '../../shared/auth/constants';
import {
  CloudSyncDefaultPolicy,
  CloudSyncDefaultPolicyStoreKey,
} from '../../shared/remote/constants';
import {
  type AuthAccessPolicyKvPort,
  detectLegacyInstallationInSqlite,
  parseAuthAccessPolicy,
  type ResolveAuthAccessPolicyResult,
} from './authAccessPolicy';

export interface ResolveCloudSyncDefaultPolicyOptions {
  userDataDir?: string;
  authAccessPolicyResult?: ResolveAuthAccessPolicyResult;
}

export interface ResolveCloudSyncDefaultPolicyResult {
  policy: CloudSyncDefaultPolicy;
  alreadyPersisted: boolean;
  detectedLegacy: boolean;
}

export function parseCloudSyncDefaultPolicy(value: unknown): CloudSyncDefaultPolicy | null {
  if (value === CloudSyncDefaultPolicy.FreshDefaultOn) return CloudSyncDefaultPolicy.FreshDefaultOn;
  if (value === CloudSyncDefaultPolicy.LegacyDefaultOff) return CloudSyncDefaultPolicy.LegacyDefaultOff;
  return null;
}

function hasExistingRemoteStateRows(db: Database.Database): boolean {
  const table = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'remote_state'")
    .get();
  if (!table) return false;
  return Boolean(db.prepare('SELECT 1 FROM remote_state LIMIT 1').get());
}

/**
 * Resolve and persist the durable per-installation cloud sync default policy once.
 *
 * Unlike `auth_access_policy` (which shipped before cloud sync), this policy
 * distinguishes true fresh installations of cloud-sync-capable releases
 * (`fresh_default_on`) from all upgrades — including releases that already
 * persisted `auth_access_policy = 'login_required'` before cloud sync existed
 * (`legacy_default_off`).
 */
export function resolveAndPersistCloudSyncDefaultPolicy(
  db: Database.Database,
  kv: AuthAccessPolicyKvPort,
  options: ResolveCloudSyncDefaultPolicyOptions = {},
): ResolveCloudSyncDefaultPolicyResult {
  const existing = parseCloudSyncDefaultPolicy(kv.get(CloudSyncDefaultPolicyStoreKey.Policy));
  if (existing) {
    return {
      policy: existing,
      alreadyPersisted: true,
      detectedLegacy: existing === CloudSyncDefaultPolicy.LegacyDefaultOff,
    };
  }

  const authResult = options.authAccessPolicyResult;
  const persistedAuthPolicy = parseAuthAccessPolicy(kv.get(AuthAccessPolicyStoreKey.Policy));
  const detectedLegacy = Boolean(
    authResult?.alreadyPersisted
    || authResult?.policy === AuthAccessPolicy.LegacyOptional
    || authResult?.detectedLegacy
    || (!authResult && persistedAuthPolicy !== null)
    || persistedAuthPolicy === AuthAccessPolicy.LegacyOptional
    || hasExistingRemoteStateRows(db)
    || detectLegacyInstallationInSqlite({ db, userDataDir: options.userDataDir }),
  );
  const policy = detectedLegacy
    ? CloudSyncDefaultPolicy.LegacyDefaultOff
    : CloudSyncDefaultPolicy.FreshDefaultOn;

  kv.set(CloudSyncDefaultPolicyStoreKey.Policy, policy);
  console.log(
    `[CloudSyncDefaultPolicy] initialized policy=${policy} (detectedLegacy=${detectedLegacy})`,
  );

  return {
    policy,
    alreadyPersisted: false,
    detectedLegacy,
  };
}
