import fs from 'fs';
import path from 'path';

import {
  RUST_SIDECAR_RESOURCE_DIR,
  RustSidecarBinaryName,
  RustSidecarEnvVar,
} from './constants';

export interface ResolveRustBinaryOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  resourcesPath?: string;
  projectRoot?: string;
  moduleDir?: string;
  cwd?: string;
  isPackaged?: boolean;
}

export function isPackagedElectronRuntime(
  proc: NodeJS.Process & { defaultApp?: boolean; resourcesPath?: string } = process,
): boolean {
  return Boolean(proc.versions?.electron && !proc.defaultApp && proc.resourcesPath);
}

export function resolveRustTargetId(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  if (platform === 'darwin') {
    return arch === 'x64' ? 'mac-x64' : 'mac-arm64';
  }
  if (platform === 'win32') {
    return arch === 'x64' ? 'win-x64' : null;
  }
  if (platform === 'linux') {
    return arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
  }
  return null;
}

export function rustExecutableName(
  baseName: RustSidecarBinaryName,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'win32' ? `${baseName}.exe` : baseName;
}

function isUsableExecutable(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile() || stat.size <= 0) return false;
    if (process.platform !== 'win32') {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function listRustBinaryCandidates(
  baseName: RustSidecarBinaryName,
  options: ResolveRustBinaryOptions = {},
): string[] {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const exe = rustExecutableName(baseName, platform);
  const packaged = options.isPackaged ?? isPackagedElectronRuntime();
  const resourcesPath = options.resourcesPath
    ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;

  // In packaged production apps, lock binary resolution strictly to the signed
  // application resources directory: never honor env overrides, cwd, or dev trees.
  if (packaged) {
    if (!resourcesPath) return [];
    return [path.join(resourcesPath, RUST_SIDECAR_RESOURCE_DIR, exe)];
  }

  const candidates: string[] = [];
  const overrideEnvKey = baseName === RustSidecarBinaryName.FileSnapshot
    ? RustSidecarEnvVar.FileSnapshotBinary
    : baseName === RustSidecarBinaryName.RemoteNet
      ? RustSidecarEnvVar.RemoteNetBinary
      : baseName === RustSidecarBinaryName.CompanionNative
        ? RustSidecarEnvVar.CompanionBinary
        : null;
  if (overrideEnvKey) {
    const override = env[overrideEnvKey]?.trim();
    if (override) candidates.push(path.resolve(override));
  }

  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, RUST_SIDECAR_RESOURCE_DIR, exe));
    candidates.push(path.join(resourcesPath, 'app.asar.unpacked', RUST_SIDECAR_RESOURCE_DIR, exe));
  }

  const moduleDir = options.moduleDir ?? __dirname;
  // Support both Vite-bundled main (`<repo>/dist-electron/main.js`, 1 level deep),
  // unbundled tsc/Vitest (`<repo>/src/main/libs/rustBridge`, 4 levels deep), and cwd.
  const projectRoots = options.projectRoot
    ? [path.resolve(options.projectRoot)]
    : [
      path.resolve(moduleDir, '..'),
      path.resolve(moduleDir, '../../../..'),
      options.cwd ?? process.cwd(),
    ];

  const targetId = resolveRustTargetId(platform, arch);
  for (const root of projectRoots) {
    if (targetId) {
      candidates.push(path.join(root, 'vendor', RUST_SIDECAR_RESOURCE_DIR, targetId, exe));
    }
    candidates.push(path.join(root, 'vendor', RUST_SIDECAR_RESOURCE_DIR, 'current', exe));
    candidates.push(path.join(root, 'rust', 'target', 'release', exe));
    candidates.push(path.join(root, 'rust', 'target', 'debug', exe));
  }

  return [...new Set(candidates)];
}

export function resolveRustSidecarBinary(
  baseName: RustSidecarBinaryName,
  options: ResolveRustBinaryOptions = {},
): string | null {
  for (const candidate of listRustBinaryCandidates(baseName, options)) {
    if (isUsableExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}
