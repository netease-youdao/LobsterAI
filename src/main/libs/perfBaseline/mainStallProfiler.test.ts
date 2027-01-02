import { describe, expect, test } from 'vitest';

import { PerfBaselineEnvVar } from './constants';
import {
  type CpuProfileLike,
  isStallProfilerEnvEnabled,
  MainStallProfiler,
  resolveStallThresholdMs,
  sanitizeScriptLabel,
  summarizeCpuProfile,
} from './mainStallProfiler';

describe('MainStallProfiler', () => {
  test('sanitizes user paths and resolves env flags safely', () => {
    expect(sanitizeScriptLabel('/Users/alice/Dev/LobsterAI/dist-electron/main.js')).toBe('dist-electron/main.js');
    expect(sanitizeScriptLabel('file:///C:/Users/bob/app/src/main/coworkStore.ts')).toBe('main/coworkStore.ts');
    expect(sanitizeScriptLabel('node:internal/fs')).toBe('node:internal/fs');
    expect(sanitizeScriptLabel('')).toBe('<native>');

    expect(isStallProfilerEnvEnabled({})).toBe(false);
    // Keep V8 CpuProfiler strictly opt-in so LOBSTERAI_PERF_BASELINE=1 alone
    // never adds inspector start/stop overhead or extra RSS during baseline runs.
    expect(isStallProfilerEnvEnabled({ [PerfBaselineEnvVar.Enabled]: '1' })).toBe(false);
    expect(isStallProfilerEnvEnabled({
      [PerfBaselineEnvVar.Enabled]: '1',
      [PerfBaselineEnvVar.StallProfileEnabled]: '0',
    })).toBe(false);
    expect(isStallProfilerEnvEnabled({ [PerfBaselineEnvVar.StallProfileEnabled]: '1' })).toBe(true);
    expect(resolveStallThresholdMs(undefined, { [PerfBaselineEnvVar.StallThresholdMs]: '80' })).toBe(80);
  });

  test('summarizes CpuProfile active frames, stacks, GC, and native time while excluding idle', () => {
    const profile: CpuProfileLike = {
      startTime: 1_000_000,
      endTime: 1_600_000,
      nodes: [
        { id: 1, callFrame: { functionName: '(root)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 }, children: [2, 3, 4] },
        { id: 2, callFrame: { functionName: '(idle)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 } },
        { id: 3, callFrame: { functionName: 'scanWorkspace', scriptId: '1', url: '/Users/dev/LobsterAI/src/main/library/libraryIndexService.ts', lineNumber: 210, columnNumber: 4 }, children: [5] },
        { id: 4, callFrame: { functionName: '(garbage collector)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 } },
        { id: 5, callFrame: { functionName: 'readdirSync', scriptId: '2', url: 'node:fs', lineNumber: 1500, columnNumber: 10 } },
      ],
      samples: [2, 5, 5, 4, 2],
      timeDeltas: [0, 100_000, 150_000, 150_000, 50_000],
    };

    const summary = summarizeCpuProfile(profile, 350, 999);
    expect(summary.lagMs).toBe(350);
    expect(summary.windowMs).toBe(600);
    expect(summary.idleMs).toBe(150);
    expect(summary.gcMs).toBe(50);
    expect(summary.activeCpuMs).toBe(350);
    expect(summary.topFrames[0]).toMatchObject({
      frame: 'readdirSync@node:fs:1501:11',
      selfMs: 300,
      samples: 2,
    });
    expect(summary.topStacks[0].stack).toBe(
      'readdirSync@node:fs:1501:11 <- scanWorkspace@library/libraryIndexService.ts:211:5',
    );
  });

  test('captures a real synchronous JS stall with exact function name using V8 inspector', async () => {
    const capturedLines: string[] = [];
    const profiler = new MainStallProfiler({
      thresholdMs: 30,
      samplingIntervalUs: 2_000,
      tickIntervalMs: 25,
      minCaptureGapMs: 0,
      writeLine: async (line) => { capturedLines.push(line); },
    });

    expect(profiler.start()).toBe(true);
    // Allow inspector Profiler.start async handshake to finish.
    await new Promise(resolve => setTimeout(resolve, 40));

    function deliberateStallForProfilerTest(): number {
      const deadline = Date.now() + 70;
      let acc = 0;
      while (Date.now() < deadline) {
        acc += Math.sqrt(acc + 1.2345);
      }
      return acc;
    }
    deliberateStallForProfilerTest();

    const record = await profiler.captureNow(70);
    profiler.stop();

    expect(record).not.toBeNull();
    expect(record!.activeCpuMs).toBeGreaterThan(10);
    expect(
      record!.topStacks.some(s => s.stack.includes('deliberateStallForProfilerTest')),
      `Expected deliberateStallForProfilerTest in stacks: ${JSON.stringify(record!.topStacks)}`,
    ).toBe(true);
    expect(capturedLines).toHaveLength(1);
  });
});
