'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Upstream 0.4 prevents new duplicate ownership by workspace id. Keep its
// v2 -> v3 rewrite, conflict checks and attachment rules. Only reconcile
// duplicate slots already on disk and confirmed LobsterAI deletions.
const edits = [
  ['import { randomUUID } from "node:crypto";', `import { randomUUID } from "node:crypto";
import { confirmedWorkspaceDeletions, forgetWorkspaceSessions } from "./workspace-deletions.mjs";
import { reconcileLegacyDirectories, repairWorkspaceMembership } from "./workspace-membership.mjs";`],
  ['await this.rewriteDirectoryRecords();', `const legacy = new Set();
		for (const [id, record] of this.table.entries()) if ("path" in record) legacy.add(id);
		await this.rewriteDirectoryRecords();`],
  ['this.validateStoredState(this.state);', `const duplicates = new Set();
		this.validateStoredState(this.state, duplicates);`],
  ['validateStoredState(state) {', 'validateStoredState(state, duplicates) {'],
  ['if (holder !== void 0) throw', `if (holder !== void 0 && duplicates) duplicates.add(sessionId);
				else if (holder !== void 0 && !this.host.deferredMembership.has(sessionId)) throw`],
  ['this.indexLiveSessions();', `this.indexLiveSessions();
		const deleted = await confirmedWorkspaceDeletions(this);
		await forgetWorkspaceSessions(this, deleted);
		for (const id of deleted) {
			this.host.deletedSessions.add(id);
			duplicates.delete(id);
		}
		await reconcileLegacyDirectories(this, legacy, duplicates);
		await repairWorkspaceMembership(this, duplicates);`],
  ['sessionIndexed: (id) => this.headers.has(id),', `deletedSessions: new Set(),
		deferredMembership: new Set(),
		repairDeferred: (id, destination) => this.enqueueOperation(async () => {
			if (!this.host.deferredMembership.has(id)) return;
			await this.readSessionHeader(id);
			await repairWorkspaceMembership(this, new Set([id]), destination);
		}),
		sessionIndexed: (id) => this.headers.has(id) && !this.host.deferredMembership.has(id) && !this.host.deletedSessions.has(id),`],
  ['return this.record.sessionIds.includes(sessionId);',
    'return !this.host.deferredMembership.has(sessionId) && !this.host.deletedSessions.has(sessionId) && this.record.sessionIds.includes(sessionId);'],
  ['async sessionKnown(id) {', `async sessionKnown(id) {
		if (this.host.deletedSessions.has(id)) return false;`],
  ['async attachSession(sessionId) {', `async attachSession(sessionId) {
		if (this.host.deletedSessions.has(sessionId)) return;
		const deferred = this.host.deferredMembership.has(sessionId);
		if (deferred) await this.host.repairDeferred(sessionId, this.id);`],
  // A delayed sync must not recreate a deleted slot. A verified reattach
  // must publish the now-visible record even when it already names the id.
  ['if (record.sessionIds.includes(sessionId)) return record;', `if (this.host.deletedSessions.has(sessionId)) return record;
			if (record.sessionIds.includes(sessionId)) return deferred ? { ...record } : record;`],
  ['changed.sessionIds.filter((id) => this.host.sessionIndexed(id))',
    'changed.sessionIds.filter((id) => this.host.deferredMembership.has(id) || this.host.sessionIndexed(id))'],
  ['for (const header of headers) this.headers.set(header.id, header);',
    'for (const header of headers) if (!this.host.deletedSessions.has(header.id)) this.headers.set(header.id, header);'],
  ['indexLiveSessions() {', `forgetDeletedSession(id) {
		this.host.deletedSessions.add(id);
		return this.enqueueOperation(() => forgetWorkspaceSessions(this, new Set([id])));
	}
	indexLiveSessions() {`],
];

module.exports = {
  description: 'preserve legacy workspace ownership and confirmed LobsterAI deletions',
  apply(root) {
    const scope = path.join(root, 'node_modules/@deepseek-ai');
    const file = path.join(scope, 'dsh-workspace/lib/index.js');
    const controller = path.join(scope, 'dsh-api-workspace-controller/lib/index.js');
    const feed = fs.readFileSync(controller, 'utf8');
    const raw = 'workspace: changedWorkspaceView(change.key, record, environments)';
    const filtered = `workspace: changedWorkspaceView(change.key, {
				...record,
				sessionIds: record.sessionIds.filter(id => this.ctx.workspaceRegistry.host.sessionIndexed(id))
			}, environments)`;
    if (!feed.includes(filtered) && feed.split(raw).length !== 2) throw new Error('Unexpected workspace feed source');
    let source = fs.readFileSync(file, 'utf8');
    const installed = edits.every(([, after]) => source.includes(after));
    if (!installed) {
      for (const [before, after] of edits) {
        if (source.split(before).length !== 2 || source.includes(after)) {
          throw new Error('Unexpected dsh-workspace source at ' + before);
        }
        source = source.replace(before, () => after);
      }
    }
    for (const helper of ['workspace-deletions.mjs', 'workspace-membership.mjs']) {
      fs.copyFileSync(path.join(__dirname, helper), path.join(path.dirname(file), helper));
    }
    if (!installed) fs.writeFileSync(file, source);
    if (!feed.includes(filtered)) fs.writeFileSync(controller, feed.replace(raw, filtered));
  },
};
