'use strict';

// Build a self-contained DeepSeek Harness (dsh) runtime under
// vendor/dsh-runtime/<target-id>, mirroring the OpenClaw runtime pipeline but
// starting from the published npm package instead of a source checkout:
//
//   npm pack @deepseek-ai/dsh@<pinned> -> extract -> npm install --omit=dev
//   (platform/arch scoped) -> bundle pinned pnpm -> apply pinned patches
//   -> prune -> verify layout
//
// The pinned versions live in package.json under the "dsh" field. The result
// is offline-complete: user machines never run npm or download anything to
// run dsh. Installing a dsh plugin does download it, with the pnpm bundled
// here (dsh's plugin manager requires pnpm 11+ and user machines have none).

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { resolveTarCommand } = require('./dsh-tar.cjs');

const LOG_TAG = '[build-dsh-runtime]';
const BUILDER_VERSION = 5;

function log(message) {
  console.log(`${LOG_TAG} ${message}`);
}

function warn(message) {
  console.warn(`${LOG_TAG} WARN: ${message}`);
}

function fail(message) {
  console.error(`${LOG_TAG} ${message}`);
  process.exit(1);
}

// Files no runtime reads. Mirrors scripts/prune-openclaw-runtime.cjs, with one
// deliberate difference: LICENSE files stay. We redistribute this runtime, and
// dsh is MIT — the licence text has to travel with the copies.
const PRUNE_FILE_PATTERNS = [
  /\.map$/i,
  /\.d\.ts$/i,
  /\.d\.cts$/i,
  /\.d\.mts$/i,
  /^readme(\.(md|txt|rst))?$/i,
  /^changelog(\.(md|txt|rst))?$/i,
  /^history(\.(md|txt|rst))?$/i,
  /^authors(\.(md|txt))?$/i,
  /^contributors(\.(md|txt))?$/i,
  /^\.eslintrc/i,
  /^\.prettierrc/i,
  /^\.editorconfig$/i,
  /^\.npmignore$/i,
  /^\.gitignore$/i,
  /^\.gitattributes$/i,
  /^tsconfig(\..+)?\.json$/i,
  /^jest\.config/i,
  /^vitest\.config/i,
  /^\.babelrc/i,
  /^babel\.config/i,
  /\.test\.\w+$/i,
  /\.spec\.\w+$/i,
];

const PRUNE_DIR_NAMES = new Set(['test', 'tests', '__tests__', '__mocks__', '.github', 'example', 'examples', 'coverage']);

// Large optional platform binaries that LobsterAI replaces with native
// implementations (Office editors/PDF preview, speech). Keep the tiny JS
// wrapper packages so untouched DSH manifests still resolve if loaded bare;
// `@lobsterai/dsh-bundle` disables the corresponding Cordis rows.
const PRUNE_HEAVY_SCOPED_PREFIXES = [
  { scope: '@deepseek-ai', prefix: 'libreoffice-kit-' },
];
const PRUNE_HEAVY_UNSCOPED_PREFIXES = [
  'sherpa-onnx-',
];

