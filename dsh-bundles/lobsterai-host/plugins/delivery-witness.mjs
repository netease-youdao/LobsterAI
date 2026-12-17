/**
 * @lobsterai/dsh-bundle — Explicit Delivery Witness & Run Artifacts Env Plugin
 *
 * 1. Registers `DSH_ARTIFACTS_DIR` via `ctx.shellEnv` so shell tools receive a
 *    clean, lazily created per-run staging directory inside `<cwd>/.cowork-temp/run-artifacts/<runId>`.
 * 2. Hooks `tools/pre-execute` and `tools/post-execute` for deterministic file
 *    mutation tools (`write`, `edit`, `apply_patch`, and Office `*_edit` MCP tools)
 *    and forwards verified created/changed file paths to Electron main's
 *    `/dsh-bridge/delivery-witness` endpoint (where main recomputes SHA-256).
 */

import { lstat } from 'node:fs/promises';

import {
  DELIVERY_WITNESS_BRIDGE_PATH,
  DSH_ARTIFACTS_DIR_KEY,
  ensureRunArtifactsDir,
  extractMutationTargetPaths,
  formatStatIdentity,
  SAFE_RUN_ID_RE,
  WITNESSED_MUTATION_TOOLS,
} from './delivery-witness-helpers.mjs';
import {
  callLobsterBridge,
  getHostState,
  resolveSessionContext,
  resolveSessionId,
  resolveSessionWorkspaceDir,
} from './shared-state.mjs';

export const name = 'lobster-delivery-witness';
export const inject = ['tools'];

const WITNESS_TIMEOUT_MS = 10_000;
const EXPLICIT_DELIVERY_ENV = 'LOBSTERAI_EXPLICIT_DELIVERY';

async function safeLstat(filePath) {
  try {
    return await lstat(filePath);
  } catch {
    return null;
  }
}

function isEnabled() {
  return process.env[EXPLICIT_DELIVERY_ENV] !== 'off';
}

export function apply(ctx) {
  const state = getHostState(ctx);
  /** @type {WeakMap<object, { coworkSessionId: string; sessionId: string | undefined; agentId: string; remoteRequestId?: string; before: Map<string, string | null> }>} */
  const snapshots = new WeakMap();

  ctx.inject(['shellEnv'], (envCtx) => {
    envCtx.shellEnv.register({
      name: 'lobster-delivery-artifacts',
      variables: {
        [DSH_ARTIFACTS_DIR_KEY]: {
          description: 'Per-run staging directory under .cowork-temp for intermediate files before calling lobster_deliver_file.',
        },
      },
      resolve(execution) {
        if (!execution || execution.host !== undefined) return {};
        const sessionId = resolveSessionId(execution);
        const bound = sessionId ? resolveSessionContext(ctx, state, sessionId) : undefined;
        const preset = bound?.permissionPreset ?? state.defaultPermissionPreset;
        if (preset === 'read-only') return {};
        const runId = typeof bound?.activeRunId === 'string' && SAFE_RUN_ID_RE.test(bound.activeRunId)
          ? bound.activeRunId
          : '';
        if (!runId) return {};
        const workspaceDir = resolveSessionWorkspaceDir(ctx, state, sessionId, bound, execution.agent);
        if (!workspaceDir) return {};
        const runDir = ensureRunArtifactsDir(workspaceDir, runId);
        return runDir ? { [DSH_ARTIFACTS_DIR_KEY]: runDir } : {};
      },
    });
  });

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (isEnabled() && exec && exec.host === undefined && WITNESSED_MUTATION_TOOLS.has(exec.name)) {
      try {
        const sessionId = resolveSessionId(exec);
        const bound = sessionId ? resolveSessionContext(ctx, state, sessionId) : undefined;
        const coworkSessionId = typeof bound?.coworkSessionId === 'string' ? bound.coworkSessionId : '';
        if (coworkSessionId) {
          const workdir = resolveSessionWorkspaceDir(ctx, state, sessionId, bound, exec.agent);
          const targets = extractMutationTargetPaths(exec.name, exec.arguments, workdir);
          if (targets.length > 0) {
            const before = new Map();
            await Promise.all(targets.map(async (filePath) => {
              const stat = await safeLstat(filePath);
              before.set(filePath, stat && stat.isFile() && !stat.isSymbolicLink() ? formatStatIdentity(stat) : null);
            }));
            snapshots.set(exec, {
              coworkSessionId,
              sessionId,
              agentId: bound?.agentId ?? 'main',
              ...(Array.isArray(bound?.remoteAllowedAgentIds) && typeof bound.remoteRequestId === 'string'
                ? { remoteRequestId: bound.remoteRequestId }
                : {}),
              before,
            });
          }
        }
      } catch {
        // Witnessing must never interfere with tool execution or approval.
      }
    }
    return next();
  });

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    const captured = exec ? snapshots.get(exec) : undefined;
    if (exec) snapshots.delete(exec);
    if (!captured || !isEnabled() || result?.isError === true || exec.signal?.aborted) {
      return decision;
    }
    try {
      const changed = [];
      for (const [filePath, previousIdentity] of captured.before.entries()) {
        const stat = await safeLstat(filePath);
        if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size < 1) continue;
        const nextIdentity = formatStatIdentity(stat);
        if (nextIdentity !== previousIdentity) {
          changed.push({ filePath, existedBefore: previousIdentity !== null });
        }
      }
      if (changed.length === 0) return decision;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), WITNESS_TIMEOUT_MS);
      timer.unref?.();
      try {
        await callLobsterBridge(
          state,
          DELIVERY_WITNESS_BRIDGE_PATH,
          {
            ...(captured.remoteRequestId ? { remoteRequestId: captured.remoteRequestId } : {}),
            coworkSessionId: captured.coworkSessionId,
            sessionId: captured.sessionId,
            agentId: captured.agentId,
            callId: exec.callId,
            toolName: exec.name,
            paths: changed,
          },
          controller.signal,
        );
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Fail-soft: never fail a completed tool call because witnessing could not reach main.
    }
    return decision;
  });
}
