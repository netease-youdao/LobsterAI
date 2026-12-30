import { createHash } from 'crypto';
import extractZip from 'extract-zip';
import fs from 'fs';
import path from 'path';
import { parse } from 'yaml';

import type { TeamSkill } from '../../shared/enterpriseAccount/skillPolicy';
import { scanSkillSecurity } from '../libs/skillSecurity/skillSecurityScanner';

const maxZip = 10 * 1024 * 1024;
const manifest = 'SKILL.md';
export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

export async function readTeamArchive(response: Response): Promise<Buffer> {
  if (!response.ok || !response.body || response.headers.get('content-type')?.includes('json')
      || Number(response.headers.get('content-length')) > maxZip) {
    await response.body?.cancel();
    throw new Error('Team package unavailable');
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxZip) {
      await reader.cancel();
      throw new Error('Oversized team package');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

// A fresh staging root is never passed to DSH. Only the verified skill directory is promoted.
export async function prepareTeamArchive(root: string, file: string, skill: TeamSkill) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > maxZip || digest(fs.readFileSync(file)) !== skill.sha256) {
    throw new Error('Team package integrity check failed');
  }
  let bytes = 0;
  const paths = new Set<string>();
  const manifests: string[] = [];
  await extractZip(file, {
    dir: root,
    onEntry(entry) {
      const name = entry.fileName.replace(/\/$/, '');
      const parts = name.split('/');
      const key = name.normalize('NFC').toLowerCase();
      bytes += entry.uncompressedSize;
      if (paths.size >= 2000 || bytes > 50 * 1024 * 1024 || paths.has(key)
          || (entry.externalFileAttributes >>> 16 & 0xf000) === 0xa000
          || parts.some(p => !p || p === '.' || p === '..' || /[:\\]/.test(p))) {
        throw new Error('Invalid team package entry');
      }
      paths.add(key);
      if (parts[0] !== '__MACOSX' && parts.at(-1) === manifest) {
        if (parts.length > 2 || entry.uncompressedSize > 256 * 1024) throw new Error('Invalid manifest');
        manifests.push(name);
      }
    },
  });
  if (manifests.length !== 1) throw new Error('Expected one manifest');
  const skillFile = path.join(root, manifests[0]);
  const text = fs.readFileSync(skillFile, 'utf8');
  const header = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const name = header && parse(header[1], { maxAliasCount: 0, schema: 'failsafe' })?.name;
  if (typeof name !== 'string' || name.trim() !== skill.id) {
    throw new Error('Team skill identity mismatch');
  }
  const dir = path.dirname(skillFile);
  const report = await scanSkillSecurity(dir);
  return { dir, report };
}