// `git apply` can report success while a patch lands somewhere unexpected, and
// an upstream refactor can move the code a patch targets. Each patch therefore
// declares a string that must exist afterwards, so a silent no-op fails the
// build instead of shipping a runtime that quietly lost the fix.
const PATCH_SENTINELS = [
  ...[
    ['lib/bin.js', 'import { enableStartupSources } from "./lobsterai-startup.mjs"'],
    ['lib/bin.js', 'const startup = enableStartupSources("'],
    ['lib/bin.js', 'startup?.deregister();'],
    ['lib/lobsterai-startup.mjs', 'const hooks = registerHooks({'],
    ['lib/lobsterai-startup.mjs', 'isWebLaunch(process.argv.slice(2))'],
    ['lib/lobsterai-startup.mjs', 'primeBootstrap();'],
    ['lib/lobsterai-startup.mjs', 'export function readStartupManifest(anchor)'],
    ['node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', 'readStartupManifest(item.anchor) ?? await readFile(item.anchor, "utf8")'],
    ['lib/lobsterai-startup.mjs', "installSources('./lobsterai-openai.zst'"],
    ...['openai-completions', 'openai-responses', 'azure-openai-responses'].map(api => [
      `node_modules/@earendil-works/pi-ai/dist/api/${api}.lazy.js`, 'loadOpenAI(() => import(',
    ]),
    ['node_modules/@deepseek-ai/dsh-client-modules/lib/index.js', 'readStartupClient(baseline) ?? readFileSync(clientPath)'],
  ].map(([file, expect]) => ({
    patch: '46-win32-startup-sources.cjs',
    platform: 'win32',
    file, expect, occurrences: 1,
  })),
  {
    patch: '44-trajectory-list.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js',
    expect: '?{lobsterSessionId:window.lobsterContextSessionId,lobsterIncludeSubagents:true}:{}',
    occurrences: 1,
  },
  {
    patch: '43-turn-todos.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-todo/lib/index.js',
    expect: 'if (event.type === "turn/end") return settleTurnTodos(state, event.data.reason);',
    occurrences: 1,
  },
  {
    patch: '43-turn-todos.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-todo/lib/index.js',
    expect: 'if (event.type === "turn/start" || event.type === "turn/end") return { unfinishedTodos: null, assistantMessagesSinceAnchor: 0 };',
    occurrences: 1,
  },
  {
    patch: '42-workbench-sidebar.cjs',
    file: 'node_modules/@deepseek-ai/dsh-client-ui-layout/lib/client.js',
    expect: 'const sidebarOccupied={getSnapshot:()=>!(typeof window!==`undefined`&&window.lobsterWorkbenchPreview)&&ctx.slots.entries(`sidebar`).length>0',
    occurrences: 1,
  },
  {
    patch: '42-win32-picker-cancel.cjs',
    file: 'node_modules/@deepseek-ai/dsh-host-directory-picker-native/lib/index.js',
    expect: 'const protoEnumProc = lobsterPickerEnumProc ??= koffi.proto("__stdcall", "int", ["void *", "intptr"]);',
    occurrences: 1,
  },
  {
    patch: '41-bundled-overlays.cjs',
    file: 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
    expect: 'return lobsterBundledOverlay(file, content) ?? parsePatchList(',
    occurrences: 1,
  },
  {
    patch: '40-workbench-viewport.cjs',
    file: 'node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js',
    expect: 'useLobsterViewport(react,sessionId,scroll,hasMore&&!running&&!loadingOlder',
    occurrences: 1,
  },
  {
    patch: '40-workbench-viewport.cjs',
    file: 'node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js',
    expect: 'this.historyRequested=true;input.loadOlder(this.historyIntent===`auto`)',
    occurrences: 1,
  },
  {
    patch: '40-workbench-viewport.cjs',
    file: 'node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js',
    expect: 'lobsterFill:()=>session.loadOlder(),loadOlder:auto=>{session.loadOlder(auto===true&&typeof window!==`undefined`&&window.lobsterWorkbenchPreview?{deferConsumption:true,lobsterScroll:true}:{deferConsumption:true})}',
    occurrences: 1,
  },
  {
    patch: '39-workbench-history.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js',
    expect: 'const request=this.prepareOlder(options?.lobsterScroll===true);await request?.promise',
    occurrences: 1,
  },
  {
    patch: '39-workbench-history.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js',
    expect: 'await events.open(lobsterHistory.open(this.sessionId))',
    occurrences: 1,
  },
  {
    patch: '39-workbench-history.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js',
    expect: 'await events.prepend({beforeSeq:request.beforeSeq,...lobsterHistory.older(lobsterScroll)})',
    occurrences: 1,
  },
  {
    patch: '39-workbench-history.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js',
    expect: 'if(entries.length)lobsterHistory.remember(this)',
    occurrences: 1,
  },
  {
    patch: '37-workbench-submission.cjs',
    file: 'node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js',
    expect: 'const lobsterSubmitted=',
    occurrences: 1,
  },
  {
    patch: '36-workbench-navigation.cjs',
    file: 'node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js',
    expect: 'const lobsterOwnsSelection=',
    occurrences: 1,
  },
  {
    patch: '35-workbench-highlighting.cjs',
    file: 'node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js',
    expect: 'lobsterLazyHighlight',
    occurrences: 3,
  },
  {
    patch: '34-workbench-session-list.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/typert.host.js',
    expect: "'lobsterSessionId': z.string().min(1).max(256).readonly().optional()",
    occurrences: 2,
  },
  {
    patch: '34-workbench-session-list.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js',
    expect: ')(this, signal, _request.lobsterSessionId) : this.listState.list(signal, _request?.lobsterSessionId))).filter',
    occurrences: 1,
  },
  {
    patch: '34-workbench-session-list.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js',
    expect: 'this.ctx.sessionQuery.filterSessions([{ kind: "id", values: [lobsterSessionId] }], signal)',
    occurrences: 1,
  },
  {
    patch: '33-workbench-scroll.cjs',
    file: 'node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js',
    expect: 'lobsterReadingUp',
    occurrences: 3,
  },
  {
    patch: '32-client-script-bytes.cjs',
    file: 'node_modules/@deepseek-ai/dsh-client-modules/lib/index.js',
    expect: 'lobsterValidUtf8(bytes.subarray(0, split))',
    occurrences: 1,
  },
  ...[
    ['runner.js', 'sendMessage(this.host, { type: "lobster-job-owned" })'],
    ['index.js', 'if (owner.lobsterEscalationPending) owner.signal("SIGKILL");'],
    ['index.js', 'this.lobsterForced = this.runner.kill("SIGKILL");'],
    ['index.js', 'if (owner.lobsterForced) internals.onForcedRunnerExit?.();'],
    ['index.js', 'onForcedRunnerExit: () => this.live.delete(handle)'],
  ].map(([target, expect]) => ({
    patch: '31-win32-job-escalation.cjs',
    file: `node_modules/@deepseek-ai/dsh-subprocess-local/lib/${target}`,
    expect,
    occurrences: 1,
  })),
  ...[
    ['runner.js', 'this.lobsterJobTerminated = true;'],
    ['runner.js', 'this.lobsterJobTerminated && exitCode === 1 ? "lobster-job-terminated"'],
    ['index.js', 'if (terminated) owner.lobsterJobTerminated = true;'],
    ['runner-launch-2f_K_dxk.js', 'const drainMs = cancelledCapture ? Math.min(100, spec.graceMs) : spec.graceMs;'],
  ].map(([target, expect]) => ({
    patch: '30-win32-cancel-drain.cjs',
    file: `node_modules/@deepseek-ai/dsh-subprocess-local/lib/${target}`,
    expect,
    occurrences: 1,
  })),
  {
    patch: '29-win32-electron-foreground.cjs',
    file: 'node_modules/@deepseek-ai/dsh-pwsh-local/lib/index.js',
    expect: '`${ENCODING_PREAMBLE}${lobsterPwshCommand(spec)}`',
    occurrences: 1,
  },
  ...[
    ['dsh-sandbox-windows-acl/lib/runner.js', 'prepareNodeOptions(process.env, file);'],
    ['dsh-sandbox-windows-acl/lib/lobster-stdio.cjs', 'adapter.installPipes();'],
    ['dsh-sandbox-windows-acl/lib/windows-stdio.mjs', "tracingChannel('child_process.spawn')"],
    ['dsh-tool-pwsh/lib/index.js', '&& electronLaunch(args.command))'],
  ].map(([target, expect]) => ({
    patch: '28-win32-stdio.cjs',
    file: `node_modules/@deepseek-ai/${target}`,
    expect,
    occurrences: 1,
  })),
  ...[
    ['dsh-sandbox-windows-acl/lib/windows-private-directory.mjs', 'function createPrivateTemp(root)'],
    ['dsh-sandbox-windows-acl/lib/index.js', 'export { createPrivateTemp }'],
    ['dsh-sandbox-windows-acl/lib/runner.js', 'ownedTempDir = createPrivateTemp(parsed.temp);'],
    ['dsh-sandbox-local/lib/index.js', 'tempDir = createPrivateTemp(tmpdir());'],
  ].map(([target, expect]) => ({
    patch: '45-win32-private-directory.cjs',
    file: `node_modules/@deepseek-ai/${target}`,
    expect,
    occurrences: 1,
  })),
  ...['dsh-bash-local', 'dsh-pwsh-local', 'dsh-subprocess-local'].map(pkg => ({
    patch: '26-shell-environment.cjs',
    file: `node_modules/@deepseek-ai/${pkg}/lib/index.js`,
    expect: pkg === 'dsh-subprocess-local' ? 'delete env.ELECTRON_RUN_AS_NODE;' : '{ ELECTRON_RUN_AS_NODE: void 0 }',
    occurrences: 1,
  })),
  {
    patch: '26-shell-environment.cjs',
    file: 'node_modules/@deepseek-ai/dsh-subprocess-local/lib/index.js',
    expect: 'lobsterPrepareAclRunner(spec.argv, env);',
    occurrences: 2,
  },
  {
    patch: '26-shell-environment.cjs',
    file: 'node_modules/@deepseek-ai/dsh-sandbox-windows-acl/lib/runner.js',
    expect: 'lobsterRestoreChildMode(process.env);',
    occurrences: 1,
  },
  {
    patch: '27-read-image-cancel.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-fs/lib/index.js',
    expect: 'const progress = lobsterImageProgress(ctx, exec);',
    occurrences: 1,
  },
  {
    patch: '27-read-image-cancel.cjs',
    file: 'node_modules/@deepseek-ai/dsh-attachment-local/lib/index.js',
    expect: "progress?.phase('queue');",
    occurrences: 1,
  },
  {
    patch: '27-session-list-identity.cjs',
    file: 'node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js',
    expect: 'SessionPathMismatchError',
    occurrences: 3,
  },
  ...['win32', 'darwin'].flatMap(platform => [
    ['dsh-app-boot/lib/index.js', 'const wideBatch = lobsteraiStartupPool;', 1],
    ['dsh-app-boot/lib/index.js', 'const readAhead = wideBatch ? 48 : 8;', 1],
    ['dsh-app-boot/lib/index.js', 'await Promise.all(pending.splice(0, batch.length));', 1],
    ['dsh-otel/lib/index.js', 'requireReporter("./lobsterai-reporters.mjs")', 2],
    ['dsh-otel/lib/lobsterai-reporters.mjs', 'export { EventLogReporter, SessionLogReporter };', 1],
    ['dsh-plugin-manager/lib/index.js', '(await import("execa")).execa(', 7],
  ].map(([file, expect, occurrences]) => ({
    patch: `26-${platform}-cold-start.cjs`,
    platform,
    file: 'node_modules/@deepseek-ai/' + file,
    expect,
    occurrences,
  }))),
  {
    patch: '25-openai-stream-error.cjs',
    file: 'node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js',
    expect: 'onLobsterStreamError: options?.onLobsterStreamError,',
    occurrences: 1,
  },
  {
    patch: '25-openai-stream-error.cjs',
    file: 'node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js',
    expect: 'options?.onLobsterStreamError?.(error.error.code, error.error.type);',
    occurrences: 1,
  },
  {
    patch: '24-win32-startup-feedback.cjs',
    file: 'node_modules/@deepseek-ai/dsh-subprocess-local/lib/runner.js',
    expect: 'if (post(currentThread(), marker, 0, 0)) get(msg, null, marker, marker);',
    occurrences: 1,
  },
  {
    patch: '24-win32-startup-feedback.cjs',
    file: 'node_modules/@deepseek-ai/dsh-win32-process/lib/index.js',
    expect: 'dwFlags: 257 | 0x80,',
    occurrences: 2,
  },
  {
    patch: '23-goal-round-limit.cjs',
    file: 'node_modules/@deepseek-ai/dsh-goal/lib/index.js',
    expect: 'request.maxGoalRounds ?? objectiveRoundLimit(request.objective) ?? defaultMaxGoalRounds',
    occurrences: 1,
  },
  ...[
    'await reconcileLegacyDirectories(this, legacy, duplicates)',
    'await repairWorkspaceMembership(this, duplicates)',
    'deferredMembership: new Set()',
    'await this.host.repairDeferred(sessionId, this.id)',
    'await confirmedWorkspaceDeletions(this)',
    'forgetDeletedSession(id) {',
  ].map(expect => ({
    patch: '22-workspace-membership.cjs',
    file: 'node_modules/@deepseek-ai/dsh-workspace/lib/index.js',
    expect,
    occurrences: 1,
  })),
  {
    patch: '22-workspace-membership.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-workspace-controller/lib/index.js',
    expect: 'sessionIds: record.sessionIds.filter(id => this.ctx.workspaceRegistry.host.sessionIndexed(id))',
    occurrences: 1,
  },
  {
    patch: '22-workspace-membership.cjs',
    file: 'node_modules/@deepseek-ai/dsh-workspace/lib/workspace-membership.mjs',
    expect: 'export async function repairWorkspaceMembership(',
    occurrences: 1,
  },
  {
    patch: '22-workspace-membership.cjs',
    file: 'node_modules/@deepseek-ai/dsh-workspace/lib/workspace-deletions.mjs',
    expect: 'export async function forgetWorkspaceSessions(',
    occurrences: 1,
  },
  ...[
    ['dsh-app-boot', '/^lobsterai-base-[0-9a-f]{16}$/.test(context.name)'],
    ['dsh-config-editor', '/^lobsterai-base-[0-9a-f]{16}$/.test(context.name)'],
    ['dsh-api-session-controller', 'if (!process.env.LOBSTERAI_DSH_BRIDGE_URL) this.ctx.agentDefaultModel.saveSelection(selected)'],
    ['dsh-app-boot', 'writeFileSync(tmp, JSON.stringify(manifest, void 0, 2)'],
    ['dsh-atomic-write', 'flush: !!lobsterProfile'],
  ].map(([pkg, expect]) => ({
    patch: '21-profile-recovery.cjs',
    file: `node_modules/@deepseek-ai/${pkg}/lib/index.js`,
    expect,
    occurrences: 1,
  })),
  ...[
    ['dsh-atomic-write/lib/credential-lock.mjs', 'async function recoverCredentialLock('],
    ['dsh-atomic-write/lib/index.js', 'if (managed) await publishCredentialLock(lockPath);'],
    ['dsh-credentials-local/lib/index.js', 'await recoverCredentialLock(this.spec.filename);'],
    ['dsh-credentials-local/lib/index.js', 'async lobsterReadCommittedRecord(key)'],
    ['dsh-credentials-local/lib/index.js', 'lobsterHasManagedCredentials()'],
    ['dsh-host-authentication-token/lib/index.js', 'await credentials.lobsterReadCommittedRecord(AUTH_RECORD_KEY)'],
    ['dsh-host-authentication-token/lib/index.js', 'ctx.credentials.lobsterHasManagedCredentials()'],
    ['dsh-client-remote-connection/lib/index.js', 'await credentials.lobsterReadCommittedRecord(RECORD_KEY)'],
    ['dsh-client-remote-connection/lib/index.js', 'ctx.credentials.lobsterHasManagedCredentials()'],
  ].map(([file, expect]) => ({
    patch: '19-credential-lock.cjs',
    file: `node_modules/@deepseek-ai/${file}`,
    expect,
    occurrences: 1,
  })),
  {
    patch: '18-plugin-runtime.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tools/lib/index.js',
    expect: 'lobsterOwner: this.ctx.fiber?.entry?.options?.name',
    occurrences: 1,
  },
  {
    patch: '18-plugin-runtime.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tools/lib/index.js',
    expect: 'lobsterRegistration(name, scope) {',
    occurrences: 1,
  },
  {
    patch: '18-plugin-runtime.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js',
    expect: 'LOBSTER_REQUEST_ID_CONFLICT',
    occurrences: 1,
  },
  {
    patch: '18-cold-list-projections.cjs',
    file: 'node_modules/@deepseek-ai/dsh-session-projection-cache/lib/index.js',
    expect: 'async warmColdListProjections(data, keys) {',
    occurrences: 1,
  },
  {
    patch: '17-continue-truncated-step.cjs',
    file: 'node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js',
    expect: 'return continueTruncatedStep(this, decision, message, signal);',
    occurrences: 1,
  },
  {
    patch: '17-continue-truncated-step.cjs',
    file: 'node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js',
    expect: 'lobsterai/native-output-limit',
    occurrences: 1,
  },
  {
    patch: '17-continue-truncated-step.cjs',
    file: 'node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js',
    expect: 'plugin:lobsterai/passive-context',
    occurrences: 1,
  },
  {
    patch: '17-file-reference-dispose-guard.cjs',
    file: 'node_modules/@deepseek-ai/dsh-file-reference-local/lib/index.js',
    expect: 'const task = Promise.resolve(fiber.dispose()).catch((error) => {',
    occurrences: 1,
  },
  ...[
    ['dsh-tool-fs', 'lobsteraiReadImage: true'],
    ['dsh-llm', 'projectedMessages = projectRepeatedImageReads(projectedMessages)'],
    ['dsh-token-meter', 'lobsteraiReadImage: _readImage, ...reference'],
    ['dsh-compaction-image-offload', 'const targets = collectImageOffloadTargets(session, sourceEventSeqs, count)'],
  ].map(([pkg, expect]) => ({
    patch: '14-reuse-read-images.cjs',
    file: `node_modules/@deepseek-ai/${pkg}/lib/index.js`,
    expect,
    occurrences: 1,
  })),
  {
    patch: '13-edit-recovery.cjs',
    file: 'node_modules/@deepseek-ai/dsh-util-file-operations/lib/index.js',
    expect: 'editMismatchHint(content, oldString)',
    occurrences: 1,
  },
  {
    patch: '13-edit-recovery.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-fs/lib/index.js',
    expect: 'No content changed in',
    occurrences: 1,
  },
  {
    patch: '12-win32-job-no-console.cjs',
    file: 'node_modules/@deepseek-ai/dsh-win32-process/lib/index.js',
    expect: '1028 | 0x08000000, environment',
    occurrences: 1,
  },
  {
    patch: '11-bind-pwsh-approval.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-pwsh/lib/index.js',
    expect: 'lobsterai.pwshApproval.v1',
    occurrences: 1,
  },
  {
    patch: '10-bind-bash-escalation.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-bash/lib/index.js',
    expect: 'lobsterai.bashEscalationArguments.v1',
    occurrences: 1,
  },
  {
    patch: '09-attest-quiet-job-receipt.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-jobs/lib/index.js',
    expect: 'plugin:lobsterai/quiet-job-receipt',
    occurrences: 1,
  },
  ...['dsh-tool-skill', 'dsh-agent', 'dsh-working-directory', 'dsh-repeat-tool-reminder', 'dsh-tool-todo', 'dsh-tool-registry-ptc'].map((pkg) => ({
    patch: '06-remote-passive-context.cjs',
    file: 'node_modules/@deepseek-ai/' + pkg + '/lib/index.js',
    expect: 'plugin:lobsterai/passive-context',
    occurrences: 1,
  })),
  {
    patch: '06-remote-passive-context.cjs',
    platform: 'darwin',
    file: 'node_modules/@deepseek-ai/dsh-cua-macos/lib/index.js',
    expect: 'plugin:lobsterai/passive-context',
    occurrences: 1,
  },
  {
    patch: '08-attest-requested-skill.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-skill/lib/index.js',
    expect: 'plugin:lobsterai/skill-invocation',
    occurrences: 1,
  },
  {
    patch: '05-bash-approval-workdir.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-bash/lib/index.js',
    expect: 'lobsterai.bashApprovalWorkdir.v1',
    occurrences: 1,
  },
  {
    patch: '03-remote-bash-result.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-bash/lib/index.js',
    expect: 'lobsterBashExitCode: value.exitCode',
    occurrences: 1,
  },
  {
    patch: '03-remote-bash-result.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-pwsh/lib/index.js',
    expect: 'lobsterBashExitCode: value.exitCode',
    occurrences: 1,
  },
  {
    patch: '04-question-call-id.cjs',
    file: 'node_modules/@deepseek-ai/dsh-tool-ask-user/lib/index.js',
    expect: 'callId: exec.callId, signal: exec.signal',
    occurrences: 2,
  },
  {
    patch: '02-remote-waterfall-receipt.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-gateway/lib/index.js',
    expect: 'Decision receipt durability unavailable',
    occurrences: 1,
  },
  {
    // The require-builtin addon rejects our Electron's V8 fingerprint, so
    // internalModules() must reach Node internals via --expose-internals.
    patch: '01-app-boot-expose-internals-fallback.cjs',
    file: 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
    expect: '--expose-internals',
    minOccurrences: 1,
  },
  {
    patch: '01-app-boot-expose-internals-fallback.cjs',
    file: 'node_modules/@deepseek-ai/dsh-app-boot/lib/worker/profile-resolution-bootstrap.js',
    expect: '--expose-internals',
    minOccurrences: 1,
  },
  {
    patch: '02-app-boot-startup-timings.cjs',
    file: 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
    expect: 'markBoot("tree-loaded");',
    occurrences: 1,
  },
  {
    patch: '03-hmr-electron-module-binding.cjs',
    file: 'node_modules/@deepseek-ai/dsh-hmr/lib/index.js',
    expect: 'process.versions.electron && requireInternal("internal/test/binding")',
    occurrences: 1,
  },
  {
    patch: '04-preserve-session-images.cjs',
    file: 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js',
    expect: '// LobsterAI keeps admitted images in session history across model switches.',
    occurrences: 1,
  },
  {
    patch: '04-preserve-session-images.cjs',
    file: 'node_modules/@deepseek-ai/dsh-llm/lib/index.js',
    expect: 'const readonlyPath = this.fileReadPath(ref, true);',
    occurrences: 1,
  },
];

