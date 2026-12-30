import { PdfNavigateSource } from '@shared/pdf/constants';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  emitPdfNavigate,
  emitPdfQuickPrompt,
  resetPdfNavigationBusForTest,
  subscribePdfNavigate,
  subscribePdfQuickPrompt,
} from './pdfNavigationBus';

beforeEach(() => {
  resetPdfNavigationBusForTest();
});

describe('pdfNavigationBus', () => {
  test('delivers navigation events immediately when subscribed and queues when mounting', () => {
    const firstPayload = { page: 7, label: 'Table 2', source: PdfNavigateSource.Citation };
    expect(emitPdfNavigate(firstPayload)).toBe(false);

    const listener = vi.fn();
    const unsub = subscribePdfNavigate(listener);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(firstPayload);

    const secondPayload = { page: 3, label: 'Figure 1', source: PdfNavigateSource.Agent };
    expect(emitPdfNavigate(secondPayload)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith(secondPayload);

    unsub();
  });

  test('dispatches quick paper prompts to active cowork subscribers', () => {
    const handler = vi.fn();
    const unsub = subscribePdfQuickPrompt(handler);

    expect(emitPdfQuickPrompt({ prompt: 'Summarize page 2', autoSubmit: false })).toBe(true);
    expect(handler).toHaveBeenCalledWith({ prompt: 'Summarize page 2', autoSubmit: false });

    unsub();
    expect(emitPdfQuickPrompt({ prompt: 'Ignored' })).toBe(false);
  });
});
