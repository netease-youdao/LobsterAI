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
		// Without a matching canonical cwd, leave the original validation error intact.
		if (owners.size !== duplicates.size) return this.validateStoredState(this.requireState());
		for (const [id, record] of table.entries()) {
			const seen = new Set();
			const sessionIds = record.sessionIds.filter(sessionId => {
				if (!duplicates.has(sessionId)) return true;
				if (owners.get(sessionId) !== id || seen.has(sessionId)) return false;
				seen.add(sessionId);
				return true;
			});
			if (sessionIds.length !== record.sessionIds.length) {
				await table.update(id, current => ({ ...current, sessionIds, updatedAt: new Date().toISOString() }));
			}
		}
		this.ctx.logger.warn("Repaired duplicate workspace membership for %d sessions", duplicates.size);
	}`;

const edits = [
  ['this.validateStoredState(this.state);', `const duplicates = new Set();
		this.validateStoredState(this.state, duplicates);`],
  ['validateStoredState(state) {', `validateStoredState(state, duplicates) {`],
  ['if (holder !== void 0) throw', `if (holder !== void 0 && duplicates) duplicates.add(sessionId);
				else if (holder !== void 0) throw`],
  ['await this.indexLiveSessions();', `await this.indexLiveSessions();
		if (duplicates.size) await this.repairSessionMembership(duplicates);`],
  ['rebuildEntities() {', repair.trimStart() + '\n\trebuildEntities() {'],
  // Persist the validated destination first. A failure between writes is
  // recoverable by the same startup repair. detachSession() would also prune
  // unrelated entries with unavailable headers from the previous workspace.
  ['sessionIds: [sessionId, ...record.sessionIds]\n\t\t});', `sessionIds: [sessionId, ...record.sessionIds]
		});
		if (this.record.sessionIds.includes(sessionId)) await this.host.detachPreviousWorkspace(sessionId, this.id);`],
  ['table: () => this.requireTable(),', `table: () => this.requireTable(),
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
		},`],
];

module.exports = {
  description: 'repair duplicate workspace membership after session cwd changes',
  apply(runtimeRoot) {
    const file = path.join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-workspace/lib/index.js');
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