const TARGETS = {
  'mac-arm64': { platform: 'darwin', arch: 'arm64' },
  'mac-x64': { platform: 'darwin', arch: 'x64' },
  'win-x64': { platform: 'win32', arch: 'x64' },
  'linux-x64': { platform: 'linux', arch: 'x64' },
};

module.exports = { BUILDER_VERSION, PATCH_SENTINELS };
if (require.main !== module) {
  return;
}

const targetId = (process.argv[2] || '').trim();
if (!targetId || !TARGETS[targetId]) {
  fail(`Usage: node scripts/build-dsh-runtime.cjs <${Object.keys(TARGETS).join('|')}>`);
}
const target = TARGETS[targetId];
const isCrossBuild = target.platform !== process.platform || target.arch !== process.arch;
// npm cannot infer a Linux libc on a macOS/Windows host. Use the Ubuntu
// build's ABI unless the caller explicitly targets musl.
const crossLinuxLibc = isCrossBuild && target.platform === 'linux'
  ? process.env.npm_config_libc || 'glibc'
  : null;

const rootDir = path.resolve(__dirname, '..');
const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const dshMeta = rootPkg.dsh;
if (!dshMeta || !dshMeta.version || !dshMeta.npm) {
  fail('package.json is missing the "dsh" field ({ version, npm }).');
}
const dshVersion = dshMeta.version;
const dshPackage = dshMeta.npm;
// This release's Cordis plugins require the same exact Zod version. Pin it at
// the runtime root so the plugins load a single copy during startup.
const sharedZodVersion = '4.6.6';
// Exact pnpm release bundled for dsh's plugin manager. Keep it on the major the
// upstream repo pins in its own packageManager field: the manager reads pnpm 11
// settings (allowBuilds) and output formats.
const pnpmVersion = typeof dshMeta.pnpm === 'string' ? dshMeta.pnpm.trim() : '';
if (!/^\d+\.\d+\.\d+$/.test(pnpmVersion)) {
  fail('package.json "dsh.pnpm" must pin an exact pnpm version (e.g. "11.28.5").');
}
const registry = process.env.DSH_NPM_REGISTRY || dshMeta.registry || '';

