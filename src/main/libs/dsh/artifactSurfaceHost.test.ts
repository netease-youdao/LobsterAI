import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { ArtifactTypeValue } from '../../../renderer/types/artifact';
import {
  ArtifactSurfaceAction,
  ArtifactSurfaceIpc,
  ArtifactSurfaceKind,
  type ArtifactSurfacePresentation,
} from '../../../shared/dshEngine/artifactSurface';
import { ArtifactSurfaceHostPool } from './artifactSurfaceHost';

function createMockViewFactory() {
  const created: Array<{
    visible: boolean;
    bounds: unknown;
    closed: boolean;
    sent: Array<{ channel: string; payload: unknown }>;
    emitReady: () => void;
    emitPresented: (token: string) => void;
    webContents: Record<string, unknown>;
  }> = [];

  const createView = () => {
    const ipc = new EventEmitter();
    const wcEvents = new EventEmitter();
    const mainFrame = {};
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const entry = {
      visible: false,
      bounds: null as unknown,
      closed: false,
      sent,
      emitReady: () => ipc.emit(ArtifactSurfaceIpc.Ready, { sender: webContents, senderFrame: mainFrame }),
      emitPresented: (token: string) =>
        ipc.emit(ArtifactSurfaceIpc.Presented, { sender: webContents, senderFrame: mainFrame }, token),
      webContents: {} as Record<string, unknown>,
    };
    const webContents = Object.assign(wcEvents, {
      mainFrame,
      ipc,
      isDestroyed: () => entry.closed,
      isFocused: () => false,
      getZoomFactor: () => 1,
      setZoomFactor: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      loadURL: vi.fn(async () => {
        queueMicrotask(() => entry.emitReady());
      }),
      send: (channel: string, payload: unknown) => { sent.push({ channel, payload }); },
      capturePage: vi.fn(async () => ({
        isEmpty: () => false,
        toJPEG: () => Buffer.from('FAKEJPEG'),
      })),
      close: vi.fn(() => { entry.closed = true; }),
    });
    entry.webContents = webContents;
    created.push(entry);
    return {
      webContents,
      setVisible: (v: boolean) => { entry.visible = v; },
      getVisible: () => entry.visible,
      setBounds: (b: unknown) => { entry.bounds = b; },
    } as unknown as Electron.WebContentsView;
  };

  const winEvents = new EventEmitter();
  const winWc = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getZoomFactor: () => 1,
  });
  const window = Object.assign(winEvents, {
    isDestroyed: () => false,
    focus: vi.fn(),
    webContents: winWc,
    contentView: {
      addChildView: vi.fn(),
      removeChildView: vi.fn(),
    },
  }) as unknown as Electron.BrowserWindow;

  return { created, createView, window };
}

function makePanel(token: string): ArtifactSurfacePresentation {
  return {
    token,
    sessionId: 's1',
    workingDirectory: '/work',
    kind: ArtifactSurfaceKind.Files,
    language: 'zh',
    theme: 'light',
    dark: false,
  };
}

describe('ArtifactSurfaceHostPool', () => {
  afterEach(() => { vi.useRealTimers(); });

  test('only grants the active image view access to the matching session', async () => {
    const f = createMockViewFactory();
    const pool = new ArtifactSurfaceHostPool({
      getWindow: () => f.window, preload: '/preload.js', pageUrl: 'http://localhost:5175/artifact-surface.html',
      createView: f.createView,
    });
    const presenting = pool.present({
      ...makePanel('picture'), kind: ArtifactSurfaceKind.Artifact,
      artifact: { id: 'p', messageId: 'm', sessionId: 's1', type: ArtifactTypeValue.Image,
        title: 'image.png', content: '', filePath: '/work/image.png', createdAt: 1 },
    });
    f.created[0].emitReady();
    await presenting;
    expect(pool.getImageEditors('s2')).toEqual([]);
    expect(pool.getImageEditors('s1')).toEqual([f.created[0].webContents]);
    await pool.present(makePanel('next'));
    expect(pool.getImageEditors('s1')).toEqual([]);
    pool.accountChanged();
    expect(pool.getImageEditors('s1')).toEqual([]);
  });

  test('warms one empty shell, recovers a lost first paint and ignores obsolete acknowledgements', async () => {
    vi.useFakeTimers();
    const f = createMockViewFactory();
    const pool = new ArtifactSurfaceHostPool({
      getWindow: () => f.window, preload: '/preload.js', pageUrl: 'http://localhost:5175/artifact-surface.html',
      createView: f.createView,
    });
    const onAction = vi.fn();
    pool.prepareGuide();
    pool.prepareGuide();
    await Promise.resolve();
    expect(f.created).toHaveLength(1);
    expect(f.created[0].sent).toEqual([]);
    expect(f.created[0].visible).toBe(false);
    await pool.present(makePanel('pending'), { onAction });
    const rect = { x: 300, y: 10, width: 320, height: 430 };
    pool.setBounds('pending', rect);
    f.created[0].emitPresented('stale');
    expect(f.created[0].visible).toBe(false);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(f.created[0].closed).toBe(true);
    expect(onAction).toHaveBeenCalledWith({ token: 'pending', action: ArtifactSurfaceAction.Failed });
    await pool.present(makePanel('pending'), { onAction });
    pool.setBounds('pending', rect);
    f.created[1].emitPresented('pending');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.created[1].visible).toBe(true);
    pool.hide('pending');
    await pool.present(makePanel('hidden'), { onAction });
    pool.hide('hidden');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(f.created[1].visible).toBe(false);
    pool.accountChanged();
  });

  test('reuses slot 0 for single pane and lazily spawns slot 1 only for simultaneous dual split pane', async () => {
    const f = createMockViewFactory();
    const pool = new ArtifactSurfaceHostPool({
      getWindow: () => f.window,
      preload: '/preload.js',
      pageUrl: 'http://localhost:5175/artifact-surface.html',
      createView: f.createView,
    });

    const snapshots: string[] = [];
    await pool.present(makePanel('tok-1'), { onSnapshot: url => snapshots.push(url) });
    expect(f.created).toHaveLength(1);
    f.created[0].emitPresented('tok-1');
    pool.setBounds('tok-1', { x: 400, y: 40, width: 450, height: 600 });
    expect(f.created[0].visible).toBe(true);
    expect(f.created[0].bounds).toEqual({ x: 400, y: 40, width: 450, height: 600 });

    // Slot 0 is visible -> opening tok-2 simultaneously spawns Slot 1 (dual split pane!).
    await pool.present(makePanel('tok-2'));
    expect(f.created).toHaveLength(2);
    f.created[1].emitPresented('tok-2');
    pool.setBounds('tok-2', { x: 860, y: 40, width: 400, height: 600 });
    expect(f.created[1].visible).toBe(true);
    expect(pool.getLiveContents()).toHaveLength(2);

    // Occluding tok-1 captures JPEG snapshot and hides slot 0.
    pool.setBounds('tok-1', null);
    await new Promise(resolve => setImmediate(resolve));
    expect(f.created[0].visible).toBe(false);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toContain('data:image/jpeg;base64,');

    // Account switch tears down both views.
    pool.accountChanged();
    expect(f.created[0].closed).toBe(true);
    expect(f.created[1].closed).toBe(true);
    expect(pool.getLiveContents()).toHaveLength(0);
  });
});
