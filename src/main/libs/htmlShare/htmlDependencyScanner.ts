import { load } from 'cheerio';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { scanReferencesForFile } from './htmlStaticReferences.cjs';

export interface HtmlDependencyScanOptions {
  allowedRoot: string;
  isAllowedFile: (filePath: string) => boolean;
  isBlockedPath: (filePath: string) => boolean;
  assertAccess?: (filePath: string) => void;
}

export interface HtmlDependencyScanResult {
  files: string[];
  missing: string[];
  blocked: string[];
}

function normalizeDisplayPath(rootDir: string, filePath: string): string {
  const relative = path.relative(rootDir, filePath);
  return (relative && !relative.startsWith('..') && !path.isAbsolute(relative)
    ? relative
    : filePath
  ).split(path.sep).join('/');
}

function isRemoteOrSpecialReference(value: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|data:|mailto:|tel:|javascript:)/i.test(value.trim());
}

function stripReferenceQuery(value: string): string {
  return value.split(/[?#]/, 1)[0] ?? '';
}

function isScannableFile(filePath: string): boolean {
  return /\.(?:html?|css|mjs|cjs|js|svg)$/i.test(filePath);
}

function resolveReference(
  allowedRoot: string,
  fromFile: string,
  reference: string,
): { resolvedPath?: string; blocked?: string } {
  const trimmed = reference.trim();
  if (!trimmed) return {};
  if (/^file:/i.test(trimmed)) {
    try {
      return { resolvedPath: path.resolve(fileURLToPath(trimmed)) };
    } catch {
      return { blocked: trimmed };
    }
  }
  if (isRemoteOrSpecialReference(trimmed)) return {};

  const cleanReference = stripReferenceQuery(trimmed);
  if (!cleanReference) return {};

  const baseDir = cleanReference.startsWith('/') ? allowedRoot : path.dirname(fromFile);
  const resolvedPath = path.resolve(baseDir, cleanReference.replace(/^\/+/, ''));
  const relative = path.relative(allowedRoot, resolvedPath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return { blocked: cleanReference };
  }

  return { resolvedPath };
}

async function addReferencedFile(
  filePath: string,
  options: HtmlDependencyScanOptions,
  pending: string[],
  files: Set<string>,
  missing: Set<string>,
  blocked: Set<string>,
): Promise<void> {
  if (options.isBlockedPath(filePath) || !options.isAllowedFile(filePath)) {
    blocked.add(normalizeDisplayPath(options.allowedRoot, filePath));
    return;
  }

  try {
    const stat = await fs.promises.lstat(filePath);
    if (stat.isSymbolicLink()) {
      blocked.add(normalizeDisplayPath(options.allowedRoot, filePath));
      return;
    }
    if (!stat.isFile()) {
      missing.add(normalizeDisplayPath(options.allowedRoot, filePath));
      return;
    }
  } catch {
    missing.add(normalizeDisplayPath(options.allowedRoot, filePath));
    return;
  }

  if (files.has(filePath)) return;
  options.assertAccess?.(filePath);
  files.add(filePath);
  if (isScannableFile(filePath)) pending.push(filePath);
}

export async function scanHtmlDependencies(
  entryFilePath: string,
  options: HtmlDependencyScanOptions,
): Promise<HtmlDependencyScanResult> {
  const resolvedEntry = path.resolve(entryFilePath);
  const resolvedAllowedRoot = path.resolve(options.allowedRoot);
  const scanOptions = { ...options, allowedRoot: resolvedAllowedRoot };
  const pending: string[] = [];
  const files = new Set<string>();
  const visited = new Set<string>();
  const missing = new Set<string>();
  const blocked = new Set<string>();

  await addReferencedFile(resolvedEntry, scanOptions, pending, files, missing, blocked);

  while (pending.length) {
    const filePath = pending.shift()!;
    if (visited.has(filePath)) continue;
    visited.add(filePath);

    let content = '';
    scanOptions.assertAccess?.(filePath);
    try {
      content = await fs.promises.readFile(filePath, 'utf8');
    } catch {
      missing.add(normalizeDisplayPath(resolvedAllowedRoot, filePath));
      continue;
    }
    scanOptions.assertAccess?.(filePath);

    for (const reference of scanReferencesForFile(filePath, content, load)) {
      const resolved = resolveReference(resolvedAllowedRoot, filePath, reference);
      if (resolved.blocked) {
        blocked.add(resolved.blocked);
        continue;
      }
      if (!resolved.resolvedPath) continue;
      await addReferencedFile(resolved.resolvedPath, scanOptions, pending, files, missing, blocked);
    }
  }

  return {
    files: Array.from(files).sort((a, b) => a.localeCompare(b)),
    missing: Array.from(missing).sort(),
    blocked: Array.from(blocked).sort(),
  };
}
