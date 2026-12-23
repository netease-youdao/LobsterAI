/**
 * AskUserBridge — transport-independent AskUser state machine & HTTP-over-IPC
 * route handler mounted on `LobsterHostIpcServer` (`/dsh-bridge/ask-user`).
 *
 * Replaces the AskUser responsibility of legacy TCP `McpBridgeServer` with
 * zero TCP ports while preserving whitespace keepalive, AbortSignal dismissal,
 * and RecoverableMediaConfirmation semantics.
 */

import crypto from 'crypto';
import type http from 'http';

import { ASK_USER_QUESTION_TIMEOUT_MS } from '../../shared/cowork/constants';
import {
  type MediaConfirmationCommand,
  MediaConfirmationReason,
  type MediaConfirmationResponse,
} from '../../shared/media/confirmation';
import {
  type AskUserOptions,
  type AskUserRequest,
  type AskUserResponse,
  AskUserResponseReason,
} from './hostBridgeTypes';
import { MediaConfirmationRequests, type RecoverableMediaConfirmation } from './mediaConfirmationRequests';

/** Whitespace keepalive while an AskUser request waits. */
const ASK_USER_KEEPALIVE_MS = 30_000;
const MAX_ASK_USER_BODY_BYTES = 1 * 1024 * 1024;

