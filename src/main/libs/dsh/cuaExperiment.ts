import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const VERSION = '0.4.0-rc.1';
const TARGET = process.platform + '-' + process.arch;
export const CuaTarget = {
  AppleSilicon: 'darwin-arm64', IntelMac: 'darwin-x64', Windows: 'win32-x64',
} as const;
export const CUA_RESOURCE = 'dsh-cua';
export const CUA_MANIFEST = 'dshCuaTransport';
// The npm runtime includes the capture companion but omits the three Desktop
// transport addons. These signed 0.3.0-rc.5 Desktop inputs remain pinned:
// both native source trees are identical in 0.4.0-rc.1 (protocol 2).
const FILES = {
  'frame-forwarding.json': '803e6f35b9c0c7aba86b82585f3bb831587f48bce8d4d67fe0baa6895dcbd32d',
  'frame-forwarding.node': 'b63e887a8f619365f2fb1bc47470282ab214a0d4b3028630fef978b924855c7b',
  'shared-texture-hop.node': '37711126df3d0d2a556b09f880f17623b3f31a596352df06aa817e195013b5e3',
  'shared-texture-ingress.node': 'd7c41686e3774a07c0645a78ef6753bfdbf50159b02cb3bf5e852933b369b012',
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

interface CuaPaths { native: string }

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

// Select a single provider for the process, including skill and MCP discovery.
let installed: CuaPaths | null | undefined;
export function officialCuaEnabled(packaged: boolean) {
  if (!packaged) {
    return process.env.LOBSTERAI_DSH_CUA === '1'
      && (TARGET === CuaTarget.AppleSilicon || !!process.env.LOBSTERAI_DSH_CUA_TRANSPORT);
  }
  if (installed === undefined) {
    try {
      installed = packagedCuaPaths(process.resourcesPath, TARGET);
    } catch (error) {
      installed = null;
      console.warn('[DshCua] Transport unavailable at startup', error);
    }
  }
  return !!installed;
}

export function cuaTrialPatch(original: string) {
  const guard = /(^- id: ui-cua\r?\n) {2}disabled: true(?=\r?$)/m;
  if (!guard.test(original)) throw new Error('[DshCua] Missing default ui-cua guard');
  return original.replace(guard, '$1  disabled: false\n  config:\n    blockSystemInput: true')
    + `
- id: app-cast
  config:
    turnEndTimeoutMs: 1

- insert:
    - id: lobster-cua-transport
      name: './plugins/cua-transport.mjs'
`;
}

export function prepareCuaExperiment(root: string, bundle: string) {
  if (installed) return installed;
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (pkg.dsh?.version !== VERSION) throw new Error('[DshCua] Revalidate the Desktop transport for this DSH version');
  const source = process.env.LOBSTERAI_DSH_CUA_TRANSPORT;
  const native = source || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar.unpacked/lib/native/darwin-arm64';
  const manifest = source
    ? JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'))
    : { version: VERSION, target: CuaTarget.AppleSilicon, files: FILES };
  verifyCuaTransport(native, manifest, TARGET, pkg.dsh.version);
  checkCuaHost(bundle);
  console.info('[DshCua] Official Computer Use enabled for this development launch');
  return { native };
}
