import type { PendingText } from './RemoteContinue';
import { common } from '@kit.AbilityKit';
import { relationalStore } from '@kit.ArkData';

// Drafts are pending user input and live outside the clearable conversation cache.
export class ConversationDrafts {
  private store: relationalStore.RdbStore;
  static async open(context: common.Context): Promise<ConversationDrafts> {
    const store = await relationalStore.getRdbStore(context,{name:'conversation_drafts.db',
      securityLevel:relationalStore.SecurityLevel.S3,encrypt:true});
    try { return new ConversationDrafts(store); }
    catch (error) { await store.close(); throw error as Error; }
  }

  private constructor(store: relationalStore.RdbStore) {
    this.store = store;
    this.store.executeSync('CREATE TABLE IF NOT EXISTS drafts (owner TEXT NOT NULL, session TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(owner,session))');
    this.store.executeSync('CREATE TABLE IF NOT EXISTS pending_text (scope TEXT NOT NULL, session TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scope,session))');
  }

  // A new task has no session ID yet. Keep separate slots for each desktop
  // without changing existing detail keys or the editor's shared home draft.
  private commandScope(scope:string,session:string,device:string):string {
    return session ? scope : JSON.stringify([scope,'create_session',device]);
  }

  private readPending(scope:string,session:string):PendingText | undefined {
    const rows = this.store.querySqlSync('SELECT body FROM pending_text WHERE scope=? AND session=?',[scope,session]);
    try { return rows.goToFirstRow() ? JSON.parse(rows.getString(0)) as PendingText : undefined; } finally { rows.close(); }
  }

  pending(scope:string,session:string,device:string):PendingText | undefined {
    if (!scope || !device) return undefined;
    const key = this.commandScope(scope,session,device);
    if (!session) {
      // Move the legacy slot atomically only when its original desktop returns.
      // Keep the exact body and retry reservation, even across an upgrade.
      const legacy = this.readPending(scope,'');
      if (legacy?.device === device) {
        this.store.executeSync('UPDATE pending_text SET scope=? WHERE scope=? AND session=? AND id=?',
          [key,scope,'',legacy.id]);
      }
    }
    const pending = this.readPending(key,session);
    return pending?.device === device && pending.session === session ? pending : undefined;
  }

  savePending(scope:string,value:PendingText):void {
    const key = this.commandScope(scope,value.session,value.device);
    if (!value.session && this.readPending(scope,'')?.device === value.device) throw new Error('发送结果待确认，草稿已保留');
    this.store.executeSync('INSERT INTO pending_text(scope,session,id,body) VALUES(?,?,?,?)',[key,value.session,value.id,JSON.stringify(value)]);
  }

  // Persist the one-way transition before sending anything. Comparing the full
  // original row also prevents a second view or a stale timer from claiming it.
  sealPending(scope:string,value:PendingText,delivery:'confirmed'|'retried'):boolean {
    if (!scope || value.delivery !== 'unconfirmed') return false;
    const key = this.commandScope(scope,value.session,value.device);
    const rows = this.store.querySqlSync('SELECT body FROM pending_text WHERE scope=? AND session=? AND id=?',
      [key,value.session,value.id]);
    let raw = '';
    try {
      if (!rows.goToFirstRow()) return false;
      raw = rows.getString(0);
    } finally { rows.close(); }
    const stored = JSON.parse(raw) as PendingText;
    if (stored.delivery !== 'unconfirmed' || stored.id !== value.id || stored.session !== value.session ||
        stored.device !== value.device || stored.body !== value.body || stored.expires !== value.expires ||
        stored.agentId !== value.agentId || stored.draft !== value.draft) return false;
    stored.delivery = delivery;
    const exact = new relationalStore.RdbPredicates('pending_text').equalTo('scope',key)
      .equalTo('session',value.session).equalTo('id',value.id).equalTo('body',raw);
    return this.store.updateSync({body:JSON.stringify(stored)},exact) === 1;
  }

  finishPending(scope:string,value:PendingText):void {
    const key = this.commandScope(scope,value.session,value.device);
    this.store.executeSync('DELETE FROM pending_text WHERE scope=? AND session=? AND id=?',[key,value.session,value.id]);
  }

  read(owner: string, session: string): string {
    const rows = this.store.querySqlSync('SELECT body FROM drafts WHERE owner=? AND session=?',[owner,session]);
    try { return rows.goToFirstRow() ? rows.getString(0) : ''; } finally { rows.close(); }
  }

  write(owner: string, session: string, body: string): void {
    if (!body.length) { this.store.executeSync('DELETE FROM drafts WHERE owner=? AND session=?',[owner,session]); return; }
    this.store.executeSync('INSERT OR REPLACE INTO drafts(owner,session,body) VALUES(?,?,?)',[owner,session,body]);
  }

  close(): void { this.store.close().catch(() => console.warn('[ConversationDrafts] Unable to close drafts')); }
}
