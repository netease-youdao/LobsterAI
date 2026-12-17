import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { RemoteFileReason } from '../../shared/remote/files';
import type { RemoteArtifactProjection } from './remoteArtifactProjection';
import {
  deliveryOutcomeKey,
  DeliveryOutcomeState,
  listScopeDeliveryOutcomes,
  listSessionDeliveryOutcomes,
  matchesProjectedArtifact,
  MAX_OUTCOMES_PER_MESSAGE,
  OUTCOME_ARTIFACT_ID_PREFIX,
  projectDeliveryOutcomes,
  readDeliveryOutcome,
  removeDeliveryOutcomeByArtifactId,
  removeDeliveryOutcomeItem,
  upsertDeliveryOutcomeItem,
} from './remoteDeliveryOutcome';

const scope = {
  owner: { userId: 'u1', scopeKey: 'personal' },
  environment: 'https://example.invalid',
  deviceId: 'pc',
};

const hashFor = (index: number): string => index.toString(16).padStart(32, '0');

describe('remoteDeliveryOutcome', () => {
  const disposers: Array<() => void> = [];
  afterEach(() => {
    for (const dispose of disposers.splice(0).reverse()) dispose();
  });

  function createDb(): Database.Database {
    const db = new Database(':memory:');
    disposers.push(() => db.close());
    db.exec('CREATE TABLE remote_state(key TEXT PRIMARY KEY, value TEXT)');
    return db;
  }

  it('sanitizes basenames, enforces 20-item cap, deduplicates writes, and deletes empty records', () => {
    const db = createDb();
    const h0 = hashFor(0);
    const first = upsertDeliveryOutcomeItem(db, scope, {
      sessionId: 's1',
      messageId: 'm1',
      runId: 'run1',
      pathHash: h0,
      item: {
        name: '/Users/alice/secret/deck.pptx',
        sizeBytes: '42',
        state: DeliveryOutcomeState.Blocked,
        reason: RemoteFileReason.Final,
        updatedAt: 100,
      },
    });
    expect(first).toBe(true);
    expect(readDeliveryOutcome(db, scope, 's1', 'm1')?.items[h0].name).toBe('deck.pptx');

    // Identical write returns false.
    expect(upsertDeliveryOutcomeItem(db, scope, {
      sessionId: 's1',
      messageId: 'm1',
      runId: 'run1',
      pathHash: h0,
      item: {
        name: 'deck.pptx',
        sizeBytes: '42',
        state: DeliveryOutcomeState.Blocked,
        reason: RemoteFileReason.Final,
        updatedAt: 100,
      },
    })).toBe(false);

    for (let i = 1; i < MAX_OUTCOMES_PER_MESSAGE; i++) {
      expect(upsertDeliveryOutcomeItem(db, scope, {
        sessionId: 's1',
        messageId: 'm1',
        runId: 'run1',
        pathHash: hashFor(i),
        item: {
          name: `file-${i}.pdf`,
          sizeBytes: '10',
          state: DeliveryOutcomeState.Blocked,
          reason: RemoteFileReason.Size,
          updatedAt: 100,
        },
      })).toBe(true);
    }
    expect(upsertDeliveryOutcomeItem(db, scope, {
      sessionId: 's1',
      messageId: 'm1',
      runId: 'run1',
      pathHash: hashFor(999),
      item: {
        name: 'overflow.pdf',
        sizeBytes: '10',
        state: DeliveryOutcomeState.Blocked,
        reason: RemoteFileReason.Size,
        updatedAt: 100,
      },
    })).toBe(false);
    expect(listSessionDeliveryOutcomes(db, scope, 's1')).toHaveLength(1);
    expect(listScopeDeliveryOutcomes(db, scope)).toHaveLength(1);

    for (let i = 0; i < MAX_OUTCOMES_PER_MESSAGE; i++) {
      expect(removeDeliveryOutcomeItem(db, scope, 's1', 'm1', hashFor(i))).toBe(true);
    }
    const row = db.prepare('SELECT value FROM remote_state WHERE key=?').get(deliveryOutcomeKey(scope, 's1', 'm1'));
    expect(row).toBeUndefined();
  });

  it('removes outcomes matching a localArtifactId', () => {
    const db = createDb();
    upsertDeliveryOutcomeItem(db, scope, {
      sessionId: 's1',
      messageId: 'm1',
      runId: 'run1',
      pathHash: hashFor(1),
      item: {
        name: 'slides.pptx',
        sizeBytes: '100',
        state: DeliveryOutcomeState.Blocked,
        reason: RemoteFileReason.Final,
        updatedAt: 1,
        localArtifactId: 'art-1',
      },
    });
    expect(removeDeliveryOutcomeByArtifactId(db, scope, 's1', 'm1', 'art-1')).toBe(true);
    expect(readDeliveryOutcome(db, scope, 's1', 'm1')).toBeNull();
  });

  it('projects whitelisted blocked reasons, omits needs_confirmation reasons, and deduplicates against existing blocks', () => {
    const db = createDb();
    upsertDeliveryOutcomeItem(db, scope, {
      sessionId: 's1',
      messageId: 'm1',
      runId: 'run1',
      pathHash: hashFor(1),
      item: {
        name: 'blocked.pptx',
        sizeBytes: '100',
        state: DeliveryOutcomeState.Blocked,
        reason: RemoteFileReason.Final,
        updatedAt: 1,
      },
    });
    upsertDeliveryOutcomeItem(db, scope, {
      sessionId: 's1',
      messageId: 'm1',
      runId: 'run1',
      pathHash: hashFor(2),
      item: {
        name: 'internal.pptx',
        sizeBytes: '100',
        state: DeliveryOutcomeState.Blocked,
        reason: 'INTERNAL_NON_WHITELISTED_REASON',
        updatedAt: 1,
      },
    });
    upsertDeliveryOutcomeItem(db, scope, {
      sessionId: 's1',
      messageId: 'm1',
      runId: 'run1',
      pathHash: hashFor(3),
      item: {
        name: 'existing-copy.bin',
        sizeBytes: '50',
        state: DeliveryOutcomeState.NeedsConfirmation,
        reason: RemoteFileReason.Final,
        updatedAt: 1,
        explicitDelivery: true,
      },
    });
    upsertDeliveryOutcomeItem(db, scope, {
      sessionId: 's1',
      messageId: 'm1',
      runId: 'run1',
      pathHash: hashFor(4),
      item: {
        name: 'already-projected.pptx',
        sizeBytes: '10',
        state: DeliveryOutcomeState.Blocked,
        reason: RemoteFileReason.Final,
        updatedAt: 1,
      },
    });

    const existing: RemoteArtifactProjection[] = [
      {
        localArtifactId: 'job-1',
        block: { type: 'artifact', artifactId: 'job-1', name: 'already-projected.pptx', availability: 'ready' },
      },
    ];
    const outcomes = listSessionDeliveryOutcomes(db, scope, 's1');
    const projected = projectDeliveryOutcomes(existing, outcomes, 'm1');
    expect(projected.map(entry => entry.block.name)).toEqual(['blocked.pptx', 'internal.pptx', 'existing-copy.bin']);

    const blocked = projected.find(entry => entry.block.name === 'blocked.pptx')!;
    expect(blocked.localArtifactId).toBe(`${OUTCOME_ARTIFACT_ID_PREFIX}${hashFor(1)}`);
    expect(blocked.block.reason).toBe(RemoteFileReason.Final);

    const internal = projected.find(entry => entry.block.name === 'internal.pptx')!;
    expect('reason' in internal.block).toBe(false);

    const confirm = projected.find(entry => entry.block.name === 'existing-copy.bin')!;
    expect(confirm.block.availability).toBe('desktop_only');
    expect('reason' in confirm.block).toBe(false);

    expect(matchesProjectedArtifact(projected, { id: 'late-id', file_name: 'blocked.pptx', size_bytes: 100 })).toBe(true);
    expect(matchesProjectedArtifact(projected, { id: 'late-id', file_name: 'blocked.pptx', size_bytes: 999 })).toBe(false);
    expect(matchesProjectedArtifact(projected, { id: 'late-id', file_name: 'other.pptx', size_bytes: 100 })).toBe(false);
  });
});
