/**
 * Shared request/response types for Electron Main's native host tool & AskUser
 * callbacks (decoupled from the legacy OpenClaw TCP `McpBridgeServer`).
 */

import type {
  MediaConfirmationResponse,
  MediaConfirmationState,
  VideoConfirmationDetails,
} from '../../shared/media/confirmation';
import type { RecoverableMediaConfirmation } from './mediaConfirmationRequests';

export const AskUserResponseReason = {
  Timeout: 'timeout',
  Unavailable: 'unavailable',
} as const;
export type AskUserResponseReason = typeof AskUserResponseReason[keyof typeof AskUserResponseReason];

export type AskUserRequest = {
  requestId: string;
  /** Trusted bridge timestamps; never accepted from the callback body. */
  createdAt: number;
  expiresAt: number;
  sessionKey?: string;
  /** Main-process consent that must not be published as a remote question. */
  localOnly?: boolean;
  mediaConfirmation?: MediaConfirmationState;
  questions: Array<{
    id?: string;
    question: string;
    header?: string;
    title?: string;
    subtitle?: string;
    /** Catalogue pricing fingerprint, so unchanged prose cannot hide a price change. */
    quoteKey?: string;
    options: Array<{ label: string; description?: string }>;
    multiSelect?: boolean;
    isOther?: boolean;
    allowSkip?: boolean;
    /** Video generation confirmations: what the desktop card lays out. */
    video?: VideoConfirmationDetails;
  }>;
};

export type AskUserResponse = Omit<MediaConfirmationResponse, 'reason'> & {
  reason?: MediaConfirmationResponse['reason'] | AskUserResponseReason;
};

export interface AskUserOptions {
  /** Local cancellation only; never deserialized from an HTTP body. */
  signal?: AbortSignal;
  sessionKey?: string;
  localOnly?: boolean;
  recoverableMedia?: RecoverableMediaConfirmation;
}

export type MediaGenerationRequest = {
  /** Local request lifetime; never taken from the request body. */
  signal?: AbortSignal;
  tool: string;
  args: Record<string, unknown>;
  context: {
    sessionKey: string;
    toolCallId: string;
    runId?: string;
  };
};

export type MediaGenerationResponse = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  details?: Record<string, unknown>;
};

export type BrowserToolRequest = {
  desktopBinding?: string;
  /** Lifetime of the authenticated local request, not tool arguments. */
  signal?: AbortSignal;
  tool: string;
  args: Record<string, unknown>;
};

export type BrowserToolResponse = {
  content: Array<Record<string, unknown>>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/** Document editor tools (the Office editors) share the browser tools' request and result shapes. */
export type EditorToolRequest = BrowserToolRequest;
export type EditorToolResponse = BrowserToolResponse;

export type DecisionToolRequest = {
  /** Local request lifetime; never taken from the request body. */
  signal?: AbortSignal;
  args: Record<string, unknown>;
  context: {
    sessionKey: string;
    toolCallId: string;
    runId?: string;
  };
};

export type DecisionToolResponse = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
  details?: Record<string, unknown>;
};

export type DecisionToolHandler = (
  request: DecisionToolRequest,
  signal: AbortSignal,
) => Promise<DecisionToolResponse>;

export interface AgentSettingsToolRequest {
  args: Record<string, unknown>;
  context: {
    agentId: string;
    sessionKey: string;
    runId: string;
    toolCallId: string;
  };
}

export type AgentSettingsToolHandler = (
  request: AgentSettingsToolRequest,
  signal: AbortSignal,
) => Promise<DecisionToolResponse>;
