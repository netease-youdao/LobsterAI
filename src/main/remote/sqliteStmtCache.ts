import type Database from 'better-sqlite3';

const MAX_CACHED_STATEMENTS = 256;

interface DbStmtCacheEntry {
  prepareFn: Database.Database['prepare'];
  schemaVersionStmt: Database.Statement;
  hasTableStmt: Database.Statement;
  totalChangesStmt: Database.Statement;
  dataVersionStmt: Database.Statement;
  schemaVersion: number;
  tables: Map<string, boolean>;
  stmts: Map<string, Database.Statement>;
}

const dbCaches = new WeakMap<Database.Database, DbStmtCacheEntry>();

function getEntry(db: Database.Database): DbStmtCacheEntry {
  let entry = dbCaches.get(db);
  if (entry) return entry;
  const schemaVersionStmt = db.prepare('PRAGMA schema_version');
  const hasTableStmt = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
  const totalChangesStmt = db.prepare('SELECT total_changes() AS n');
  const dataVersionStmt = db.prepare('PRAGMA data_version');
  const schemaVersion = Number(
    (schemaVersionStmt.get() as { schema_version?: number } | undefined)?.schema_version ?? 0,
  );
  entry = {
    prepareFn: db.prepare,
    schemaVersionStmt,
    hasTableStmt,
    totalChangesStmt,
    dataVersionStmt,
    schemaVersion,
    tables: new Map(),
    stmts: new Map(),
  };
  dbCaches.set(db, entry);
  return entry;
}

function syncSchemaVersion(entry: DbStmtCacheEntry): number {
  const version = Number(
    (entry.schemaVersionStmt.get() as { schema_version?: number } | undefined)?.schema_version ?? 0,
  );
  if (version !== entry.schemaVersion) {
    entry.schemaVersion = version;
    entry.tables.clear();
    entry.stmts.clear();
  }
  return version;
}

/**
 * Returns true if a test or instrumentation wrapper replaced `db.prepare`
 * (e.g. `vi.spyOn(db, 'prepare')`), so derived query-result caches can bypass
 * transparently and keep spy observations exact.
 */
export function isPrepareSpied(db: Database.Database): boolean {
  const entry = getEntry(db);
  return db.prepare !== entry.prepareFn;
}

/**
 * Prepare and cache a SQLite statement per `Database` instance with bounded
 * FIFO eviction and automatic invalidation on `PRAGMA schema_version` changes.
 */
export function prepareCached(db: Database.Database, sql: string): Database.Statement {
  const entry = getEntry(db);
  if (db.prepare !== entry.prepareFn) {
    return db.prepare(sql);
  }
  syncSchemaVersion(entry);
  let stmt = entry.stmts.get(sql);
  if (stmt) return stmt;
  stmt = db.prepare(sql);
  if (entry.stmts.size >= MAX_CACHED_STATEMENTS) {
    const oldest = entry.stmts.keys().next().value;
    if (oldest !== undefined) entry.stmts.delete(oldest);
  }
  entry.stmts.set(sql, stmt);
  return stmt;
}

/**
 * Check whether a table exists in `sqlite_master`, cached per `schema_version`
 * so hot loops avoid repeated catalog scans and statement compilation.
 */
export function hasTableCached(db: Database.Database, tableName: string): boolean {
  const entry = getEntry(db);
  syncSchemaVersion(entry);
  const cached = entry.tables.get(tableName);
  if (cached !== undefined) return cached;
  const exists = entry.hasTableStmt.get(tableName) !== undefined;
  entry.tables.set(tableName, exists);
  return exists;
}

/**
 * Returns a cheap monotonic fingerprint that changes whenever either this
 * connection (`total_changes`) or another connection (`data_version`) mutates
 * the database. Useful for invalidating derived read-only caches in O(1).
 */
export function getDbMutationToken(db: Database.Database): string {
  const entry = getEntry(db);
  const schemaVersion = syncSchemaVersion(entry);
  const dataVersion = Number(
    (entry.dataVersionStmt.get() as { data_version?: number } | undefined)?.data_version ?? 0,
  );
  const totalChanges = Number(
    (entry.totalChangesStmt.get() as { n?: number } | undefined)?.n ?? 0,
  );
  return `${schemaVersion}:${dataVersion}:${totalChanges}`;
}