const runtimeBaseDir = path.join(rootDir, 'vendor', 'dsh-runtime');
const outDir = path.join(runtimeBaseDir, targetId);
const buildInfoPath = path.join(outDir, 'runtime-build-info.json');
const patchesDir = path.join(rootDir, 'scripts', 'dsh-patches', dshVersion);
// Mirrors DSH_PNPM_PACKAGE_RELPATH in src/main/libs/dshRuntime.ts.
const PNPM_PACKAGE_RELPATH = 'package-manager/pnpm';
const pnpmPackageDir = path.join(outDir, ...PNPM_PACKAGE_RELPATH.split('/'));

function runOrFail(command, args, options, description) {
  // `tar` is resolved to an absolute path by the caller, so it never needs a shell.
  const useShell = process.platform === 'win32' && (command === 'npm' || command === 'git');
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: useShell,
    ...options,
  });
  if (result.error) {
    fail(`${description} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${description} exited with code ${result.status}`);
  }
  return result;
}

function computePatchHash() {
  const patchFiles = listPatchFileNames();
  const required = new Set(PATCH_SENTINELS.map(({ patch }) => patch));
  for (const patch of required) {
    if (!patchFiles.includes(patch)) fail(`Missing required DSH ${dshVersion} patch: ${patch}`);
  }
  for (const patch of patchFiles) {
    if (!required.has(patch)) fail(`Missing PATCH_SENTINELS check for ${patch}`);
  }
  // Include runtime modules copied by patches as well as the transforms.
  const hashedFiles = fs.existsSync(patchesDir)
    ? fs.readdirSync(patchesDir).filter((name) => /\.[cm]js$/.test(name)).sort()
    : [];
  const hash = crypto.createHash('sha256');
  for (const name of hashedFiles) {
    hash.update(name);
    hash.update(fs.readFileSync(path.join(patchesDir, name)));
  }
  return hash.digest('hex');
}

