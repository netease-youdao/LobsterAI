import { spawnSync } from 'child_process';
import fs from 'fs';
import { syncBuiltinESMExports } from 'module';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  DSH_BASE_BUNDLE_NAME,
  DSH_CHANNELS_BUNDLE_NAME,
  DSH_HOST_BUNDLE_NAME,
  DSH_PDF_PLUGIN_NAME,
  DSH_PROFILE_NAME,
  DSH_WEB_APP_BUNDLE_NAME,
} from '../../../shared/dshEngine/hostConstants';
import {
  buildIsolatedDshBaseEnv,
  buildIsolatedPnpmCacheEnv,
  ensureAppOwnedProfile,
  ensureDshLauncher,
  mergeAppOwnedProfileManifest,
  prepareDshLaunchEntry,
  resolveBundledPnpmEntry,
  resolveDshLauncherPath,
  writeDshCliShim,
} from './dshProfileManager';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-dsh-profile-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('mergeAppOwnedProfileManifest', () => {
  test('initializes core bundle order and links host bundle', () => {
    const result = mergeAppOwnedProfileManifest(null, {
      hostBundleDir: '/opt/lobsterai/dsh-bundles/lobsterai-host',
    });

    expect(result.bundles).toEqual([
      DSH_BASE_BUNDLE_NAME,
      DSH_WEB_APP_BUNDLE_NAME,
      DSH_HOST_BUNDLE_NAME,
    ]);
    expect(result.preservedUserBundles).toEqual([]);
    expect(result.manifest.dependencies?.[DSH_HOST_BUNDLE_NAME]).toMatch(/^file:/);
    expect(result.manifest.dependencies?.[DSH_CHANNELS_BUNDLE_NAME]).toBeUndefined();
  });

  test('preserves user-installed bundles and dependencies across upgrades', () => {
    const existing = {
      name: 'lobsterai-dsh-profile',
      private: true,
      dependencies: {
        '@lobsterai/dsh-bundle': 'file:///old/path',
        '@xmanrui/dsh-im': '1.2.0',
        '@deepseek-ai/dsh-subagent-claude-code': '0.2.2-rc.5',
      },
      dsh: {
        profile: {
          bundles: [
            DSH_BASE_BUNDLE_NAME,
            '@xmanrui/dsh-im',
            DSH_WEB_APP_BUNDLE_NAME,
            '@deepseek-ai/dsh-experimental-agent-team-profile',
            '@deepseek-ai/dsh-subagent-claude-code',
          ],
        },
      },
    };

    const result = mergeAppOwnedProfileManifest(existing, {
      hostBundleDir: '/new/lobsterai/dsh-bundles/lobsterai-host',
      channelsBundleDir: '/new/lobsterai/dsh-bundles/lobsterai-channels',
    });

    expect(result.bundles).toEqual([
      DSH_BASE_BUNDLE_NAME,
      DSH_WEB_APP_BUNDLE_NAME,
      DSH_HOST_BUNDLE_NAME,
      DSH_CHANNELS_BUNDLE_NAME,
      '@xmanrui/dsh-im',
      '@deepseek-ai/dsh-experimental-agent-team-profile',
      '@deepseek-ai/dsh-subagent-claude-code',
    ]);
    expect(result.preservedUserBundles).toEqual([
      '@xmanrui/dsh-im',
      '@deepseek-ai/dsh-experimental-agent-team-profile',
      '@deepseek-ai/dsh-subagent-claude-code',
    ]);
    expect(result.manifest.dependencies?.['@xmanrui/dsh-im']).toBe('1.2.0');
    expect(result.manifest.dependencies?.[DSH_HOST_BUNDLE_NAME]).toContain('/new/lobsterai/dsh-bundles/lobsterai-host');
    expect(result.manifest.dependencies?.[DSH_CHANNELS_BUNDLE_NAME]).toContain('/new/lobsterai/dsh-bundles/lobsterai-channels');
  });

  test('prunes stale legacy app-seeded file: plugins while preserving valid or user-installed plugins', () => {
    const existing = {
      name: 'lobsterai-dsh-profile',
      private: true,
      type: 'module',
      dependencies: {
        [DSH_HOST_BUNDLE_NAME]: 'file:/app/dsh-bundles/lobsterai-host',
        [DSH_PDF_PLUGIN_NAME]: 'file:/missing/dsh-bundles/dsh-darkline-pdf',
        'dsh-valid-local': 'file:/existing/local/plugin',
        'dsh-registry-plugin': '^1.0.0',
      },
      dsh: {
        profile: {
          bundles: [
            DSH_BASE_BUNDLE_NAME,
            DSH_WEB_APP_BUNDLE_NAME,
            DSH_HOST_BUNDLE_NAME,
            DSH_PDF_PLUGIN_NAME,
            'dsh-valid-local',
            'dsh-registry-plugin',
          ],
        },
        seededPlugins: [DSH_PDF_PLUGIN_NAME, 'dsh-registry-plugin'],
      },
    };

    const merged = mergeAppOwnedProfileManifest(existing, {
      hostBundleDir: '/app/dsh-bundles/lobsterai-host',
      isSeededFileTargetMissing: (localPath) => localPath.startsWith('/missing/'),
    });

    expect(merged.prunedSeededPlugins).toEqual([DSH_PDF_PLUGIN_NAME]);
    expect(merged.bundles).not.toContain(DSH_PDF_PLUGIN_NAME);
    expect(merged.manifest.dependencies?.[DSH_PDF_PLUGIN_NAME]).toBeUndefined();
    expect(merged.bundles).toContain('dsh-valid-local');
    expect(merged.bundles).toContain('dsh-registry-plugin');
    expect(merged.manifest.dependencies?.['dsh-registry-plugin']).toBe('^1.0.0');
    expect(merged.manifest.dsh?.seededPlugins).toEqual(['dsh-registry-plugin']);
  });
});

