import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const VERSION = '0.4.0-rc.2';
const TARGET = process.platform + '-' + process.arch;
export const CuaTarget = {
  AppleSilicon: 'darwin-arm64', IntelMac: 'darwin-x64', Windows: 'win32-x64',
} as const;
export const CUA_RESOURCE = 'dsh-cua';
export const CUA_MANIFEST = 'dshCuaTransport';
// The npm runtime only provides the capture companion. Pin whole signed
// Desktop releases, never a mix of addons that happen to speak protocol 2.
export const CUA_DESKTOP_NATIVE = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar.unpacked/lib/native/darwin-arm64';
const RC5_FILES = {
  'frame-forwarding.json': '803e6f35b9c0c7aba86b82585f3bb831587f48bce8d4d67fe0baa6895dcbd32d',
  'frame-forwarding.node': 'b63e887a8f619365f2fb1bc47470282ab214a0d4b3028630fef978b924855c7b',
  'shared-texture-hop.node': '37711126df3d0d2a556b09f880f17623b3f31a596352df06aa817e195013b5e3',
  'shared-texture-ingress.node': 'd7c41686e3774a07c0645a78ef6753bfdbf50159b02cb3bf5e852933b369b012',
};

const RC1_FILES = {
  'frame-forwarding.json': '803e6f35b9c0c7aba86b82585f3bb831587f48bce8d4d67fe0baa6895dcbd32d',
  'frame-forwarding.node': '7052a6d0dc3363012f1c06311ba215ab6c4f83564320df7df0b31e1884bc21a3',
  'shared-texture-hop.node': 'e915f476647426bd1d388cfef13bb35d348733f93c5093275bc60705a6de690b',
  'shared-texture-ingress.node': 'e278abb3fa2a107c213283814bc4badaf5547f79b064a166cb1d61033f66ea0c',
};

const FILES = {
  'frame-forwarding.json': '803e6f35b9c0c7aba86b82585f3bb831587f48bce8d4d67fe0baa6895dcbd32d',
  'frame-forwarding.node': '66501c03f10a14f258d63662db893ea958edf81d843c79cc213a686c350b3c6d',
  'shared-texture-hop.node': 'efca9bf7e9f0e56d7fcd9bccc79f005a024294fe5c3ed5da02226d5df3ed0bda',
  'shared-texture-ingress.node': '8557a533d94b2d6413300970f3bc34b72ab51f6d3b4ed99a26800b14780eae45',
};

export interface CuaManifest {
  target: string;
  version: string;
  files: Record<string, string>;
}

// Shared by electron-builder and startup. Read the approved digests from
// the application archive. Never discover arbitrary addons in a user profile.
export function verifyCuaTransport(directory: string, manifest: CuaManifest, target: string, version: string) {
  if (!Object.values(CuaTarget).some(value => value === target)
    || version !== VERSION || manifest?.version !== version || manifest.target !== target) {
    throw new Error('[DshCua] Transport target or runtime mismatch');
  }
  const names = Object.keys(FILES);
  for (const file of names) {
    const source = path.join(directory, file);
    if (!fs.lstatSync(source).isFile()
      || createHash('sha256').update(fs.readFileSync(source)).digest('hex') !== manifest.files?.[file]) {
      throw new Error('[DshCua] Invalid transport file ' + file);
    }
  }
  const protocol = JSON.parse(fs.readFileSync(path.join(directory, 'frame-forwarding.json'), 'utf8'));
  if (protocol.platform !== target || protocol.protocolVersion !== 2) {
    throw new Error('[DshCua] Frame protocol mismatch');
  }
  return names;
}

export function pinnedCuaDirectory(root: string) {
  return path.join(root, 'vendor', CUA_RESOURCE, VERSION, CuaTarget.AppleSilicon);
}

export function verifyPinnedCuaTransport(directory: string, version: string, allowLegacy = false): CuaManifest {
  // Never trust a manifest from the development cache to bless its own code.
  let failure: unknown;
  for (const files of allowLegacy ? [FILES, RC1_FILES, RC5_FILES] : [FILES]) {
    const manifest = { version: VERSION, target: CuaTarget.AppleSilicon, files };
    try {
      verifyCuaTransport(directory, manifest, manifest.target, version);
      return manifest;
    } catch (error) {
      failure ??= error;
    }
  }
  throw failure;
}

export interface CuaPaths { native?: string; invalidTransport?: boolean }

function checkCuaHost(bundle: string) {
  const transport = fs.statSync(path.join(bundle, 'plugins', 'cua-transport.mjs'));
  if (!transport.isFile() || !transport.size) throw new Error('[DshCua] Incomplete Host bundle');
  cuaTrialPatch(fs.readFileSync(path.join(bundle, 'cordis.patch.yml'), 'utf8'));
}