function listPatchFileNames() {
  if (!fs.existsSync(patchesDir)) return [];
  return fs
    .readdirSync(patchesDir)
    .filter((name) => name.endsWith('.cjs'))
    .sort();
}

function listPatchFiles() {
  return listPatchFileNames().map((name) => path.join(patchesDir, name));
}

function missingCrossPrebuild() {
  if (!isCrossBuild) return undefined;
  const platformArch = `${target.platform}-${target.arch}`;
  const sharpTarget = crossLinuxLibc === 'musl' ? `linuxmusl-${target.arch}` : platformArch;
  const abi = { darwin: '', win32: '-msvc', linux: crossLinuxLibc === 'musl' ? '-musl' : '-gnu' }[target.platform];
  return [
    `@koromix/koffi-${platformArch}`,
    `@img/sharp-${sharpTarget}`,
    `node-addon-require-builtin-${platformArch}${abi}`,
    `node-pty/prebuilds/${platformArch}`,
  ].find(relative => {
    const dir = path.join(outDir, 'node_modules', relative);
    return !fs.existsSync(dir) || !fs.readdirSync(dir, { recursive: true }).some(name => name.endsWith('.node'));
  });
}

function isPinnedDshPackage(manifest) {
  return manifest.name === dshPackage && manifest.version === dshVersion;
}