type PendingAskUser = {
  requestId: string;
  expiresAt: number;
  resolve: (response: AskUserResponse) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class AskUserBridge {
  private readonly pendingAskUser = new Map<string, PendingAskUser>();
  private onAskUserCallback: ((request: AskUserRequest) => void) | null = null;
  private onAskUserSettledCallback: ((requestId: string, response: AskUserResponse) => void) | null = null;
  private onAskUserDismissCallback: ((requestId: string) => void) | null = null;
  private readonly mediaConfirmations = new MediaConfirmationRequests({
    publish: request => {
      if (!this.onAskUserCallback) throw new Error('AskUser route unavailable');
      this.onAskUserCallback(request);
    },
    settle: (requestId, response) => {
      try {
        this.onAskUserSettledCallback?.(requestId, response);
      } catch (error) {
        console.warn('[AskUserBridge] Media confirmation settlement observer failed:', error instanceof Error ? error.name : 'Error');
      }
    },
    dismiss: requestId => {
      try {
        this.onAskUserDismissCallback?.(requestId);
      } catch (error) {
        console.warn('[AskUserBridge] Media confirmation dismissal observer failed:', error instanceof Error ? error.name : 'Error');
      }
    },
  });

  onAskUser(callback: (request: AskUserRequest) => void): void {
    this.onAskUserCallback = callback;
  }

  onAskUserSettled(callback: (requestId: string, response: AskUserResponse) => void): void {
    this.onAskUserSettledCallback = callback;
  }

  onAskUserDismiss(callback: (requestId: string) => void): void {
    this.onAskUserDismissCallback = callback;
  }

  getPendingMediaConfirmations(): AskUserRequest[] {
    return this.mediaConfirmations.list();
  }

  actOnMediaConfirmation(command: MediaConfirmationCommand): Promise<boolean> {
    return this.mediaConfirmations.act(command);
  }

  resolveAskUser(requestId: string, response: AskUserResponse): boolean {
    const mediaReason = response.reason === AskUserResponseReason.Timeout ? MediaConfirmationReason.Timeout
      : response.reason === AskUserResponseReason.Unavailable ? MediaConfirmationReason.NoRoute
        : response.reason ?? MediaConfirmationReason.NoRoute;
    if (this.mediaConfirmations.deny(requestId, mediaReason)) return true;
    const pending = this.pendingAskUser.get(requestId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingAskUser.delete(requestId);
    const terminal = Date.now() >= pending.expiresAt
      ? { behavior: 'deny' as const, reason: AskUserResponseReason.Timeout }
      : response;
    console.debug('[AskUserBridge] Settled AskUser request', {
      requestId, behavior: terminal.behavior, reason: terminal.reason,
    });
    pending.resolve(terminal);
    try { this.onAskUserSettledCallback?.(requestId, terminal); }
    catch (error) { console.warn('[AskUserBridge] AskUser settlement observer failed:', error instanceof Error ? error.name : 'Error'); }
    try { this.onAskUserDismissCallback?.(requestId); }
    catch (error) { console.warn('[AskUserBridge] AskUser dismissal observer failed:', error instanceof Error ? error.name : 'Error'); }
    return true;
  }

  async askUserInternal(
    questions: AskUserRequest['questions'],
    timeoutMs: number,
    options: AskUserOptions & { recoverableMedia: RecoverableMediaConfirmation },
  ): Promise<MediaConfirmationResponse>;
  async askUserInternal(
    questions: AskUserRequest['questions'],
    timeoutMs?: number,
    options?: AskUserOptions,
  ): Promise<AskUserResponse>;
  async askUserInternal(
    questions: AskUserRequest['questions'],
    timeoutMs = 120_000,
    options: AskUserOptions = {},
  ): Promise<AskUserResponse> {
    if (options.signal?.aborted) return { behavior: 'deny', reason: AskUserResponseReason.Unavailable };
    if (options.recoverableMedia) {
      return this.mediaConfirmations.request(questions, options.sessionKey, options.recoverableMedia);
    }
    const requestId = crypto.randomUUID();
    const sessionKey = options.sessionKey?.trim() || undefined;
    const createdAt = Date.now();
    const expiresAt = createdAt + timeoutMs;
    console.log(`[AskUserBridge] AskUser (internal) request, requestId=${requestId}`);

    return new Promise<AskUserResponse>((resolve) => {
      const timer = setTimeout(() => {
        console.log(`[AskUserBridge] AskUser (internal) timeout, requestId=${requestId}`);
        this.resolveAskUser(requestId, { behavior: 'deny', reason: AskUserResponseReason.Timeout });
      }, timeoutMs);

      const cancel = (): void => {
        this.resolveAskUser(requestId, { behavior: 'deny', reason: AskUserResponseReason.Unavailable });
      };
      this.pendingAskUser.set(requestId, {
        requestId,
        expiresAt,
        timer,
        resolve: response => {
          options.signal?.removeEventListener('abort', cancel);
          resolve(response);
        },
      });
      options.signal?.addEventListener('abort', cancel, { once: true });

      if (this.onAskUserCallback) {
        this.onAskUserCallback({
          requestId,
          questions,
          sessionKey,
          createdAt,
          expiresAt,
          ...(options.localOnly ? { localOnly: true } : {}),
        });
      } else {
        console.warn('[AskUserBridge] AskUser callback not registered, denying (internal)');
        this.resolveAskUser(requestId, { behavior: 'deny', reason: AskUserResponseReason.Unavailable });
      }
    });
  }

  /**
   * HTTP handler mounted at `/dsh-bridge/ask-user` on `LobsterHostIpcServer`
   * (already host & secret authenticated by `LobsterHostIpcServer`).
   */
  async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }

    let keepalive: ReturnType<typeof setInterval> | undefined;
    try {
      const body = await readJsonBody(req, MAX_ASK_USER_BODY_BYTES);
      const input = JSON.parse(body) as { questions?: unknown[]; sessionKey?: unknown };
      const sessionKey = typeof input.sessionKey === 'string' && input.sessionKey.trim()
        ? input.sessionKey.trim()
        : undefined;

      if (!Array.isArray(input.questions) || input.questions.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing or empty "questions" field' }));
        return;
      }

      const requestId = crypto.randomUUID();
      const createdAt = Date.now();
      const expiresAt = createdAt + ASK_USER_QUESTION_TIMEOUT_MS;
      console.log(`[AskUserBridge] AskUser waiting for user response, requestId=${requestId} questions=${input.questions.length}`);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.flushHeaders();
      keepalive = setInterval(() => {
        if (!res.destroyed && !res.writableEnded) res.write(' ');
      }, ASK_USER_KEEPALIVE_MS);

      const userResponse = await new Promise<AskUserResponse>((resolve) => {
        const timer = setTimeout(() => {
          console.log(`[AskUserBridge] AskUser timeout, requestId=${requestId}`);
          this.resolveAskUser(requestId, { behavior: 'deny', reason: AskUserResponseReason.Timeout });
        }, ASK_USER_QUESTION_TIMEOUT_MS);

        this.pendingAskUser.set(requestId, { requestId, expiresAt, resolve, timer });

        res.once('close', () => {
          if (!this.pendingAskUser.has(requestId)) return;
          console.log(`[AskUserBridge] AskUser caller disconnected, requestId=${requestId}`);
          clearTimeout(timer);
          this.pendingAskUser.delete(requestId);
          this.onAskUserDismissCallback?.(requestId);
          resolve({ behavior: 'deny' });
        });

        if (this.onAskUserCallback) {
          this.onAskUserCallback({
            requestId,
            sessionKey,
            questions: input.questions as AskUserRequest['questions'],
            createdAt,
            expiresAt,
          });
        } else {
          console.warn('[AskUserBridge] AskUser callback not registered, denying');
          this.resolveAskUser(requestId, { behavior: 'deny', reason: AskUserResponseReason.Unavailable });
        }
      });

      if (!res.destroyed && !res.writableEnded) {
        res.end(JSON.stringify(userResponse));
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      console.error(`[AskUserBridge] AskUser request error: ${errMsg}`);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      if (!res.destroyed && !res.writableEnded) {
        res.end(JSON.stringify({ behavior: 'deny' }));
      }
    } finally {
      if (keepalive) clearInterval(keepalive);
    }
  }

  dispose(): void {
    this.mediaConfirmations.clear();
    for (const [requestId, pending] of this.pendingAskUser) {
      clearTimeout(pending.timer);
      try { this.onAskUserDismissCallback?.(requestId); } catch { /* ignore */ }
      pending.resolve({ behavior: 'deny' });
    }
    this.pendingAskUser.clear();
  }
}

function readJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error(`AskUser request body exceeded ${maxBytes} bytes`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
