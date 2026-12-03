// Keep the encrypted bytes that were actually uploaded. iLink download tickets
// for bot-sent images can return HTTP 400 when a phone quotes them later.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 64;
const digest = value => createHash('sha256').update(value).digest('hex');

export class WeixinSentImages {
  constructor(account) {
    this.directory = process.env.DSH_HOME && account
      ? path.join(process.env.DSH_HOME, 'channel-state', 'weixin-sent-images', digest(account))
      : null;
  }

  file(peer, key) {
    return path.join(this.directory, digest(JSON.stringify([peer, key.toString('hex')])));
  }

  async read(peer, key) {
    if (!this.directory || !peer) return null;
    try {
      return await readFile(this.file(peer, key));
    } catch {
      return null;
    }
  }

  async remember(peer, key, encrypted) {
    if (!this.directory || !peer) return;
    const file = this.file(peer, key);
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await writeFile(temp, encrypted, { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
      const names = (await readdir(this.directory)).filter(name => /^[a-f0-9]{64}$/.test(name));
      const entries = await Promise.all(names.map(async name => {
        const target = path.join(this.directory, name);
        const info = await stat(target).catch(() => null);
        return info && { target, size: info.size, time: info.mtimeMs };
      }));
      let bytes = 0;
      const oldest = entries.filter(Boolean).sort((a, b) => b.time - a.time).filter((entry, index) => {
        bytes += entry.size;
        return index >= MAX_FILES || bytes > MAX_BYTES;
      });
      await Promise.all(oldest.map(entry => rm(entry.target, { force: true })));
    } catch (error) {
      console.warn('[WeixinChannelDriver] Cannot cache sent image:', error.code ?? error.name);
    } finally {
      await rm(temp, { force: true }).catch(() => {});
    }
  }
}
