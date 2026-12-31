import { createHash } from 'node:crypto';

import { CoworkSessionSource } from '../../shared/cowork/constants';
import { type AvailableModelPreset, type ModelPresetId, ModelPresetIpc, modelPresetModelId, modelPresetPreferenceKey, parseModelPresetId, parseModelPresetModelId, parseModelPresetPreference } from '../../shared/modelPresets/constants';
import { type ModelThinkingLevel, OpenClawProviderId, parseModelThinkingConfig, parseModelThinkingLevel } from '../../shared/providers';
import { isManualContextWindowSession, selectableContextWindows } from '../../shared/providers/modelContextWindow';
import { getServerModelMetadata, type ServerModelMetadataInput } from './claudeSettings';
import { rememberedContextWindow,sessionContextWindowSelection } from './modelContextWindows';
import { recordSessionModelChange } from './sessionModelChange';

export type ResolvedPresetModel = ServerModelMetadataInput & { modelId: string; apiFormat: string; accessible?: boolean };

type Dependencies = {
  fetchWithAuth: (url: string, options?: RequestInit) => Promise<Response>;
  serverBaseUrl: () => string;
  headers: () => Record<string, string>;
  isAccountCurrent: () => () => boolean;
};

/** Resolve once before a chat run; the caller persists the real model before starting it. */
export function createModelPresetClient(dependencies: Dependencies) {
  const pending = new Map<string, { promise: Promise<ResolvedPresetModel>; isCurrent: () => boolean }>();
  return {
    async available(): Promise<AvailableModelPreset[]> {
      const isCurrent = dependencies.isAccountCurrent();
      const response = await dependencies.fetchWithAuth(`${dependencies.serverBaseUrl()}/api/models/available`, {
        headers: dependencies.headers(),
      });
      if (!isCurrent()) throw new Error('Account changed while loading model presets');
      if (response.status === 404) return []; // Older servers keep their ordinary model catalog.
      const body = await response.json() as { code: number; data?: AvailableModelPreset[]; message?: string };
      if (!response.ok || body.code !== 0 || !Array.isArray(body.data)) throw new Error(body.message || 'Failed to load model presets');
      if (!isCurrent()) throw new Error('Account changed while loading model presets');
      return body.data.filter(preset => parseModelPresetId(preset.presetId));
    },
    resolve(sessionId: string, presetId: ModelPresetId, requiresImage: boolean, signal?: AbortSignal): Promise<ResolvedPresetModel> {
      const key = `${sessionId}:${presetId}:${requiresImage}`;
      // Independently cancellable calls must not share another caller's transport.
      const existing = signal ? undefined : pending.get(key);
      if (existing?.isCurrent()) return existing.promise;
      const isCurrent = dependencies.isAccountCurrent();
      const request = (async () => {
        signal?.throwIfAborted();
        const response = await dependencies.fetchWithAuth(`${dependencies.serverBaseUrl()}/api/models/${modelPresetModelId(presetId)}/resolve`, {
          method: 'POST',
          headers: { ...dependencies.headers(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, requiresImage }),
          signal,
        });
        if (!isCurrent()) throw new Error('Account changed while resolving model preset');
        const body = await response.json() as { code: number; data?: ResolvedPresetModel; message?: string };
        signal?.throwIfAborted();
        if (!isCurrent()) throw new Error('Account changed while resolving model preset');
        if (!response.ok || body.code !== 0 || !body.data?.modelId || body.data.accessible === false
          || !['openai', 'anthropic'].includes(body.data.apiFormat)) {
          throw new Error(body.message || 'Failed to resolve model preset');
        }
        return body.data;
      })();
      if (!signal) {
        pending.set(key, { promise: request, isCurrent });
        void request.finally(() => { if (pending.get(key)?.promise === request) pending.delete(key); }).catch((): void => {});
      }
      return request;
    },
  };
}

// Server bindings are sticky per session. Only background aliases may be rebound
// when team permissions change. Real conversations keep their original session ID.
export async function resolveAgentSyncPreset(
  client: Pick<ReturnType<typeof createModelPresetClient>, 'resolve'>,
  presetId: ModelPresetId,
  signedInModels: readonly ServerModelMetadataInput[] | null,
  enterprise: boolean,
): Promise<string | null> {
  const preset = signedInModels?.find(model => model.modelId === modelPresetModelId(presetId));
  if (!signedInModels || !preset || preset.accessible === false) return null;

  let sessionId = `dsh-sync:${presetId}`;
  if (enterprise) {
    const catalog = signedInModels
      .filter(model => model.accessible !== false && !parseModelPresetModelId(model.modelId))
      .map(model => JSON.stringify([model.modelId, model.provider, model.apiFormat]))
      .sort();
    if (!catalog.length) return null;
    sessionId += ':' + createHash('sha256').update(JSON.stringify(catalog)).digest('hex').slice(0, 20);
  }
  const resolved = await client.resolve(sessionId, presetId, false);
  const modelId = resolved.modelId.trim();
  if (!modelId || parseModelPresetModelId(modelId)) return null;
  if (enterprise && !signedInModels.some(model => model.modelId === modelId && model.accessible !== false)) {
    return null;
  }
  return modelId;
}

