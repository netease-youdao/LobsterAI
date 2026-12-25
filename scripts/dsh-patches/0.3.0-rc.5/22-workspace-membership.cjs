'use strict';

const fs = require('node:fs');
const path = require('node:path');

// DSH filters stale membership on read but only prunes it when that workspace
// is written. Attaching to the new cwd can therefore break the next startup.
const repair = `
	async repairSessionMembership(duplicates) {
		const table = this.requireTable();
		const owners = new Map();
		for (const [id, record] of table.entries()) {
			for (const sessionId of record.sessionIds) {
				if (duplicates.has(sessionId) && this.sessionPaths.get(sessionId) === record.path) {
					owners.set(sessionId, id);
				}
			}
		}
		// A missing header or offline drive can recover. Keep its claims on disk
		// but expose none until a canonical cwd proves ownership.
		const deferred = this.host.deferredMembership;
		for (const sessionId of duplicates) {
			if (!owners.has(sessionId)) deferred.add(sessionId);
		}
		for (const [id, record] of table.entries()) {
			const seen = new Set();
			const sessionIds = record.sessionIds.filter(sessionId => {
				if (!duplicates.has(sessionId)) return true;
				if (seen.has(sessionId)) return false;
				seen.add(sessionId);
				return deferred.has(sessionId) || owners.get(sessionId) === id;
			});
			if (sessionIds.length !== record.sessionIds.length) {
				await table.update(id, current => ({ ...current, sessionIds, updatedAt: new Date().toISOString() }));
			}
		}
		this.ctx.logger.warn("Duplicate workspace membership: repaired %d sessions, deferred %d", owners.size, deferred.size);
	}`;

const edits = [
  ['import { randomUUID } from "node:crypto";', `import { randomUUID } from "node:crypto";
import { confirmedWorkspaceDeletions, forgetWorkspaceSessions } from "./workspace-deletions.mjs";`],
  ['this.validateStoredState(this.state);', `const duplicates = new Set();
		this.validateStoredState(this.state, duplicates);`],
  ['validateStoredState(state) {', `validateStoredState(state, duplicates) {`],
  ['if (holder !== void 0) throw', `if (holder !== void 0 && duplicates) duplicates.add(sessionId);
				else if (holder !== void 0 && !this.host.deferredMembership.has(sessionId)) throw`],
  ['await this.indexLiveSessions();', `await this.indexLiveSessions();
		const deleted = await confirmedWorkspaceDeletions(this);
		await forgetWorkspaceSessions(this, deleted);
		for (const id of deleted) {
			this.host.deletedSessions.add(id);
			duplicates.delete(id);
		}
		if (duplicates.size) await this.repairSessionMembership(duplicates);`],
  ['async sessionKnown(id) {', `async sessionKnown(id) {
		if (this.host.deletedSessions.has(id)) return false;`],
  ['async attachSession(sessionId) {', `async attachSession(sessionId) {
		if (this.host.deletedSessions.has(sessionId)) return;`],
  // A deferred slot is not proof of ownership. Revalidate even on reattach.
  ['if (!this.record.sessionIds.includes(sessionId)) {',
    'if (this.host.deferredMembership.has(sessionId) || !this.record.sessionIds.includes(sessionId)) {'],
  // Re-publish an existing slot once a validated reattach makes it visible.
  ['record.sessionIds.includes(sessionId) ? record : {',
    'record.sessionIds.includes(sessionId) ? (this.host.deferredMembership.has(sessionId) ? { ...record } : record) : {'],
  // DSH normally shows an offline session in its last workspace. With
  // conflicting claims that would expose it in multiple workspaces.
  ['|| this.missingSessionPaths.has(id),',
    '|| (this.missingSessionPaths.has(id) && !this.host.deferredMembership.has(id)),'],
  // A title edit or unrelated attach must not prune the deferred slots.
  ['changed.sessionIds.filter((id) => this.host.candidateMatches(id, changed.path))',
    'changed.sessionIds.filter((id) => this.host.deferredMembership.has(id) || this.host.candidateMatches(id, changed.path))'],
  // A delayed agent/created event or an old syncAgents snapshot may race deletion.
  ['this.host.rememberSessionPath(sessionId, cwd);', `if (this.host.deletedSessions.has(sessionId)) return;
			this.host.rememberSessionPath(sessionId, cwd);`],
  ['async indexLiveSessions() {', `forgetDeletedSession(id) {
		this.host.deletedSessions.add(id);
		return this.enqueueOperation(() => forgetWorkspaceSessions(this, new Set([id])));
	}
	async indexLiveSessions() {`],
  ['rebuildEntities() {', repair.trimStart() + '\n\trebuildEntities() {'],
  // Persist the validated destination first. A failure between writes is
  // recoverable by the same startup repair. detachSession() would also prune
  // unrelated entries with unavailable headers from the previous workspace.
  ['sessionIds: [sessionId, ...record.sessionIds]\n\t\t});', `sessionIds: [sessionId, ...record.sessionIds]
		});
		if (this.record.sessionIds.includes(sessionId)) await this.host.detachPreviousWorkspace(sessionId, this.id);`],
  ['table: () => this.requireTable(),', `table: () => this.requireTable(),
		deletedSessions: new Set(),
		deferredMembership: new Set(),
		detachPreviousWorkspace: async (sessionId, destination) => {
			for (const [id, entity] of this.entities) {
				if (id === destination || !entity.record.sessionIds.includes(sessionId)) continue;
				entity.record = await this.requireTable().update(id, current => {
					const target = this.requireTable().get(destination);
					if (!target?.sessionIds.includes(sessionId) || target.path !== this.sessionPaths.get(sessionId)) return current;
					return {
						...current,
						sessionIds: current.sessionIds.filter(candidate => candidate !== sessionId),
						updatedAt: new Date().toISOString()
					};
				});
			}
			this.host.deferredMembership.delete(sessionId);
		},`],
];

module.exports = {
  description: 'repair workspace membership after session moves and confirmed deletions',
  apply(runtimeRoot) {
    // Workspace follow increments are projected from raw table writes, bypassing
    // the entity getter used for the baseline. Hide deferred claims there too.
    const controller = path.join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-api-workspace-controller/lib/index.js');
    const feed = fs.readFileSync(controller, 'utf8');
    const raw = 'workspace: changedWorkspaceView(change.key, change.value)';
    const filtered = `workspace: changedWorkspaceView(change.key, {
				...change.value,
				sessionIds: change.value.sessionIds.filter(id => {
					const host = this.ctx.workspaceRegistry.host;
					return !host.deferredMembership.has(id) || host.candidateMatches(id, change.value.path);
				})
			})`;
    if (!feed.includes(filtered)) {
      if (feed.split(raw).length !== 2) throw new Error('Unexpected workspace feed source');
      fs.writeFileSync(controller, feed.replace(raw, filtered));
    }
    const file = path.join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-workspace/lib/index.js');
    fs.copyFileSync(path.join(__dirname, 'workspace-deletions.mjs'), path.join(path.dirname(file), 'workspace-deletions.mjs'));
    let source = fs.readFileSync(file, 'utf8');
    if (edits.every(([, after]) => source.includes(after))) return 'already applied';
    for (const [before, after] of edits) {
      if (source.split(before).length !== 2 || source.includes(after)) {
        throw new Error('Unexpected dsh-workspace source at ' + before);
      }
      source = source.replace(before, after);
    }
    fs.writeFileSync(file, source);
  },
};
