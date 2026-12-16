import { ReadEntry, SessionFact, RemoteReadReceipt, observeFact, decodeReadEntry, readReceipt, sameReadReceipt, receiveRead } from './SessionUnread';
import { common } from '@kit.AbilityKit';
import { relationalStore } from '@kit.ArkData';
import { LocalConversation } from './Conversation';
import { HistoryPage } from './RemoteHistory';
import { createSnapshots, writeSnapshot, readSnapshot, snapshotBytes, deleteSnapshots, compactSnapshotsDatabase, truncateSnapshotJournal } from './SnapshotSql';

let generation = 0;
interface CachedSessionKey { id:string; deviceId?:string }
export function cacheGeneration():number { return generation; }

export class ConversationCache {
  private db:relationalStore.RdbStore;
  private earlyReads:Map<string,RemoteReadReceipt[]> = new Map();
  static async open(ctx:common.Context):Promise<ConversationCache> {
    const db = await relationalStore.getRdbStore(ctx,{name:'remote_conversations.db',securityLevel:relationalStore.SecurityLevel.S3,encrypt:true});
    try { return new ConversationCache(db); }
    catch (error) { await db.close(); throw error as Error; }
  }
  private constructor(db:relationalStore.RdbStore) {
    this.db = db;
    this.db.executeSync(createSnapshots);
    this.db.executeSync('CREATE TABLE IF NOT EXISTS catalog_pages (scope TEXT, session TEXT, body TEXT NOT NULL, PRIMARY KEY(scope,session))');
    this.db.executeSync('CREATE TABLE IF NOT EXISTS catalogs (scope TEXT PRIMARY KEY, body TEXT NOT NULL)');
    this.db.executeSync('CREATE TABLE IF NOT EXISTS agent_directories (scope TEXT, device TEXT, ids TEXT NOT NULL, PRIMARY KEY(scope,device))');
    this.db.executeSync('CREATE TABLE IF NOT EXISTS read_baseline (scope TEXT PRIMARY KEY, since REAL NOT NULL)');
    this.db.executeSync('CREATE TABLE IF NOT EXISTS read_entries (scope TEXT, session TEXT, body TEXT NOT NULL, terminal TEXT, unread INTEGER, PRIMARY KEY(scope,session))');
  }
  readEntry(scope:string,session:string):ReadEntry|undefined {
    const rows = this.db.querySqlSync('SELECT body FROM read_entries WHERE scope=? AND session=?',[scope,session]);
    try { return rows.goToFirstRow() ? decodeReadEntry(session,rows.getString(0)) : undefined; }
    finally { rows.close(); }
  }
  readEntries(scope:string):Map<string,ReadEntry> {
    const entries = new Map<string,ReadEntry>();
    const rows = this.db.querySqlSync('SELECT session,body FROM read_entries WHERE scope=?',[scope]);
    try {
      while (rows.goToNextRow()) {
        const entry = decodeReadEntry(rows.getString(0),rows.getString(1));
        if (entry) entries.set(entry.session,entry);
      }
    } finally { rows.close(); }
    return entries;
  }
  private writeEntry(scope:string,entry:ReadEntry):void {
    this.db.executeSync('INSERT OR REPLACE INTO read_entries VALUES (?,?,?,?,?)',
      [scope,entry.session,JSON.stringify(entry),entry.terminal,entry.unread ? 1 : 0]);
  }
  private keepEarlyReads(scope:string,items:RemoteReadReceipt[]):void {
    if (items.length) this.earlyReads.set(scope,items);
    else this.earlyReads.delete(scope);
  }
  // Socket receipts can precede the first catalog. Query and upload responses must
  // match an existing completion, as their request may refer to a deleted session.
  applyReadReceipts(scope:string,receipts:RemoteReadReceipt[],allowEarly:boolean = false):boolean {
    if (!scope || !receipts.length) return false;
    const early = this.earlyReads.get(scope)?.slice() ?? [];
    let changed = false;
    this.db.beginTransaction();
    try {
      for (const receipt of receipts) {
        const entry = this.readEntry(scope,receipt.sessionId);
        if (!entry || !sameReadReceipt(readReceipt(entry),receipt)) {
          if (allowEarly && !early.some(item => sameReadReceipt(item,receipt))) {
            early.push(receipt);
            if (early.length > 256) early.shift();
          }
          continue;
        }
        const next = receiveRead(entry);
        if (next) {
          this.writeEntry(scope,next);
          changed = true;
        }
      }
      this.db.commit();
    } catch (e) { this.db.rollBack(); throw e as Error; }
    this.keepEarlyReads(scope,early);
    return changed;
  }
  observe(scope:string,facts:SessionFact[],serverTime:string|undefined,created:string,read:boolean,
    queueRead:boolean = true,newCompletions?:RemoteReadReceipt[]):boolean {
    if (!scope) return false;
    const early = this.earlyReads.get(scope)?.slice() ?? [];
    const checks:RemoteReadReceipt[] = [];
    let changed = false;
    this.db.beginTransaction();
    try {
      const since = Date.parse(serverTime || '');
      if (Number.isFinite(since)) this.db.executeSync('INSERT OR IGNORE INTO read_baseline VALUES (?,?)',[scope,since]);
      const baselineRows = this.db.querySqlSync('SELECT since FROM read_baseline WHERE scope=?',[scope]);
      let baseline = NaN;
      try { if (baselineRows.goToFirstRow()) baseline = baselineRows.getDouble(0); } finally { baselineRows.close(); }
      for (const fact of facts) {
        const old = this.readEntry(scope,fact.sessionId);
        const next = observeFact(fact,old,baseline,fact.sessionId === created,read,queueRead,early);
        if (next) {
          this.writeEntry(scope,next);
          if (old?.unread || next.unread || old?.pendingRead || next.pendingRead) changed = true;
          if (newCompletions && next.unread) {
            const receipt = readReceipt(next);
            if (receipt && !sameReadReceipt(readReceipt(old),receipt)) checks.push(receipt);
          }
        }
      }
      this.db.commit();
    } catch (e) { this.db.rollBack(); throw e as Error; }
    this.keepEarlyReads(scope,early);
    if (newCompletions) checks.forEach(item => newCompletions.push(item));
    return changed;
  }
  unread(scope:string,terminal:string):string[] {
    const rows = this.db.querySqlSync('SELECT session FROM read_entries WHERE scope=? AND terminal=? AND unread=1',[scope,terminal]);
    const ids:string[] = [];
    try { while (rows.goToNextRow()) ids.push(rows.getString(0)); } finally { rows.close(); }
    return ids;
  }
  catalog(scope:string):LocalConversation[] {
    const rows = this.db.querySqlSync('SELECT body FROM catalogs WHERE scope=?',[scope]);
    const summaries = new Map<string,LocalConversation>();
    try {
      if (rows.goToFirstRow()) {
        const saved = JSON.parse(rows.getString(0)) as LocalConversation[];
        saved.forEach(item => summaries.set(item.id,item));
      }
    } finally { rows.close(); }
    const pages = this.db.querySqlSync('SELECT body FROM catalog_pages WHERE scope=?',[scope]);
    try {
      while (pages.goToNextRow()) {
        const item = JSON.parse(pages.getString(0)) as LocalConversation;
        summaries.set(item.id,item);
      }
    } finally { pages.close(); }
    return Array.from(summaries.values());
  }
  saveCatalogPage(scope:string,rows:LocalConversation[]):void {
    this.db.beginTransaction();
    try {
      for (const row of rows) {
        this.db.executeSync('INSERT OR REPLACE INTO catalog_pages(scope,session,body) VALUES(?,?,?)',[scope,row.id,JSON.stringify(row)]);
      }
      this.db.commit();
    } catch (e) { this.db.rollBack(); throw e as Error; }
  }
  saveCatalog(scope:string,rows:LocalConversation[]):void {
    const devices = new Map<string,string>();
    rows.forEach(row => devices.set(row.id,row.deviceId ?? ''));
    this.db.beginTransaction();
    try {
      const snapshots = this.db.querySqlSync('SELECT device,session FROM snapshots WHERE scope=?',[scope]);
      const stale:string[] = [];
      try {
        while (snapshots.goToNextRow()) {
          const session = snapshots.getString(1);
          if (devices.get(session) !== snapshots.getString(0)) { stale.push(session); }
        }
      } finally { snapshots.close(); }
      for (const session of stale) {
        this.db.executeSync('DELETE FROM snapshots WHERE scope=? AND session=? AND device!=?',[scope,session,devices.get(session) ?? '']);
      }
      this.db.executeSync('INSERT OR REPLACE INTO catalogs(scope,body) VALUES(?,?)',[scope,JSON.stringify(rows)]);
      this.db.executeSync('DELETE FROM catalog_pages WHERE scope=?',[scope]);
      this.db.commit();
    } catch (e) { this.db.rollBack(); throw e as Error; }
  }
  // Commit the ready directory and the removal of its former agents' cached sessions together.
  reconcileAgentIds(scope:string,device:string,ids:string[]):string[] {
    this.db.beginTransaction();
    let stale:CachedSessionKey[] = [];
    let removed:string[] = [];
    try {
      const cursor = this.db.querySqlSync('SELECT ids FROM agent_directories WHERE scope=? AND device=?',[scope,device]);
      let previous:string[] = [];
      try { if (cursor.goToFirstRow()) previous = JSON.parse(cursor.getString(0)) as string[]; }
      finally { cursor.close(); }
      const current = new Set<string>(ids);
      removed = previous.filter(id => !current.has(id));
      if (removed.length) {
        const catalog = this.catalog(scope);
        stale = catalog.filter(row => row.deviceId === device && removed.includes(row.agentId || ''));
        this.deleteCatalogRows(scope,catalog,stale);
      }
      this.db.executeSync('INSERT OR REPLACE INTO agent_directories VALUES (?,?,?)',[scope,device,JSON.stringify(ids)]);
      this.db.commit();
    } catch (e) { this.db.rollBack(); throw e as Error; }
    this.forgetEarlyReads(scope,stale);
    return removed;
  }
  private forgetEarlyReads(scope:string,rows:CachedSessionKey[]):void {
    const early = this.earlyReads.get(scope);
    if (!early || !rows.length) return;
    this.keepEarlyReads(scope,early.filter(item => !rows.some(row =>
      row.id === item.sessionId && (!row.deviceId || row.deviceId === item.deviceId))));
  }
  // A revoked computer can still own pending receipts outside the loaded catalog.
  forgetDeviceReads(scope:string,deviceIds:string[]):boolean {
    if (!scope || !deviceIds.length) return false;
    const devices = new Set<string>(deviceIds);
    let changed = false;
    this.db.beginTransaction();
    try {
      for (const entry of this.readEntries(scope).values()) {
        if (!devices.has(entry.device)) continue;
        this.db.executeSync('DELETE FROM read_entries WHERE scope=? AND session=?',[scope,entry.session]);
        changed = true;
      }
      this.db.commit();
    } catch (e) { this.db.rollBack(); throw e as Error; }
    const early = this.earlyReads.get(scope);
    if (early) this.keepEarlyReads(scope,early.filter(item => !devices.has(item.deviceId)));
    return changed;
  }
  private deleteCatalogRows(scope:string,catalog:LocalConversation[],rows:CachedSessionKey[]):void {
    if (!rows.length) return;
    const ids = new Set<string>(rows.map(row => row.id));
    const remaining = catalog.filter(row => !ids.has(row.id));
    this.db.executeSync('INSERT OR REPLACE INTO catalogs(scope,body) VALUES(?,?)',[scope,JSON.stringify(remaining)]);
    for (const row of rows) {
      this.db.executeSync('DELETE FROM catalog_pages WHERE scope=? AND session=?',[scope,row.id]);
      this.db.executeSync('DELETE FROM read_entries WHERE scope=? AND session=?',[scope,row.id]);
      this.db.executeSync('DELETE FROM snapshots WHERE scope=? AND session=? AND device=?',[scope,row.id,row.deviceId || '']);
    }
  }
  forgetSessions(scope:string,rows:CachedSessionKey[]):void {
    if (!rows.length) return;
    this.db.beginTransaction();
    try {
      this.deleteCatalogRows(scope,this.catalog(scope),rows);
      this.db.commit();
    } catch (e) { this.db.rollBack(); throw e as Error; }
    this.forgetEarlyReads(scope,rows);
  }
  forgetSession(scope:string,id:string,device:string):void {
    this.forgetSessions(scope,[{id,deviceId:device}]);
  }
  read(scope:string,device:string,session:string):HistoryPage | undefined {
    const rows = this.db.querySqlSync(readSnapshot,[scope,device,session]);
    try {
      if (!rows.goToFirstRow()) { return undefined; }
      return JSON.parse(rows.getString(0)) as HistoryPage;
    } finally { rows.close(); }
  }
  save(scope:string,device:string,session:string,page:HistoryPage,expected:number):void {
    if (generation !== expected || !page.sequence) { return; }
    this.db.executeSync(writeSnapshot,[scope,device,session,page.sequence,JSON.stringify(page)]);
  }
  async maintain(remove:boolean):Promise<number> {
    if (remove) this.db.beginTransaction();
    let bytes = 0;
    try {
      const rows = this.db.querySqlSync(snapshotBytes);
      try { if (rows.goToFirstRow()) bytes = rows.getLong(0); }
      finally { rows.close(); }
      if (remove) {
        this.db.executeSync(deleteSnapshots);
        this.db.commit();
        generation++;
      }
    } catch (error) {
      if (remove) this.db.rollBack();
      throw error as Error;
    }
    if (remove) {
      // Readers can postpone physical compaction after the deletion has committed.
      try {
        await this.db.executeSql(compactSnapshotsDatabase);
        const checkpoint = await this.db.querySql(truncateSnapshotJournal);
        try { checkpoint.goToFirstRow(); } finally { checkpoint.close(); }
      } catch (_) {}
    }
    return bytes;
  }
  close():void { this.db.close().catch(() => console.warn('[ConversationCache] Unable to close cache')); }
}