export function registerModelPresetIpc(dependencies: {
  ipcMain: import('electron').IpcMain;
  client: ReturnType<typeof createModelPresetClient>;
  getStore: () => import('../sqliteStore').SqliteStore;
  getSessions: () => import('../coworkStore').CoworkStore;
  getRuntime: () => import('./agentEngine/types').CoworkRuntime;
  assertSessionAccess: (sessionId: string) => void;
  patchSession: import('./agentEngine/types').CoworkModelConfigurationWriter;
  ownerAccountKey: () => string | null;
  contextWindowOwnerKey?: () => string | null;
  ensureModelsReady: () => Promise<unknown>;
  onSelectionCommitted?: (sessionId: string) => void;
  isAccountCurrent: () => () => boolean;
  t: (key: string) => string;
}) {
  const { ipcMain, client, getSessions, t } = dependencies;
  const selectionRevision = new Map<string, number>();
  const selections = new Map<string, { promise: Promise<import('../coworkStore').CoworkSession>; isCurrent: () => boolean }>();
  const preferenceKey = () => {
    const owner = dependencies.ownerAccountKey();
    if (!owner) throw new Error(t('modelPresetLoginRequired'));
    return modelPresetPreferenceKey(owner);
  };
  const clearLegacyPreference = (agentId: string): void => {
    const owner = dependencies.ownerAccountKey();
    if (!owner) return;
    const key = modelPresetPreferenceKey(owner);
    const saved = dependencies.getStore().get<Record<string, unknown>>(key);
    if (!saved || !Object.hasOwn(saved, agentId)) return;
    const remaining = { ...saved };
    delete remaining[agentId];
    dependencies.getStore().set(key, remaining);
  };
  const result = async <T>(operation: () => Promise<T>) => {
    try { return { success: true, data: await operation() }; }
    catch (error) { return { success: false, error: error instanceof Error ? error.message : String(error) }; }
  };
  const resolveSelection = async (
    sessionId: string,
    presetId: ModelPresetId,
    requiresImage: boolean,
    initial: boolean,
    requestedThinkingLevel?: ModelThinkingLevel,
  ) => {
    const isCurrent = dependencies.isAccountCurrent();
    const owner = dependencies.ownerAccountKey();
    if (!owner) throw new Error(t('modelPresetLoginRequired'));
    dependencies.assertSessionAccess(sessionId);
    const revision = (selectionRevision.get(sessionId) ?? 0) + 1;
    selectionRevision.set(sessionId, revision);
    const session = getSessions().getSession(sessionId);
    if (!session) throw new Error(t('modelPresetInvalidSession'));
    if (initial && session.modelPresetId === presetId && session.modelOverride) return session;
    if (!initial && (session.status === 'running' || dependencies.getRuntime().isSessionActive(sessionId))) throw new Error(t('modelPresetSessionBusy'));
    await dependencies.ensureModelsReady();
    if (!isCurrent()) throw new Error(t('modelPresetAccountChanged'));
    dependencies.assertSessionAccess(sessionId);
    const model = await client.resolve(sessionId, presetId, requiresImage);
    if (!isCurrent()) throw new Error(t('modelPresetAccountChanged'));
    dependencies.assertSessionAccess(sessionId);
    if (selectionRevision.get(sessionId) !== revision) throw new Error(t('modelPresetModelMismatch'));
    const modelRef = `${OpenClawProviderId.LobsteraiServer}/${model.modelId}`;
    const contextModel = getServerModelMetadata(model.modelId);
    const config = parseModelThinkingConfig(model.thinkingConfig) ?? contextModel?.thinkingConfig;
    const thinkingLevel: ModelThinkingLevel | '' = config
      ? (requestedThinkingLevel && config.options.some(option => option.level === requestedThinkingLevel)
          ? requestedThinkingLevel
          : config.defaultLevel)
      : (requestedThinkingLevel ?? '');
    const contextOwner = dependencies.contextWindowOwnerKey?.() ?? null;
    const contextWindowOverride = isManualContextWindowSession(session)
      ? rememberedContextWindow(dependencies.getStore(), contextOwner, model.modelId, presetId,
        selectableContextWindows(contextModel, presetId))
      : null;
    const projection = { modelPresetId: presetId, contextWindowOverride, contextWindowOwnerKey: contextWindowOverride ? contextOwner : null };
    if (!initial) {
      const patched = await dependencies.patchSession(sessionId, {
        model: modelRef,
        thinkingLevel: thinkingLevel || null,
        contextWindow: sessionContextWindowSelection({ modelPresetId: presetId, contextWindowOverride,
          contextWindowOwnerKey: contextOwner }, contextModel, contextOwner),
      }, projection);
      if (!isCurrent()) throw new Error(t('modelPresetAccountChanged'));
      dependencies.assertSessionAccess(sessionId);
      if (!patched || patched.modelOverride !== modelRef || patched.resolvedModelRef !== modelRef) throw new Error(t('modelPresetModelMismatch'));
    }
    if (!isCurrent()) throw new Error(t('modelPresetAccountChanged'));
    dependencies.assertSessionAccess(sessionId);
    if (selectionRevision.get(sessionId) !== revision) throw new Error(t('modelPresetModelMismatch'));
    if (initial) getSessions().updateSession(sessionId, { ...projection, modelOverride: modelRef, thinkingLevel }, { touchUpdatedAt: false });
    dependencies.onSelectionCommitted?.(sessionId);
    const updatedSession = getSessions().getSession(sessionId)!;
    return initial ? updatedSession : recordSessionModelChange(getSessions(), session, updatedSession);
  };
  const choose = (sessionId: string, presetId: ModelPresetId, requiresImage: boolean, initial = false, thinkingLevel?: ModelThinkingLevel) => {
    dependencies.assertSessionAccess(sessionId);
    const isCurrent = dependencies.isAccountCurrent();
    const key = `${dependencies.ownerAccountKey()}:${sessionId}:${presetId}:${requiresImage}:${initial}:${thinkingLevel ?? ''}`;
    const existing = selections.get(key);
    if (existing?.isCurrent()) return existing.promise;
    const selection = resolveSelection(sessionId, presetId, requiresImage, initial, thinkingLevel);
    selections.set(key, { promise: selection, isCurrent });
    void selection.finally(() => { if (selections.get(key)?.promise === selection) selections.delete(key); }).catch((): void => {});
    return selection;
  };
  ipcMain.handle(ModelPresetIpc.Available, () => result(() => client.available()));
  ipcMain.handle(ModelPresetIpc.GetPreferences, () => result(async () => {
    const saved = dependencies.getStore().get<Record<string, unknown>>(preferenceKey()) ?? {};
    return Object.fromEntries(Object.entries(saved).flatMap(([agentId, value]) => {
      const preference = parseModelPresetPreference(value);
      return preference ? [[agentId, preference]] : [];
    }));
  }));
  ipcMain.handle(ModelPresetIpc.SetPreference, (_event, agentId: unknown, rawPresetId: unknown, rawThinkingLevel: unknown) => result(async () => {
    if (typeof agentId !== 'string' || !agentId.trim()) throw new Error(t('modelPresetInvalidSession'));
    const presetId = parseModelPresetId(rawPresetId);
    const thinkingLevel = parseModelThinkingLevel(rawThinkingLevel);
    if (rawThinkingLevel !== undefined && !thinkingLevel) throw new Error(t('modelPresetInvalidSession'));
    if (rawPresetId !== null && !presetId) throw new Error(t('modelPresetInvalidSession'));
    if (!presetId) {
      clearLegacyPreference(agentId);
      return null;
    }
    const key = preferenceKey();
    const saved = { ...dependencies.getStore().get<Record<string, unknown>>(key) };
    saved[agentId] = { presetId, thinkingLevel };
    dependencies.getStore().set(key, saved);
    return presetId;
  }));
  ipcMain.handle(ModelPresetIpc.SelectSession, (_event, sessionId: unknown, rawPresetId: unknown, rawThinkingLevel: unknown) => result(async () => {
    const presetId = parseModelPresetId(rawPresetId);
    const thinkingLevel = parseModelThinkingLevel(rawThinkingLevel);
    if (rawThinkingLevel !== undefined && !thinkingLevel) throw new Error(t('modelPresetInvalidSession'));
    if (typeof sessionId !== 'string' || !presetId) throw new Error(t('modelPresetInvalidSession'));
    return choose(sessionId, presetId, false, false, thinkingLevel);
  }));
  // Home tools can bind a desktop task before its first user turn.
  const prepareFirstTurn = (session: import('../coworkStore').CoworkSession | null, requiresImage: boolean) => {
    if (session?.source !== CoworkSessionSource.Desktop || !session.claudeSessionId
      || !session.modelPresetId || session.modelOverride || session.totalMessages !== 0) return;
    return choose(session.id, session.modelPresetId, requiresImage, true, session.thinkingLevel || undefined);
  };
  return { choose, prepareFirstTurn, clearLegacyPreference };
}
