import { isAbsolute } from 'node:path';

import { t } from '../../i18n';
import type { CuaPresentation } from './cuaPresentation';
import type { DshSessionPromptParams, DshSessionSelectModelParams } from './dshTypertClient';
import { CardRoute, PreviewCard } from './previewCard';
import type { PluginScope } from './previewPluginAccess';
import { PreviewRpc } from './previewPolicy';
import { type nativeQuestionRequests, questionRequestAllowed } from './previewQuestions';
import { workbenchRequestKey } from './workbenchSubmission';

export interface PreviewForkResult {
  response: Response;
  childId?: string;
  title?: string;
}

export interface PreviewActions {
  productComposer?: boolean;
  boundSessionIds?: () => string[];
  listSessions?: (sessionId: string) => Promise<{ items: Array<Record<string, unknown>> }>;
  nativeCommandAllowed?: (id: string, line: string, attachments: boolean) => Promise<boolean>;
  sidebarDirectory?: (id: string) => string | undefined;
  documentPath?: (id: string, file: string) => Promise<string | null>;
  questions?: (id: string) => ReturnType<typeof nativeQuestionRequests>;
  pluginScope?: (id: string, mounted: () => boolean) => PluginScope;
  current: () => boolean;
  canOpen: (nativeId: string) => boolean;
  canUseDraft: (nativeId: string) => boolean;
  prompt: (input: DshSessionPromptParams, draft: boolean) => Promise<void>;
  fork?: (sourceId: string, atSeq: number | undefined, forward: () => Promise<Response>) => Promise<PreviewForkResult>;
  model: (nativeId: string, selected: DshSessionSelectModelParams) => void;
  permission: (nativeId: string, preset: unknown) => Promise<void>;
}

const actionMethods = new Set<string>(Object.values(PreviewRpc));
const scopedDetails = new Set<string>([
  PreviewRpc.Projections, PreviewRpc.Page, PreviewRpc.Events, PreviewRpc.Attachment, PreviewRpc.State, PreviewRpc.Mark,
]);
// The trusted Cowork composer owns these operations. A plugin sharing the
// native page cannot take over the task, change the model, or answer for it.
const composerMethods = new Set<string>([
  PreviewRpc.Permission, PreviewRpc.Model, PreviewRpc.Cancel, PreviewRpc.Command, PreviewRpc.Answer,
]);
const envelope = (rpcId: string, result: object) => Response.json({ type: 'server-response', rpcId, result });
const denied = () => new Response(null, { status: 403 });

// One instance per in-memory partition. Returning from a settings overlay
// keeps the same native draft. Closing the page drops all request receipts.
export class PreviewTransport {
  private readonly cards = new PreviewCard();
  private readonly drafts = new Set<string>();
  private preparedList?: {
    owner: PreviewActions;
    sessionId: string;
    inspected?: boolean;
    expires: number;
    response: Promise<{ items: Array<Record<string, unknown>> } | undefined>;
  };
  private readonly forkTitles = new Map<string, string>();
  private readonly receipts = new Map<string, { digest: string; done: Promise<void>; accepted: boolean }>();

  constructor(
    private readonly mounted: () => PreviewActions | undefined,
    private readonly confirmed?: () => string | undefined,
    private readonly presentation?: Pick<CuaPresentation, 'owns'>,
  ) {}

  // Start the read while the DSH client receives the navigation. This uses
  // the existing authenticated Host connection. A snapshot is single-use,
  // scoped to this mount, and filtered against live permissions at delivery.
  prepareList(sessionId: string) {
    const actions = this.mounted();
    this.preparedList = undefined;
    if (!actions?.current() || !actions.listSessions || !actions.canOpen(sessionId)) return;
    const response = actions.listSessions(sessionId).then(result => {
      if (actions !== this.mounted() || !actions.current()) return;
      return { items: result.items.filter(item => item.sessionId === sessionId) };
    }).catch((): undefined => undefined);
    this.preparedList = { owner: actions, sessionId, expires: Date.now() + 2_000, response };
  }

  // RC.1 only guarantees a live event sequence for an attached session.
  // Read it at most once for this selection without consuming the client's list.
  takeOpeningSequence(sessionId: string): Promise<number | undefined> | undefined {
    const pending = this.preparedList;
    if (!pending || pending.inspected || pending.sessionId !== sessionId || pending.expires < Date.now()
      || pending.owner !== this.mounted()) return;
    pending.inspected = true;
    return pending.response.then(result => {
      const actions = pending.owner;
      if (result?.items.length !== 1 || pending.expires < Date.now() || actions !== this.mounted()
        || !actions.current() || !actions.canOpen(sessionId)) return;
      const item = result.items[0];
      const projection = item.projections as { kind?: unknown; asOfSeq?: unknown } | undefined;
      const seq = projection?.asOfSeq;
      if (item.running === false && item.blank === false && projection?.kind === 'sequenced'
        && typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0) return seq;
    });
  }