function isRuntimeComplete() {
  return (
    isPinnedDshPackage(JSON.parse(fs.readFileSync(path.join(outDir, 'package.json'), 'utf8'))) &&
    fs.existsSync(path.join(outDir, 'lib', 'bin.js')) &&
    (target.platform !== 'win32' || ['lobsterai-startup.zst', 'lobsterai-openai.zst']
      .every(file => fs.existsSync(path.join(outDir, 'lib', file)))) &&
    fs.existsSync(path.join(outDir, 'node_modules')) &&
    fs.existsSync(path.join(outDir, 'node_modules', 'zod', 'package.json')) &&
    fs.existsSync(path.join(outDir, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'index.html')) &&
    fs.existsSync(path.join(pnpmPackageDir, 'package.json')) &&
    !missingCrossPrebuild()
  );
}

const patchHash = computePatchHash();

// Idempotency: skip the build when the pinned version, patches, and layout all
// match, unless DSH_FORCE_BUILD=1 is set.
if (process.env.DSH_FORCE_BUILD !== '1' && fs.existsSync(buildInfoPath)) {
  try {
    const info = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
    if (
      info.dshVersion === dshVersion &&
      info.patchHash === patchHash &&
      info.target === targetId &&
      info.pnpmVersion === pnpmVersion &&
      info.builderVersion === BUILDER_VERSION &&
      isRuntimeComplete()
    ) {
      assertPatchesLanded({ quiet: true });
      log(`Runtime ${targetId} for dsh ${dshVersion} (pnpm ${pnpmVersion}) is up to date. Set DSH_FORCE_BUILD=1 to rebuild.`);
      process.exit(0);
    }
  } catch (_e) {
    // Missing or corrupt build info or runtime manifest — rebuild.
  }
}

if (isCrossBuild) {
  warn(
    `Cross-building ${targetId} on ${process.platform}-${process.arch}: npm install scripts (e.g. node-pty prebuild) run on the ` +
      'host and key on process.platform, so native artifacts may be wrong. Build each platform on its own machine.'
  );
}

log(
  `Building dsh runtime ${targetId} (${dshPackage}@${dshVersion}, pnpm ${pnpmVersion}, ` +
    `patches: ${patchHash === 'none' ? 'none' : patchHash.slice(0, 12)})`
);

const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-runtime-'));
process.on('exit', () => {
  try {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  } catch (_e) {
    // Best-effort cleanup.
  }
});

// [1/7] Download the published CLI package tarball. `npm pack` of a remote
// spec only downloads; no scripts run locally.
const packArgs = ['pack', `${dshPackage}@${dshVersion}`, '--pack-destination', stagingDir, '--loglevel=error'];
if (registry) packArgs.push(`--registry=${registry}`);
runOrFail('npm', packArgs, { cwd: stagingDir }, 'npm pack');

const tarball = fs.readdirSync(stagingDir).find((name) => name.endsWith('.tgz'));
if (!tarball) {
  fail(`npm pack produced no tarball in ${stagingDir}`);
}

// [2/7] Extract. npm tarballs always wrap contents in a "package/" directory.
runOrFail(resolveTarCommand(), ['-xzf', path.join(stagingDir, tarball), '-C', stagingDir], {}, 'tar extract');
const extractedDir = path.join(stagingDir, 'package');
if (!fs.existsSync(path.join(extractedDir, 'package.json'))) {
  fail(`Extracted tarball has no package.json at ${extractedDir}`);
}
const runtimePkg = JSON.parse(fs.readFileSync(path.join(extractedDir, 'package.json'), 'utf8'));
if (!isPinnedDshPackage(runtimePkg)) {
  fail(`Packed ${runtimePkg.name}@${runtimePkg.version}, expected ${dshPackage}@${dshVersion}`);
}

// [3/7] Lay down the runtime root and neutralize the manifest: devDependencies
// must not resolve and the CLI package's own lifecycle scripts must never run.
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(runtimeBaseDir, { recursive: true });
fs.cpSync(extractedDir, outDir, { recursive: true });

const runtimePkgPath = path.join(outDir, 'package.json');
delete runtimePkg.devDependencies;
delete runtimePkg.scripts;
runtimePkg.dependencies.zod = sharedZodVersion;
if (isCrossBuild) {
  // Koffi's installer probes the build machine and attempts a local compile
  // when it cannot load the target ABI. Require its target prebuild instead.
  runtimePkg.allowScripts = { ...runtimePkg.allowScripts, koffi: false };
}
fs.writeFileSync(runtimePkgPath, `${JSON.stringify(runtimePkg, null, 2)}\n`);

// [4/7] Install production dependencies scoped to the target platform/arch so
// npm selects the matching optionalDependencies prebuilds (ripgrep, koffi,
// landlock, require-builtin). Transitive install scripts stay enabled — the
// node-pty prebuild/chmod steps are required.
const installEnv = {
  ...process.env,
  // npm selects optional dependencies by os/cpu. Keep platform/arch for
  // lifecycle scripts that implement their own native prebuild selection.
  npm_config_os: target.platform,
  npm_config_cpu: target.arch,
  npm_config_platform: target.platform,
  npm_config_arch: target.arch,
};
if (registry) installEnv.npm_config_registry = registry;
if (crossLinuxLibc) installEnv.npm_config_libc = crossLinuxLibc;

