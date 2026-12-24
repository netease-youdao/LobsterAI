import type Database from 'better-sqlite3';

import { LogReporterStoreKey } from '../shared/analytics/constants';
import { type AccountOwnerUser, createAccountOwnerKey } from '../shared/auth/accountOwner';
import { EnterpriseAccountMode, EnterpriseAccountStoreKey } from '../shared/enterpriseAccount/constants';
import type { RemoteOwner } from '../shared/remote/constants';
import { normalizeEnterpriseAccountContext } from './enterpriseAccount/context';
import type { MediaAccountScope } from './mediaAccountIsolation';

export const AccountStoreKey = {
  Tokens: 'auth_tokens',
  User: LogReporterStoreKey.AuthUser,
  Enterprise: EnterpriseAccountStoreKey.Context,
  RemotePending: 'remote_account_scope_pending',
} as const;

interface AccountIdentity {
  user: AccountOwnerUser | null;
  enterpriseId: number | undefined;
  remotePending: boolean;
}

interface IdentityRow {
  tokens: string | null;
  user: string | null;
  enterprise: string | null;
  pending: string | null;
}

// Reuse only the statement. Every check must see the current transaction, including
// changes made outside SqliteStore and rollbacks, without retaining token values.
const readers = new WeakMap<Database.Database, Database.Statement>();

export function readAccountIdentity(db: Database.Database): AccountIdentity | null {
  let statement = readers.get(db);
  if (!statement) {
    statement = db.prepare(`SELECT
      (SELECT value FROM kv WHERE key = ?) AS tokens,
      (SELECT value FROM kv WHERE key = ?) AS user,
      (SELECT value FROM kv WHERE key = ?) AS enterprise,
      (SELECT value FROM kv WHERE key = ?) AS pending`);
    readers.set(db, statement);
  }
  const row = statement.get(AccountStoreKey.Tokens, AccountStoreKey.User, AccountStoreKey.Enterprise,
    AccountStoreKey.RemotePending) as IdentityRow;
  try {
    if (!row.tokens || !JSON.parse(row.tokens)) return null;
    return {
      user: row.user === null ? null : JSON.parse(row.user),
      enterpriseId: row.enterprise === null ? undefined
        : normalizeEnterpriseAccountContext(JSON.parse(row.enterprise))?.enterpriseId,
      remotePending: row.pending !== null && Boolean(JSON.parse(row.pending)),
    };
  } catch {
    // Parse errors may include fragments of a credential. Never log the raw exception.
    return null;
  }
}

export function mediaScopeForIdentity(
  identity: AccountIdentity | null, accountGeneration: number, enterpriseSubscription: boolean,
): MediaAccountScope | null {
  if (!identity || (!identity.enterpriseId && enterpriseSubscription)) return null;
  const ownerAccountKey = createAccountOwnerKey(identity);
  return ownerAccountKey ? { ownerAccountKey, accountGeneration } : null;
}

export function remoteOwnerForIdentity(identity: AccountIdentity | null): RemoteOwner | null {
  if (!identity || identity.remotePending) return null;
  const { user, enterpriseId } = identity;
  const value = user?.userId ?? user?.id;
  // Server users.id only: yid and display-name fallbacks are deliberately forbidden.
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^[1-9]\d*$/.test(String(value))) return null;
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  if (!enterpriseId && user?.accountMode === EnterpriseAccountMode.Enterprise) return null;
  return { userId: String(value), scopeKey: enterpriseId ? `enterprise:${enterpriseId}` : 'personal' };
}