describe('ensureAppOwnedProfile stale seeded link cleanup', () => {
  test('removes dangling symlink and manifest entry for a missing legacy seeded plugin', () => {
    const root = createTempDir();
    const profileDir = path.join(root, 'profile');
    const hostBundleDir = path.join(root, 'host');
    fs.mkdirSync(hostBundleDir, { recursive: true });
    fs.mkdirSync(path.join(profileDir, 'node_modules'), { recursive: true });

    const missingTarget = path.join(root, 'removed', 'dsh-bundles', DSH_PDF_PLUGIN_NAME);
    const danglingLink = path.join(profileDir, 'node_modules', DSH_PDF_PLUGIN_NAME);
    fs.symlinkSync(missingTarget, danglingLink, process.platform === 'win32' ? 'junction' : 'dir');

    const manifestPath = path.join(profileDir, 'package.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        name: 'lobsterai-dsh-profile',
        private: true,
        type: 'module',
        dependencies: {
          [DSH_HOST_BUNDLE_NAME]: `file:${hostBundleDir.replace(/\\/g, '/')}`,
          [DSH_PDF_PLUGIN_NAME]: `file:${missingTarget.replace(/\\/g, '/')}`,
        },
        dsh: {
          profile: {
            bundles: [
              DSH_BASE_BUNDLE_NAME,
              DSH_WEB_APP_BUNDLE_NAME,
              DSH_HOST_BUNDLE_NAME,
              DSH_PDF_PLUGIN_NAME,
            ],
          },
          seededPlugins: [DSH_PDF_PLUGIN_NAME],
        },
      }, null, 2),
    );

    const res = ensureAppOwnedProfile({ profileDir, hostBundleDir });
    expect(res.bundles).not.toContain(DSH_PDF_PLUGIN_NAME);
    expect(fs.lstatSync(danglingLink, { throwIfNoEntry: false })).toBeUndefined();

    const updated = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(updated.dependencies[DSH_PDF_PLUGIN_NAME]).toBeUndefined();
    expect(updated.dsh.seededPlugins).toBeUndefined();
  });
});

