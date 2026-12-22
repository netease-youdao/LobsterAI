import {
  type RemoteConfigureRequest,
  type RemoteSettingsApi,
  RemoteSettingsError,
  type RemoteSettingsState,
} from '../../shared/remote/constants';
import { RemoteTelemetryUiAction, type RemoteTelemetryUiInput, RemoteTelemetryUiStage, RemoteTelemetryUiSurface } from '../../shared/remote/telemetryUi';
import { isNewRemoteState } from '../components/settings/remoteControlState';
import { configureRemoteWithRetryLog } from './remoteConfigureLog';

export interface RemoteSettingsSnapshot {
  state: RemoteSettingsState | null;
  busy: boolean;
  error: string | null;
}

type SettingsApi = Pick<RemoteSettingsApi, 'state' | 'configure' | 'onChanged' | 'telemetry'>;
type SettingsIdentity = Pick<RemoteSettingsState, 'accountEpoch' | 'owner'>;

const sameIdentity = (left: SettingsIdentity, right: SettingsIdentity): boolean => (
  left.accountEpoch === right.accountEpoch
    && left.owner?.userId === right.owner?.userId && left.owner?.scopeKey === right.owner?.scopeKey
);

const confirmsChanges = (state: RemoteSettingsState, changes: RemoteConfigureRequest): boolean => {
  if (changes.resetIdentity) {
    return !state.initializationFailure && !state.accountTransitionPending && (state.cloudSyncEnabled ?? state.enabled) === true;
  }
  if ((state.initializationFailure || state.accountTransitionPending) && (changes.enabled || changes.cloudSyncEnabled || changes.remoteControlEnabled)) return false;
  if ((changes.enabled === false || changes.cloudSyncEnabled === false) && state.localDisableUnsaved) return false;
  const fields = ['enabled', 'cloudSyncEnabled', 'remoteControlEnabled', 'keepAwakeEnabled', 'name'] as const;
  const changedFields = fields.filter(field => changes[field] !== undefined);
  return changedFields.length > 0 && !changes.retry && !changes.retryFiles && !changes.retrySessionId && !changes.addWorkspace && !changes.removeWorkspaceId
    && changedFields.every(field => {
      if (field === 'cloudSyncEnabled') return (state.cloudSyncEnabled ?? state.enabled) === changes.cloudSyncEnabled;
      if (field === 'remoteControlEnabled') return (state.remoteControlEnabled ?? state.enabled) === changes.remoteControlEnabled;
      return state[field] === changes[field];
    });
};

/** Upper bound for one bulk retry; matches the capped task issue list shown in settings. */
export const REMOTE_TASK_RETRY_BATCH_LIMIT = 20;
export interface RemoteTaskRetryResult { scheduled: number; failed: number }

export class RemoteSettingsService {
  private snapshot: RemoteSettingsSnapshot = { state: null, busy: false, error: null };
  private readonly listeners = new Set<() => void>();
  private detailSubscribers = 0;
  private readonly retiredEpochs = new Set<string>();
  private identity: SettingsIdentity | null = null;
  private revision = -1;
  private generation = 0;
  private readSequence = 0;
  private subscriptionSequence = 0;
  private unsubscribeRemote: (() => void) | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private submitting = false;
  private unconfirmed = false;
  private awaitingRefresh = false;
  private bufferedState: RemoteSettingsState | null = null;

  constructor(private readonly getApi: () => SettingsApi = () => window.electron.remote) {}

  getSnapshot = (): RemoteSettingsSnapshot => this.snapshot;

  telemetry(surface: RemoteTelemetryUiInput['surface'], uiAction: RemoteTelemetryUiInput['uiAction'],
    uiStage: RemoteTelemetryUiInput['uiStage'], uiInteractionId?: string,
    outcome?: RemoteTelemetryUiInput['outcome'], expectedAccountEpoch = this.snapshot.state?.accountEpoch): void {
    if (!expectedAccountEpoch) return;
    try { this.getApi().telemetry?.({ surface, uiAction, uiStage, uiInteractionId: uiInteractionId ?? crypto.randomUUID(), outcome, expectedAccountEpoch }); }
    catch { /* Analytics cannot affect settings. */ }
  }


  // The settings tab badge only needs the in-memory connection and account state.
  subscribeSummary = (listener: () => void): (() => void) => this.listen(listener, false);
  subscribe = (listener: () => void): (() => void) => this.listen(listener, true);

