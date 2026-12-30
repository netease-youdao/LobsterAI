import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { AgentId } from '../../../shared/agent/constants';
import { CoworkForkMode, CoworkSessionSource } from '../../../shared/cowork/constants';
import { CoworkTurnOutcome, getCoworkTurnOutcome } from '../../../shared/cowork/turnOutcome';
import { DSH_SESSION_ID_PREFIX, DshOpsAction, parseDshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import type { HomeToolTarget } from '../../../shared/dshEngine/workbench';
import { parseModelPresetId } from '../../../shared/modelPresets/constants';
import { parseModelThinkingLevel } from '../../../shared/providers/modelThinking';
import type { CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import type { DshBootstrap } from './dshBootstrap';
import type { DshSessionSelectModelParams } from './dshTypertClient';
import { LocalDshExcludedReason } from './localDshSessionBindingStore';
import { previewDocument } from './previewDocument';
import { type PluginScope, writablePluginFile } from './previewPluginAccess';
import { PreviewRpc } from './previewPolicy';
import { nativeQuestionRequests } from './previewQuestions';
import type { PreviewActions } from './previewTransport';
import { type SubmitWorkbenchTurn, WorkbenchSubmission } from './workbenchSubmission';

interface ActionDeps {
  store: CoworkStore;
  bootstrap: DshBootstrap;
  current: () => boolean;
  canOpen: (id: string) => boolean;
  boundSessionIds: () => string[];
  changed: (localId: string) => void;
  started: (localId: string) => void;
  forked?: (localId: string, sourceDshId: string) => void;
  submit: SubmitWorkbenchTurn;
}

interface DraftProjection {
  workingDirectory?: string;
  sessionListMetadata?: { blank?: boolean };
  permissions?: { currentValue?: string };
  agentPreset?: string;
  modelSelection?: { next?: DshSessionSelectModelParams };
}

function selection(model?: DshSessionSelectModelParams) {
  if (!model?.provider || !model.model) return undefined;
  return {
    modelOverride: model.provider + '/' + model.model,
    thinkingLevel: parseModelThinkingLevel(model.reasoningEffort ?? '') ?? '' as const,
  };
}

export function canUsePreviewDraft(id: string, { store, bootstrap, current }: Pick<ActionDeps, 'store' | 'bootstrap' | 'current'>) {
  const { runtimeAdapter: runtime, localDshBindingStore: bindings } = bootstrap;
  // A native session can appear blank after an edit fork while Cowork still
  // retains it in a message version. It must never become another task's draft.
  return current() && !!id && id.length <= 256
    && !bindings.isExcludedSession(id) && !runtime.isInternalDshSession(id)
    && !bindings.getByDshSessionId(id) && !store.getSessionIdByClaudeSessionId(id)
    && !bindings.isHistoryStillReferenced(id);
}

export function editorScope(
  store: CoworkStore, bootstrap: DshBootstrap, sessionId: string, localId: string, current: () => boolean,
): PluginScope {
  return {
    sessionId, current,
    events: beforeSeq => bootstrap.hostManager.getClient().getSessionEvents(sessionId, { maxMessages: 64, beforeSeq }),
    writable(file) {
      const task = current() && store.getSession(localId, 0);
      return !!task && writablePluginFile(file, task.cwd, bootstrap.runtimeAdapter.getEffectivePermissionPreset(task.id));
    },
  };
}

export async function sameWorkspace(actual: string, expected: string) {
  if (path.resolve(actual) === path.resolve(expected)) return true;
  const [left, right] = await Promise.all([realpath(actual), realpath(expected)]);
  return left === right;
}

// Only a draft issued to this view can be adopted. Check the live host before
// binding. A workspace match alone never identifies a session.
export async function bindPreviewDraft(
  deps: Pick<ActionDeps, 'store' | 'bootstrap' | 'current' | 'changed'>, id: string, prompt: string, home?: HomeToolTarget,
) {
  const { store, bootstrap, changed } = deps;
  const { runtimeAdapter: runtime, localDshBindingStore: bindings } = bootstrap;
  const unavailable = () => new Error(t('workbenchUnavailable'));
  const release = bootstrap.externalSessionSync?.beginPendingBinding(id);
  try {
    const state = await bootstrap.hostManager.getClient().getSessionProjections(id, AbortSignal.timeout(8_000));
    const values = state?.values as DraftProjection | undefined;
    const cwd = values?.workingDirectory;
    if (values?.sessionListMetadata?.blank !== true || typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw unavailable();
    if (home && !await sameWorkspace(cwd, home.cwd)) throw unavailable();
    const agentId = home?.agentId ?? AgentId.Main;
    const nativeKey = DSH_SESSION_ID_PREFIX + id;
    const localId = store.runSessionTransaction(() => {
      if (!canUsePreviewDraft(id, deps) || !store.getVisibleAgent(agentId, store.remoteCreationOwner())?.enabled) throw unavailable();
      const model = home ? {
        modelOverride: home.modelOverride, thinkingLevel: parseModelThinkingLevel(home.thinkingLevel) ?? '' as const,
      } : selection(values.modelSelection?.next);
      const title = Array.from(prompt.trim().replace(/\s+/g, ' ')).slice(0, 48).join('');
      const session = store.createSession(title, cwd, store.getConfig().systemPrompt ?? '', 'local', [],
        agentId, model?.modelOverride, {
          source: CoworkSessionSource.Desktop,
          dshAgentPreset: home ? home.agentPreset : values.agentPreset,
          permissionPreset: home ? undefined : parseDshPermissionPreset(values.permissions?.currentValue),
          thinkingLevel: model?.thinkingLevel,
        });
      // Like a new chat, a virtual model is resolved only at the first
      // submission, when we also know whether the prompt contains images.
      const preset = home && !home.modelOverride && parseModelPresetId(home.modelPresetId);
      store.updateSession(session.id, { claudeSessionId: nativeKey, ...(preset ? { modelPresetId: preset } : {}) });
      bindings.upsertBinding({ coworkSessionId: session.id, dshSessionId: id, syncedSeq: -1 });
      return session.id;
    });
    runtime.registerDshSessionMapping(id, localId);
    changed(localId);
    return localId;
  } finally {
    release?.();
  }
}

export function previewActions(deps: ActionDeps): PreviewActions {
  const { store, bootstrap, current, canOpen, changed, submit } = deps;
  const { runtimeAdapter: runtime, localDshBindingStore: bindings } = bootstrap;
  const unavailable = () => new Error(t('workbenchUnavailable'));
  const canUseDraft = (id: string) => canUsePreviewDraft(id, deps);
  const resolve = (id: string) => {
    const local = bindings.getByDshSessionId(id)?.coworkSessionId;
    if (!current() || !local || !canOpen(id)) throw unavailable();
    return local;
  };

  return {
    current, canOpen, canUseDraft, boundSessionIds: deps.boundSessionIds, productComposer: true,
    listSessions: lobsterSessionId => bootstrap.hostManager.getClient().call(
      PreviewRpc.List, { _request: { lobsterSessionId } }, AbortSignal.timeout(4_000),
    ),
    sidebarDirectory(id) {
      const task = store.getSession(resolve(id), 0);
      return task?.cwd;
    },
    async documentPath(id, file) {
      const localId = resolve(id);
      const task = store.getSession(localId, 0);
      if (!task || !file || file.length > 4096 || !store.hasDocumentMention(localId, file)) return null;
      const target = await previewDocument(task.cwd, file);
      return resolve(id) === localId ? target : null;
    },
    questions(id) {
      return nativeQuestionRequests(runtime.getPendingQuestions(), resolve(id), key => runtime.isLocalOnlyInteraction(key));
    },
    pluginScope(id, mounted) {
      return editorScope(store, bootstrap, id, resolve(id), () => mounted() && current() && canOpen(id));
    },
    async prompt(input, draft) {
      const id = input.sessionId;
      let localId = bindings.getByDshSessionId(id)?.coworkSessionId;
      const turn = new WorkbenchSubmission(input, () => current() && canOpen(id)
        && bindings.getByDshSessionId(id)?.coworkSessionId === localId);
      if (!localId && draft) localId = await bindPreviewDraft(deps, id, turn.prompt);
      if (!localId || resolve(id) !== localId) throw unavailable();
      const prior = store.getUserMessageByRequestId(localId, turn.requestId);
      if (prior) {
        turn.assertCurrent();
        if (prior.metadata?.workbenchRequestKey !== turn.requestKey) throw unavailable();
        if (getCoworkTurnOutcome(prior.metadata) === CoworkTurnOutcome.Completed) return;
        const proof = await bootstrap.hostManager.getClient().callOps<{ accepted?: boolean }>(
          DshOpsAction.InspectRemoteTurn, { sessionId: id, requestId: turn.requestId }, AbortSignal.timeout(4000),
        ).catch((): null => null);
        turn.assertCurrent();
        if (proof?.accepted === true) return;
        throw new Error(t('workbenchReceiptPending'));
      }
      if (runtime.isLocallyActiveTurn(localId)) throw new Error(t('coworkSessionCommandBusy'));
      const result = await submit({ sessionId: localId, prompt: turn.prompt }, turn);
      if (!result?.success) throw new Error(result?.error || t('workbenchSendFailed'));
      if (draft && current()) deps.started(localId);
    },
    async fork(sourceDshId, atSeq, forwardFork) {
      const localId = resolve(sourceDshId);
      const source = store.getSession(localId, 100_000);
      if (!source) throw unavailable();
      if (source.status === 'running' || runtime.isLocallyActiveTurn(localId)) {
        throw new Error(t('coworkSessionCommandBusy'));
      }
      const release = bootstrap.externalSessionSync?.beginPendingBinding(sourceDshId);
      let childDshId: string | null = null;
      let bound = false;
      try {
        const response = await forwardFork();
        const reply = (await response.clone().json())?.result;
        if (!reply?.ok) return { response };
        const created = reply.value?.sessionId;
        if (!current() || typeof created !== 'string' || !created || created === sourceDshId || !canUseDraft(created)) {
          throw unavailable();
        }
        childDshId = created;
        const storedSource = DSH_SESSION_ID_PREFIX + sourceDshId;
        let forkedFromMessageId: string | undefined;
        if (atSeq !== undefined) {
          for (let index = source.messages.length - 1; index >= 0; index -= 1) {
            const msg = source.messages[index];
            if (msg.type !== 'assistant' || msg.metadata?.isThinking) continue;
            if (msg.metadata?.dshSessionId === storedSource && typeof msg.metadata.seq === 'number' && msg.metadata.seq <= atSeq) {
              forkedFromMessageId = msg.id;
              break;
            }
          }
        }
        const fork = store.runSessionTransaction(() => {
          if (!current() || !canUseDraft(created)) throw unavailable();
          const createdFork = store.forkSession({
            sourceSessionId: localId,
            forkMode: CoworkForkMode.Conversation,
            ...(forkedFromMessageId ? { forkedFromMessageId } : {}),
          });
          store.updateSession(createdFork.id, { claudeSessionId: DSH_SESSION_ID_PREFIX + created }, { touchUpdatedAt: false });
          bindings.upsertBinding({ coworkSessionId: createdFork.id, dshSessionId: created, syncedSeq: -1 });
          return createdFork;
        });
        bound = true;
        runtime.registerDshSessionMapping(created, fork.id);
        bootstrap.externalSessionSync?.recordLocalBinding(fork.id, created);
        bootstrap.syncSessionTitleToDsh(fork.id, fork.title);
        changed(fork.id);
        deps.forked?.(fork.id, sourceDshId);
        return { response, childId: created, title: fork.title };
      } finally {
        if (childDshId && !bound) {
          const orphanId = childDshId;
          bootstrap.externalSessionSync?.excludeDshSession(orphanId, LocalDshExcludedReason.SessionDeleted);
          void bootstrap.hostManager.getClient().callOps(DshOpsAction.DeleteSessionFiles, { sessionId: orphanId }, AbortSignal.timeout(4_000))
            .then(() => { bootstrap.externalSessionSync?.markExcludedFileCleanupCompleted(orphanId); })
            .catch((): void => undefined);
        }
        release?.();
      }
    },
    model(id, selected) {
      const localId = resolve(id);
      const model = selection(selected);
      if (!model) throw unavailable();
      store.updateSession(localId, { ...model, modelPresetId: null });
      changed(localId);
    },
    async permission(id, value) {
      const localId = resolve(id);
      const preset = parseDshPermissionPreset(value);
      if (!preset) throw unavailable();
      await runtime.setSessionPermissionPreset(preset, localId, () => {
        if (resolve(id) !== localId) throw unavailable();
      });
    },
  };
}
