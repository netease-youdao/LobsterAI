import fs from 'fs';
import os from 'os';
import path from 'path';
import { pipeline } from 'stream/promises';

import type { RemoteOwner } from '../../shared/remote/constants';
import { type RemoteFilePolicy, RemoteFileReason } from '../../shared/remote/files';
import { remoteFileDiagnostic } from './remoteFileDiagnostics';
import { RemoteFileRequestError } from './remoteFileRetry';
import { captureRemoteFileSnapshot, type RemoteFileSnapshot } from './remoteFileSnapshots';

/** Resolve embedded local resources from the exact bytes used to create the archive. */
export async function captureHtmlPreview(entry: string, original: RemoteFileSnapshot, policy: RemoteFilePolicy,
  cache: string, owner: RemoteOwner, assert: () => void, access: (file: string) => { assertAllowed(): void }): Promise<RemoteFileSnapshot | undefined> {
  if (!policy.features.htmlPreviewBundle || !/\.html?$/i.test(entry)) return;
  try {
    return await captureBundle(entry, original, policy, cache, owner, assert, access);
  } catch (error) {
    if (error instanceof RemoteFileRequestError) throw error;
    // A missing or unsupported dependency must not discard the independently verified original.
    assert();
    remoteFileDiagnostic('html_preview_original_only', { reason: 'BUNDLE_CAPTURE_FAILED' });
    return undefined;
  }
}

async function captureBundle(entry: string, original: RemoteFileSnapshot, policy: RemoteFilePolicy,
  cache: string, owner: RemoteOwner, assert: () => void, access: (file: string) => { assertAllowed(): void }): Promise<RemoteFileSnapshot | undefined> {
  const rule = policy.types.find(type => type.artifactAutoSync && type.extensions.includes(path.extname(entry).slice(1).toLowerCase()));
  if (!rule) return;
  const { scanReferencesForFile } = await import('../libs/htmlShare/htmlDependencyScanner');
  const limit = Math.min(Number(rule.maxFileBytes), 30 * 1024 * 1024);
  const root = path.dirname(entry);
  const files = new Map<string, Buffer>();
  const queue = new Set([entry]);
  const names = new Set<string>();
  let total = 0;
  for (const file of queue) {
    assert();
    const relative = path.relative(root, file).split(path.sep).join('/');
    const name = relative.normalize('NFC');
    if (names.has(name.toLowerCase()) || name.split('/').some(part => !part || part.startsWith('.') || ['node_modules', 'memory', 'coverage'].includes(part.toLowerCase()))
      || /[\\:\x00-\x1f]/u.test(name)) throw new Error(RemoteFileReason.Source);
    names.add(name.toLowerCase());
    let data: Buffer;
    if (file === entry) {
      data = await fs.promises.readFile(original.path);
    } else {
      const lease = access(file);
      const check = (): void => { assert(); lease.assertAllowed(); };
      check();
      const snapshot = await captureRemoteFileSnapshot(file, cache, owner, limit - total, check, true);
      try {
        check();
        if (await fs.promises.realpath(file) !== file) throw new Error(RemoteFileReason.Source);
        data = await fs.promises.readFile(snapshot.path);
        check();
      } finally { await fs.promises.rm(snapshot.path, { force: true }); }
    }
    total += data.length;
    if (total > limit) throw new Error(RemoteFileReason.Size);
    files.set(name, data);
    if (!/\.(?:html?|css|js)$/i.test(file)) continue;
    for (const ref of scanReferencesForFile(file, data.toString('utf8'), true)) {
      if (/^(?:https?:|data:|blob:|\/\/|#)/i.test(ref)) continue;
      const raw = ref.split(/[?#]/, 1)[0];
      if (!raw) continue;
      const target = decodeURIComponent(raw);
      if (/^[a-z][a-z0-9+.-]*:|^[\/\\]|\\/i.test(target)) throw new Error(RemoteFileReason.Source);
      const next = path.resolve(path.dirname(file), target);
      const rel = path.relative(root, next);
      if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)
        || !/\.(?:css|js|json|png|jpe?g|gif|webp)$/i.test(next)) throw new Error(RemoteFileReason.Type);
      queue.add(next);
      if (queue.size > 500) throw new Error(RemoteFileReason.Size);
    }
  }
  if (files.size === 1) return;
  const temp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'remote-html-'));
  try {
    const target = path.join(temp, 'preview.zip');
    const { ZipFile } = await import('yazl');
    const zip = new ZipFile();
    for (const name of [...files.keys()].sort()) zip.addBuffer(files.get(name)!, name, { mtime: new Date(2000, 0, 1), forceDosTimestamp: true, mode: 0o100644 });
    const write = pipeline(zip.outputStream, fs.createWriteStream(target, { mode: 0o600 }));
    zip.end();
    await write;
    return await captureRemoteFileSnapshot(target, cache, owner, limit, assert);
  } finally { await fs.promises.rm(temp, { recursive: true, force: true }); }
}