describe('ensureAppOwnedProfile', () => {
  test('repairs stale managed link spellings and keeps the native paths on subsequent launches', () => {
    const root = fs.realpathSync.native(createTempDir());
    const actual = path.join(root, 'TestUser');
    const alias = path.join(root, 'testuser');
    const profileDir = path.join(actual, 'profiles', DSH_PROFILE_NAME);
    const scope = path.join(profileDir, 'node_modules', '@lobsterai');
    const kind = process.platform === 'win32' ? 'junction' : 'dir';
    fs.mkdirSync(scope, { recursive: true });
    // Use an ancestor link on case-sensitive volumes to exercise the same upgrade.
    if (!fs.existsSync(alias)) fs.symlinkSync(actual, alias, kind);
    const hostBundleDir = path.join(alias, 'managed-bundles', 'host');
    const channelsBundleDir = path.join(alias, 'managed-bundles', 'channels');
    const bundles = [[DSH_HOST_BUNDLE_NAME, hostBundleDir], [DSH_CHANNELS_BUNDLE_NAME, channelsBundleDir]] as const;
    for (const [name, target] of bundles) {
      fs.mkdirSync(target, { recursive: true });
      fs.symlinkSync(target, path.join(profileDir, 'node_modules', name), kind);
    }
    const options = { profileDir, hostBundleDir, channelsBundleDir };
    const manifestPath = path.join(profileDir, 'package.json');
    const { manifest } = mergeAppOwnedProfileManifest(null, options);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

    ensureAppOwnedProfile(options);
    const { dependencies } = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const [name, target] of bundles) {
      const link = path.join(profileDir, 'node_modules', name);
      const canonical = fs.realpathSync.native(target);
      expect(dependencies[name]).toBe(`file:${canonical.replace(/\\/g, '/')}`);
      expect(fs.realpathSync(link)).toBe(canonical);
      expect(path.resolve(path.dirname(link), fs.readlinkSync(link))).toBe(canonical);
    }
    const symlink = vi.spyOn(fs, 'symlinkSync');
    syncBuiltinESMExports();
    ensureAppOwnedProfile(options);
    expect(symlink).not.toHaveBeenCalled();
  });

  test('avoids unnecessary writes and does not race an active DSH manifest writer', () => {
    const root = createTempDir();
    const profileDir = path.join(root, 'profile');
    const hostBundleDir = path.join(root, 'host');
    const { manifestPath } = ensureAppOwnedProfile({ profileDir, hostBundleDir });
    const before = fs.readFileSync(manifestPath);
    fs.writeFileSync(manifestPath + '.lock', process.pid + '\n');
    expect(() => ensureAppOwnedProfile({ profileDir, hostBundleDir })).not.toThrow();
    expect(() => ensureAppOwnedProfile({ profileDir, hostBundleDir: path.join(root, 'new') })).toThrow();
    expect(fs.readFileSync(manifestPath)).toEqual(before);
    expect(fs.readFileSync(manifestPath + '.lock', 'utf8')).toBe(process.pid + '\n');
  });

  test('switches both managed bundles to a new app directory and detaches optional channels', () => {
    const root = createTempDir();
    const profileDir = path.join(root, 'profile');
    const installs = ['first', 'second'].map((name) => {
      const hostBundleDir = path.join(root, name, 'host');
      const channelsBundleDir = path.join(root, name, 'channels');
      for (const dir of [hostBundleDir, channelsBundleDir]) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name }));
      }
      return { name, profileDir, hostBundleDir, channelsBundleDir };
    });

    ensureAppOwnedProfile(installs[0]);
    const remove = vi.spyOn(fs, 'rmSync');
    syncBuiltinESMExports();
    ensureAppOwnedProfile(installs[1]);
    for (const bundle of [DSH_HOST_BUNDLE_NAME, DSH_CHANNELS_BUNDLE_NAME]) {
      const manifest = path.join(profileDir, 'node_modules', bundle, 'package.json');
      expect(JSON.parse(fs.readFileSync(manifest, 'utf8'))).toEqual({ name: 'second' });
    }

    ensureAppOwnedProfile({ profileDir, hostBundleDir: installs[1].hostBundleDir });
    const channelsLink = path.join(profileDir, 'node_modules', DSH_CHANNELS_BUNDLE_NAME);
    expect(fs.lstatSync(channelsLink, { throwIfNoEntry: false })).toBeUndefined();
    // Plain Node can remove a junction recursively without revealing Electron's behavior.
    for (const bundle of [DSH_HOST_BUNDLE_NAME, DSH_CHANNELS_BUNDLE_NAME]) {
      expect(remove).not.toHaveBeenCalledWith(
        path.join(profileDir, 'node_modules', bundle), expect.objectContaining({ recursive: true }),
      );
    }
    for (const install of installs) {
      for (const dir of [install.hostBundleDir, install.channelsBundleDir]) {
        expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
          .toBe(JSON.stringify({ name: install.name }));
      }
    }
  });

  test('creates the manifest without an unused patch and preserves the first user edit', () => {
    const root = createTempDir();
    const profileDir = path.join(root, 'dsh-profile');
    const hostBundleDir = path.join(root, 'host-bundle');

    const first = ensureAppOwnedProfile({ profileDir, hostBundleDir });
    expect(fs.existsSync(first.manifestPath)).toBe(true);
    expect(fs.existsSync(first.patchPath)).toBe(false);

    const userPatch = '- id: custom-user-row\n  config:\n    foo: bar\n';
    fs.writeFileSync(first.patchPath, userPatch, 'utf8');

    ensureAppOwnedProfile({ profileDir, hostBundleDir });
    expect(fs.readFileSync(first.patchPath, 'utf8')).toBe(userPatch);
  });
});

