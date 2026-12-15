// Background scans compete with first paint on a visible Windows launch.
// This gate never blocks a control request, a receipt, or time-sensitive work.
let deferUntil = 0;

export function deferStartupHistory(): void { deferUntil = performance.now() + 5_000; }
export function releaseStartupHistory(): void { deferUntil = 0; }
export function startupHistoryDeferred(): boolean { return performance.now() < deferUntil; }
