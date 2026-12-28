import { createHash } from 'node:crypto';

import { t } from '../../i18n';
import type { DshPromptPart, DshSessionPromptParams } from './dshTypertClient';

const Part = { Text: 'text', File: 'file', Image: 'image' } as const;

// A retried RPC can have a new transport ID. Bind its durable request ID to
// the actual payload, including native attachment receipts.
export const workbenchRequestKey = (input: DshSessionPromptParams): string =>
  createHash('sha256').update(JSON.stringify([input.sessionId, input.mode, input.content])).digest('hex');

export type SubmitWorkbenchTurn = (
  input: { sessionId: string; prompt: string }, turn: WorkbenchSubmission,
) => Promise<{ success: boolean; error?: string }>;

// This capability stays in main. Renderer IPC input cannot supply a request ID,
// a native session binding, attachment receipts or an admission callback.
export class WorkbenchSubmission {
  private readonly admission = Promise.withResolvers<void>();
  readonly onAccepted = () => this.admission.resolve();
  readonly requestId: string;
  readonly requestKey: string;
  readonly prompt: string;
  private readonly attachments: DshPromptPart[] = [];

  constructor(
    private readonly input: DshSessionPromptParams,
    private readonly current: () => boolean,
  ) {
    const invalid = () => new Error(t('workbenchSendFailed'));
    if (typeof input.requestId !== 'string' || !/^[\w.:-]{1,256}$/.test(input.requestId)
      || !Array.isArray(input.content)) throw invalid();
    this.requestId = input.requestId;
    this.requestKey = workbenchRequestKey(input);
    const text: string[] = [];
    for (const part of input.content) {
      if (part?.type === Part.Text && typeof part.text === 'string') text.push(part.text);
      else if (part?.type === Part.File && typeof part.receiptId === 'string' && part.receiptId) {
        this.attachments.push({ type: Part.File, receiptId: part.receiptId });
      } else if (part?.type === Part.Image && typeof part.data === 'string' && part.data
        && typeof part.mediaType === 'string' && part.mediaType.startsWith('image/')) {
        this.attachments.push({ type: Part.Image, data: part.data, mediaType: part.mediaType });
      } else throw invalid();
    }
    const prompt = text.join('\n');
    if (!prompt.trim() && !this.attachments.length) throw invalid();
    this.prompt = prompt.trim() ? prompt : t('workbenchAttachment');
  }

  assertCurrent(): void {
    if (!this.current()) throw new Error(t('workbenchUnavailable'));
  }

  prepare(sessionId: string, requestId: string, base: DshPromptPart[]): DshPromptPart[] {
    this.assertCurrent();
    if (sessionId !== this.input.sessionId || requestId !== this.requestId) throw new Error(t('workbenchUnavailable'));
    return this.attachments.length ? [...base, ...this.attachments] : base;
  }

  // Cowork normally returns on launch. The DSH editor clears the draft only
  // after the host has actually admitted this specific request.
  async wait(completion: Promise<void>): Promise<void> {
    await Promise.race([this.admission.promise, completion.then(() => {
      throw new Error(t('workbenchSendFailed'));
    })]);
  }
}