  private listen(listener: () => void, details: boolean): () => void {
    const notify = (): void => listener();
    this.listeners.add(notify);
    if (details) this.detailSubscribers++;
    if (this.listeners.size === 1) {
      const subscription = ++this.subscriptionSequence;
      this.unsubscribeRemote = this.getApi().onChanged(state => {
        if (subscription !== this.subscriptionSequence) return;
        if (!this.awaitingRefresh) {
          this.accept(state);
        } else if (!(state.accountEpoch && this.retiredEpochs.has(state.accountEpoch))
          && (state.stateRevision ?? 0) >= this.revision && isNewRemoteState(this.bufferedState, state)) {
          this.bufferedState = state;
        }
      });
      void this.refresh();
      this.timer = setInterval(() => { void this.refresh(); }, 5000);
    } else if (details && this.detailSubscribers === 1) {
      // Opening the detail view must not wait for the badge's next poll.
      void this.refresh();
    }
    return () => {
      if (!this.listeners.delete(notify)) return;
      if (details) this.detailSubscribers--;
      if (this.listeners.size !== 0) return;
      this.subscriptionSequence++;
      this.readSequence++;
      this.unsubscribeRemote?.();
      this.unsubscribeRemote = undefined;
      clearInterval(this.timer);
      this.timer = undefined;
    };
  }

  invalidate = (): void => {
    this.generation++;
    this.readSequence++;
    this.unconfirmed = false;
    this.awaitingRefresh = true;
    this.bufferedState = null;
    this.update({ state: null, error: null });
  };

  refresh = async (): Promise<void> => {
    const generation = this.generation;
    const sequence = ++this.readSequence;
    try {
      const state = await this.getApi().state(this.detailSubscribers > 0);
      if (generation !== this.generation || sequence !== this.readSequence) return;
      this.finishRefresh(state);
    } catch {
      if (generation === this.generation && sequence === this.readSequence
        && !this.finishRefresh() && !this.submitting) {
        this.update({ error: this.unconfirmed ? 'remoteSettingsUnconfirmed' : 'remoteStateUnavailable' });
      }
    }
  };

  private finishRefresh(state?: RemoteSettingsState): boolean {
    // Subscription notifications can overtake state(), including during an account boundary.
    const latest = this.bufferedState && (!state || isNewRemoteState(state, this.bufferedState))
      ? this.bufferedState : state;
    this.bufferedState = null;
    if (!latest || !this.accept(latest)) return false;
    this.awaitingRefresh = false;
    this.unconfirmed = false;
    if (!this.submitting) this.update({ error: null });
    return true;
  }

  /** True confirms local persistence; power and connection failures remain in the state. */
  submit = async (changes: RemoteConfigureRequest): Promise<boolean> => {
    if (this.submitting) return false;
    if (this.unconfirmed) {
      await this.refresh();
      return false;
    }
    const initial = this.snapshot.state;
    if (!initial?.accountEpoch || !initial.owner) {
      await this.refresh();
      return false;
    }
    const generation = this.generation;
    let interactionId: string | undefined;
    try { interactionId = crypto.randomUUID(); } catch { /* Settings remain available without analytics. */ }
    const enabling = changes.enabled === true || changes.cloudSyncEnabled === true || changes.remoteControlEnabled === true;
    const disabling = changes.enabled === false || changes.cloudSyncEnabled === false || changes.remoteControlEnabled === false;
    const action = changes.resetIdentity ? RemoteTelemetryUiAction.ResetIdentity
      : changes.retrySessionId || changes.retryFiles ? RemoteTelemetryUiAction.RetryTask : changes.retry ? RemoteTelemetryUiAction.RetryConnection
        : enabling ? RemoteTelemetryUiAction.Enable : disabling ? RemoteTelemetryUiAction.Disable
          : changes.keepAwakeEnabled !== undefined ? RemoteTelemetryUiAction.KeepAwake : RemoteTelemetryUiAction.Configure;
    this.telemetry(RemoteTelemetryUiSurface.Settings, action, RemoteTelemetryUiStage.Click, interactionId, undefined, initial.accountEpoch);
    this.submitting = true;
    this.update({ busy: true, error: null });
    try {
      const result = await configureRemoteWithRetryLog(this.getApi(), { ...changes, expectedAccountEpoch: initial.accountEpoch });
      if (generation !== this.generation) return false;
      if (!sameIdentity(initial, result)) {
        this.invalidate();
        this.update({ error: RemoteSettingsError.AccountChanged });
        return false;
      }
      this.accept(result);
      this.telemetry(RemoteTelemetryUiSurface.Settings, action, RemoteTelemetryUiStage.Result, interactionId, 'committed', initial.accountEpoch);
      return true;
    } catch (error) {
      this.telemetry(RemoteTelemetryUiSurface.Settings, action, RemoteTelemetryUiStage.Result, interactionId, 'failed', initial.accountEpoch);
      if (generation !== this.generation) return false;
      if (error instanceof Error && error.message.includes(RemoteSettingsError.AccountChanged)) {
        this.invalidate();
        this.update({ error: RemoteSettingsError.AccountChanged });
        return false;
      }
      if (error instanceof Error && error.message.includes(RemoteSettingsError.AccountNotReady)) {
        this.update({ error: RemoteSettingsError.AccountNotReady });
        return false;
      }
      const resetError = error instanceof Error && [RemoteSettingsError.ActiveWorkloads, RemoteSettingsError.IdentityProbeIncomplete]
        .find(reason => error.message.includes(reason));
      if (resetError) {
        this.update({ error: resetError });
        return false;
      }
      return await this.reconcile(initial, changes, generation);
    } finally {
      this.submitting = false;
      this.update({ busy: false });
    }
  };

