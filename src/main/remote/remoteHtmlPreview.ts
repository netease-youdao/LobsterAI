import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

import { isWorkspaceEnvFileName } from '../../shared/artifactPreview/textFormats';
import type { RemoteOwner } from '../../shared/remote/constants';
import { REMOTE_ARTIFACT_MAX_BYTES, type RemoteFilePolicy, RemoteFileReason } from '../../shared/remote/files';
import { isBlockedStaticPath } from '../libs/htmlShare/htmlSharePackager';
import { captureRemoteFileSnapshot, type RemoteFileSnapshot, scanRemoteHtmlSnapshot, sealRemoteHtmlBundle } from './remoteFileSnapshots';

const basicTypes = new Set('css js json png jpg jpeg gif webp'.split(' '));
const extraTypes = new Set('svg bmp avif mjs woff woff2 ttf otf'.split(' '));
const maxMembers = 500;
const maxWatchBytes = 64 * 1024;
export interface HtmlPreviewWatch { names: string[]; signature: string; mode: number }
interface CaptureContext { cacheRoot: string; owner: RemoteOwner; assert(): void; access(file: string): { assertAllowed(): void } }

export function htmlBundleMode(name: string, policy: RemoteFilePolicy): number {
  if (isWorkspaceEnvFileName(name) || !/\.html?$/iu.test(name) || !policy.features.htmlPreviewBundle) return 0;
  return policy.artifactPreview?.version === '1' ? 2 : 1;
}

