import { spawn } from 'child_process';
import { buildSync } from 'esbuild';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RemoteHistoryJob } from './remoteHistoryJob';
import { remotePerformance, RemotePerformanceEvent as PerformanceEvent, RemotePerformanceOutcome as PerformanceOutcome, RemotePerformanceReason as PerformanceReason, RemotePerformanceStage as PerformanceStage } from './remotePerformanceLog';

const directories: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true }); });
function script(body: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-history-child-')); directories.push(directory);
  const filename = path.join(directory, 'worker.cjs'); fs.writeFileSync(filename, body); return filename;
}
const options = { timeoutMs: 2000, memoryMb: 64, current: () => true, prefix: 'REMOTE_IMPORT' as const };
const stopped = (pid: number): void => { expect(() => process.kill(pid, 0)).toThrow(); };

describe('independent history encoding process', () => {
  it('stops a synchronous spool writer after its supervising parent is killed', async () => {
    const filename = script(`
      const fs = require('fs'), path = require('path');
      process.once('message', () => {
        fs.writeFileSync(path.join(__dirname, 'pid'), String(process.pid));
        const output = fs.openSync(path.join(__dirname, 'spool'), 'w'), bytes = Buffer.alloc(4096);
        const pause = new Int32Array(new SharedArrayBuffer(4));
        while (true) { fs.writeSync(output, bytes); Atomics.wait(pause, 0, 0, 5); }
      });
    `);
    const directory = path.dirname(filename), compiled = path.join(directory, 'history.cjs');
    buildSync({ entryPoints: [path.join(__dirname, 'remoteHistoryJob.ts')], outfile: compiled, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
    const parentFile = path.join(directory, 'parent.cjs');
    fs.writeFileSync(parentFile, `
      const { RemoteHistoryJob } = require(${JSON.stringify(compiled)});
      const job = new RemoteHistoryJob(${JSON.stringify(path.join(__dirname, 'remoteHistoryGuardWorker.cjs'))});
      job.run(${JSON.stringify(filename)}, {}, { timeoutMs: 30000, memoryMb: 64, current: () => true, prefix: 'REMOTE_IMPORT' }).catch(() => {});
    `);
    const parent = spawn(process.execPath, [parentFile], { stdio: 'ignore' });
    let pid: number | undefined;
    try {
      await vi.waitFor(() => expect(fs.existsSync(path.join(directory, 'pid'))).toBe(true), { timeout: 5000 });
      pid = Number(fs.readFileSync(path.join(directory, 'pid'), 'utf8'));
      const exited = new Promise<void>(resolve => parent.once('exit', () => resolve()));
      parent.kill('SIGKILL'); await exited;
      await vi.waitFor(() => stopped(pid!), { timeout: 5000 });
      const size = fs.statSync(path.join(directory, 'spool')).size;
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(fs.statSync(path.join(directory, 'spool')).size).toBe(size);
    } finally {
      if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGKILL');
      if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* Already reaped. */ } }
    }
  });
  it('runs outside the caller and waits for actual process termination before completing', async () => {
    const filename = script("process.once('message', request => { setInterval(()=>{},1000); process.send({jobId:request.jobId,result:process.pid}); });");
    const job = new RemoteHistoryJob();
    const pid = await job.run<number>(filename, { value: 'one' }, options);
    expect(pid).not.toBe(process.pid); stopped(pid);
    const next = await job.run<number>(filename, { value: 'two' }, options); stopped(next);
  });
  it('rejects a response for another job and terminates the child', async () => {
    const filename = script("process.once('message', () => process.send({jobId:'wrong',result:'not accepted'}));");
    await expect(new RemoteHistoryJob().run(filename, {}, options)).rejects.toThrow('REMOTE_IMPORT_INVALID_RESULT');
  });
  it('kills a child that exceeds its time budget and can start the next independent job', async () => {
    const filename = script("process.once('message',()=>{while(true){}});");
    const job = new RemoteHistoryJob();
    await expect(job.run(filename, {}, { ...options, timeoutMs: 200 })).rejects.toThrow('REMOTE_IMPORT_BUDGET');
    const success = script("process.once('message',r=>process.send({jobId:r.jobId,result:1}));");
    await expect(job.run(success, {}, options)).resolves.toBe(1);
  });
  it('cancels actual child work after ownership changes or explicit cancellation', async () => {
    const filename = script("process.once('message',()=>{while(true){}});");
    const job = new RemoteHistoryJob();
    const cancelled = job.run(filename, {}, options); job.cancel();
    await expect(cancelled).rejects.toThrow('REMOTE_IMPORT_CONTEXT_CHANGED');
    let current = true;
    const stale = job.run(filename, {}, { ...options, current: () => current }); current = false;
    await expect(stale).rejects.toThrow('REMOTE_IMPORT_CONTEXT_CHANGED');
  });
  it('contains a failed context lookup instead of throwing from the supervisor timer', async () => {
    const filename = script("process.once('message',()=>{while(true){}});");
    let available = true;
    const pending = new RemoteHistoryJob().run(filename, {}, { ...options, current: () => { if (!available) throw new Error('SQLITE_CORRUPT'); return true; } });
    available = false;
    await expect(pending).rejects.toThrow('REMOTE_IMPORT_CONTEXT_CHANGED');
  });
});