function createMockRuntime(root: string, options: { withBundledPnpm?: boolean } = {}): {
  runtimeDir: string;
  pnpmEntry: string | null;
} {
  const runtimeDir = path.join(root, 'mock-runtime');
  fs.mkdirSync(path.join(runtimeDir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, 'package.json'), JSON.stringify({ name: 'mock-dsh', type: 'module' }));
  fs.writeFileSync(
    path.join(runtimeDir, 'lib', 'bin.js'),
    [
      'export async function runCli(opts = {}) {',
      '  console.log(JSON.stringify({',
      '    args: process.argv.slice(2),',
      '    packageManager: opts.packageManager ?? null,',
      '    env: {',
      '      DSH_HOME: process.env.DSH_HOME ?? null,',
      '      DSH_AGENTS_HOME: process.env.DSH_AGENTS_HOME ?? null,',
      '      DSH_PROFILE: process.env.DSH_PROFILE ?? null,',
      '      dsh_custom: process.env.dsh_custom ?? null,',
      '      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY ?? null,',
      '      DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL ?? null,',
      '      PNPM_HOME: process.env.PNPM_HOME ?? null,',
      '      npm_config_userconfig: process.env.npm_config_userconfig ?? null,',
      '      npm_config_globalconfig: process.env.npm_config_globalconfig ?? null,',
      '      npm_config_store_dir: process.env.npm_config_store_dir ?? null,',
      '      npm_config_cache: process.env.npm_config_cache ?? null,',
      '      ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE ?? null,',
      '    },',
      '  }));',
      '}',
      'if (import.meta.main) await runCli();',
      '',
    ].join('\n'),
  );

  let pnpmEntry: string | null = null;
  if (options.withBundledPnpm) {
    const pnpmDir = path.join(runtimeDir, 'package-manager', 'pnpm');
    fs.mkdirSync(path.join(pnpmDir, 'bin'), { recursive: true });
    fs.writeFileSync(
      path.join(pnpmDir, 'package.json'),
      JSON.stringify({ name: 'pnpm', version: '11.28.5', bin: { pnpm: 'bin/pnpm.mjs' } }),
    );
    pnpmEntry = path.join(pnpmDir, 'bin', 'pnpm.mjs');
    fs.writeFileSync(pnpmEntry, 'console.log("11.28.5");\n');
  }
  return { runtimeDir, pnpmEntry };
}

