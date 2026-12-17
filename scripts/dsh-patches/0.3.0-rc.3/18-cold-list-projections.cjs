'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 0.3 only checkpoints live sessions. A read handle also folds in-memory
// interruption closers. Never persist those or replace unrelated cache rows.
module.exports = {
  description: 'checkpoint list metadata from a verified, read-only stored session',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-session-projection-cache/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    const anchor = '\tasync write(session) {';
    const method = `\tasync warmColdListProjections(data, keys) {
		const { header, inheritedEventCount, persistedEventCount } = data;
		if (this.ctx.sessions.get(header.id) || persistedEventCount !== data.seq) return false;
		const snapshot = data.getStates(keys);
		const rows = { ...this.checkpointRowsFor(data) };
		for (const key of keys) {
			const meta = snapshot.meta[key];
			if (meta?.stateVersion === void 0 || meta.error || !Object.hasOwn(snapshot.states, key)) return false;
			if (meta.seq >= persistedEventCount || rows[key]?.seq > meta.seq) return false;
			rows[key] = { ver: meta.stateVersion, seq: meta.seq, val: snapshot.states[key] };
		}
		await this.put(header.id, identityOf(header, inheritedEventCount), rows);
		return true;
	}
`;
    if (source.includes(method)) return 'cold session list support already installed';
    if (source.split(anchor).length !== 2 || !source.includes('this.put(session.id, identityOf(session.header, session.inheritedEventCount), rows)')) {
      throw new Error('Pinned DSH projection checkpoint writer changed');
    }
    fs.writeFileSync(file, source.replace(anchor, () => method + anchor));
    return 'cold session list checkpoints installed';
  },
};