function capturePerformanceDiagnostics() {
  const events: Array<{ stage: string; event: string; outcome?: string; fields: Record<string, unknown> }> = [];
  vi.spyOn(remotePerformance, 'event').mockImplementation((stage, event, fields = {}) => { events.push({ stage, event, fields }); });
  vi.spyOn(remotePerformance, 'begin').mockImplementation(stage => (outcome = PerformanceOutcome.Succeeded, fields = {}) => {
    events.push({ stage, event: PerformanceEvent.Span, outcome, fields });
  });
  return events;
}
describe('content-free history worker performance diagnostics', () => {
  it('records role and actual child PID through result, kill and exit without input or output', async () => {
    const events = capturePerformanceDiagnostics();
    const filename = script("process.once('message', request => { setInterval(()=>{},1000); process.send({jobId:request.jobId,result:{pid:process.pid,secret:'private-output'}}); });");
    const result = await new RemoteHistoryJob().run<{ pid: number }>(filename, { secret: 'private-input' }, { ...options, prefix: 'REMOTE_DISPLAY_HEALTH' });
    stopped(result.pid);
    expect(events).toContainEqual(expect.objectContaining({ stage: PerformanceStage.DisplayWorker, event: PerformanceEvent.Spawn, fields: { workerPid: result.pid, reason: PerformanceReason.Spawn } }));
    expect(events).toContainEqual(expect.objectContaining({ event: PerformanceEvent.Exit,
      fields: expect.objectContaining({ workerPid: result.pid, killToExitMs: expect.any(Number) }) }));
    expect(events).toContainEqual(expect.objectContaining({ outcome: PerformanceOutcome.Succeeded,
      fields: expect.objectContaining({ workerPid: result.pid, exitWaitMs: expect.any(Number) }) }));
    expect(JSON.stringify(events)).not.toContain('private-'); expect(JSON.stringify(events)).not.toContain(filename);
  });
  it('distinguishes timeout, explicit cancellation and invalid reply reasons', async () => {
    const events = capturePerformanceDiagnostics();
    const filename = script("process.once('message',()=>{while(true){}});");
    await expect(new RemoteHistoryJob().run(filename, {}, { ...options, timeoutMs: 100 })).rejects.toThrow('REMOTE_IMPORT_BUDGET');
    const job = new RemoteHistoryJob(), cancelled = job.run(filename, {}, options); job.cancel();
    await expect(cancelled).rejects.toThrow('REMOTE_IMPORT_CONTEXT_CHANGED');
    const invalid = script("process.once('message',()=>process.send({jobId:'private-wrong-id',error:'private-error'}));");
    await expect(new RemoteHistoryJob().run(invalid, {}, options)).rejects.toThrow('REMOTE_IMPORT_INVALID_RESULT');
    for (const reason of [PerformanceReason.Timeout, PerformanceReason.Aborted, PerformanceReason.InvalidResult])
      expect(events).toContainEqual(expect.objectContaining({ event: PerformanceEvent.Span, fields: expect.objectContaining({ reason, workerPid: expect.any(Number), exitWaitMs: expect.any(Number) }) }));
    expect(events).toContainEqual(expect.objectContaining({ event: PerformanceEvent.Instant, fields: expect.objectContaining({ reason: PerformanceReason.Aborted, outcome: PerformanceOutcome.Cancelled }) }));
    expect(JSON.stringify(events)).not.toContain('private-');
  });
  it('reuses a keep-alive worker across healthy jobs, retires on maxJobs/error, and terminates on dispose', async () => {
    const filename = script("let n=0; process.on('message', req => { if (req.input && req.input.fail) { process.send({jobId:req.jobId,error:'REMOTE_PROJECTION_FAILED'}); return; } process.send({jobId:req.jobId,result:{pid:process.pid,count:++n}}); });");
    const job = new RemoteHistoryJob();
    try {
      const opts = { ...options, prefix: 'REMOTE_PROJECTION' as const, keepAliveMs: 5_000, maxJobs: 2 };
      const r1 = await job.run<{ pid: number; count: number }>(filename, {}, opts);
      const r2 = await job.run<{ pid: number; count: number }>(filename, {}, opts);
      expect(r2.pid).toBe(r1.pid);
      expect(r2.count).toBe(2);
      // maxJobs=2 retired the worker after r2, so r3 spawns a fresh process.
      stopped(r1.pid);
      const r3 = await job.run<{ pid: number; count: number }>(filename, {}, opts);
      expect(r3.pid).not.toBe(r1.pid);
      expect(r3.count).toBe(1);
      // Any error retires the worker immediately instead of reusing it.
      await expect(job.run(filename, { fail: true }, opts)).rejects.toThrow('REMOTE_PROJECTION_FAILED');
      stopped(r3.pid);
      const r4 = await job.run<{ pid: number; count: number }>(filename, {}, opts);
      expect(r4.pid).not.toBe(r3.pid);
      await job.dispose();
      stopped(r4.pid);
    } finally {
      await job.dispose();
    }
  });
});