describe('buildIsolatedDshBaseEnv', () => {
  test('strips official dsh, DeepSeek credential/endpoint, and global pnpm/npm config env vars', () => {
    const root = createTempDir();
    const dshHomeDir = path.join(root, 'dsh-home');
    const env = buildIsolatedDshBaseEnv({
      baseEnv: {
        PATH: '/usr/bin',
        HOME: '/Users/alice',
        DSH_HOME: '/Users/alice/.dsh',
        DSH_PROFILE: 'web',
        dsh_custom: 'leak',
        DEEPSEEK_API_KEY: 'sk-official-leak',
        DEEPSEEK_BASE_URL: 'https://official.example',
        DEEPSEEK_SEARCH_BASE_URL: 'https://search.example',
        PNPM_HOME: '/Users/alice/.local/share/pnpm',
        pnpm_config_store_dir: '/Users/alice/.local/share/pnpm/v11',
        pnpm_config_cache_dir: '/Users/alice/.cache/pnpm',
        pnpm_config_userconfig: '/Users/alice/.pnpmrc',
        npm_config_store_dir: '/Users/alice/.pnpm-store',
        npm_config_cache: '/Users/alice/.npm',
        npm_config_userconfig: '/Users/alice/.npmrc',
        npm_config_globalconfig: '/etc/npmrc',
        NPM_CONFIG_USERCONFIG: '/Users/alice/.npmrc-upper',
      },
      dshHomeDir,
    });

    expect(env.DSH_HOME).toBe(dshHomeDir);
    expect(env.DSH_AGENTS_HOME).toBe(path.join(dshHomeDir, 'agents-home'));
    expect(env.DSH_TELEMETRY_DISABLED).toBe('1');
    expect(env.pnpm_config_store_dir).toBe(path.join(dshHomeDir, 'cache', 'pnpm-store'));
    expect(env.pnpm_config_cache_dir).toBe(path.join(dshHomeDir, 'cache', 'pnpm-cache'));
    expect(env.pnpm_config_userconfig).toBeUndefined();
    expect(env.npm_config_store_dir).toBe(path.join(dshHomeDir, 'cache', 'pnpm-store'));
    expect(env.npm_config_cache).toBe(path.join(dshHomeDir, 'cache', 'npm-cache'));
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(env.DSH_PROFILE).toBeUndefined();
    expect(env.dsh_custom).toBeUndefined();
    expect(env.DEEPSEEK_API_KEY).toBeUndefined();
    expect(env.DEEPSEEK_BASE_URL).toBeUndefined();
    expect(env.DEEPSEEK_SEARCH_BASE_URL).toBeUndefined();
    expect(env.PNPM_HOME).toBeUndefined();
    expect(env.npm_config_userconfig).toBeUndefined();
    expect(env.npm_config_globalconfig).toBeUndefined();
    expect(env.NPM_CONFIG_USERCONFIG).toBeUndefined();
    expect(env.HOME).toBe('/Users/alice');
    expect(env.PATH).toBe('/usr/bin');
  });
});

