window.__ModuleLoader__.load({
  id: '@lobsterai/dsh-workbench',
  factory: require => {
    // Mirrored by src/shared/dshEngine/workbench.ts and sessionExtensions.ts.
    // This bundle runs uncompiled in DSH.
    const channel = {
      ready: 'dshHost:workbench:ready',
      navigate: 'dshHost:workbench:navigate',
      openPreviewTab: 'dshHost:workbench:openPreviewTab',
      interaction: 'dshHost:workbench:previewInteraction',
      reply: 'dshHost:workbench:reply',
      runtimeCatalog: 'dshHost:sessionExtensions:runtimeCatalog',
    };
    const VIEW_ID_PATTERN = /^[\w@][\w@./-]{0,159}$/;
    const BUILTIN_HEADER_ACTION_IDS = new Set([
      'agent-preset',
      'agent-terminals',
      'schedule-catalog',
      'session-panel',
    ]);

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

    function readSlotEntries(ctx, slotName) {
      if (!ctx?.slots) return [];
      const entries = ctx.slots.entriesOfSlot?.(slotName);
      return Array.isArray(entries) ? entries : [];
    }

    function resolveLabel(raw, fallback) {
      try {
        const value = typeof raw === 'function' ? raw() : raw;
        if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 80);
      } catch { /* Isolate failing third-party label getters. */ }
      return fallback;
    }

    // Read the same winning registrations as the native sidebar, settings
    // and plugin manager. Registrant labels and row ids need not be packages.
    const panelSlots = { main: 'main', 'plugins.tab': 'plugins-tab', 'settings.section': 'settings-section' };
    const headerSlots = ['conversation.session.header.actions', 'conversation.session.header.utilities'];
    const featureSlots = [
      'tool.call.toolview', 'conversation.input.left', 'conversation.input.right',
      'conversation.chat.assistant-actions', 'conversation.chat.user-actions', 'conversation.chat.selection-actions',
    ];
    const watchedSlots = [
      ...Object.keys(panelSlots), 'sidebar.panellist', 'conversation.view', 'sidebar.right.pane.tab',
      ...headerSlots, ...featureSlots,
    ];

    function collectPluginSlots(ctx, tabs) {
      const slots = [];
      const append = (entry, kind, id, options, sidebar) => {
        const module = entry?.module;
        if (!module || typeof module !== 'string' || module.startsWith('@lobsterai/') || !id) return;
        const label = resolveLabel(options?.label, undefined);
        slots.push({ module, kind, id, ...(label ? { label } : {}),
          ...(Number.isFinite(options?.order) ? { order: options.order } : {}), ...(sidebar ? { sidebar } : {}) });
      };
      const sidebar = new Map(readSlotEntries(ctx, 'sidebar.panellist').map(e => [e.options.id, e.options]));
      for (const [name, kind] of Object.entries(panelSlots)) {
        for (const entry of readSlotEntries(ctx, name)) {
          const id = name === 'main' ? entry.options.key : entry.options.id;
          const nav = name === 'main' && sidebar.get(id);
          append(entry, kind, id, nav || entry.options, !!nav);
        }
      }
      for (const entry of readSlotEntries(ctx, 'conversation.view')) {
        append(entry, 'conversation-view', entry.options.id, entry.options);
      }
      const guides = new Map(tabs.map(tab => [tab.id, tab.title]));
      for (const entry of readSlotEntries(ctx, 'sidebar.right.pane.tab')) {
        const id = entry.options.key;
        if (guides.has(id)) append(entry, 'right-sidebar-tab', id, { label: guides.get(id) });
        else append(entry, 'workbench', 'resource');
      }
      for (const name of headerSlots) {
        for (const entry of readSlotEntries(ctx, name)) {
          if (!BUILTIN_HEADER_ACTION_IDS.has(entry.options.id)) append(entry, 'header-action-group', name);
        }
      }
      for (const name of featureSlots) {
        const modules = new Set();
        for (const entry of readSlotEntries(ctx, name)) {
          if (!modules.has(entry.module)) append(entry, 'workbench', name);
          modules.add(entry.module);
        }
      }
      return slots;
    }

    function collectCatalog(ctx, activeLocale) {
      const views = [];
      const seen = new Set();
      if (typeof ctx.slots?.entriesOfSlot === 'function') {
        const rawViews = readSlotEntries(ctx, 'conversation.view');
        if (Array.isArray(rawViews)) {
          for (const entry of rawViews) {
            const id = typeof entry?.options?.id === 'string' ? entry.options.id.trim() : '';
            if (!id || id === 'chat' || seen.has(id) || !VIEW_ID_PATTERN.test(id)) continue;
            seen.add(id);
            const order = typeof entry.options.order === 'number' && Number.isFinite(entry.options.order)
              ? entry.options.order
              : 100;
            views.push({ id, label: resolveLabel(entry.options.label, id), order });
          }
        }
      }
      let tabs = [];
      try { tabs = pages(ctx).map(({ id, kind, title }) => ({ id, kind, title })); } catch { /* Optional UI. */ }
      let headerActionCount = 0;
      for (const slotName of headerSlots) {
        for (const entry of readSlotEntries(ctx, slotName)) {
          const id = typeof entry?.options?.id === 'string' ? entry.options.id.trim() : '';
          if (!id || BUILTIN_HEADER_ACTION_IDS.has(id) || id.startsWith('@lobsterai/')) continue;
          const pkg = typeof entry?.module === 'string' ? entry.module : '';
          if (pkg.startsWith('@lobsterai/')) continue;
          headerActionCount += 1;
        }
      }
      return {
        type: channel.runtimeCatalog,
        locale: activeLocale || undefined,
        views,
        tabs,
        headerActionCount,
        hasTabsInfo: true,
        pluginSlots: collectPluginSlots(ctx, tabs),
      };
    }

    // Only the two registered result providers below accept projections from
    // their own session stores. No paths, render data or actions come from IPC.
    function registerResultPanel(ctx) {
      const { createElement: h, useEffect, useMemo, useState, useSyncExternalStore } = require('react');
      const labels = {
        zh: { loading: '正在加载…', missing: '插件结果暂时不可用，请检查插件或重新打开。', empty: '当前没有待处理的内容，可以返回对话。' },
        en: { loading: 'Loading…', missing: 'Result unavailable. Check the plugin or reopen this panel.', empty: 'Nothing pending. You can return to the conversation.' },
      };
      const viewKey = 'deep-view-views';
      const slots = { view: 'conversation.chat.turnTail', design: 'tool.call.toolview' };
      const providers = { view: 'deep-view', design: '@zseven-w/dsh-openpencil' };
      function result(chat, target) {
        if (target.source === 'view') {
          for (const turn of chat?.timeline?.turns?.values() ?? []) {
            const call = turn.data.get(viewKey)?.views?.find(item => item.callId === target.callId);
            if (call) return call;
          }
        } else if (target.source === 'design') {
          for (const node of chat?.nodes?.values() ?? []) {
            const block = node.kind === 'tool-call' && node.data.root;
            if (block?.kind === 'tool-result' && !block.isError && block.callId === target.callId) return block;
          }
        }
      }
      function ResultPanel({ target, sessionId, useChat, useConversation }) {
        const { source, callId, seq } = target;
        const slot = slots[source];
        const chat = useChat(snapshot => snapshot);
        const value = result(chat, target);
        const [loading, setLoading] = useState(true);
        const entry = useSyncExternalStore(
          notify => ctx.slots.subscribe(slot, notify),
          () => ctx.slots.entriesOfSlot(slot).find(item => item.module === providers[source]
            && (source === 'view' ? item.options.id === viewKey : item.options.key === value?.name)),
        );
        useEffect(() => {
          let current = true;
          const session = ctx.sessions.binding(sessionId)?.session;
          // A result selected in older history may precede the first page.
          const load = !value && seq && session?.getSnapshot().hasMore
            ? session.loadThrough(seq) : Promise.resolve();
          void load.catch(() => {}).finally(() => { if (current) setLoading(false); });
          return () => { current = false; };
        }, [sessionId, seq, value]);
        // Turn tails accept an observable list. Narrow it to the one successful
        // call that owns the card, even if a turn contains several widgets.
        const turn = useMemo(() => {
          const data = { views: [value] };
          const only = { getSnapshot: () => data, subscribe: () => () => {} };
          return { data: { source: key => key === viewKey ? only : undefined } };
        }, [value]);
        const text = labels[ctx.locale.getLocale().active] ?? labels.en;
        const props = source === 'view'
          ? { turn, sessionId, useConversation, t: entry?.options.locale && ctx.locale?.bind(entry.options.locale) }
          : { sessionId, callId, toolName: value?.name, phase: 'result', block: value };
        return h('div', { style: { margin: '0 auto', maxWidth: 840, padding: '24px', width: '100%' } },
          h('div', { 'data-lobster-result': source }, entry?.component && value
            ? h(entry.component, { key: callId, ...props })
            : h('p', { role: 'status' }, loading ? text.loading : text.missing)),
          h('p', { role: 'status', 'data-lobster-result-empty': '' }, text.empty));
      }
      ctx.slots.inject('lobster.plugin.content', () =>
        ctx.slots.register({ name: 'lobster.plugin.content' }, ResultPanel));
    }

    function apply(ctx) {
      const preview = window.lobsterWorkbenchPreview;
      if (preview?.pluginPanel) ctx.inject(['locale'], registerResultPanel);
      const post = data => window.postMessage(data, window.location.origin);
      const mounted = () => ctx.sidebarRight.mounted.getSnapshot();
      let generation = 0;
      let localeService = null;
      let lastCatalogSignature = '';
      let catalogTimer = null;
      let watchFiles;
      // RC.1 retains the tab after its dock has been collapsed. Membership
      // alone does not mean its content is visible. Only signal revocation
      // from this page. The trusted Artifact picker owns every grant.
      function trackFiles(sessionId, occurrence) {
        if (!occurrence || typeof MutationObserver !== 'function') return;
        watchFiles?.disconnect();
        const check = () => {
          if (!watchFiles || mounted() !== sessionId) return;
          const right = ctx.sidebarRight;
          const shown = id => right.isShowingIn?.(sessionId, id)
            ?? (right.isExpanded() && right.active()?.id === id);
          // Opening a file selects a *different* editor occurrence in RC.1.
          // Its hidden tree stays mounted even after the whole dock closes.
          if (shown(occurrence) || right.openTabs?.getSnapshot().some(tab => tab.sessionId === sessionId
            && tab.kind === 'editor' && shown(tab.tabId))) return;
          watchFiles.disconnect();
          watchFiles = undefined;
          post({ type: channel.interaction, sessionId, pluginPanelOpen: false });
        };
        watchFiles = new MutationObserver(check);
        watchFiles.observe(document.body, {
          childList: true, subtree: true, attributes: true,
          attributeFilter: ['data-sidebar-right-open', 'aria-selected', 'data-state'],
        });
        check();
      }

      function readLocale() {
        try {
          const snap = localeService && typeof localeService.getLocale === 'function'
            ? localeService.getLocale()
            : null;
          return snap && typeof snap.active === 'string' ? snap.active.trim().toLowerCase() : '';
        } catch {
          return '';
        }
      }

      function publishCatalog() {
        if (typeof ctx.slots?.entriesOfSlot !== 'function') return;
        try {
          const payload = collectCatalog(ctx, readLocale());
          const signature = JSON.stringify(payload);
          if (signature === lastCatalogSignature) return;
          lastCatalogSignature = signature;
          post(payload);
        } catch { /* Optional UI catalog reporting. */ }
      }

      function scheduleCatalog() {
        if (typeof ctx.slots?.subscribe !== 'function') return;
        if (catalogTimer !== null && typeof window.clearTimeout === 'function') {
          window.clearTimeout(catalogTimer);
          catalogTimer = null;
        }
        catalogTimer = window.setTimeout(() => {
          catalogTimer = null;
          publishCatalog();
        }, 50);
      }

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
          if (preview) {
            // Only product-shell can switch sessions in a preview. A late
            // click must never bring the previous session back.
            if (!matched() || !(await preview.canOpen(sessionId))) return;
          } else {
            // Initial workspace restoration can replace an early selection. Wait for
            // the actual host catalog before touching the active session.
            for (let i = 0; i < 120 && current === generation && !listed(); i++) await wait();
            if (current !== generation || !listed()) return;
            if (!matched()) ctx.uiWorkspace.openSession(sessionId);
            for (let i = 0; i < 100 && current === generation && !matched(); i++) await wait();
            if (!matched()) return;
            // Selection precedes React committing the session's right pane on cold open.
            await wait();
          }
          if (!matched() || !tabId) return;
          const tab = pages(ctx).find(item => item.id === tabId);
          if (!tab) return;
          if (preview && request.placement === 'hide') {
            if (ctx.sidebarRight.isFullscreen?.()) ctx.sidebarRight.exitFullscreen?.();
            if (ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded();
            tabMatched = !ctx.sidebarRight.isExpanded();
            return;
          }
          const selected = () => ctx.sidebarRight.active()?.kind === tab.kind && ctx.sidebarRight.isExpanded();
          for (let i = 0; i < 20 && matched() && !selected(); i++) {
            if (!pages(ctx).some(item => item.id === tab.id && item.kind === tab.kind)) return;
            try {
              const active = ctx.sidebarRight.active?.();
              if (preview && active?.kind === 'guide') {
                ctx.sidebarRight.openTab(tab.kind, { replaceTab: active.id });
                if (ctx.sidebarRight.openTabs?.getSnapshot().some(item => item.tabId === active.id && item.kind === 'guide')) {
                  ctx.sidebarRight.close(active.id);
                }
              } else ctx.sidebarRight.openTab(tab.kind);
              break;
            } catch (error) {
              // Retry only this pre-commit condition. Never replay a plugin's own action.
              if (error?.message !== 'sidebarRight: no session surface is mounted') return;
              await wait();
            }
          }
          for (let i = 0; i < 20 && matched() && !selected(); i++) await wait();
          tabMatched = matched() && selected();
          // A narrow column cannot fit both the transcript and a useful
          // plugin page. Fill that column only. The document and the
          // trusted composer outside it remain visible and editable.
          if (preview && tabMatched && tabId === 'dsh-better-sidebar:files') {
            trackFiles(sessionId, ctx.sidebarRight.active()?.id);
          }
          if (tabMatched && (preview?.pluginPanel || (preview && request.placement === 'beside' && window.innerWidth < 760))) {
            ctx.sidebarRight.enterFullscreen?.();
          }
          if (preview && tabMatched && request.placement === 'float') {
            if (ctx.sidebarRight.isFullscreen?.()) ctx.sidebarRight.exitFullscreen?.();
            const active = ctx.sidebarRight.active();
            if (!active?.id || typeof ctx.sidebarRight.float !== 'function') {
              tabMatched = false;
              return;
            }
            ctx.sidebarRight.float(active.id);
            if (ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded();
          }
        } catch { /* Report only confirmed UI state. */ }
        finally {
          if (current === generation) {
            let tabs = [];
            try { tabs = pages(ctx).map(({ id, title }) => ({ id, title })); } catch { /* Optional UI. */ }
            let confirmed = false;
            try { confirmed = matched(); } catch { /* Session services may be restarting. */ }
            post({ type: channel.reply, id, matched: confirmed, tabMatched: confirmed && tabMatched, tabs });
            publishCatalog();
          }
        }
      }

      ctx.effect(() => {
        const receive = event => {
          if (event.origin !== window.location.origin || event.source !== window) return;
          if (preview && event.data?.type === channel.navigate) {
            generation++;
            watchFiles?.disconnect();
            watchFiles = undefined;
            return;
          }
          if (event.data?.type !== (preview ? channel.openPreviewTab : channel.navigate)) return;
          const request = event.data.request;
          generation++;
          if (request && !request.preview && typeof request.id === 'string' && typeof request.sessionId === 'string') {
            void navigate(request, generation);
          }
        };
        const unsubs = [];
        const stopTabs = ctx.sidebarRightTabs.subscribe?.(scheduleCatalog);
        if (typeof stopTabs === 'function') unsubs.push(stopTabs);
        if (typeof ctx.slots?.subscribe === 'function') {
          for (const slotName of watchedSlots) {
            const off = ctx.slots.subscribe(slotName, scheduleCatalog);
            if (typeof off === 'function') unsubs.push(off);
          }
        }
        if (typeof ctx.inject === 'function') {
          const offInject = ctx.inject(['locale'], localeCtx => {
            localeService = localeCtx.locale;
            const offLocale = typeof localeService?.subscribe === 'function'
              ? localeService.subscribe(scheduleCatalog)
              : null;
            publishCatalog();
            return () => {
              if (typeof offLocale === 'function') offLocale();
              localeService = null;
            };
          });
          if (typeof offInject === 'function') unsubs.push(offInject);
        }
        window.addEventListener('message', receive);
        post({ type: channel.ready });
        publishCatalog();
        return () => {
          generation++;
          watchFiles?.disconnect();
          watchFiles = undefined;
          if (catalogTimer !== null && typeof window.clearTimeout === 'function') {
            window.clearTimeout(catalogTimer);
            catalogTimer = null;
          }
          for (const off of unsubs) off();
          window.removeEventListener('message', receive);
        };
      });
    }
    return { isPlugin: true, inject: ['uiWorkspace', 'sidebarRight', 'sidebarRightTabs', 'slots', 'sessions', 'workspaces'], apply };
  },
});
