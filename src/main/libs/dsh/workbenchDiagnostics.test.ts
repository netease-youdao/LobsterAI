import { expect, test, vi } from 'vitest';

import { WorkbenchDiagnostics, WorkbenchOutcome } from './workbenchDiagnostics';

test('bounds cold and warm timings and counts one recovery per interruption', () => {
  const diagnostics = new WorkbenchDiagnostics();
  const info = vi.spyOn(console, 'log').mockImplementation(() => {});
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(performance, 'now').mockReturnValue(500);
  try {
    diagnostics.startView();
    diagnostics.ready();
    diagnostics.record(WorkbenchOutcome.Mounted, 200);
    for (let i = 0; i <= 64; i++) diagnostics.record(WorkbenchOutcome.Mounted, 500 - i);
    expect(diagnostics.snapshot()).toMatchObject({
      readyMs: 0, firstMs: { n: 1, p50: 300 }, switchMs: { n: 64, p50: 32, p95: 61 }, recovered: 0,
    });
    expect(info).toHaveBeenCalledTimes(3);
    diagnostics.record(WorkbenchOutcome.NoBinding);
    diagnostics.record(WorkbenchOutcome.Superseded);
    expect(warning).not.toHaveBeenCalled();
    diagnostics.record(WorkbenchOutcome.RendererGone);
    diagnostics.startView();
    diagnostics.record(WorkbenchOutcome.LoadFailed);
    diagnostics.startView();
    diagnostics.record(WorkbenchOutcome.Mounted, 100);
    diagnostics.record(WorkbenchOutcome.Mounted, 440);
    expect(warning).toHaveBeenCalledTimes(2);
    expect(diagnostics.snapshot()).toMatchObject({ firstMs: { n: 2, p95: 400 }, recovered: 1 });
  } finally {
    vi.restoreAllMocks();
  }
});
