import type { CoworkSelectedTextSnippet } from '@shared/cowork/selectedText';
import type { PdfNavigatePayload } from '@shared/pdf/types';

export interface PdfQuickPromptPayload {
  prompt: string;
  snippet?: CoworkSelectedTextSnippet;
  autoSubmit?: boolean;
}

type NavigateListener = (payload: PdfNavigatePayload) => void;
type QuickPromptListener = (payload: PdfQuickPromptPayload) => void;

const navigateListeners = new Set<NavigateListener>();
const quickPromptListeners = new Set<QuickPromptListener>();

let pendingNavigate: { payload: PdfNavigatePayload; expiresAt: number } | null = null;
const PENDING_TTL_MS = 3_000;

export function emitPdfNavigate(payload: PdfNavigatePayload): boolean {
  if (navigateListeners.size === 0) {
    pendingNavigate = { payload, expiresAt: Date.now() + PENDING_TTL_MS };
    return false;
  }
  pendingNavigate = null;
  for (const listener of navigateListeners) {
    listener(payload);
  }
  return true;
}

export function subscribePdfNavigate(listener: NavigateListener): () => void {
  navigateListeners.add(listener);
  if (pendingNavigate && Date.now() <= pendingNavigate.expiresAt) {
    const queued = pendingNavigate.payload;
    pendingNavigate = null;
    listener(queued);
  }
  return () => {
    navigateListeners.delete(listener);
  };
}

export function emitPdfQuickPrompt(payload: PdfQuickPromptPayload): boolean {
  if (quickPromptListeners.size === 0) return false;
  for (const listener of quickPromptListeners) {
    listener(payload);
  }
  return true;
}

export function subscribePdfQuickPrompt(listener: QuickPromptListener): () => void {
  quickPromptListeners.add(listener);
  return () => {
    quickPromptListeners.delete(listener);
  };
}

/** Test-only helper to clear queued navigation state between unit tests. */
export function resetPdfNavigationBusForTest(): void {
  navigateListeners.clear();
  quickPromptListeners.clear();
  pendingNavigate = null;
}