describe('prepareDshLaunchEntry', () => {
  test('resolveBundledPnpmEntry prefers app.asar.unpacked when runtimeDir points inside app.asar', () => {
    const root = createTempDir();
    const asarRuntimeDir = path.join(root, 'resources', 'app.asar', 'dsh-runtime');
    const unpackedPnpmDir = path.join(root, 'resources', 'app.asar.unpacked', 'dsh-runtime', 'package-manager', 'pnpm');
    fs.mkdirSync(asarRuntimeDir, { recursive: true });
    fs.mkdirSync(path.join(unpackedPnpmDir, 'bin'), { recursive: true });
    fs.writeFileSync(
      path.join(unpackedPnpmDir, 'package.json'),
      JSON.stringify({ name: 'pnpm', version: '11.28.5', bin: { pnpm: 'bin/pnpm.cjs' } }),
    );
    const unpackedEntry = path.join(unpackedPnpmDir, 'bin', 'pnpm.cjs');
    fs.writeFileSync(unpackedEntry, 'console.log("11.28.5");\n');

    expect(resolveBundledPnpmEntry(asarRuntimeDir)).toBe(fs.realpathSync(unpackedEntry));
  });

  test('generates bundled-pnpm launcher wiring runCli({ packageManager }) when bundled pnpm exists', () => {
    const root = createTempDir();
    const dshHomeDir = path.join(root, 'dsh-home');
    const { runtimeDir, pnpmEntry } = createMockRuntime(root, { withBundledPnpm: true });
    expect(resolveBundledPnpmEntry(runtimeDir)).toBe(fs.realpathSync(pnpmEntry));

    const prepared = prepareDshLaunchEntry({
      runtimeDir,
      dshHomeDir,
      electronPath: process.execPath,
      toolchain: { nodeShimDir: '/fake/shims', npmBinDir: '/fake/npm/bin', gitBinDir: null },
      baseEnv: { PATH: '' },
    });

    expect(prepared.usesBundledPnpm).toBe(true);
    expect(prepared.entryPath).toBe(path.join(dshHomeDir, 'dsh-launcher', 'launch.mjs'));
    expect(fs.existsSync(prepared.entryPath)).toBe(true);

    const run = spawnSync(process.execPath, [prepared.entryPath, '--profile', DSH_PROFILE_NAME, '--dump-config'], {
      encoding: 'utf8',
    });
    expect(run.status).toBe(0);
    const output = JSON.parse(run.stdout) as {
      args: string[];
      packageManager: { command: string; args: string[]; env: Record<string, string> };
    };
    expect(output.args).toEqual(['--profile', DSH_PROFILE_NAME, '--dump-config']);
    expect(output.packageManager.command).toBe(process.execPath);
    expect(output.packageManager.args.map((p) => fs.realpathSync(p))).toEqual([fs.realpathSync(pnpmEntry)]);
    expect(output.packageManager.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(output.packageManager.env.LOBSTERAI_NPM_BIN_DIR).toBe('/fake/npm/bin');
    expect(output.packageManager.env.PATH).toBe('/fake/shims');
  });

  test('falls back cleanly to lib/bin.js when runtime bundles no pnpm', () => {
    const root = createTempDir();
    const dshHomeDir = path.join(root, 'dsh-home');
    const { runtimeDir } = createMockRuntime(root, { withBundledPnpm: false });

    expect(resolveBundledPnpmEntry(runtimeDir)).toBeNull();
    const prepared = prepareDshLaunchEntry({
      runtimeDir,
      dshHomeDir,
      electronPath: process.execPath,
    });
    expect(prepared.usesBundledPnpm).toBe(false);
    expect(prepared.entryPath).toBe(path.join(runtimeDir, 'lib', 'bin.js'));
  });
});

describe('writeDshCliShim', () => {
  test('generates POSIX and Windows CLI shims with env scrubbing, default profile, and launcher wiring', () => {
    const root = createTempDir();
    const binDir = path.join(root, 'bin');

    const posixShim = writeDshCliShim({
      binDir,
      electronPath: '/Applications/LobsterAI.app/Contents/MacOS/LobsterAI',
      runtimeEntryPath: '/Applications/LobsterAI.app/Contents/Resources/dsh-launcher/launch.mjs',
      profileDir: path.join(root, 'dsh-profile'),
      dshHomeDir: path.join(root, 'dsh-home'),
      platform: 'darwin',
    });
    const posixText = fs.readFileSync(posixShim, 'utf8');
    expect(posixText).toContain('#!/bin/sh');
    expect(posixText).toContain('DEEPSEEK_API_KEY');
    expect(posixText).toContain('PNPM_HOME');
    expect(posixText).toContain('npm_config_userconfig');
    expect(posixText).toContain('ELECTRON_RUN_AS_NODE=1');
    expect(posixText).toContain('DSH_AGENTS_HOME=');
    expect(posixText).toContain('DSH_TELEMETRY_DISABLED=1');
    expect(posixText).toContain('npm_config_store_dir=');
    expect(posixText).toContain('--expose-internals');
    expect(posixText).toContain(`--profile '${DSH_PROFILE_NAME}'`);

    const winShim = writeDshCliShim({
      binDir,
      electronPath: 'C:\\Program Files\\LobsterAI\\LobsterAI.exe',
      runtimeEntryPath: 'C:\\Users\\demo\\AppData\\Roaming\\LobsterAI\\dsh-home\\dsh-launcher\\launch.mjs',
      profileDir: 'C:\\Users\\demo\\AppData\\Roaming\\LobsterAI\\dsh-profile',
      dshHomeDir: 'C:\\Users\\demo\\AppData\\Roaming\\LobsterAI\\dsh-home',
      platform: 'win32',
    });
    expect(path.basename(winShim)).toBe('dsh.cmd');
    const winText = fs.readFileSync(winShim, 'utf8');
    expect(winText).toContain('for /f "delims==" %%V in (\'set DSH_ 2^>nul\') do set "%%V="');
    expect(winText).toContain('set "DEEPSEEK_API_KEY="');
    expect(winText).toContain('set "PNPM_HOME="');
    expect(winText).toContain('set "npm_config_userconfig="');
    expect(winText).toContain('set ELECTRON_RUN_AS_NODE=1');
    expect(winText).toContain('set "DSH_AGENTS_HOME=');
    expect(winText).toContain('set "DSH_TELEMETRY_DISABLED=1"');
    expect(winText).toContain('set "npm_config_store_dir=');
    expect(winText).toContain('--expose-internals');
    expect(winText).toContain(`--profile ${DSH_PROFILE_NAME}`);
  });

  test.skipIf(process.platform === 'win32')(
    'POSIX shim strips official env vars, defaults --profile lobsterai, and runs bundled pnpm launcher even with empty PATH',
    () => {
      const root = createTempDir();
      const dshHomeDir = path.join(root, 'dsh-home');
      const profileDir = path.join(dshHomeDir, 'profiles', DSH_PROFILE_NAME);
      const binDir = path.join(dshHomeDir, 'bin');
      const { runtimeDir, pnpmEntry } = createMockRuntime(root, { withBundledPnpm: true });

      const shimPath = writeDshCliShim({
        binDir,
        electronPath: process.execPath,
        runtimeDir,
        profileDir,
        dshHomeDir,
        baseEnv: { PATH: '' },
      });

      const runShim = (args: string[]) => {
        const res = spawnSync(shimPath, args, {
          encoding: 'utf8',
          env: {
            PATH: '',
            DSH_HOME: '/fake/official/.dsh',
            DSH_PROFILE: 'official-desktop',
            dsh_custom: 'leak-me',
            DEEPSEEK_API_KEY: 'sk-official-leak-test',
            DEEPSEEK_BASE_URL: 'https://official.invalid',
            PNPM_HOME: '/fake/global/pnpm',
            npm_config_userconfig: '/fake/global/.npmrc',
            npm_config_globalconfig: '/fake/global/npmrc',
          },
        });
        expect(res.status, `stderr=${res.stderr}`).toBe(0);
        return JSON.parse(res.stdout) as {
          args: string[];
          packageManager: { command: string; args: string[] } | null;
          env: Record<string, string | null>;
        };
      };

      // 1. Flag-only invocation defaults --profile lobsterai & scrubs all official env vars.
      const dumpRes = runShim(['--dump-config']);
      expect(dumpRes.args).toEqual(['--profile', DSH_PROFILE_NAME, '--dump-config']);
      expect(dumpRes.packageManager?.command).toBe(process.execPath);
      expect(dumpRes.packageManager?.args.map((p) => fs.realpathSync(p))).toEqual([fs.realpathSync(pnpmEntry)]);
      expect(dumpRes.env).toEqual({
        DSH_HOME: dshHomeDir,
        DSH_AGENTS_HOME: path.join(dshHomeDir, 'agents-home'),
        DSH_PROFILE: null,
        dsh_custom: null,
        DEEPSEEK_API_KEY: null,
        DEEPSEEK_BASE_URL: null,
        PNPM_HOME: null,
        npm_config_userconfig: null,
        npm_config_globalconfig: null,
        npm_config_store_dir: path.join(dshHomeDir, 'cache', 'pnpm-store'),
        npm_config_cache: path.join(dshHomeDir, 'cache', 'npm-cache'),
        ELECTRON_RUN_AS_NODE: '1',
      });

      // 2. Zero-arg invocation defaults --profile lobsterai.
      expect(runShim([]).args).toEqual(['--profile', DSH_PROFILE_NAME]);

      // 3. `plugin` subcommand injects --profile lobsterai after `plugin` when omitted.
      expect(runShim(['plugin', 'add', '@foo/bar']).args).toEqual([
        'plugin',
        '--profile',
        DSH_PROFILE_NAME,
        'add',
        '@foo/bar',
      ]);

      // 4. Explicit --profile (flag or =form), help/version, and positional profiles are preserved.
      expect(runShim(['plugin', '--profile', 'custom', 'add', '@foo/bar']).args).toEqual([
        'plugin',
        '--profile',
        'custom',
        'add',
        '@foo/bar',
      ]);
      expect(runShim(['plugin', '--help']).args).toEqual(['plugin', '--help']);
      expect(runShim(['--profile=custom', '--dump-config']).args).toEqual(['--profile=custom', '--dump-config']);
      expect(runShim(['--version']).args).toEqual(['--version']);
      expect(runShim(['headless', 'hello world']).args).toEqual(['headless', 'hello world']);
    },
  );

  test('points CLI shim at generated bundled-pnpm launcher when launcherPath is supplied', () => {
    const root = createTempDir();
    const binDir = path.join(root, 'bin');
    const dshHomeDir = path.join(root, 'dsh-home');
    const launcherPath = resolveDshLauncherPath(dshHomeDir);

    const shim = writeDshCliShim({
      binDir,
      electronPath: '/Applications/LobsterAI.app/Contents/MacOS/LobsterAI',
      runtimeEntryPath: '/runtime/lib/bin.js',
      launcherPath,
      profileDir: path.join(dshHomeDir, 'profiles', 'lobsterai'),
      dshHomeDir,
      platform: 'darwin',
    });
    const text = fs.readFileSync(shim, 'utf8');
    expect(text).toContain(launcherPath);
    expect(text).not.toContain('/runtime/lib/bin.js');
  });
});

describe('ensureDshLauncher & buildIsolatedPnpmCacheEnv', () => {
  test('pins both pnpm_config_* and npm_config_* under <dshHomeDir>/cache', () => {
    const posixEnv = buildIsolatedPnpmCacheEnv('/tmp/dsh-home', 'darwin');
    expect(posixEnv).toEqual({
      pnpm_config_store_dir: '/tmp/dsh-home/cache/pnpm-store',
      pnpm_config_cache_dir: '/tmp/dsh-home/cache/pnpm-cache',
      npm_config_store_dir: '/tmp/dsh-home/cache/pnpm-store',
      npm_config_cache: '/tmp/dsh-home/cache/npm-cache',
    });

    const winEnv = buildIsolatedPnpmCacheEnv('C:\\Users\\demo\\dsh-home', 'win32');
    expect(winEnv.pnpm_config_store_dir).toBe('C:\\Users\\demo\\dsh-home\\cache\\pnpm-store');
    expect(winEnv.pnpm_config_cache_dir).toBe('C:\\Users\\demo\\dsh-home\\cache\\pnpm-cache');
  });

  test('generates <dshHomeDir>/dsh-launcher/launch.mjs wired with bundled pnpm and isolated caches', () => {
    const root = createTempDir();
    const dshHomeDir = path.join(root, 'dsh-home');
    const runtimeDir = path.join(root, 'runtime');
    const binPath = path.join(runtimeDir, 'lib', 'bin.js');
    const pnpmDir = path.join(runtimeDir, 'package-manager', 'pnpm');
    const pnpmBin = path.join(pnpmDir, 'bin', 'pnpm.mjs');

    fs.mkdirSync(path.dirname(binPath), { recursive: true });
    fs.writeFileSync(binPath, 'export async function runCli() {}\n', 'utf8');
    fs.mkdirSync(path.dirname(pnpmBin), { recursive: true });
    fs.writeFileSync(
      path.join(pnpmDir, 'package.json'),
      JSON.stringify({ name: 'pnpm', bin: { pnpm: 'bin/pnpm.mjs' } }),
      'utf8',
    );
    fs.writeFileSync(pnpmBin, '// fake pnpm\n', 'utf8');

    expect(resolveBundledPnpmEntry(runtimeDir)).toBe(fs.realpathSync(pnpmBin));

    const launchEntry = ensureDshLauncher({
      dshHomeDir,
      runtimeDir,
      executablePath: '/Apps/Electron',
      toolchain: { nodeShimDir: '/shims', npmBinDir: '/npm/bin', gitBinDir: null },
      baseEnv: { PATH: '' },
      delimiter: ':',
      platform: 'darwin',
    });

    expect(launchEntry).toBe(resolveDshLauncherPath(dshHomeDir));
    const source = fs.readFileSync(launchEntry, 'utf8');
    expect(source).toContain('runCli');
    expect(source).toContain(JSON.stringify(fs.realpathSync(pnpmBin)));
    expect(source).toContain('"pnpm_config_store_dir"');
    expect(source).toContain('"pnpm_config_cache_dir"');
    expect(source).toContain('/shims');
  });

  test('falls back to runtime lib/bin.js when runtime bundles no pnpm', () => {
    const root = createTempDir();
    const dshHomeDir = path.join(root, 'dsh-home');
    const runtimeDir = path.join(root, 'runtime');
    const binPath = path.join(runtimeDir, 'lib', 'bin.js');
    fs.mkdirSync(path.dirname(binPath), { recursive: true });
    fs.writeFileSync(binPath, 'export async function runCli() {}\n', 'utf8');

    const launchEntry = ensureDshLauncher({
      dshHomeDir,
      runtimeDir,
      executablePath: '/Apps/Electron',
    });
    expect(launchEntry).toBe(fs.realpathSync(binPath));
  });
});