const installArgs = ['install', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'];
const firstInstall = spawnSync('npm', installArgs, {
  cwd: outDir,
  env: installEnv,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (firstInstall.status !== 0) {
  warn('npm install failed; retrying with --legacy-peer-deps');
  runOrFail('npm', [...installArgs, '--legacy-peer-deps'], { cwd: outDir, env: installEnv }, 'npm install (legacy peer deps)');
}

// [5/7] Bundle the pinned pnpm. `dsh web` started directly hands pnpm
// operations to `pnpm` on PATH, which GUI-launched apps do not have; the app
// passes this copy to dsh's runCli({ packageManager }) instead. pnpm publishes
// a self-contained package with no dependencies, so the tarball is unpacked
// whole beside node_modules (never into it: dsh's dependency graph and the
// node_modules prune both stay untouched).
bundlePnpm();

// [6/7] Apply LobsterAI patches pinned to this dsh version. Patches target the
// installed tree (published lib/*.js under the root or node_modules), so they
// run after install. Each patch is a module exporting apply(runtimeRoot) — the
// published bundles carry content-hashed filenames, and `git apply` resolves
// diff paths against the repo root and silently skips this gitignored vendor
// directory (exit 0, "Skipped patch").
for (const patchFile of listPatchFiles()) {
  const name = path.basename(patchFile);
  let transform;
  try {
    transform = require(patchFile);
  } catch (error) {
    fail(`Patch ${name} could not be loaded: ${error.message}`);
  }
  if (typeof transform.apply !== 'function') {
    fail(`Patch ${name} does not export an apply(runtimeRoot) function`);
  }
  if (transform.platform && transform.platform !== target.platform) continue;
  try {
    const detail = transform.apply(outDir);
    log(`Applied ${name}: ${detail || transform.description || 'ok'}`);
  } catch (error) {
    fail(`Patch ${name} failed: ${error.message}`);
  }
}
assertPatchesLanded();

// [7/7] Prune and verify.
const prunedHeavyPackages = pruneRuntime();
verifyRuntimeLayout();

fs.writeFileSync(
  buildInfoPath,
  `${JSON.stringify(
    {
      builtAt: new Date().toISOString(),
      target: targetId,
      platform: target.platform,
      arch: target.arch,
      npmPackage: dshPackage,
      dshVersion,
      pnpmVersion,
      patchHash,
      prunedHeavyPackages,
      builderVersion: BUILDER_VERSION,
    },
    null,
    2
  )}\n`
);
log(`Done: ${path.relative(rootDir, outDir)}`);

function bundlePnpm() {
  const packDir = path.join(stagingDir, 'pnpm');
  fs.mkdirSync(packDir, { recursive: true });
  const args = ['pack', `pnpm@${pnpmVersion}`, '--pack-destination', packDir, '--loglevel=error'];
  if (registry) args.push(`--registry=${registry}`);
  runOrFail('npm', args, { cwd: packDir }, 'npm pack pnpm');

  const pnpmTarball = fs.readdirSync(packDir).find((name) => name.endsWith('.tgz'));
  if (!pnpmTarball) fail(`npm pack produced no pnpm tarball in ${packDir}`);
  runOrFail(resolveTarCommand(), ['-xzf', path.join(packDir, pnpmTarball), '-C', packDir], {}, 'tar extract pnpm');

  const extracted = path.join(packDir, 'package');
  const manifest = JSON.parse(fs.readFileSync(path.join(extracted, 'package.json'), 'utf8'));
  if (manifest.name !== 'pnpm' || manifest.version !== pnpmVersion) {
    fail(`Packed ${manifest.name}@${manifest.version}, expected pnpm@${pnpmVersion}`);
  }
  if (manifest.dependencies && Object.keys(manifest.dependencies).length > 0) {
    fail(`pnpm@${pnpmVersion} now declares dependencies; bundling it unpacked would leave them unresolved`);
  }

  fs.rmSync(pnpmPackageDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(pnpmPackageDir), { recursive: true });
  fs.cpSync(extracted, pnpmPackageDir, { recursive: true });

  // Start it once so a pnpm whose entry is missing or cannot start fails the
  // build rather than a user's first plugin install. The cwd has no
  // package.json above it, so no packageManager field can make pnpm switch
  // versions over the network.
  const entry = path.join(pnpmPackageDir, ...resolvePnpmBinRelPath(manifest).split('/'));
  const probe = spawnSync(process.execPath, [entry, '--version'], { cwd: packDir, encoding: 'utf8' });
  const reported = (probe.stdout || '').trim();
  if (probe.status !== 0 || reported !== pnpmVersion) {
    fail(`Bundled pnpm did not report ${pnpmVersion} (exit ${probe.status}, got "${reported}"): ${(probe.stderr || '').trim()}`);
  }
  log(`Bundled pnpm ${pnpmVersion} at ${PNPM_PACKAGE_RELPATH} (${Math.round(directorySize(pnpmPackageDir) / 1024 / 1024)} MB)`);
}

// Same rule the app applies (parseDshPnpmBinRelPath in dshRuntime.ts).
function resolvePnpmBinRelPath(manifest) {
  const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin && manifest.bin.pnpm;
  if (typeof bin !== 'string' || !bin) fail(`pnpm@${pnpmVersion} declares no pnpm bin entry`);
  return bin.replace(/\\/g, '/').replace(/^\.\//, '');
}

function pruneGenericFiles(root) {
  let removedBytes = 0;
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const entryPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (PRUNE_DIR_NAMES.has(entry.name.toLowerCase())) {
          removedBytes += directorySize(entryPath);
          fs.rmSync(entryPath, { recursive: true, force: true });
          continue;
        }
        walk(entryPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (PRUNE_FILE_PATTERNS.some((pattern) => pattern.test(entry.name))) {
        try {
          removedBytes += fs.statSync(entryPath).size;
          fs.rmSync(entryPath);
        } catch {
          // Raced with something else; skip.
        }
      }
    }
  };
  walk(root);
  return removedBytes;
}

function directorySize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) total += directorySize(entryPath);
    else if (entry.isFile()) {
      try {
        total += fs.statSync(entryPath).size;
      } catch {
        // Ignore.
      }
    }
  }
  return total;
}

function assertPatchesLanded({ quiet = false } = {}) {
  for (const sentinel of PATCH_SENTINELS) {
    if (sentinel.platform && sentinel.platform !== target.platform) continue;
    const filePath = path.join(outDir, ...sentinel.file.split('/'));
    if (!fs.existsSync(filePath)) {
      fail(`Patch ${sentinel.patch} target is missing: ${sentinel.file}`);
    }
    const contents = fs.readFileSync(filePath, 'utf8');
    const found = contents.split(sentinel.expect).length - 1;
    if (typeof sentinel.minOccurrences === 'number') {
      if (found < sentinel.minOccurrences) {
        fail(`Patch ${sentinel.patch} did not land: expected >= ${sentinel.minOccurrences} × "${sentinel.expect}", found ${found}`);
      }
    } else if (found !== sentinel.occurrences) {
      fail(`Patch ${sentinel.patch} did not land: expected ${sentinel.occurrences} × "${sentinel.expect}", found ${found}`);
    }
    if (!quiet) log(`Verified ${sentinel.patch} (${found} sites)`);
  }
}

