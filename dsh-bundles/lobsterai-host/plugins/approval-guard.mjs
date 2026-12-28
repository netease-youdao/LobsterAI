/**
 * @lobsterai/dsh-bundle — Tool Pre-Execution Approval Guard Plugin
 *
 * Hooks `tools/pre-execute` where the full tool name AND raw parsed arguments
 * are visible (bridging `dsh-user-approval`'s intentionally narrow ask payload).
 * Delegates policy evaluation to Electron main (`commandSafety.ts` + SQLite
 * `allow-always` rules + per-session executionMode).
 *
 * Decisions supported from Electron main:
 * - `allow`: bypass interactive prompt (e.g. persisted allow-always rule or auto mode)
 * - `deny`: hard safety block with structured reason
 * - `ask`: escalate to DSH's `approval/request` interactive waterfall
 * - `passthrough` (or bridge absent): delegate to `next()`
 */

import { DELIVER_FILE_TOOL } from './delivery-witness-helpers.mjs';
import { evaluateOfficeGuiGuard } from './office-gui-guard-helpers.mjs';
import { planToolDenial } from './plan-execution.mjs';
import { pluginApprovalProof, requiresPluginApproval } from './plugin-tool-groups.mjs';
import { computerUseDenied, remoteToolDenied } from './remote-tool-scope.mjs';
import { callLobsterBridge, getHostState, resolveSessionContext, resolveSessionId, resolveSessionWorkspaceDir } from './shared-state.mjs';
import { evaluateWebAccessGuard } from './web-access-guard-helpers.mjs';
import { isWebSearchEnabledByPolicy } from './web-search-bridge-helpers.mjs';
import { workspaceDeletion } from './workspace-deletion.mjs';

const bashWorkdirProof = Symbol.for('lobsterai.bashApprovalWorkdir.v1');
const FS_MUTATION_TOOLS = new Set(['write', 'edit', 'apply_patch']);

export const name = 'lobster-approval-guard';
export const inject = ['tools'];

