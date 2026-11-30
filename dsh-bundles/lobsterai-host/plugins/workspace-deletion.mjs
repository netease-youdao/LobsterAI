import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

// Only literal rm operands: approval of a displayed path must never approve shell expansion.
export function workspaceDeletion(command, workdir) {
  if (typeof command !== 'string' || command.length > 4096 || !path.isAbsolute(workdir ?? '')) return;
  const parts = command.split(/ +/u).filter(Boolean);
  if (!['rm', '/bin/rm'].includes(parts.shift())) return;
  const targets = [];
  let recursive = false;
  let operands = false;
  for (const part of parts) {
    if (!operands && part === '--') { operands = true; continue; }
    if (!operands && /^-[rfv]+$/u.test(part)) { recursive ||= part.includes('r'); continue; }
    operands = true;
    if (/[^\p{L}\p{N}_.\-/]/u.test(part) || part.startsWith('-') || path.isAbsolute(part)
      || part.split('/').includes('..') || part.endsWith('/') || part.endsWith('/.')) return;
    const target = path.normalize(part);
    if (target === '.' || targets.length >= 32) return;
    targets.push(target);
  }
  if (!targets.length) return;
  const identity = (file) => {
    const stat = lstatSync(file, { bigint: true });
    return [stat.dev, stat.ino, stat.birthtimeNs, stat.mode].map(String);
  };
  try {
    const root = realpathSync(workdir);
    const identities = [identity(root)];
    for (const target of targets) {
      const file = path.join(root, target);
      const parent = path.dirname(file);
      if (realpathSync(parent) !== parent) return;
      identities.push(identity(parent));
      try {
        identities.push(identity(file));
      } catch (error) {
        // Bind a missing operand as well: an intervening creation needs a new decision.
        if (error.code !== 'ENOENT') throw error;
        identities.push(null);
      }
    }
    return { targets, recursive, fingerprint: createHash('sha256').update(JSON.stringify([command, root, identities])).digest('hex') };
  } catch { return; }
}
