window.__ModuleLoader__.load({
  id: '@lobsterai/dsh-workbench',
  factory: () => {
    // Mirrored by src/shared/dshEngine/workbench.ts. This bundle runs uncompiled in DSH.
    const channel = {
      ready: 'dshHost:workbench:ready',
      navigate: 'dshHost:workbench:navigate',
      reply: 'dshHost:workbench:reply',
    };

    // Only expose active page types that advertise a guide action. Resource tabs
    // need the plugin's own address and authorization, and stay in the native DSH UI.
    function pages(ctx) {
      const active = new Set(ctx.slots.entriesOfSlot('sidebar.right.pane.tab').map(entry => entry.options.key));
      const candidates = ctx.sidebarRightTabs.entries().filter(d =>
        !d.patterns && !d.multiple && active.has(d.id) && !d.id.startsWith('@deepseek-ai/'));
      const tabs = [];
      for (const entry of ctx.sidebarRightTabs.guide()) {
        const page = candidates.find(d => d.id === entry.providerId && d.kind === entry.kind);
        if (!page || tabs.some(tab => tab.id === page.id)) continue;
        try {
          const title = entry.title();
          if (typeof title === 'string' && title.trim()) tabs.push({ id: page.id, title, kind: page.kind });
        } catch { /* A single plugin's localization failure must not block navigation. */ }
      }
      return tabs;
    }

    function apply(ctx) {
      const post = data => window.postMessage(data, window.location.origin);
      const mounted = () => ctx.sidebarRight.mounted.getSnapshot();
      let generation = 0;

      async function navigate(request, current) {
        const { id, sessionId, tabId } = request;
        const listed = () => {
          const sessions = ctx.sessions.list.getSnapshot();
          const workspaces = ctx.workspaces.list.getSnapshot();
          return sessions.phase === 'ready' && workspaces.phase === 'ready'
            && sessions.byId[sessionId]?.id === sessionId && !workspaces.archivedSessionIds.includes(sessionId);
        };
        const matched = () => current === generation && mounted() === sessionId && listed();
        const wait = () => new Promise(resolve => window.setTimeout(resolve, 40));
        let tabMatched = false;
        try {
          // Initial workspace restoration can replace an early selection. Wait for
          // the actual host catalog before touching the active session.
          for (let i = 0; i < 120 && current === generation && !listed(); i++) await wait();
          if (current !== generation || !listed()) return;
          if (!matched()) ctx.uiWorkspace.openSession(sessionId);
          for (let i = 0; i < 100 && current === generation && !matched(); i++) await wait();
          if (!matched()) return;
          // Selection precedes React committing the session's right pane on cold open.
          await wait();
          if (!matched() || !tabId) return;
          const tab = pages(ctx).find(item => item.id === tabId);
          if (!tab) return;
          const selected = () => ctx.sidebarRight.active()?.kind === tab.kind && ctx.sidebarRight.isExpanded();
          for (let i = 0; i < 20 && matched() && !selected(); i++) {
            if (!pages(ctx).some(item => item.id === tab.id && item.kind === tab.kind)) return;
            try {
              ctx.sidebarRight.openTab(tab.kind);
              break;
            } catch (error) {
              // Retry only this pre-commit condition. Never replay a plugin's own action.
              if (error?.message !== 'sidebarRight: no session surface is mounted') return;
              await wait();
            }
          }
          for (let i = 0; i < 20 && matched() && !selected(); i++) await wait();
          tabMatched = matched() && selected();
        } catch { /* Report only confirmed UI state. */ }
        finally {
          if (current === generation) {
            let tabs = [];
            try { tabs = pages(ctx).map(({ id, title }) => ({ id, title })); } catch { /* Optional UI. */ }
            let confirmed = false;
            try { confirmed = matched(); } catch { /* Session services may be restarting. */ }
            post({ type: channel.reply, id, matched: confirmed, tabMatched: confirmed && tabMatched, tabs });
          }
        }
      }

      ctx.effect(() => {
        const receive = event => {
          if (event.origin !== window.location.origin || event.source !== window || event.data?.type !== channel.navigate) return;
          const request = event.data.request;
          generation++;
          if (request && typeof request.id === 'string' && typeof request.sessionId === 'string') {
            void navigate(request, generation);
          }
        };
        window.addEventListener('message', receive);
        post({ type: channel.ready });
        return () => {
          generation++;
          window.removeEventListener('message', receive);
        };
      });
    }
    return { isPlugin: true, inject: ['uiWorkspace', 'sidebarRight', 'sidebarRightTabs', 'slots', 'sessions', 'workspaces'], apply };
  },
});