export function apply(ctx) {
  const state = getHostState(ctx);

  // Monotonic synchronous guard that runs AFTER pre-execute/approval resolution
  // so desktop Office GUI launches (WPS / Keynote / Pages / MS Office / non-headless
  // soffice) are blocked reliably even under `danger-full-access` or subagents.
  const disposeOfficeGuiGuard = ctx.tools.guard((exec) => (
    evaluateOfficeGuiGuard(exec?.name, exec?.arguments)
  ));

  // Monotonic synchronous guard enforcing LobsterAI's browser/web access policy
  // (`webFetch.enabled`, `blockedHostnames`), `web-search` skill policy, and
  // `DshSearchPolicy` on DSH's `web_fetch` / `web_search` tools even under
  // `danger-full-access` or subagents.
  const disposeWebAccessGuard = ctx.tools.guard((exec) => {
    const sessionId = resolveSessionId(exec);
    const bound = sessionId ? resolveSessionContext(ctx, state, sessionId) : undefined;
    return evaluateWebAccessGuard(
      exec?.name,
      exec?.arguments,
      {
        webFetchEnabled: state.webAccessPolicy.webFetchEnabled,
        webSearchEnabled: isWebSearchEnabledByPolicy(state.skillsPolicy, bound?.allowedSkillIds),
        blockedHostnames: state.webAccessPolicy.blockedHostnames,
        searchPolicy: state.searchPolicy,
      },
      {
        llmProvider: exec?.agent?.session?.requestContext?.()?.provider,
      },
    );
  });

  const pluginProofs = new WeakMap();
  const deletionProofs = new WeakMap();
  const fsArgsProofs = new WeakMap();
  const localRelays = new WeakMap();
  state.localChildRelays ??= new WeakMap();
  const preflightPolicy = new WeakMap();
  const policyOwner = (exec) => {
    let id = resolveSessionId(exec);
    for (let depth = 0; id && depth <= 4; depth++) {
      const root = state.sessionContexts.get(id);
      if (root) return root;
      id = ctx.get('agents')?.get(id)?.session?.header?.parentSession;
    }
  };
  ctx.on('tools/pre-execute', (exec, next) => {
    // DSH 0.3 sets host only for execution on another machine. A desktop
    // workspace, command approval or file identity cannot authorize that host.
    if (exec.host !== undefined) {
      return { kind: 'deny', reason: 'LobsterAI desktop approvals only cover tools running on this machine.' };
    }
    const planDenial = planToolDenial(ctx, exec);
    if (planDenial) return { kind: 'deny', reason: planDenial };
    preflightPolicy.set(exec, policyOwner(exec));
    return next();
  }, { prepend: true });
  ctx.on('tools/post-execute', (exec, result, next) => {
    const parent = localRelays.get(exec);
    const messageId = result?.value?.messageId;
    if (parent && !result.isError && typeof messageId === 'string'
      && state.sessionContexts.get(resolveSessionId(exec)) === parent) {
      let ids = state.localChildRelays.get(parent);
      if (!ids) state.localChildRelays.set(parent, ids = new Set());
      if (ids.size >= 128) ids.delete(ids.values().next().value);
      ids.add(messageId);
    }
    return next();
  });

  // Other approval providers may answer first. Reapply the machine-wide restrictions at
  // the final invocation boundary, including tools invoked from another tool.
  const disposeRemoteGuard = ctx.tools.guard(exec => {
    const planDenial = planToolDenial(ctx, exec);
    if (planDenial) return planDenial;
    const sessionId = resolveSessionId(exec);
    const bound = resolveSessionContext(ctx, state, sessionId);
    const proof = pluginProofs.get(exec);
    if (proof || requiresPluginApproval(exec.name)) {
      pluginProofs.delete(exec);
      if (!proof || proof !== pluginApprovalProof(exec, bound, state.defaultPermissionPreset)
        || preflightPolicy.get(exec) !== policyOwner(exec)) {
        return 'Plugin authorization is missing or the request changed after approval.';
      }
    }
    const deletion = deletionProofs.get(exec);
    if (deletion && (exec.arguments.workdir !== deletion.explicitWorkdir
      || workspaceDeletion(exec.arguments.command, deletion.workdir)?.fingerprint !== deletion.fingerprint)) {
      return 'Workspace deletion target changed after approval.';
    }
    const expectedFsArgs = fsArgsProofs.get(exec);
    if (expectedFsArgs !== undefined && JSON.stringify(exec.arguments) !== expectedFsArgs) {
      return 'File operation arguments changed after approval.';
    }
    const expected = bound?.permissionPreset ?? state.defaultPermissionPreset;
    if (bound?.permissionPreset && (preflightPolicy.get(exec) !== policyOwner(exec)
      || exec.agent?.session?.header?.origin !== 'subagent'
        && ctx.get('permissionPresets')?.current?.(exec.agent?.session) !== expected)) {
      return 'Session permission changed; obtain a new decision.';
    }
    const parent = state.sessionContexts.get(sessionId);
    if (exec.name === 'send_message' && parent?.traceId && parent.remoteRequestId === null
      && parent.remoteAllowedAgentIds === null) localRelays.set(exec, parent);
    if (computerUseDenied(bound, exec.name) || Array.isArray(bound?.remoteAllowedAgentIds)
      && (remoteToolDenied(bound, exec.name, exec.arguments, state.remoteBrowserInApp) || !bound.remoteRequestId || !state.bridgeUrl)) {
      return 'This tool requires a locally authorized session.';
    }
  });

  ctx.on('tools/pre-execute', async (exec, next) => {
    const sessionId = resolveSessionId(exec);
    const bound = resolveSessionContext(ctx, state, sessionId);

    const remote = Array.isArray(bound?.remoteAllowedAgentIds);
    if (computerUseDenied(bound, exec.name) || remote && (remoteToolDenied(bound, exec.name, exec.arguments, state.remoteBrowserInApp) || !bound.remoteRequestId || !state.bridgeUrl)) {
      return { kind: 'deny', reason: 'This tool requires a locally authorized session.' };
    }
    const sensitive = requiresPluginApproval(exec.name);
    const proof = sensitive && pluginApprovalProof(exec, bound, state.defaultPermissionPreset);
    if (sensitive && (!state.bridgeUrl || !proof)) {
      return { kind: 'deny', reason: 'This plugin operation requires a local interactive session.' };
    }
    if (!state.bridgeUrl) return next();
    let effectiveWorkdir;
    if (exec.name === 'bash' && exec.arguments?.workdir === undefined) {
      try {
        const tool = exec.definition;
        effectiveWorkdir = await tool?.[bashWorkdirProof]?.(exec);
      } catch { /* Without proof, the desktop retains the approval. */ }
    } else if (exec.name === 'pwsh') {
      try {
        const tool = exec.definition;
        effectiveWorkdir = await tool?.[Symbol.for('lobsterai.pwshApproval.v1')]?.(exec);
      } catch { /* An unverified PowerShell request remains desktop-only. */ }
    } else if (FS_MUTATION_TOOLS.has(exec.name) && exec.agent) {
      try {
        const cwd = await ctx.get('workingDirectory')?.ensure?.(exec.agent, exec.signal);
        if (typeof cwd === 'string' && cwd.length > 0) {
          effectiveWorkdir = cwd;
        }
      } catch { /* Relative file paths will rely on session cwd or remain local-only. */ }
    } else if (exec.name === DELIVER_FILE_TOOL || exec.name === 'pdf_edit') {
      effectiveWorkdir = resolveSessionWorkspaceDir(ctx, state, sessionId, bound, exec.agent);
    }
    const bashArgumentsAttested = exec.name === 'bash'
      && exec.definition?.[Symbol.for('lobsterai.bashEscalationArguments.v1')]?.(exec) === true;
    let fsArgumentsAttested = false;
    if (FS_MUTATION_TOOLS.has(exec.name) && exec.arguments && typeof exec.arguments === 'object' && !Array.isArray(exec.arguments)) {
      try {
        Object.freeze(exec.arguments);
        fsArgsProofs.set(exec, JSON.stringify(exec.arguments));
        fsArgumentsAttested = true;
      } catch { /* Without argument attestation, the desktop retains the approval. */ }
    }
    const workdir = exec.arguments?.workdir ?? effectiveWorkdir;
    const deletion = exec.name === 'bash' && typeof workdir === 'string'
      ? workspaceDeletion(exec.arguments.command, workdir) : undefined;
    if (deletion) deletionProofs.set(exec, { workdir, explicitWorkdir: exec.arguments.workdir, fingerprint: deletion.fingerprint });
    const response = await callLobsterBridge(
      state,
      '/dsh-bridge/approval-evaluate',
      {
        toolName: exec.name,
        ...(sensitive ? { requiresPluginApproval: true } : {}),
        ...(deletion ? { workspaceDeletion: deletion } : {}),
        ...(effectiveWorkdir ? { effectiveWorkdir } : {}),
        ...(exec.name === 'pwsh' && effectiveWorkdir ? { pwshArgumentsAttested: true } : {}),
        ...(bashArgumentsAttested ? { bashArgumentsAttested } : {}),
        ...(fsArgumentsAttested ? { fsArgumentsAttested } : {}),
        ...(remote ? { remoteRequestId: bound.remoteRequestId } : {}),
        args: exec.arguments,
        callId: exec.callId,
        sessionId,
        agentId: bound?.agentId ?? 'main',
        coworkSessionId: bound?.coworkSessionId,
        executionMode: bound?.executionMode,
        permissionPreset: bound?.permissionPreset ?? state.defaultPermissionPreset,
      },
      exec.signal,
    );

    if (!response.available || !response.ok || !response.data || typeof response.data !== 'object') {
      return remote || sensitive ? { kind: 'deny', reason: 'Remote authorization unavailable.' } : next();
    }

    const decision = /** @type {Record<string, unknown>} */ (response.data);
    if (sensitive && decision.kind !== 'ask' && decision.kind !== 'deny' && decision.kind !== 'cancel') {
      return { kind: 'deny', reason: 'Plugin confirmation unavailable.' };
    }
    switch (decision.kind) {
      case 'allow':
        if (exec.agent?.session?.header?.origin === 'subagent') return next();
        return { kind: 'allow' };
      case 'deny':
        return {
          kind: 'deny',
          reason: typeof decision.reason === 'string' && decision.reason.length > 0
            ? decision.reason
            : `Tool "${exec.name}" was blocked by LobsterAI safety policy.`,
        };
      case 'ask':
        if (proof) pluginProofs.set(exec, proof);
        return {
          kind: 'ask',
          reason: typeof decision.reason === 'string' && decision.reason.length > 0
            ? decision.reason
            : `LobsterAI approval required for tool "${exec.name}".`,
        };
      case 'cancel':
        return { kind: 'cancel' };
      default:
        return next();
    }
  });

  ctx.effect(() => () => {
    disposeOfficeGuiGuard();
    disposeWebAccessGuard();
    disposeRemoteGuard();
    state.pluginsReady.approvalGuard = false;
  }, 'lobster-approval-guard cleanup');

  state.pluginsReady.approvalGuard = true;
}
