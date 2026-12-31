import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  DSH_CHANNELS_BUNDLE_NAME, DSH_CHANNELS_ROUTE_PATH, DSH_HOST_BUNDLE_NAME, DshChannelsAction, DshOpsAction,
} from '../../../shared/dshEngine/hostConstants';
import { OpenClawEngineErrorCode } from '../../../shared/openclawEngine/constants';
import { isSocketBufferError } from '../loopbackSelfTest';
import { DshExtensionBootError, type ExtensionBootDiagnostics } from './dshProfileRecovery';
import type { DshTypertClient } from './dshTypertClient';

export class DshStartupError extends Error {
  constructor(readonly errorCode: OpenClawEngineErrorCode, message: string, cause?: unknown) {
    super(message, { cause });
  }
}

export class DshProfileLinkLostError extends DshStartupError {}

// Check the local route and response shape without waiting for bots to log in.
export async function checkChannelsHealth(client: Pick<DshTypertClient, 'postAuthenticatedRoute'>): Promise<boolean> {
  try {
    const response = await client.postAuthenticatedRoute(
      DSH_CHANNELS_ROUTE_PATH,
      JSON.stringify({ action: DshChannelsAction.ListStatus, payload: { waitForRestore: false } }),
      AbortSignal.timeout(6_000),
    );
    const data = JSON.parse(response.body);
    if (response.status === 200 && data?.ok === true && Array.isArray(data.result?.statuses)) return true;
    console.warn('[DshStartup] Invalid channels status response', { status: response.status });
  } catch (error) {
    console.warn('[DshStartup] Channels status unavailable', { reason: (error as Error)?.name });
  }
  return false;
}

// Check installation files before attempting profile recovery. A junction can
// still point at the right directory after its contents have disappeared.
export function checkBundle(dir: string, name: string, installation?: string): void {
  const source = installation ? 'profile' : 'installation';
  let file = 'package.json';
  try {
    if (installation) {
      file = 'link';
      // DSH records the native directory and matches Node's resolved importer
      // with a case-sensitive prefix, even for Windows junctions.
      const target = fs.realpathSync.native(installation);
      const sameTarget = fs.realpathSync.native(dir) === target;
      const sameImportPath = fs.realpathSync(dir) === target;
      if (!sameTarget || !sameImportPath) {
        console.warn('[DshStartup] Managed bundle path mismatch', { name, sameTarget, sameImportPath });
        throw new DshStartupError(OpenClawEngineErrorCode.HostBundlePathMismatch, `${name} (bundle path mismatch)`);
      }
      file = 'package.json';
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const patches = manifest?.dsh?.bundle?.patch;
    if (manifest?.name !== name || !Array.isArray(patches) || !patches.includes('./cordis.patch.yml')) {
      throw new Error('Invalid bundle manifest');
    }
    const entry = name === DSH_CHANNELS_BUNDLE_NAME ? 'plugins/channels-service.mjs' : 'plugins/ops-rpc.mjs';
    for (file of ['cordis.patch.yml', entry]) {
      const target = path.join(dir, file);
      const stat = fs.statSync(target);
      if (!stat.isFile() || !stat.size) throw new Error(`Invalid bundle file: ${file}`);
      fs.accessSync(target, fs.constants.R_OK);
    }
  } catch (error) {
    if (error instanceof DshStartupError) throw error;
    const code = (error as NodeJS.ErrnoException).code ?? 'invalid';
    console.warn('[DshStartup] Bundle check failed', { name, source, file, code });
    throw new DshStartupError(OpenClawEngineErrorCode.RuntimeFilesMissing,
      `${name} (${source}/${file}: ${code})`, error);
  }
}

interface HostHealth {
  ok?: boolean;
  pluginsReady?: Record<string, boolean>;
  sessionServicesReady?: boolean;
}

export async function checkHostHealth(
  client: DshTypertClient, installation: string, profileBundle: string, diagnostics?: ExtensionBootDiagnostics,
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let health: HostHealth;
    try {
      health = await client.callOps<HostHealth>(DshOpsAction.Health);
    } catch (error) {
      if (error instanceof Error && /\bHTTP 404\b/.test(error.message)) {
        checkBundle(installation, DSH_HOST_BUNDLE_NAME);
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
        checkBundle(profileBundle, DSH_HOST_BUNDLE_NAME, installation);
        const failure = diagnostics?.hostImportFailure;
        const message = 'DSH host ops unavailable (HTTP 404)';
        if (failure) {
          console.warn('[DshStartup] Health returned HTTP 404 after ERR_MODULE_NOT_FOUND', failure);
          throw new DshStartupError(OpenClawEngineErrorCode.HostPluginImportFailed,
            `${message} · ERR_MODULE_NOT_FOUND (${failure.plugin}, ${failure.dependency})`, error);
        }
        console.warn('[DshStartup] Health returned HTTP 404 with readable host files and matching profile link');
        throw new DshStartupError(OpenClawEngineErrorCode.HostOpsUnavailable, message, error);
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