  async handle(request: Request, forward: (replacement?: Request) => Promise<Response>): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method !== 'POST' || !path.startsWith('/api/')) return forward();
    if (path === CardRoute) {
      const selected = this.mounted();
      return this.cards.handle(request, forward, selected, id =>
        !!selected && selected === this.mounted() && selected.current() && selected.canOpen(id)
          && this.confirmed?.() === id);
    }
    const method = path.slice(5);
    if (!actionMethods.has(method)) return forward();
    const actions = this.mounted();
    if (actions?.productComposer && composerMethods.has(method)
      && !(method === PreviewRpc.Command && actions.nativeCommandAllowed)) return denied();
    if (method === PreviewRpc.References || (method === PreviewRpc.Create && actions?.productComposer)) return denied();
    if (method !== PreviewRpc.List && !actions?.current()) return denied();
    if (method === PreviewRpc.Upload) {
      const id = new URL(request.url).searchParams.get('sessionId');
      return id && actions && (actions.canOpen(id) || (!actions.productComposer && this.drafts.has(id))) ? forward() : denied();
    }
    const body = await request.clone().json().catch((): null => null);
    if (!body) return denied();
    const { rpcId, payload } = body;
    if (method !== body.method || body.type !== 'client-request' || typeof rpcId !== 'string') return denied();
    // The native client asks for the list while prewarming. At that point
    // there is no selected conversation, and the sidebar belongs to Cowork.
    if (method === PreviewRpc.List) {
      const empty = () => envelope(rpcId, { ok: true, value: { items: [] } });
      if (!actions?.current() || !actions.listSessions) return empty();
      const pending = this.preparedList;
      this.preparedList = undefined;
      const snapshot = pending?.owner === actions && pending.expires >= Date.now() ? await pending.response : undefined;
      if (this.mounted() !== actions || !actions.current()) return empty();
      // The first client request can arrive after the single-use snapshot
      // expires. A plain session/list would project every task on disk before
      // filtering it here. Refresh only this mount's live bindings instead.
      const list = actions.listSessions;
      const result = snapshot ?? await Promise.all((actions.boundSessionIds?.() ?? []).map(id => list(id)))
        .then(replies => ({ items: replies.flatMap(reply => reply.items) }))
        .catch((): undefined => undefined);
      if (this.mounted() !== actions || !actions.current()) return empty();
      if (!result) return denied();
      const items = result.items.filter(item =>
        typeof item?.sessionId === 'string' && actions.canOpen(item.sessionId));
      return envelope(rpcId, { ok: true, value: { items } });
    }
    if (!actions) return denied();
    const args = payload?.args;
    const input = args?.request;
    if (method === PreviewRpc.Directory || method === PreviewRpc.ReadBytes) {
      // Game Studio 0.1.0-rc.9 sends a local absolute path. RC.1 expects
      // WorkspaceLocation. Keep the Host's scope lookup and read limits.
      const id = args?.workspaceFileScopeId;
      const legacy = typeof args?.location === 'string';
      const authorized = () => this.mounted() === actions && actions.current() && actions.canOpen(id)
        && (!legacy || this.confirmed?.() === id);
      if (typeof id !== 'string' || !id || !authorized()) return denied();
      let replacement: Request | undefined;
      if (legacy) {
        if (!isAbsolute(args.location) || args.location.includes('\0')) return denied();
        args.location = { path: args.location };
        const headers = new Headers(request.headers);
        headers.delete('content-length');
        replacement = new Request(request, { headers, body: JSON.stringify(body) });
      }
      const response = await forward(replacement);
      return authorized() ? response : denied();
    }
    if (scopedDetails.has(method)) {
      const ids = [input?.address?.sessionId, input?.sessionId, args?.sessionId, args?.agentId]
        .filter(id => id !== undefined);
      if (!ids.length || ids.some(id => typeof id !== 'string' || id !== ids[0] || !actions.canOpen(id))) return denied();
      const response = await forward();
      return this.mounted() === actions && actions.current() && actions.canOpen(ids[0]) ? response : denied();
    }
    const id = method === PreviewRpc.Command ? args?.agentId : input?.sessionId ?? args?.sessionId ?? args?.agentId;
    const current = () => this.mounted() === actions && actions.current();
    try {
      if (!current()) throw new Error(t('workbenchUnavailable'));
      if (method === PreviewRpc.Viewport || method === PreviewRpc.DismissCast || method === PreviewRpc.RetryCast
        || method === PreviewRpc.SessionApps || method === PreviewRpc.SessionAppIcon) {
        const active = this.confirmed?.();
        if (!args || !this.presentation || !active || !actions.canOpen(active)) return denied();
        const valid = method === PreviewRpc.Viewport ? this.presentation.owns(active, args.rx)
          : method === PreviewRpc.DismissCast || method === PreviewRpc.RetryCast
            ? this.presentation.owns(active, undefined, args.id) : args.sessionId === active;
        return valid ? forward() : denied();
      }
      if (method === PreviewRpc.Hold || method === PreviewRpc.EventResult) {
        const sessionId = this.confirmed?.();
        if (!sessionId || !actions.canOpen(sessionId) || !args || !actions.questions
          || !questionRequestAllowed(actions.questions(sessionId), sessionId, method, args)) return denied();
        // The Host still verifies the owner peer, client delivery and exact
        // event ID. The losing waterfall is cancelled by its normal signal.
        return forward();
      }
      if (method === PreviewRpc.Create) {
        // The native workspace names a candidate blank. Omit that hint when
        // it is reserved so the Host allocates a new ID in the same workspace.
        let replacement: Request | undefined;
        if (typeof input?.sessionId === 'string' && !actions.canUseDraft(input.sessionId)) {
          delete input.sessionId;
          const headers = new Headers(request.headers);
          headers.delete('content-length');
          replacement = new Request(request, { headers, body: JSON.stringify(body) });
        }
        const result = await forward(replacement);
        const reply = (await result.clone().json()).result;
        const created = reply?.value?.sessionId;
        if (reply?.ok) {
          if (!current() || typeof created !== 'string' || !actions.canUseDraft(created)) throw new Error(t('workbenchUnavailable'));
          this.drafts.add(created);
        }
        return result;
      }
      if (typeof id !== 'string' || !id || id.length > 256) throw new Error(t('workbenchUnavailable'));
      const draft = this.drafts.has(id) && !actions.canOpen(id);
      if (actions.productComposer && (draft || (method !== PreviewRpc.Rename && this.confirmed?.() !== id))) return denied();
      if (!draft && !actions.canOpen(id)) throw new Error(t('workbenchUnavailable'));
      if (method === PreviewRpc.Command && actions.productComposer) {
        if (typeof args.line !== 'string' || args.line.length > 65536
          || (args.submittedAttachments !== undefined && !Array.isArray(args.submittedAttachments))
          || !await actions.nativeCommandAllowed?.(id, args.line, !!args.submittedAttachments?.length)
          || !current() || !actions.canOpen(id) || this.confirmed?.() !== id) return denied();
      }
      if (method === PreviewRpc.Fork) {
        if (draft || !actions.fork || (this.confirmed && this.confirmed() !== id)) return denied();
        const atSeq = typeof input?.atSeq === 'number' && Number.isSafeInteger(input.atSeq) && input.atSeq >= 0
          ? input.atSeq : undefined;
        const forked = await actions.fork(id, atSeq, () => forward());
        if (forked.childId && forked.title) {
          this.forkTitles.set(forked.childId, forked.title);
          if (this.forkTitles.size > 64) {
            const oldest = this.forkTitles.keys().next();
            if (!oldest.done) this.forkTitles.delete(oldest.value);
          }
        }
        return forked.response;
      }
      if (method === PreviewRpc.Rename) {
        const title = this.forkTitles.get(id);
        if (draft || title === undefined) return denied();
        this.forkTitles.delete(id);
        return envelope(rpcId, { ok: true, value: { title, seq: 0 } });
      }
      if (method === PreviewRpc.Prompt) {
        // Never relay this request to the native HTTP endpoint, even on
        // timeout. Cowork is the only owner of dispatch, retries and billing.
        const key = JSON.stringify([id, input.requestId]);
        const digest = workbenchRequestKey(input);
        let receipt = this.receipts.get(key);
        if (receipt && receipt.digest !== digest) return denied();
        if (!receipt) {
          receipt = { digest, done: actions.prompt(input, draft), accepted: false };
          this.receipts.set(key, receipt);
          receipt.done.catch(() => this.receipts.delete(key));
        }
        await receipt.done;
        receipt.accepted = true;
        this.drafts.delete(id);
        if (this.receipts.size > 256) {
          for (const [oldKey, old] of this.receipts) {
            if (!old.accepted) continue;
            this.receipts.delete(oldKey);
            break;
          }
        }
        return envelope(rpcId, { ok: true, value: { accepted: true } });
      }
      if (method === PreviewRpc.Permission && !draft) {
        await actions.permission(id, input.preset);
        return envelope(rpcId, { ok: true, value: { currentValue: input.preset } });
      }
      const result = await forward();
      if (method === PreviewRpc.Model && !draft) {
        const reply = (await result.clone().json()).result;
        if (current() && reply?.ok && reply.value?.selected) actions.model(id, reply.value.selected);
      }
      return result;
    } catch (error) {
      return envelope(rpcId, { ok: false, error: {
        code: 'gateway/internal', message: error instanceof Error ? error.message : t('workbenchSendFailed'), details: {},
      } });
    }
  }
}