export function packagedCuaPaths(resources: string, target: string): CuaPaths | null {
  const root = path.join(resources, 'app.asar');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const manifest: CuaManifest | undefined = pkg[CUA_MANIFEST];
  if (!manifest) return null;
  const directory = path.join(resources, CUA_RESOURCE);
  const native = path.join(directory, 'native');
  verifyCuaTransport(native, manifest, target, pkg.dsh?.version);
  checkCuaHost(path.join(root, 'dsh-bundles', 'lobsterai-host'));
  return { native };
}

// Keep the official provider available for settings even while ui-cua.enabled is false.
let installed: CuaPaths | null | undefined;
export function officialCuaEnabled(packaged: boolean, appRoot = process.cwd()) {
  if (!process.versions.electron || process.env.LOBSTERAI_WORKBENCH_DISABLE === '1'
    || process.env.LOBSTERAI_DSH_CUA === '0' || !Object.values(CuaTarget).some(value => value === TARGET)) return false;
  if (installed === undefined) {
    try {
      const root = packaged ? path.join(process.resourcesPath, 'app.asar') : appRoot;
      const bundle = path.join(root, 'dsh-bundles', 'lobsterai-host');
      installed = packaged ? packagedCuaPaths(process.resourcesPath, TARGET) : null;
      if (!installed) {
        const runtime = packaged ? path.join(root, 'dsh-runtime') : path.join(root, 'vendor', 'dsh-runtime', 'current');
        const backend = path.join(runtime, 'node_modules', '@deepseek-ai',
          TARGET === CuaTarget.Windows ? 'dsh-cua-windows' : 'dsh-cua-macos');
        if (JSON.parse(fs.readFileSync(path.join(backend, 'package.json'), 'utf8')).version !== VERSION) return false;
        if (TARGET !== CuaTarget.Windows) {
          const bin = path.join(backend.replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked'), 'native', 'bin', TARGET);
          const { bundle: digest } = JSON.parse(fs.readFileSync(path.join(bin, 'current.json'), 'utf8'));
          if (!/^[a-f0-9]{64}$/.test(digest)) return false;
          fs.accessSync(path.join(bin, digest, 'DSH Computer Use.app', 'Contents', 'MacOS', 'dsh-cua-native'), fs.constants.X_OK);
        }
        checkCuaHost(bundle);
        installed = packaged ? {} : prepareCuaExperiment(root, bundle);
      }
    } catch (error) {
      installed = null;
      console.warn('[DshCua] Official provider unavailable at startup', error);
    }
  }
  return !!installed;
}

export function cuaTrialPatch(original: string, enabled = true, preview = true) {
  const guard = /(^- id: ui-cua\r?\n) {2}disabled: true(?=\r?$)/m;
  if (!guard.test(original)) throw new Error('[DshCua] Missing default ui-cua guard');
  const patch = original.replace(guard, `$1  disabled: false\n  config:\n    enabled: ${enabled}\n    blockSystemInput: true`) + `
- insert:
    - id: lobster-cua-context
      name: './plugins/cua-context.mjs'
`;
  if (!preview) return patch + '\n- id: app-cast\n  disabled: true\n';
  return patch + `
- id: app-cast
  config:
    turnEndTimeoutMs: 1

- insert:
    - id: lobster-cua-transport
      name: './plugins/cua-transport.mjs'
`;
}

export function prepareCuaExperiment(root: string, bundle: string): CuaPaths {
  if (installed) return installed;
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (pkg.dsh?.version !== VERSION) throw new Error('[DshCua] Revalidate the Desktop transport for this DSH version');
  const source = process.env.LOBSTERAI_DSH_CUA_TRANSPORT;
  const pinned = pinnedCuaDirectory(root);
  const native = source || (fs.existsSync(pinned) ? pinned : CUA_DESKTOP_NATIVE);
  if (source) {
    const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
    verifyCuaTransport(native, manifest, TARGET, pkg.dsh.version);
  } else {
    if (TARGET !== CuaTarget.AppleSilicon || !fs.existsSync(native)) return {};
    try {
      // Keep the two older, explicitly approved Desktop inputs for existing
      // installations. Only the current release can populate the fixed cache.
      verifyPinnedCuaTransport(native, pkg.dsh.version, native === CUA_DESKTOP_NATIVE);
    } catch (error) {
      console.warn('[DshCua] Using bundled provider without optional preview', error);
      return { invalidTransport: true };
    }
  }
  checkCuaHost(bundle);
  console.info('[DshCua] Official Computer Use enabled for this development launch');
  return { native };
}