  /**
   * Retry several unfinished tasks in one user action. Each task still goes through the main process
   * admission and cooldown checks; a task it refuses only counts as failed and never raises a global error.
   */
  retryTasks = async (ids: readonly string[]): Promise<RemoteTaskRetryResult | null> => {
    if (this.submitting) return null;
    const initial = this.snapshot.state;
    if (this.unconfirmed || !initial?.accountEpoch || !initial.owner) {
      await this.refresh();
      return null;
    }
    const targets = [...new Set(ids)].slice(0, REMOTE_TASK_RETRY_BATCH_LIMIT);
    if (!targets.length) return { scheduled: 0, failed: 0 };
    const generation = this.generation;
    let interactionId: string | undefined;
    try { interactionId = crypto.randomUUID(); } catch { /* Settings remain available without analytics. */ }
    this.telemetry(RemoteTelemetryUiSurface.Settings, RemoteTelemetryUiAction.RetryTask, RemoteTelemetryUiStage.Click, interactionId, undefined, initial.accountEpoch);
    this.submitting = true;
    this.update({ busy: true, error: null });
    const result: RemoteTaskRetryResult = { scheduled: 0, failed: 0 };
    // After an identity change the state is invalidated; a refresh must not erase that error.
    let refreshAfter = true;
    try {
      for (const id of targets) {
        if (generation !== this.generation) { refreshAfter = false; return null; }
        try {
          const updated = await configureRemoteWithRetryLog(this.getApi(), { retrySessionId: id, expectedAccountEpoch: initial.accountEpoch });
          if (generation !== this.generation) { refreshAfter = false; return null; }
          if (!sameIdentity(initial, updated)) {
            this.invalidate();
            this.update({ error: RemoteSettingsError.AccountChanged });
            refreshAfter = false;
            return null;
          }
          this.accept(updated);
          result.scheduled++;
        } catch (error) {
          if (generation !== this.generation) { refreshAfter = false; return null; }
          if (error instanceof Error && error.message.includes(RemoteSettingsError.AccountChanged)) {
            this.invalidate();
            this.update({ error: RemoteSettingsError.AccountChanged });
            refreshAfter = false;
            return null;
          }
          result.failed++;
        }
      }
      this.telemetry(RemoteTelemetryUiSurface.Settings, RemoteTelemetryUiAction.RetryTask, RemoteTelemetryUiStage.Result, interactionId,
        result.scheduled > 0 ? 'committed' : 'failed', initial.accountEpoch);
      return result;
    } finally {
      this.submitting = false;
      this.update({ busy: false });
      if (refreshAfter) void this.refresh();
    }
  };

  private async reconcile(initial: RemoteSettingsState, changes: RemoteConfigureRequest, generation: number): Promise<boolean> {
    try {
      const current = await this.getApi().state();
      if (generation !== this.generation) return false;
      if (!sameIdentity(initial, current)) {
        this.invalidate();
        this.update({ error: RemoteSettingsError.AccountChanged });
        return false;
      }
      this.accept(current);
      const confirmed = this.snapshot.state !== null && confirmsChanges(this.snapshot.state, changes);
      const hasInitializationFailure = Boolean(this.snapshot.state?.initializationFailure);
      const isEnableAttempt = Boolean(changes.enabled || changes.cloudSyncEnabled || changes.remoteControlEnabled);
      this.update({ error: confirmed || (hasInitializationFailure && isEnableAttempt) ? null : 'remoteSaveFailed' });
      return confirmed;
    } catch {
      if (generation === this.generation) {
        this.unconfirmed = true;
        this.update({ error: 'remoteSettingsUnconfirmed' });
      }
      return false;
    }
  }

  private accept(state: RemoteSettingsState): boolean {
    if ((state.accountEpoch && this.retiredEpochs.has(state.accountEpoch))
      || (state.stateRevision ?? 0) < this.revision
      || !isNewRemoteState(this.snapshot.state, state)) return false;
    if (this.identity && !sameIdentity(this.identity, state)) {
      if (this.identity.accountEpoch && this.identity.accountEpoch !== state.accountEpoch) {
        this.retiredEpochs.add(this.identity.accountEpoch);
      }
      this.generation++;
      this.unconfirmed = false;
      this.update({ error: null });
    }
    this.identity = { owner: state.owner, accountEpoch: state.accountEpoch };
    this.revision = state.stateRevision ?? 0;
    this.update({ state });
    return true;
  }

  private update(changes: Partial<RemoteSettingsSnapshot>): void {
    const next = { ...this.snapshot, ...changes };
    if (next.state === this.snapshot.state && next.busy === this.snapshot.busy && next.error === this.snapshot.error) return;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }
}

export const remoteSettingsService = new RemoteSettingsService();
