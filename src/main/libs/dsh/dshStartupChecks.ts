import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { DSH_HOST_BUNDLE_NAME, DshOpsAction } from '../../../shared/dshEngine/hostConstants';
import { OpenClawEngineErrorCode } from '../../../shared/openclawEngine/constants';
import { isSocketBufferError } from '../loopbackSelfTest';
import { DshExtensionBootError } from './dshProfileRecovery';
import type { DshTypertClient } from './dshTypertClient';

export class DshStartupError extends Error {
  constructor(readonly errorCode: OpenClawEngineErrorCode, message: string, cause?: unknown) {
    super(message, { cause });
  }
}

export class DshProfileLinkLostError extends DshStartupError {}

// Both directories are shipped in the same application build. Never load a
// replacement from the profile or an earlier installation.
export function selectHostBundle(primary: string, recovery?: string, preferRecovery = false): string {
  const first = preferRecovery && recovery ? recovery : primary;
  const second = first === primary ? recovery : primary;
  try {
    checkHostBundle(first);
    return first;
  } catch (error) {
    if (!second) throw error;
    checkHostBundle(second);
    console.warn('[DshStartup] Using alternate packaged host bundle');
    return second;
  }
}

// Check installation files before attempting profile recovery. A junction can
// still point at the right directory after its contents have disappeared.
export function checkHostBundle(dir: string, installation?: string): void {
  const source = installation ? 'profile' : 'installation';
  let file = 'package.json';
  try {
    if (installation) {
      file = 'link';
      if (path.relative(fs.realpathSync.native(dir), fs.realpathSync.native(installation)) !== '') {
        throw new Error('Unexpected host bundle link target');
      }
      file = 'package.json';
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const patches = manifest?.dsh?.bundle?.patch;
    if (manifest?.name !== DSH_HOST_BUNDLE_NAME || !Array.isArray(patches) || !patches.includes('./cordis.patch.yml')) {
      throw new Error('Invalid host bundle manifest');
    }
    for (file of ['cordis.patch.yml', 'plugins/ops-rpc.mjs']) {
      const target = path.join(dir, file);
      const stat = fs.statSync(target);
      if (!stat.isFile() || !stat.size) throw new Error(`Invalid host bundle file: ${file}`);
      fs.accessSync(target, fs.constants.R_OK);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'invalid';
    console.warn('[DshStartup] Host bundle check failed', { source, file, code });
    throw new DshStartupError(OpenClawEngineErrorCode.RuntimeFilesMissing,
      `${DSH_HOST_BUNDLE_NAME} (${source}/${file}: ${code})`, error);
  }
}

interface HostHealth {
  ok?: boolean;
  pluginsReady?: Record<string, boolean>;
  sessionServicesReady?: boolean;
}

export async function checkHostHealth(client: DshTypertClient, installation: string, profileBundle: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let health: HostHealth;
    try {
      health = await client.callOps<HostHealth>(DshOpsAction.Health);
    } catch (error) {
      if (error instanceof Error && /\bHTTP 404\b/.test(error.message)) {
        checkHostBundle(installation);
        // The link existed during preflight. A package operation may have
        // removed it before the child resolved its profile dependencies.
        try {
          fs.lstatSync(profileBundle);
        } catch (linkError) {
          if ((linkError as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new DshProfileLinkLostError(OpenClawEngineErrorCode.RuntimeFilesMissing,
              'Host bundle link disappeared during startup', error);
          }
        }
        checkHostBundle(profileBundle, installation);
        console.warn('[DshStartup] Health returned HTTP 404 with readable host files and matching profile link');
        throw new DshStartupError(OpenClawEngineErrorCode.RuntimeFilesMissing, 'DSH host ops unavailable (HTTP 404)', error);
      }
      throw error;
    }
    if (health?.ok !== true) throw new Error('DSH host health check failed');
    if (health.pluginsReady?.approvalGuard !== true) {
      throw new DshExtensionBootError('DSH host health check failed: approval guard unavailable');
    }
    if (health.sessionServicesReady === true) return;
    if (health.sessionServicesReady === undefined) {
      // Older bundles have no readiness flag. Check the read-only endpoint.
      try {
        await client.listSessions(AbortSignal.timeout(5_000));
        return;
      } catch (error) {
        if (isSocketBufferError(error)) throw error;
        throw new DshStartupError(OpenClawEngineErrorCode.SessionServiceUnavailable, 'session/list', error);
      }
    }
    if (attempt === 0) await delay(300);
  }
  throw new DshStartupError(OpenClawEngineErrorCode.SessionServiceUnavailable, 'workspaceRegistry / sessionController');
}