function validName(name: string): boolean {
  return name === name.normalize('NFC') && Buffer.byteLength(name) <= 1024
    && name.split('/').every(part => part.length > 0 && part === part.trim()
      && !part.startsWith('.') && !part.endsWith('.') && Buffer.byteLength(part) <= 255
      && !/[\\:<>"|?*\u0000-\u001f\u007f]/u.test(part) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part));
}

function relativePath(from: string, raw: string): string | null {
  const value = raw.trim();
  if (!value || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?)/iu.test(value)) return null;
  try {
    const rawPath = decodeURIComponent(value.split(/[?#]/u, 1)[0]);
    if (!rawPath || rawPath.includes('\\') || rawPath.startsWith('//')) return null;
    return path.posix.normalize(rawPath.startsWith('/') ? rawPath.slice(1) : path.posix.join(path.posix.dirname(from), rawPath));
  } catch { return null; }
}

// Browser fetch()/Worker()/inline CSS use the document base. ES module imports and external CSS use their file URL.
function documentBase(entry: string, href?: string): string | null {
  if (!href || /^[#?]/u.test(href.trim())) return entry;
  const base = relativePath(entry, href);
  if (base === null) return null;
  const file = /(?:\/|^\.{1,2})$/u.test(base) ? path.posix.join(base, entry) : base;
  return validName(file) ? file : null;
}

async function memberIdentity(root: string, name: string): Promise<string> {
  if (!validName(name)) throw new Error(RemoteFileReason.Source);
  const file = path.join(root, name);
  try {
    // Reject symlink components, including when a previously absent member becomes available.
    if (await fs.promises.realpath(file) !== file) return 'unavailable';
    const stat = await fs.promises.lstat(file);
    return stat.isFile() && stat.nlink === 1 ? [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':') : 'unavailable';
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code || '')) return 'unavailable';
    throw error;
  }
}

function watchSignature(stamps: Map<string, string>): string {
  const hash = createHash('sha256');
  for (const name of [...stamps.keys()].sort()) hash.update(name).update('\0').update(stamps.get(name)!).update('\0');
  return hash.digest('hex');
}

export async function htmlWatchSignature(entry: string, names: string[]): Promise<string> {
  const root = await fs.promises.realpath(path.dirname(entry));
  const stamps = new Map<string, string>();
  for (const name of names) stamps.set(name, await memberIdentity(root, name));
  return watchSignature(stamps);
}

function consistentCase(name: string, seen: Map<string, string>): boolean {
  let prefix = '';
  for (const part of name.split('/')) {
    prefix += (prefix ? '/' : '') + part;
    const folded = prefix.toLowerCase(), previous = seen.get(folded);
    if (previous && previous !== prefix) return false;
    seen.set(folded, prefix);
  }
  return true;
}

/** Capture only statically embedded dependencies from this entry and its immutable members. */
export async function captureHtmlPreview(entry: string, fileName: string, snapshot: RemoteFileSnapshot,
  policy: RemoteFilePolicy, context: CaptureContext): Promise<{ watch: HtmlPreviewWatch; bundle?: RemoteFileSnapshot }> {
  const root = await fs.promises.realpath(path.dirname(entry));
  const extension = path.extname(fileName).slice(1).toLowerCase();
  const rule = policy.types.find(type => type.extensions.includes(extension));
  const mode = htmlBundleMode(fileName, policy);
  const budget = Math.min(Number(rule?.maxFileBytes) || 0, mode === 2 ? REMOTE_ARTIFACT_MAX_BYTES : 30 * 1024 * 1024);
  const stamps = new Map<string, string>();
  const files = new Map<string, RemoteFileSnapshot>([[fileName, snapshot]]);
  const names = new Set([fileName]);
  const caseNames = new Map([[fileName.toLowerCase(), fileName]]);
  const leases: Array<() => void> = [];
  const assert = (): void => { context.assert(); for (const allowed of leases) allowed(); };
  let total = Number(snapshot.sizeBytes), watchBytes = 0, base: string | null = fileName;
  let complete = validName(fileName) && !fileName.includes('/') && total <= budget && mode > 0;
  const pending = [fileName];
  const isMedia = (name: string): boolean => /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico|woff2?|ttf|otf)$/iu.test(name);
  let omittedOptional = false;
  function omit(name: string): void {
    if (isMedia(name)) omittedOptional = true;
    else complete = false;
  }
  try {
    while (pending.length) {
      const name = pending.shift()!;
      if (!complete && (name === fileName || watchBytes > maxWatchBytes)) break;
      context.assert();
      let member = snapshot;
      if (name !== fileName) {
        const source = path.join(root, name);
        let lease: ReturnType<CaptureContext['access']>;
        try { lease = context.access(source); lease.assertAllowed(); } catch { context.assert(); complete = false; continue; }
        const stamp = await memberIdentity(root, name);
        stamps.set(name, stamp);
        if (stamp === 'unavailable') { omit(name); continue; }
        const size = (await fs.promises.stat(source)).size;
        if (size < 1 || total + size > budget) { omit(name); continue; }
        leases.push(() => lease.assertAllowed());
        const authorized = (): void => { context.assert(); lease.assertAllowed(); };
        member = await captureRemoteFileSnapshot(source, context.cacheRoot, context.owner, budget - total, authorized, false, true);
        files.set(name, member);
        if (member.identity !== stamp || await memberIdentity(root, name) !== stamp) throw new Error(RemoteFileReason.Source);
        total += Number(member.sizeBytes);
      }
      if (!/\.(?:html?|css|m?js|svg)$/iu.test(name)) continue;
      const refs = await scanRemoteHtmlSnapshot(name, member, assert);
      if (!refs) { complete = false; continue; }
      if (name === fileName) base = documentBase(fileName, refs.baseHref);
      for (const [from, references] of [[name, refs.fileReferences], [base, refs.documentReferences]] as const) {
        for (const reference of references) {
          const raw = reference.trim();
          if (!raw || /^(?:#|\?|data:)/iu.test(raw)) continue;
          if (/^(?:https?:)?\/\//iu.test(raw)) {
            const urlPath = raw.split(/[?#]/u, 1)[0];
            if (/\.css$/iu.test(urlPath)) omittedOptional = true;
            else omit(urlPath);
            continue;
          }
          const resolved = from === null ? null : relativePath(from, reference);
          if (!resolved || !validName(resolved) || isBlockedStaticPath(root, path.join(root, resolved))) { complete = false; continue; }
          if (names.has(resolved)) continue;
          const ext = path.extname(resolved).slice(1).toLowerCase();
          if (!basicTypes.has(ext) && !(mode === 2 && extraTypes.has(ext))) { omit(resolved); continue; }
          if (names.size === maxMembers || !consistentCase(resolved, caseNames)) { complete = false; break; }
          watchBytes += Buffer.byteLength(resolved);
          if (watchBytes > maxWatchBytes) { complete = false; break; }
          names.add(resolved);
          // Discover imports and script dependencies before spending the budget on media.
          if (isMedia(resolved)) pending.push(resolved);
          else pending.unshift(resolved);
        }
      }
    }
    const watch = { names: [...stamps.keys()].sort(), signature: watchSignature(stamps), mode };
    const hasStyles = [...files.keys()].some(name => /\.css$/iu.test(name));
    if (!complete || files.size < 2 || (omittedOptional && !hasStyles)) return { watch };
    assert();
    const entries = [...files.keys()].sort().map(name => ({ name, snapshot: files.get(name)! }));
    let bundle = await sealRemoteHtmlBundle(context.cacheRoot, context.owner, entries, budget, assert);
    if (!bundle && hasStyles) {
      // ZIP headers can push otherwise fitting snapshots over the limit.
      const required = entries.filter(entry => !isMedia(entry.name));
      if (required.length < entries.length) {
        bundle = await sealRemoteHtmlBundle(context.cacheRoot, context.owner, required, budget, assert);
      }
    }
    if (!bundle) return { watch };
    try {
      if (await htmlWatchSignature(entry, watch.names) !== watch.signature) throw new Error(RemoteFileReason.Source);
      assert();
      return { watch, bundle };
    } catch (error) { await fs.promises.rm(bundle.path, { force: true }); throw error; }
  } finally {
    files.delete(fileName);
    await Promise.all([...files.values()].map(file => fs.promises.rm(file.path, { force: true })));
  }
}
