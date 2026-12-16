import { describe, expect, test } from 'vitest';

import {
  extractSessionCapabilitiesFromClientSource,
  hasAnySessionCapabilities,
  mergeSessionCapabilities,
} from './sessionExtensionScanner';

describe('sessionExtensionScanner', () => {
  test('extracts multiple conversation.view entries across quote styles and ignores nested callback ids', () => {
    const source = `
      const FLEET_ID = \`fleet\`;
      ctx.slots.register({
        name: "conversation.view",
        id: 'context',
        order: 60,
        label: () => "Context",
        inject: (sessionId) => {
          const obj = { id: 'should-not-match', label: 'Wrong' };
          return obj;
        },
      }, ContextView);
      ctx.slots.register({
        order: 70,
        name: \`conversation.view\`,
        id: FLEET_ID,
        label: () => t('view.fleet'),
      }, FleetView);
      ctx.slots.register({
        name: 'conversation.view',
        id: 'chat',
        label: 'Chat',
      }, ChatView);
    `;
    const caps = extractSessionCapabilitiesFromClientSource(source);
    expect(caps.conversationViews).toEqual([
      { id: 'context', label: { en: 'Context', zh: 'Context' }, order: 60 },
      { id: 'fleet', order: 70 },
    ]);
  });

  test('extracts guided single-page right-sidebar tabs while skipping resource and built-in tabs', () => {
    const source = `
      ctx.sidebarRightTabs.register({
        id: '@zseven-w/dsh-game-studio/shelf',
        kind: 'game-studio-shelf',
        title: () => '游戏墙',
      });
      ctx.sidebarRightTabs.register({
        id: '@zseven-w/dsh-game-studio/file',
        kind: 'game-studio',
        patterns: ['*.json'],
        title: 'Resource',
      });
      ctx.sidebarRightTabs.register({
        id: '@zseven-w/dsh-game-studio/multi',
        kind: 'multi',
        multiple: true,
        title: 'Multi',
      });
      ctx.sidebarRightTabs.register({
        id: '@deepseek-ai/internal',
        kind: 'internal',
        title: 'Internal',
      });
      ctx.slots.register({
        name: 'sidebar.right.pane.tab',
        key: 'dsh-context',
        label: 'Context Panel',
      }, Comp);
    `;
    const caps = extractSessionCapabilitiesFromClientSource(source);
    expect(caps.rightSidebarTabs).toEqual([
      {
        id: '@zseven-w/dsh-game-studio/shelf',
        kind: 'game-studio-shelf',
        label: { en: '游戏墙', zh: '游戏墙' },
      },
      {
        id: 'dsh-context',
        label: { en: 'Context Panel', zh: 'Context Panel' },
      },
    ]);
  });

  test('detects header actions and workbench features without fabricating views', () => {
    const source = `
      ctx.slots.inject('conversation.session.header.actions', () => null);
      ctx.slots.register({ name: 'tool.call.toolview', key: 'openpencil_new' }, Comp);
    `;
    const caps = extractSessionCapabilitiesFromClientSource(source);
    expect(caps).toEqual({
      hasHeaderActions: true,
      hasWorkbenchFeatures: true,
    });
  });

  test('prefers declarative manifest.dsh.client.slots even when client source is unavailable', () => {
    const caps = extractSessionCapabilitiesFromClientSource('', {
      dsh: {
        client: {
          slots: {
            conversationViews: [
              { id: 'timeline', label: { en: 'Timeline', zh: '时间线' }, order: 55 },
              { id: 'chat', label: 'Ignored' },
            ],
            rightSidebarTabs: [
              { id: 'pkg/panel', kind: 'panel', label: 'Panel' },
            ],
            headerActions: true,
          },
        },
      },
    });
    expect(caps).toEqual({
      conversationViews: [{ id: 'timeline', label: { en: 'Timeline', zh: '时间线' }, order: 55 }],
      rightSidebarTabs: [{ id: 'pkg/panel', kind: 'panel', label: { en: 'Panel', zh: 'Panel' } }],
      hasHeaderActions: true,
    });
  });

  test('merges capabilities across multiple bundle rows and preserves earlier labels', () => {
    const merged = mergeSessionCapabilities(
      { conversationViews: [{ id: 'a', label: { en: 'A', zh: 'A' } }], hasHeaderActions: true },
      { conversationViews: [{ id: 'a', order: 30 }, { id: 'b' }], hasWorkbenchFeatures: true },
    );
    expect(merged).toEqual({
      conversationViews: [
        { id: 'a', label: { en: 'A', zh: 'A' }, order: 30 },
        { id: 'b' },
      ],
      hasHeaderActions: true,
      hasWorkbenchFeatures: true,
    });
    expect(hasAnySessionCapabilities({})).toBe(false);
    expect(hasAnySessionCapabilities(merged)).toBe(true);
  });
});