function pruneHeavyOptionalPackages(nodeModules) {
  const removed = [];
  let removedBytes = 0;

  for (const { scope, prefix } of PRUNE_HEAVY_SCOPED_PREFIXES) {
    const scopeDir = path.join(nodeModules, scope);
    if (!fs.existsSync(scopeDir)) continue;
    for (const entry of fs.readdirSync(scopeDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
      const entryPath = path.join(scopeDir, entry.name);
      removedBytes += directorySize(entryPath);
      fs.rmSync(entryPath, { recursive: true, force: true });
      removed.push(`${scope}/${entry.name}`);
    }
  }

  for (const entry of fs.readdirSync(nodeModules, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!PRUNE_HEAVY_UNSCOPED_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) continue;
    const entryPath = path.join(nodeModules, entry.name);
    removedBytes += directorySize(entryPath);
    fs.rmSync(entryPath, { recursive: true, force: true });
    removed.push(entry.name);
  }

  if (removed.length > 0) {
    log(`Pruned heavy optional platform binaries (${Math.round(removedBytes / 1024 / 1024)} MB): ${removed.join(', ')}`);
  }
  return removed.sort();
}

function pruneRuntime() {
  const nodeModules = path.join(outDir, 'node_modules');
  const prunedHeavyPackages = pruneHeavyOptionalPackages(nodeModules);

  // Both packages ship foreign native modules in the same tarball. Exclude
  // them from the desktop app's native unpack/signing step.
  const prebuildsDir = path.join(nodeModules, 'node-pty', 'prebuilds');
  const framePrebuilds = path.join(nodeModules, '@deepseek-ai', 'libreoffice-kit', 'frame-forwarding', 'prebuilds');
  for (const [label, dir] of [['node-pty', prebuildsDir], ['frame-forwarding', framePrebuilds]]) {
    if (!fs.existsSync(dir)) continue;
    const keep = `${target.platform}-${target.arch}`;
    let removedBytes = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === keep) continue;
      const entryPath = path.join(dir, entry.name);
      removedBytes += directorySize(entryPath);
      fs.rmSync(entryPath, { recursive: true, force: true });
    }
    if (removedBytes > 0) {
      log(`Pruned ${label} prebuilds for other platforms (${Math.round(removedBytes / 1024 / 1024)} MB, kept ${keep})`);
    }
  }

  // Windows node-pty keeps large .pdb debug symbols beside its prebuilds.
  if (target.platform === 'win32' && fs.existsSync(prebuildsDir)) {
    let removedBytes = 0;
    for (const entry of fs.readdirSync(prebuildsDir, { recursive: true })) {
      const entryPath = path.join(prebuildsDir, String(entry));
      if (entryPath.endsWith('.pdb') && fs.existsSync(entryPath)) {
        removedBytes += fs.statSync(entryPath).size;
        fs.rmSync(entryPath);
      }
    }
    if (removedBytes > 0) log(`Pruned node-pty debug symbols (${Math.round(removedBytes / 1024 / 1024)} MB)`);
  }

  const genericBytes = pruneGenericFiles(nodeModules);
  if (genericBytes > 0) log(`Pruned maps, declarations, docs, and test fixtures (${Math.round(genericBytes / 1024 / 1024)} MB)`);

  // Remove broken .bin symlinks; they break codesign on macOS and tar on Windows.
  const binDir = path.join(nodeModules, '.bin');
  if (fs.existsSync(binDir)) {
    for (const entry of fs.readdirSync(binDir)) {
      const entryPath = path.join(binDir, entry);
      try {
        fs.statSync(entryPath);
      } catch (_e) {
        fs.rmSync(entryPath, { force: true });
        log(`Removed broken .bin link: ${entry}`);
      }
    }
  }
  return prunedHeavyPackages;
}

function verifySharedZod() {
  // npm ls checks dependency and peer ranges and prints each installed location once.
  const result = spawnSync('npm', ['ls', 'zod', '--all', '--omit=dev', '--parseable'], {
    cwd: outDir,
    env: installEnv,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    fail(`Could not validate zod@${sharedZodVersion}: ${result.error?.message || result.stderr || result.stdout}`);
  }
  const locations = result.stdout.trim().split(/\r?\n/).filter(Boolean);
  const expectedDir = path.join(outDir, 'node_modules', 'zod');
  if (locations.length !== 1 || path.relative(expectedDir, locations[0]) !== '') {
    fail(`Expected one shared zod@${sharedZodVersion} at ${expectedDir}, found: ${locations.join(', ') || '(none)'}`);
  }
  log(`Verified a single shared zod@${sharedZodVersion} in the runtime`);
}

function verifyRuntimeLayout() {
  const mustExist = [
    ['lib/bin.js', 'CLI entry'],
    ['node_modules', 'dependency tree'],
    ['node_modules/@deepseek-ai/dsh-base', 'dsh-base bundle'],
    ['node_modules/@deepseek-ai/dsh-web-app', 'dsh-web-app bundle'],
    ['node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html', 'web frontend static assets'],
    [`${PNPM_PACKAGE_RELPATH}/package.json`, 'bundled pnpm'],
  ];
  for (const [relPath, label] of mustExist) {
    if (!fs.existsSync(path.join(outDir, relPath))) {
      fail(`Runtime layout check failed: missing ${label} (${relPath})`);
    }
  }

  verifySharedZod();

  const ripgrepPackage = `ripgrep-${target.platform}-${target.arch}`;
  const ripgrepBin = target.platform === 'win32' ? 'rg.exe' : 'rg';
  if (!fs.existsSync(path.join(outDir, 'node_modules', '@vscode', ripgrepPackage, 'bin', ripgrepBin))) {
    fail(`Missing @vscode/${ripgrepPackage}/bin/${ripgrepBin}. Check target optionalDependencies.`);
  }
  const missing = missingCrossPrebuild();
  if (missing) fail(`Missing ${targetId} prebuilt module in ${missing}. Check target optionalDependencies.`);

  // macOS: node-pty needs an executable spawn-helper. Installs that skipped
  // lifecycle scripts lose the exec bit, so restore it here.
  if (target.platform === 'darwin') {
    const helperPath = path.join(outDir, 'node_modules', 'node-pty', 'prebuilds', `darwin-${target.arch}`, 'spawn-helper');
    if (fs.existsSync(helperPath)) {
      fs.chmodSync(helperPath, 0o755);
    } else {
      warn(`node-pty spawn-helper not found at ${helperPath}; terminal PTY support may be broken.`);
    }
  }
}
