import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

import { JSON_SCHEMA, load } from 'js-yaml';

import { type DesktopPlugin, type DesktopPluginList, DesktopPluginSource } from '../../../shared/dshEngine/desktopPlugins';
import { readInstalledProfilePlugins, validatePluginInstallSpecifier, validatePluginPackageName } from './pluginOperations';

const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const version = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/;
const github = /^github:([a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*)(?:#([a-f0-9]{40}))?$/i;
const tarball = /^https:\/\/codeload\.github\.com\/([^/]+\/[^/]+)\/tar\.gz\/([a-f0-9]{40})$/i;
const isRecord = (item: unknown): item is Record<string, unknown> =>
  !!item && typeof item === 'object' && !Array.isArray(item);
const validVersion = (text: unknown): text is string =>
  typeof text === 'string' && text.length <= 96 && version.test(text);

async function readText(file: string, limit = 512 * 1024): Promise<string> {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid plugin metadata');
  return readFile(file, 'utf8');
}

async function readLock(dir: string): Promise<Record<string, unknown>> {
  try {
    const data = load(await readText(path.join(dir, 'pnpm-lock.yaml'), 2 * 1024 * 1024), { schema: JSON_SCHEMA });
    if (!isRecord(data) || !isRecord(data.importers)) return {};
    const root = data.importers['.'];
    if (!isRecord(root)) return {};
    return {
      ...(isRecord(root.optionalDependencies) && root.optionalDependencies),
      ...(isRecord(root.dependencies) && root.dependencies),
    };
  } catch {
    return {};
  }
}

// The standalone profile is an index, never a source of code, configuration or
// credentials. Do not dereference local links. The user picks a directory explicitly.
async function describePlugin(
  dir: string, plugin: DesktopPlugin, spec: string, locked: unknown,
): Promise<DesktopPlugin> {
  if (/^(?:link|file):/.test(spec)) return { ...plugin, source: DesktopPluginSource.Directory };
  if (!isRecord(locked) || locked.specifier !== spec || typeof locked.version !== 'string') return plugin;
  const resolved = locked.version.split('(', 1)[0];
  const modules = path.join(dir, 'node_modules');
  const root = await realpath(path.join(modules, plugin.name));
  if (!root.startsWith(modules + path.sep)) return plugin;
  const pkg: unknown = JSON.parse(await readText(path.join(root, 'package.json')));
  if (!isRecord(pkg) || pkg.name !== plugin.name || !validVersion(pkg.version)
    || !isRecord(pkg.dsh) || !isRecord(pkg.dsh.bundle)) return plugin;
  const declaration = pkg.dsh.compatibility;
  const metadata = {
    ...plugin, version: pkg.version,
    ...(isRecord(declaration) && validVersion(declaration.dsh) ? { declaredDsh: declaration.dsh } : {}),
  };
  const repo = github.exec(spec);
  const commit = tarball.exec(resolved);
  if (repo && commit && repo[1].toLowerCase() === commit[1].toLowerCase() && (!repo[2] || repo[2] === commit[2])) {
    return { ...metadata, source: DesktopPluginSource.GitHub, spec: `github:${repo[1]}#${commit[2]}` };
  }
  if (validVersion(spec.replace(/^[~^]/, '')) && resolved === pkg.version) {
    return { ...metadata, source: DesktopPluginSource.Registry, spec: `${plugin.name}@${pkg.version}` };
  }
  return metadata;
}

export async function readDesktopPlugins(home: string, profileDir: string): Promise<DesktopPluginList> {
  const plugins: DesktopPlugin[] = [];
  try {
    const dir = await realpath(path.join(home, '.dsh', 'profiles', 'desktop'));
    const pkg: unknown = JSON.parse(await readText(path.join(dir, 'package.json')));
    if (!isRecord(pkg)) return { ok: false, plugins };
    const installed = new Set(readInstalledProfilePlugins(profileDir).map(item => item.name));
    const lock = await readLock(dir);
    const deps = {
      ...(isRecord(pkg.optionalDependencies) && pkg.optionalDependencies),
      ...(isRecord(pkg.dependencies) && pkg.dependencies),
    };
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec !== 'string' || name.length > 214 || !packageName.test(name)
        || validatePluginPackageName(name) !== name || name.startsWith('@deepseek-ai/')) continue;
      const entry = { name, installed: installed.has(name), source: DesktopPluginSource.Unknown };
      plugins.push(await describePlugin(dir, entry, spec, lock[name]).catch(() => entry));
    }
    return { ok: true, plugins: plugins.sort((a, b) => Number(a.installed) - Number(b.installed)) };
  } catch (error) {
    return { ok: (error as NodeJS.ErrnoException).code === 'ENOENT', plugins: [] };
  }
}

export async function matchesDesktopPlugin(
  home: string, profileDir: string, name: string, spec: string,
): Promise<boolean> {
  const { plugins } = await readDesktopPlugins(home, profileDir);
  const plugin = plugins.find(entry => entry.name === name);
  if (!plugin || plugin.installed || !validatePluginInstallSpecifier(spec)) return false;
  if (plugin.source !== DesktopPluginSource.Directory) return plugin.spec === spec;
  if (!path.isAbsolute(spec)) return false;
  try {
    const pkg: unknown = JSON.parse(await readText(path.join(spec, 'package.json')));
    return isRecord(pkg) && pkg.name === name && isRecord(pkg.dsh) && isRecord(pkg.dsh.bundle);
  } catch {
    return false;
  }
}
