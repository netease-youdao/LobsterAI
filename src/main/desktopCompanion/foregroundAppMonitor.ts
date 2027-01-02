import { systemPreferences } from 'electron';
import { EventEmitter } from 'events';

import { CompanionCapability } from '../../shared/desktopCompanion/constants';
import { perfBaseline, PerfCompanionSource } from '../libs/perfBaseline';
import {
  isRustCompanionBinaryAvailable,
  resolveRustCompanionMode,
  rustCompanionBridge,
  RustRolloutMode,
} from '../libs/rustBridge';
import { loadWindowsNative } from './windowsNative';

const MAC_ACTIVATE_NOTIFICATION = 'NSWorkspaceDidActivateApplicationNotification';
const WINDOWS_POLL_MS = 1_000;

/**
 * Electron passes NSRunningApplication through as its description, e.g.
 * `<NSRunningApplication: 0x6000 (com.apple.finder - 629) LSASN:{hi=0x0;lo=0xf00f}>`.
 */
export function parseRunningApplication(userInfo: unknown): string | null {
  const value = (userInfo as Record<string, unknown> | null)?.NSWorkspaceApplicationKey;
  if (typeof value !== 'string') return null;
  const match = /\(([^\s()]+) - \d+\)/.exec(value);
  return match ? match[1] : null;
}

export function parseRunningApplicationPid(userInfo: unknown): number | null {
  const value = (userInfo as Record<string, unknown> | null)?.NSWorkspaceApplicationKey;
  if (typeof value !== 'string') return null;
  const match = /\([^\s()]+ - (\d+)\)/.exec(value);
  if (!match) return null;
  const pid = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

export interface ForegroundAppMonitor extends EventEmitter {
  readonly capability: CompanionCapability;
  readonly currentAppId: string | null;
  readonly currentPid?: number | null;
  start(): void;
  stop(): void;
  /** Whether the user is presenting or in a fullscreen/quiet mode the OS reports. */
  isUserBusy(): boolean;
}

/** Emits `change` with the frontmost application's bundle id (macOS) or executable name (Windows). */
export class CompanionForegroundMonitor extends EventEmitter implements ForegroundAppMonitor {
  readonly capability: CompanionCapability;
  private subscription: number | null = null;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private current: string | null = null;
  private pid: number | null = null;
  private usingRust = false;
  private wanted = false;
  private readonly onRustForeground = (event: { appId: string; pid: number | null }): void => {
    if (!this.wanted || !this.usingRust) return;
    this.update(event.appId, event.pid);
  };
  private readonly onRustFallback = (): void => {
    if (!this.wanted || !this.usingRust) return;
    this.detachRust();
    this.startWindowsPoll();
  };

  constructor() {
    super();
    if (process.platform === 'darwin') this.capability = CompanionCapability.Ready;
    else if (process.platform === 'win32') {
      const rustAvailable = resolveRustCompanionMode() !== RustRolloutMode.Disabled && isRustCompanionBinaryAvailable();
      this.capability = (rustAvailable || loadWindowsNative()) ? CompanionCapability.Ready : CompanionCapability.Unsupported;
    } else this.capability = CompanionCapability.Unsupported;
  }

  get currentAppId(): string | null {
    return this.current;
  }

  get currentPid(): number | null {
    return this.pid;
  }

  start(): void {
    if (this.capability !== CompanionCapability.Ready || this.wanted || this.subscription !== null || this.pollTimer) return;
    this.wanted = true;
    if (process.platform === 'darwin') {
      this.subscription = systemPreferences.subscribeWorkspaceNotification(MAC_ACTIVATE_NOTIFICATION, (_event, userInfo) => {
        perfBaseline.recordCompanionWakeup(PerfCompanionSource.WorkspaceEvent);
        this.update(parseRunningApplication(userInfo), parseRunningApplicationPid(userInfo));
      });
      return;
    }
    if (process.platform === 'win32' && resolveRustCompanionMode() !== RustRolloutMode.Disabled) {
      this.usingRust = true;
      rustCompanionBridge.on('foreground-change', this.onRustForeground);
      rustCompanionBridge.on('fallback', this.onRustFallback);
      void rustCompanionBridge.subscribe('foreground').then(ok => {
        if (!this.wanted || !this.usingRust) return;
        if (!ok) {
          this.detachRust();
          this.startWindowsPoll();
        }
      }).catch(() => {
        if (!this.wanted || !this.usingRust) return;
        this.detachRust();
        this.startWindowsPoll();
      });
      return;
    }
    this.startWindowsPoll();
  }

  private startWindowsPoll(): void {
    if (!this.wanted || this.pollTimer) return;
    const native = loadWindowsNative();
    if (!native) return;
    const poll = () => {
      perfBaseline.recordCompanionWakeup(PerfCompanionSource.ForegroundPoll);
      try {
        this.update(native.foregroundProcessName(), null);
      } catch (error) {
        console.warn('[DesktopCompanion] Foreground app poll failed:', error);
      }
    };
    poll();
    this.pollTimer = setInterval(poll, WINDOWS_POLL_MS);
  }

  private detachRust(): void {
    if (!this.usingRust) return;
    this.usingRust = false;
    rustCompanionBridge.off('foreground-change', this.onRustForeground);
    rustCompanionBridge.off('fallback', this.onRustFallback);
    void rustCompanionBridge.unsubscribe('foreground');
  }

  stop(): void {
    this.wanted = false;
    this.detachRust();
    if (this.subscription !== null) {
      systemPreferences.unsubscribeWorkspaceNotification(this.subscription);
      this.subscription = null;
    }
    clearInterval(this.pollTimer);
    this.pollTimer = undefined;
  }

  isUserBusy(): boolean {
    if (process.platform !== 'win32') return false;
    try {
      return loadWindowsNative()?.isUserBusy() ?? false;
    } catch {
      return false;
    }
  }

  private update(appId: string | null, pid: number | null): void {
    if (!appId) return;
    const changed = appId !== this.current;
    this.pid = pid;
    if (!changed) return;
    this.current = appId;
    this.emit('change', appId);
  }
}
