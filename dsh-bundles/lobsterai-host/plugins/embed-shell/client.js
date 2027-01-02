window.__ModuleLoader__.load({
  id: '@lobsterai/dsh-embed-shell',
  factory: require => {
    const module = { exports: {} };
    const exports = module.exports;

    const EMBED_STORAGE_KEY = 'lobsterai:dsh-embed-state';
    const STYLE_ELEMENT_ID = 'lobsterai-dsh-embed-shell-style';
    const FALLBACK_READY_TIMEOUT_MS = 4000;
    const SESSION_SYNC_INTERVAL_MS = 100;
    const SESSION_RETRY_INTERVAL_MS = 750;
    const MAX_SESSION_OPEN_ATTEMPTS = 3;
    const READY_PHASE = 'ready';
    const CHAT_VIEW = 'chat';
    const TRAJECTORY_VIEW = 'trajectory';
    const PANEL_KIND_MAIN = 'main';
    const PANEL_KIND_SETTINGS_SECTION = 'settings-section';
    const PANEL_KIND_PLUGINS_TAB = 'plugins-tab';
    const PANEL_KIND_SESSION_VIEW = 'session-view';
    const PANEL_KIND_PLUGINS_ITEM = 'plugins-item';
    const SETTINGS_ITEMS = new Set(['subagent', 'agent-loop', 'shell']);
    const PLUGIN_ITEM = 'plugins.item';
    const CONVERSATION_STORE_KEY = 'dsh.conversation';
    const SESSION_VIEW_ID_PATTERN = /^[\w@][\w@./-]{0,159}$/;
    const RUNTIME_CATALOG_CHANNEL = 'dshHost:sessionExtensions:runtimeCatalog';
    const RUNTIME_CATALOG_DEBOUNCE_MS = 50;
    const BUILTIN_HEADER_ACTION_IDS = new Set([
      'agent-preset',
      'agent-terminals',
      'schedule-catalog',
      'session-panel',
    ]);

    function normalizePanelKind(value) {
      const normalized = String(value || '').trim().toLowerCase();
      if (normalized === PANEL_KIND_SETTINGS_SECTION) return PANEL_KIND_SETTINGS_SECTION;
      if (normalized === PANEL_KIND_PLUGINS_ITEM) return PANEL_KIND_PLUGINS_ITEM;
      if (normalized === PANEL_KIND_PLUGINS_TAB) return PANEL_KIND_PLUGINS_TAB;
      if (normalized === PANEL_KIND_SESSION_VIEW) return PANEL_KIND_SESSION_VIEW;
      return PANEL_KIND_MAIN;
    }

    function normalizeSessionView(value) {
      const trimmed = String(value || '').trim();
      if (!trimmed || trimmed === CHAT_VIEW) return '';
      return SESSION_VIEW_ID_PATTERN.test(trimmed) ? trimmed : '';
    }

    function resolveSlotEntryLabel(rawLabel, fallback) {
      try {
        const value = typeof rawLabel === 'function' ? rawLabel() : rawLabel;
        if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 80);
        if (value && typeof value === 'object') {
          if (typeof value.zh === 'string' && value.zh.trim()) return value.zh.trim().slice(0, 80);
          if (typeof value.en === 'string' && value.en.trim()) return value.en.trim().slice(0, 80);
        }
      } catch {
        // Isolate broken third-party label getters.
      }
      return fallback;
    }

    function collectRuntimeCatalog(ctx, activeLocale) {
      const views = [];
      const seen = new Set();
      for (const entry of readSlotEntries(ctx, 'conversation.view')) {
        const id = entry && entry.options && typeof entry.options.id === 'string'
          ? entry.options.id.trim()
          : '';
        if (!id || id === CHAT_VIEW || seen.has(id) || !SESSION_VIEW_ID_PATTERN.test(id)) continue;
        seen.add(id);
        const order = typeof entry.options.order === 'number' && Number.isFinite(entry.options.order)
          ? entry.options.order
          : 100;
        views.push({
          id,
          label: resolveSlotEntryLabel(entry.options.label, id),
          order,
        });
      }
      let headerActionCount = 0;
      for (const slotName of ['conversation.session.header.actions', 'conversation.session.header.utilities']) {
        for (const entry of readSlotEntries(ctx, slotName)) {
          const id = entry && entry.options && typeof entry.options.id === 'string'
            ? entry.options.id.trim()
            : '';
          if (BUILTIN_HEADER_ACTION_IDS.has(id) || id.startsWith('@lobsterai/')) continue;
          const pkg = typeof entry?.module === 'string' ? entry.module : '';
          if (pkg.startsWith('@lobsterai/')) continue;
          headerActionCount += 1;
        }
      }
      return {
        type: RUNTIME_CATALOG_CHANNEL,
        locale: activeLocale || undefined,
        views,
        tabs: [],
        headerActionCount,
        hasTabsInfo: false,
      };
    }

    function parseEmbedParamsFromHash(rawHash) {
      const cleaned = typeof rawHash === 'string' ? rawHash.replace(/^#/, '') : '';
      if (!cleaned) return null;
      const params = new URLSearchParams(cleaned);
      const flag = params.get('lobster-embed');
      if (flag === '0' || flag === 'false') {
        try {
          window.sessionStorage.removeItem(EMBED_STORAGE_KEY);
        } catch {
          // Ignore storage errors in restricted contexts.
        }
        return {
          active: false,
          panel: '',
          panelKind: PANEL_KIND_MAIN,
          sessionId: '',
          view: '',
          theme: '',
          lang: '',
        };
      }
      if (flag === '1' || flag === 'true') {
        const state = {
          active: true,
          full: params.get('full') === '1',
          prewarm: params.get('prewarm') === '1',
          panel: (params.get('panel') || '').trim(),
          panelKind: normalizePanelKind(params.get('panelKind')),
          panelModule: params.get('panelModule') || '',
          sessionId: (params.get('sessionId') || '').trim(),
          view: normalizeSessionView(params.get('view')),
          theme: (params.get('theme') || '').trim().toLowerCase(),
          lang: (params.get('lang') || '').trim().toLowerCase(),
        };
        try {
          window.sessionStorage.setItem(EMBED_STORAGE_KEY, JSON.stringify(state));
        } catch {
          // Ignore storage errors in restricted contexts.
        }
        return state;
      }
      return null;
    }

    function readEmbedState() {
      if (typeof window === 'undefined') return null;
      const fromHash = parseEmbedParamsFromHash(window.location.hash);
      if (fromHash) {
        return fromHash.active ? fromHash : null;
      }
      try {
        const stored = window.sessionStorage.getItem(EMBED_STORAGE_KEY);
        if (!stored) return null;
        const parsed = JSON.parse(stored);
        if (parsed && parsed.active === true) {
          return {
            active: true,
            full: parsed.full === true,
            prewarm: parsed.prewarm === true,
            panel: typeof parsed.panel === 'string' ? parsed.panel : '',
            panelKind: normalizePanelKind(parsed.panelKind),
            panelModule: typeof parsed.panelModule === 'string' ? parsed.panelModule : '',
            sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : '',
            view: normalizeSessionView(parsed.view),
            theme: typeof parsed.theme === 'string' ? parsed.theme : '',
            lang: typeof parsed.lang === 'string' ? parsed.lang : '',
          };
        }
      } catch {
        // Ignore malformed storage entries.
      }
      return null;
    }

    const EMBED_CSS = `
html[data-lobster-embed="true"] [data-sidebar-mask],
html[data-lobster-embed="true"] [data-shell-leading],
html[data-lobster-embed="true"] [data-side="sidebar"],
html[data-lobster-embed="true"] [data-side="rightbar"],
html[data-lobster-embed="true"] [data-rightbar-col] {
  display: none !important;
  pointer-events: none !important;
}

html[data-lobster-embed="true"] :has(> [data-rightbar-col]) {
  grid-template-columns: 0px minmax(0, 1fr) 0px !important;
  --dsh-frame-leading-clearance: 0px !important;
  --dsh-frame-top-clearance: 0px !important;
  --dsh-frame-chrome-top: 0px !important;
  padding-top: 0 !important;
}

html[data-lobster-embed="true"] :has(> [data-rightbar-col]) > :has(+ * + [data-rightbar-col]) {
  display: none !important;
  pointer-events: none !important;
}

html[data-lobster-embed="true"] :has(> [data-rightbar-col]) > :has(+ [data-rightbar-col]) {
  grid-column: 1 / -1 !important;
  border-left: none !important;
}

html[data-lobster-embed="true"] [data-global-panel] {
  padding-top: 0 !important;
}

html[data-lobster-embed="true"][data-lobster-embed-ready="false"] :has(> [data-rightbar-col]) > :has(+ [data-rightbar-col]) {
  opacity: 0 !important;
}

html[data-lobster-embed="true"][data-lobster-embed-mode="settings"] :has(> [data-rightbar-col]) > :has(+ [data-rightbar-col]) {
  opacity: 0 !important;
  pointer-events: none !important;
}

html[data-lobster-embed="true"][data-lobster-embed-mode="settings"][data-lobster-embed-ready="false"] body > :has(> [data-shortcut-modal="settings"]) {
  opacity: 0 !important;
}

html[data-lobster-embed="true"][data-lobster-embed-mode="settings"] body > :has(> [data-shortcut-modal="settings"]) {
  position: fixed !important;
  inset: 0 !important;
  align-items: stretch !important;
  justify-content: stretch !important;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, transparent)) !important;
}

html[data-lobster-embed="true"][data-lobster-embed-mode="settings"] body > :has(> [data-shortcut-modal="settings"]) > :not([data-shortcut-modal="settings"]) {
  display: none !important;
  pointer-events: none !important;
}

html[data-lobster-embed="true"][data-lobster-embed-mode="settings"] [data-shortcut-modal="settings"] {
  display: flex !important;
  flex-direction: column !important;
  width: 100% !important;
  max-width: none !important;
  height: 100% !important;
  max-height: none !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, transparent)) !important;
}

html[data-lobster-embed="true"][data-lobster-embed-mode="settings"] [data-shortcut-modal="settings"] > :not(:last-child) {
  display: none !important;
  pointer-events: none !important;
}

html[data-lobster-embed="true"][data-lobster-embed-mode="settings"] [data-shortcut-modal="settings"] > :last-child {
  flex: 1 1 auto !important;
  min-height: 0 !important;
  width: 100% !important;
  box-sizing: border-box !important;
  padding: 24px !important;
  overflow-y: auto !important;
}

/* Keep the official item form, without the second sidebar, header or back button. */
html[data-lobster-embed-mode="plugins-item"] [data-plugin-body] {
  display: block !important;
  overflow-y: auto !important;
  padding: 16px 20px !important;
}
html[data-lobster-embed-mode="plugins-item"] [data-plugin-body] :has([data-plugin-config]) {
  display: contents !important;
}
html[data-lobster-embed-mode="plugins-item"] [data-plugin-body] :not(:has([data-plugin-config]), [data-plugin-config], [data-plugin-config] *),
html[data-lobster-embed="true"][data-lobster-embed-mode="plugins-tab"] [data-plugin-bar] {
  display: none !important;
  pointer-events: none !important;
}

html[data-lobster-embed="true"][data-lobster-embed-mode="plugins-tab"] [data-plugin-body]:has(> [data-plugin-bar]) {
  padding-top: 20px !important;
  gap: 0 !important;
}

html[data-lobster-embed="true"][data-lobster-embed-mode="session-view"] header:has(> [data-conversation-header-leading]),
html[data-lobster-embed="true"][data-lobster-embed-mode="session-view"] [data-composer-seat] {
  display: none !important;
  pointer-events: none !important;
}

html[data-lobster-embed="true"][data-lobster-embed-mode="session-view"] [data-conversation-scroll] {
  --dsh-composer-height: 0px !important;
}
`;

    function installEmbedStyles() {
      if (typeof document === 'undefined') return () => {};
      let styleEl = document.getElementById(STYLE_ELEMENT_ID);
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ELEMENT_ID;
        styleEl.textContent = EMBED_CSS;
        (document.head || document.documentElement).appendChild(styleEl);
      }
      document.documentElement.dataset.lobsterEmbed = 'true';
      return () => {
        delete document.documentElement.dataset.lobsterEmbed;
        delete document.documentElement.dataset.lobsterEmbedReady;
        delete document.documentElement.dataset.lobsterEmbedTarget;
        delete document.documentElement.dataset.lobsterEmbedMissingTarget;
        delete document.documentElement.lobsterEmbedProgress;
        delete document.documentElement.dataset.lobsterEmbedMode;
        const existing = document.getElementById(STYLE_ELEMENT_ID);
        if (existing && existing.parentNode) {
          existing.parentNode.removeChild(existing);
        }
      };
    }

    function syncEmbedModeAttribute(currentState) {
      if (typeof document === 'undefined') return;
      if (currentState && currentState.panelKind === PANEL_KIND_SETTINGS_SECTION) {
        document.documentElement.dataset.lobsterEmbedMode = 'settings';
        return;
      }
      if (currentState && currentState.panelKind === PANEL_KIND_PLUGINS_ITEM) {
        document.documentElement.dataset.lobsterEmbedMode = PANEL_KIND_PLUGINS_ITEM;
        return;
      }
      if (currentState && currentState.panelKind === PANEL_KIND_PLUGINS_TAB) {
        document.documentElement.dataset.lobsterEmbedMode = 'plugins-tab';
        return;
      }
      if (currentState && currentState.panelKind === PANEL_KIND_SESSION_VIEW) {
        document.documentElement.dataset.lobsterEmbedMode = 'session-view';
        return;
      }
      document.documentElement.dataset.lobsterEmbedMode = 'main';
    }

    function readSlotEntries(ctx, slotName) {
      if (!ctx || !ctx.slots) return [];
      const entries = ctx.slots.entriesOfSlot?.(slotName);
      return Array.isArray(entries) ? entries : [];
    }

    // Match the exact winning registration again in this WebView. Another
    // tab with a similar name or a newly shadowing module is a different page.
    function matchesPanel(ctx, name, id, module) {
      if (!id || (name === 'main' && (id === 'conversation' || id === 'plugins'))
        || (name === 'plugins.tab' && id === 'installed')) return false;
      return readSlotEntries(ctx, name).some(entry => (!module || entry.module === module)
        && (name === 'main' ? entry.options.key : entry.options.id) === id);
    }

    function resolvePluginsNavigationStore(ctx, owner) {
      const entries = readSlotEntries(ctx, 'main');
      for (const entry of entries) {
        if (!entry || !entry.options || entry.options.key !== 'plugins' || (owner && entry.module !== owner)) continue;
        const handle = entry.store;
        if (!handle || typeof handle.create !== 'function') continue;
        try {
          const instance = handle.create();
          if (
            instance
            && instance.actions
            && typeof instance.actions.setTab === 'function'
            && typeof instance.actions.setView === 'function'
          ) {
            return instance;
          }
        } catch {
          // Try next registration if present.
        }
      }
      return null;
    }

    function resolveSettingsShellStore(ctx) {
      const entries = readSlotEntries(ctx, 'sidebar.settings');
      for (const entry of entries) {
        const handle = entry && entry.store;
        if (!handle || typeof handle.create !== 'function') continue;
        try {
          const instance = handle.create();
          if (
            instance
            && instance.actions
            && typeof instance.actions.openSection === 'function'
            && typeof instance.actions.close === 'function'
          ) {
            return instance;
          }
        } catch {
          // Try next registration if present.
        }
      }
      return null;
    }

    function resolveLiveConversationStore(ctx, sessionId) {
      if (!sessionId || !ctx || !ctx.slots) return null;
      const entries = readSlotEntries(ctx, 'conversation.session');
      const storesMap = ctx.slots._stores;
      for (const entry of entries) {
        const handle = entry && entry.store;
        if (!handle) continue;
        try {
          const record = storesMap && typeof storesMap.get === 'function'
            ? storesMap.get(handle)
            : null;
          const liveInstance = record && record.instances && typeof record.instances.get === 'function'
            ? record.instances.get(sessionId)
            : null;
          if (
            liveInstance
            && liveInstance.actions
            && typeof liveInstance.actions.setView === 'function'
          ) {
            return liveInstance;
          }
        } catch {
          // Try next registration if present.
        }
      }
      return null;
    }

    function writeStoredSessionViewPreference(sessionId, viewId) {
      if (!sessionId || !viewId || typeof window === 'undefined' || !window.localStorage) return;
      const storageKey = `${CONVERSATION_STORE_KEY}.${sessionId}`;
      try {
        const raw = window.localStorage.getItem(storageKey);
        const parsed = raw ? JSON.parse(raw) : null;
        const base = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? parsed
          : { draft: '', view: null, viewRequest: null };
        if (base.view !== viewId) {
          window.localStorage.setItem(storageKey, JSON.stringify({ ...base, view: viewId }));
        }
      } catch {
        // Best-effort persistence alignment.
      }
    }

    function hasRegisteredConversationView(ctx, viewId) {
      if (!viewId) return false;
      const entries = readSlotEntries(ctx, 'conversation.view');
      return entries.some((entry) => entry && entry.options && entry.options.id === viewId);
    }

    function hasPendingEmbedTarget(currentState) {
      if (!currentState) return false;
      if (currentState.panelKind === PANEL_KIND_SESSION_VIEW) {
        return Boolean(currentState.sessionId && currentState.view);
      }
      return Boolean(currentState.panel);
    }

    // DSH uses startSession for plugin "use this template" actions. Only
    // unscoped text drafts can move to the product composer. Preserve every
    // other argument and the native receiver, including on plugin disposal.
    function installDraftBridge(scope) {
      const workspace = scope.uiWorkspace;
      const start = workspace.startSession;
      if (typeof start !== 'function') return;
      const own = Object.getOwnPropertyDescriptor(workspace, 'startSession');
      function startSession(id, options) {
        const draft = options?.prompt;
        if (id === undefined && typeof draft === 'string' && draft.trim() && draft.length <= 65536
          && !draft.includes('\0') && Object.keys(options).every(key => ['prompt', 'whenDraftExists', 'clearPreviousDraft'].includes(key))) {
          const hash = new URLSearchParams(window.location.hash.slice(1));
          const panel = hash.get('panel');
          if (panel && hash.get('lobster-embed') === '1' && hash.get('composer') === 'product' && !hash.has('full')) {
            window.postMessage({ type: 'dshHost:workbench:embeddedDraft', panel, draft }, window.location.origin);
            return;
          }
          const sessionId = window.lobsterWorkbenchPreview && scope.sidebarRight?.mounted.getSnapshot();
          if (sessionId && document.body.hasAttribute('data-lob-product-input')) {
            window.postMessage({ type: 'dshHost:workbench:previewInteraction', sessionId, draft }, window.location.origin);
            return;
          }
        }
        return start.apply(this, arguments);
      }
      workspace.startSession = startSession;
      return () => {
        if (workspace.startSession !== startSession) return;
        if (own) Object.defineProperty(workspace, 'startSession', own);
        else delete workspace.startSession;
      };
    }

    exports.inject = ['slots', 'layout'];

    exports.apply = function apply(ctx) {
      if (typeof window === 'undefined' || typeof document === 'undefined') return;

      const state = readEmbedState();
      if (state) return mountEmbed(ctx, state);
      if (window.lobsterWorkbenchPreview) {
        ctx.inject?.(['uiWorkspace', 'sidebarRight'], installDraftBridge);
        return;
      }

      // A guest can finish loading before the parent restores its target
      // after the auth redirect. Only an explicit embed hash may opt in.
      ctx.effect(() => {
        const stop = () => window.removeEventListener('hashchange', onTarget);
        const onTarget = () => {
          const target = parseEmbedParamsFromHash(window.location.hash);
          if (!target?.active) return;
          stop();
          mountEmbed(ctx, target);
        };
        window.addEventListener('hashchange', onTarget);
        return stop;
      });
    };

    // Electron keeps document.visibilityState visible inside a CSS-hidden
    // webview. Disconnect the plugin's watch effects while retaining its state.
    function installContextActivity(ctx) {
      const { Activity, createElement, useSyncExternalStore } = require('react');
      const root = document.documentElement;
      const attr = 'data-lobster-embed-paused';
      const paused = () => root.hasAttribute(attr);
      const subscribe = notify => {
        const observer = new MutationObserver(notify);
        observer.observe(root, { attributeFilter: [attr] });
        return () => observer.disconnect();
      };
      function ContextFrame({ children }) {
        const hidden = useSyncExternalStore(subscribe, paused);
        return createElement(Activity, { mode: hidden ? 'hidden' : 'visible' }, children);
      }
      ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
        name: 'conversation.hero.frame', id: 'lobster-context-activity',
      }, ContextFrame));
    }

    function mountEmbed(ctx, state) {
      if (window.lobsterContextSessionId) installContextActivity(ctx);
      const cua = state.panel === 'lobster-cua' && state.panelKind === PANEL_KIND_MAIN && !state.panelModule;
      const advanced = state.panelKind === PANEL_KIND_PLUGINS_ITEM;
      if (cua || advanced) {
        ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
          name: 'settings.onboarding', id: 'welcome-notice', priority: -100,
        }, () => null));
      }
      if (cua) {
        // Render the official permission slot directly. The product owns the
        // outer page, including the switch and first-run onboarding.
        const { createElement } = require('react');
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: state.panel,
          children: { 'plugins.item': { kind: 'list', scope: 'root' } },
        }, ({ renderSlot }) => createElement('div', {
          style: { overflowY: 'auto', height: '100vh', width: '100vw', padding: '16px 20px', boxSizing: 'border-box' },
        }, renderSlot('plugins.item', { view: 'page', desktopApp: true }, { only: 'ui-cua' }))));
      }
      ctx.inject?.(['uiWorkspace', 'sidebarRight'], installDraftBridge);

      let readyTimer = null;
      let sessionViewSyncTimer = null;
      let missingSince = null;
      let syncStartedAt = null;
      let openingSession = false;
      let openAttempts = 0;
      let nextOpenAt = 0;
      let refreshedSessions = false;
      let checkedSettings = false;
      let attemptedEnable = false;
      let themeService = null;
      let localeService = null;
      let uiWorkspaceService = null;
      let uiConversationService = null;
      let sessionsService = null;
      let workspacesService = null;
      let configFormsService = null;
      let guardedSettingsStore = null;
      let unsubscribeSettingsStore = null;
      let reopeningSettings = false;

      let removeStyles = installEmbedStyles();
      if (state.full) removeStyles();
      syncEmbedModeAttribute(state);
      document.documentElement.dataset.lobsterEmbedReady = hasPendingEmbedTarget(state) ? 'false' : 'true';

      const syncThemeAndLocale = (currentState) => {
        if (!currentState || currentState.prewarm) return;
        if (themeService && (currentState.theme === 'light' || currentState.theme === 'dark')) {
          try {
            const snapshot = typeof themeService.getTheme === 'function' ? themeService.getTheme() : null;
            if (!snapshot || snapshot.active?.colorScheme !== currentState.theme) {
              themeService.setTheme(currentState.theme);
            }
          } catch {
            // Best-effort theme alignment.
          }
        }
        if (localeService && (currentState.lang === 'zh' || currentState.lang === 'en')) {
          try {
            const snapshot = typeof localeService.getLocale === 'function' ? localeService.getLocale() : null;
            if (!snapshot || snapshot.active !== currentState.lang) {
              localeService.setLocale(currentState.lang);
            }
          } catch {
            // Best-effort locale alignment.
          }
        }
      };

      const sessionViewTarget = () => `${PANEL_KIND_SESSION_VIEW}:${state.sessionId}:${state.view}`;

      const markReady = () => {
        if (readyTimer !== null) {
          window.clearTimeout(readyTimer);
          readyTimer = null;
        }
        if (state) {
          document.documentElement.dataset.lobsterEmbedTarget =
            state.panelKind === PANEL_KIND_SESSION_VIEW
              ? sessionViewTarget()
              : `${state.panelKind}:${state.panel}${state.panelModule ? '|' + state.panelModule : ''}`;
        }
        document.documentElement.dataset.lobsterEmbedReady = 'true';
      };

      const armReadyFallback = () => {
        if (readyTimer !== null) {
          window.clearTimeout(readyTimer);
        }
        // Session views have their own registration grace period after catalog hydration.
        if (state?.panelKind === PANEL_KIND_SESSION_VIEW) {
          readyTimer = null;
          return;
        }
        readyTimer = window.setTimeout(() => {
          readyTimer = null;
          if (state?.full) return;
          // A visible document alone cannot confirm the requested panel or session view.
          document.documentElement.dataset.lobsterEmbedReady = 'missing';
        }, FALLBACK_READY_TIMEOUT_MS);
      };

      const detachSettingsGuard = () => {
        if (typeof unsubscribeSettingsStore === 'function') {
          try {
            unsubscribeSettingsStore();
          } catch {
            // Ignore cleanup errors.
          }
        }
        unsubscribeSettingsStore = null;
        guardedSettingsStore = null;
      };

      const closeSettingsShellIfOpen = () => {
        detachSettingsGuard();
        const settingsStore = resolveSettingsShellStore(ctx);
        if (!settingsStore) return;
        try {
          const snap = typeof settingsStore.getSnapshot === 'function' ? settingsStore.getSnapshot() : null;
          if (!snap || snap.open) {
            settingsStore.actions.close();
          }
        } catch {
          // Best-effort close when leaving settings-section embed mode.
        }
      };

      const ensureSettingsSectionOpen = (settingsStore, sectionId) => {
        if (reopeningSettings) return;
        try {
          const snap = typeof settingsStore.getSnapshot === 'function' ? settingsStore.getSnapshot() : null;
          if (!snap || !snap.open || snap.activeId !== sectionId) {
            reopeningSettings = true;
            try {
              settingsStore.actions.openSection(sectionId);
            } finally {
              reopeningSettings = false;
            }
          }
        } catch {
          reopeningSettings = false;
        }
      };

      const attachSettingsGuard = (settingsStore) => {
        if (guardedSettingsStore === settingsStore && typeof unsubscribeSettingsStore === 'function') {
          return;
        }
        detachSettingsGuard();
        guardedSettingsStore = settingsStore;
        if (typeof settingsStore.subscribe === 'function') {
          unsubscribeSettingsStore = settingsStore.subscribe(() => {
            const isSettingsMode =
              state
              && (state.panelKind === PANEL_KIND_SETTINGS_SECTION
                || (typeof document !== 'undefined'
                  && document.documentElement.dataset.lobsterEmbedMode === 'settings'));
            if (!isSettingsMode || !state.panel) return;
            if (!matchesPanel(ctx, 'settings.section', state.panel, state.panelModule)) return;
            ensureSettingsSectionOpen(settingsStore, state.panel);
          });
        }
      };

      const ensureDeveloperToolsEnabledForTrajectory = () => {
        const devTools = configFormsService?.developerTools;
        if (!devTools) return false;
        if (devTools.enabled.getSnapshot()) return true;
        const settings = configFormsService.get('ui-settings').getSnapshot();
        // A failed initial describe can leave a cached form waiting for a new read.
        if (settings.status === 'loading' && !checkedSettings) {
          const mirror = configFormsService.describe?.();
          if (mirror?.getSnapshot().status === 'idle') {
            checkedSettings = true;
            void mirror.ensure().catch(() => {});
          } else {
            waitForSessionView(SESSION_RETRY_INTERVAL_MS);
          }
        }
        // Preserve trajectory's existing opt-in, but never loop on a rejected write.
        if (settings.status === READY_PHASE && settings.writable !== false && !attemptedEnable) {
          attemptedEnable = true;
          void devTools.setEnabled(true).catch(() => {});
        }
        return false;
      };

      const clearSessionViewSyncTimer = () => {
        syncStartedAt = null;
        if (sessionViewSyncTimer !== null) {
          window.clearTimeout(sessionViewSyncTimer);
          sessionViewSyncTimer = null;
        }
      };

      const readMountedConversationState = () => {
        if (typeof document === 'undefined') {
          return { mountedSessionId: '', phase: '' };
        }
        const el = document.querySelector('[data-conversation-variant="main"][data-conversation-session]');
        return {
          mountedSessionId: el ? (el.getAttribute('data-conversation-session') || '') : '',
          phase: el ? (el.getAttribute('data-content-phase') || '') : '',
        };
      };

      const waitForSessionView = (delay) => {
        if (sessionViewSyncTimer === null) {
          const now = performance.now();
          syncStartedAt ??= now;
          const slow = now - syncStartedAt >= FALLBACK_READY_TIMEOUT_MS;
          sessionViewSyncTimer = window.setTimeout(() => {
            sessionViewSyncTimer = null;
            trySelectSessionView();
          }, delay ?? (slow ? SESSION_RETRY_INTERVAL_MS : SESSION_SYNC_INTERVAL_MS));
        }
        return false;
      };

      const trySelectSessionView = () => {
        // A hover can load the scoped client but must not mount a conversation,
        // change the selected view, or enable developer tools before the click.
        if (openingSession || state?.full || state?.prewarm || state?.panelKind !== PANEL_KIND_SESSION_VIEW) return false;
        const { sessionId, view } = state;
        if (!sessionId || !view) return false;
        const catalog = sessionsService?.list.getSnapshot();
        const workspaces = workspacesService?.list.getSnapshot();
        const dataset = document.documentElement.dataset;
        const registered = hasRegisteredConversationView(ctx, view);
        const ready = uiWorkspaceService && catalog?.phase === READY_PHASE && workspaces?.phase === READY_PHASE;
        const { mountedSessionId, phase } = readMountedConversationState();
        // Only publish flags and a counter for the host's slow-load diagnostics.
        const progress = {
          catalogsReady: Boolean(ready), registered, mounted: mountedSessionId === sessionId,
          settingsReady: view !== TRAJECTORY_VIEW, openAttempts,
        };
        document.documentElement.lobsterEmbedProgress = progress;
        // Only absence from an initialized conversation registry means "missing".
        // Do not charge service injections, list notifications or history replay to this timeout.
        if (ready && !registered && hasRegisteredConversationView(ctx, CHAT_VIEW)) {
          if (missingSince === null) dataset.lobsterEmbedReady = 'false';
          const now = performance.now();
          missingSince ??= now;
          const remaining = FALLBACK_READY_TIMEOUT_MS - (now - missingSince);
          if (remaining > 0) return waitForSessionView(remaining);
          clearSessionViewSyncTimer();
          dataset.lobsterEmbedMissingTarget = sessionViewTarget();
          dataset.lobsterEmbedReady = 'missing';
          return false;
        }
        if (missingSince !== null) {
          clearSessionViewSyncTimer();
          missingSince = null;
          delete dataset.lobsterEmbedMissingTarget;
          dataset.lobsterEmbedReady = 'false';
        }
        // Service, list and slot subscriptions resume this path, even after a late registration.
        if (!ready || !registered || workspaces.archivedSessionIds.includes(sessionId)) return false;

        try {
          const listed = catalog.byId[sessionId];
          if (!listed && !sessionsService.binding(sessionId) && !sessionsService.subagentAddress(sessionId)) {
            if (!refreshedSessions) {
              refreshedSessions = true;
              void sessionsService.refresh().catch(() => {});
            }
            return false;
          }
          closeSettingsShellIfOpen();
          const devToolsReady = view !== TRAJECTORY_VIEW || ensureDeveloperToolsEnabledForTrajectory();
          progress.settingsReady = devToolsReady;
          writeStoredSessionViewPreference(sessionId, view);
          if (mountedSessionId !== sessionId && !listed?.retainedBy?.mainView) {
            const now = performance.now();
            if (openAttempts >= MAX_SESSION_OPEN_ATTEMPTS) return false;
            if (now < nextOpenAt) return waitForSessionView(nextOpenAt - now);
            // retain() can synchronously notify sessions.list. Guard only the call itself:
            // a throw or a displaced selection must not permanently suppress another open.
            openingSession = true;
            nextOpenAt = now + SESSION_RETRY_INTERVAL_MS;
            openAttempts += 1;
            progress.openAttempts = openAttempts;
            try {
              uiWorkspaceService.openSession(sessionId);
            } finally {
              openingSession = false;
            }
            return waitForSessionView();
          }
          // openSession reveals the conversation via null. Selecting 'conversation'
          // by name can abort DSH's pending workspace restoration.
          if (ctx.layout.panelInfo.getSnapshot().activePanelId != null) ctx.layout.selectPanel(null);
          if (mountedSessionId !== sessionId || phase === 'settling') return waitForSessionView();
          openAttempts = 0;
          // The form subscription resumes on accepted settings, including late arrival.
          if (!devToolsReady) return false;

          const liveStore = resolveLiveConversationStore(ctx, sessionId);
          if (!liveStore) return waitForSessionView();
          if (dataset.lobsterEmbedTarget !== sessionViewTarget() || liveStore.getSnapshot().view !== view) {
            uiConversationService?.binding(sessionId)?.activate(view);
          }
          if (liveStore.getSnapshot().view !== view) {
            liveStore.actions.setView(view);
          }
          if (liveStore.getSnapshot().view !== view) return waitForSessionView();

          clearSessionViewSyncTimer();
          markReady();
          return true;
        } catch {
          return waitForSessionView(SESSION_RETRY_INTERVAL_MS);
        }
      };

      const activatePluginsTab = (targetPanelId, forceResetView) => {
        if (!matchesPanel(ctx, 'plugins.tab', targetPanelId, state.panelModule)) return false;
        const matchedTabId = targetPanelId;
        const navStore = resolvePluginsNavigationStore(ctx);
        if (!matchedTabId || !navStore) return false;
        closeSettingsShellIfOpen();
        try {
          const activeId = ctx.layout.panelInfo?.getSnapshot?.()?.activePanelId ?? null;
          if (activeId !== 'plugins') {
            ctx.layout.selectPanel('plugins');
          }
          const snap = typeof navStore.getSnapshot === 'function' ? navStore.getSnapshot() : null;
          const viewingDetailFromTab =
            snap
            && snap.view
            && (snap.view.kind === 'package' || snap.view.kind === 'row')
            && snap.view.returnTab === matchedTabId;
          if (forceResetView || !viewingDetailFromTab) {
            if (!snap || snap.tab !== matchedTabId) {
              navStore.actions.setTab(matchedTabId);
            }
            if (snap && snap.view && snap.view.kind !== 'list') {
              navStore.actions.setView({ kind: 'list' });
            }
          }
          if (typeof document !== 'undefined') {
            document.documentElement.dataset.lobsterEmbedMode = 'plugins-tab';
          }
          if (ctx.layout.panelInfo?.getSnapshot?.()?.activePanelId !== 'plugins'
            || (navStore.getSnapshot().tab !== matchedTabId && !viewingDetailFromTab)) return false;
          markReady();
          return true;
        } catch {
          return false;
        }
      };

      const activateSettingsSection = (targetPanelId) => {
        if (!matchesPanel(ctx, 'settings.section', targetPanelId, state.panelModule)) return false;
        const matchedSectionId = targetPanelId;
        const settingsStore = resolveSettingsShellStore(ctx);
        if (!matchedSectionId || !settingsStore) return false;
        try {
          if (typeof document !== 'undefined') {
            document.documentElement.dataset.lobsterEmbedMode = 'settings';
          }
          attachSettingsGuard(settingsStore);
          ensureSettingsSectionOpen(settingsStore, matchedSectionId);
          const selected = settingsStore.getSnapshot();
          if (!selected.open || selected.activeId !== matchedSectionId) return false;
          markReady();
          return true;
        } catch {
          return false;
        }
      };

      // Let DSH own the form, its validation and saving. Do not register a
      // second plugins.item slot, which would displace the plugin manager.
      const activatePluginItem = (item) => {
        if (!SETTINGS_ITEMS.has(item) || state.panelModule !== '@deepseek-ai/dsh-client-ui-settings-' + item
          || !matchesPanel(ctx, PLUGIN_ITEM, item, state.panelModule)) return false;
        const nav = resolvePluginsNavigationStore(ctx, '@deepseek-ai/dsh-client-ui-plugin-manager');
        if (!nav) return false;
        closeSettingsShellIfOpen();
        try {
          if (nav.getSnapshot().tab !== 'installed') nav.actions.setTab('installed');
          const { view } = nav.getSnapshot();
          if (view.kind !== 'item' || view.id !== item) nav.actions.setView({ kind: 'item', id: item });
          if (ctx.layout.panelInfo.getSnapshot().activePanelId !== 'plugins') ctx.layout.selectPanel('plugins');
          if (ctx.layout.panelInfo.getSnapshot().activePanelId !== 'plugins' || nav.getSnapshot().view.id !== item) return false;
          markReady();
          return true;
        } catch {
          return false;
        }
      };

      const activateMainPanel = (targetPanelId) => {
        closeSettingsShellIfOpen();
        if (!matchesPanel(ctx, 'main', targetPanelId, state.panelModule)) return false;
        const matchedKey = targetPanelId;
        try {
          if (typeof document !== 'undefined') {
            document.documentElement.dataset.lobsterEmbedMode = 'main';
          }
          const activeId = ctx.layout.panelInfo?.getSnapshot?.()?.activePanelId ?? null;
          if (activeId !== matchedKey) {
            ctx.layout.selectPanel(matchedKey);
          }
          if (ctx.layout.panelInfo?.getSnapshot?.()?.activePanelId !== matchedKey) return false;
          markReady();
          return true;
        } catch {
          return false;
        }
      };

      const trySelectTargetPanel = (options) => {
        if (state?.full) return true;
        const forceResetView = Boolean(options && options.forceResetView);
        syncEmbedModeAttribute(state);
        if (!state) {
          closeSettingsShellIfOpen();
          markReady();
          return true;
        }
        if (state.panelKind === PANEL_KIND_SESSION_VIEW) {
          return trySelectSessionView();
        }
        if (!state.panel) {
          closeSettingsShellIfOpen();
          markReady();
          return true;
        }
        if (state.panelKind === PANEL_KIND_SETTINGS_SECTION) {
          return activateSettingsSection(state.panel);
        }
        if (state.panelKind === PANEL_KIND_PLUGINS_ITEM) return activatePluginItem(state.panel);
        if (state.panelKind === PANEL_KIND_PLUGINS_TAB) return activatePluginsTab(state.panel, forceResetView);
        return activateMainPanel(state.panel);
      };

      let catalogTimer = null;
      let lastCatalogSignature = '';
      const clearCatalogTimer = () => {
        if (catalogTimer !== null) {
          window.clearTimeout(catalogTimer);
          catalogTimer = null;
        }
      };
      const flushRuntimeCatalog = () => {
        if (typeof window.postMessage !== 'function' || !window.location?.origin) return;
        let activeLocale = state?.lang || '';
        try {
          const snap = localeService && typeof localeService.getLocale === 'function'
            ? localeService.getLocale()
            : null;
          if (snap && typeof snap.active === 'string' && snap.active.trim()) {
            activeLocale = snap.active.trim().toLowerCase();
          }
        } catch {
          // Best-effort locale read.
        }
        const payload = collectRuntimeCatalog(ctx, activeLocale);
        const signature = JSON.stringify(payload);
        if (signature === lastCatalogSignature) return;
        lastCatalogSignature = signature;
        try {
          window.postMessage(payload, window.location.origin);
        } catch {
          // Ignore posting errors during teardown.
        }
      };
      const scheduleRuntimeCatalog = () => {
        if (typeof window.postMessage !== 'function' || !window.location?.origin) return;
        clearCatalogTimer();
        catalogTimer = window.setTimeout(() => {
          catalogTimer = null;
          flushRuntimeCatalog();
        }, RUNTIME_CATALOG_DEBOUNCE_MS);
      };

      // Optional service injections for theme, locale, and session-view navigation.
      if (typeof ctx.inject === 'function') {
        ctx.inject(['theme'], (themeCtx) => {
          themeService = themeCtx.theme;
          syncThemeAndLocale(state);
          return () => {
            themeService = null;
          };
        });
        ctx.inject(['locale'], (localeCtx) => {
          localeService = localeCtx.locale;
          syncThemeAndLocale(state);
          const offLocale = typeof localeService?.subscribe === 'function'
            ? localeService.subscribe(() => {
                scheduleRuntimeCatalog();
              })
            : null;
          scheduleRuntimeCatalog();
          return () => {
            if (typeof offLocale === 'function') offLocale();
            localeService = null;
          };
        });
        ctx.inject(['uiWorkspace', 'sessions', 'workspaces'], (wsCtx) => {
          uiWorkspaceService = wsCtx.uiWorkspace;
          sessionsService = wsCtx.sessions;
          workspacesService = wsCtx.workspaces;
          const sync = () => {
            if (state?.panelKind === PANEL_KIND_SESSION_VIEW) trySelectSessionView();
          };
          const offSessions = sessionsService.list.subscribe(sync);
          const offWorkspaces = workspacesService.list.subscribe(sync);
          sync();
          return () => {
            offSessions();
            offWorkspaces();
            clearSessionViewSyncTimer();
            missingSince = null;
            delete document.documentElement.dataset.lobsterEmbedMissingTarget;
            openAttempts = 0;
            refreshedSessions = false;
            uiWorkspaceService = null;
            sessionsService = null;
            workspacesService = null;
          };
        });
        ctx.inject(['uiConversation'], (convCtx) => {
          uiConversationService = convCtx.uiConversation;
          trySelectTargetPanel();
          return () => {
            uiConversationService = null;
          };
        });
        ctx.inject(['configForms'], (cfgCtx) => {
          configFormsService = cfgCtx.configForms;
          const syncTrajectory = () => {
            if (state?.panelKind === PANEL_KIND_SESSION_VIEW && state.view === TRAJECTORY_VIEW) {
              trySelectSessionView();
            }
          };
          const unsubscribeDevTools = configFormsService.get('ui-settings').subscribe(syncTrajectory);
          syncTrajectory();
          return () => {
            unsubscribeDevTools();
            configFormsService = null;
            attemptedEnable = false;
            checkedSettings = false;
          };
        });
      }

      const handleHashChange = () => {
        const next = readEmbedState();
        if (!next) return;
        // Preserve the current DSH page, including a draft started by the plugin.
        if (next.full) {
          state = next;
          clearSessionViewSyncTimer();
          detachSettingsGuard();
          removeStyles();
          syncThemeAndLocale(state);
          return;
        }
        if (state?.full) removeStyles = installEmbedStyles();
        const targetChanged =
          !state
          || state.full
          || next.panel !== state.panel
          || next.panelKind !== state.panelKind
          || next.panelModule !== state.panelModule
          || next.prewarm !== state.prewarm
          || next.sessionId !== state.sessionId
          || next.view !== state.view;
        if (targetChanged) {
          clearSessionViewSyncTimer();
          missingSince = null;
          delete document.documentElement.dataset.lobsterEmbedTarget;
          delete document.documentElement.dataset.lobsterEmbedMissingTarget;
          delete document.documentElement.lobsterEmbedProgress;
          openAttempts = 0;
          nextOpenAt = 0;
          refreshedSessions = false;
          checkedSettings = false;
          attemptedEnable = false;
        }
        state = next;
        syncEmbedModeAttribute(state);
        syncThemeAndLocale(state);
        if (targetChanged && hasPendingEmbedTarget(state)) {
          const alreadyMatched = trySelectTargetPanel({ forceResetView: true });
          if (!alreadyMatched) {
            document.documentElement.dataset.lobsterEmbedReady = 'false';
            armReadyFallback();
          }
        } else {
          trySelectTargetPanel();
        }
      };

      ctx.effect(() => {
        const offMain = ctx.slots.subscribe('main', () => {
          trySelectTargetPanel();
        });
        const syncPluginPanel = () => {
          if (state?.panelKind !== PANEL_KIND_SESSION_VIEW) trySelectTargetPanel();
        };
        const offSidebar = ctx.slots.subscribe('sidebar.panellist', syncPluginPanel);
        const offSidebarSettings = ctx.slots.subscribe('sidebar.settings', syncPluginPanel);
        const offSettingsSection = ctx.slots.subscribe('settings.section', syncPluginPanel);
        const offPluginsTab = ctx.slots.subscribe('plugins.tab', syncPluginPanel);
        const offSettingsItems = advanced && ctx.slots.subscribe(PLUGIN_ITEM, syncPluginPanel);
        const offConversationView = ctx.slots.subscribe('conversation.view', () => {
          trySelectTargetPanel();
          scheduleRuntimeCatalog();
        });
        const offHeaderActions = ctx.slots.subscribe('conversation.session.header.actions', () => {
          scheduleRuntimeCatalog();
        });
        const offHeaderUtilities = ctx.slots.subscribe('conversation.session.header.utilities', () => {
          scheduleRuntimeCatalog();
        });
        const offConversationSession = ctx.slots.subscribe('conversation.session', () => {
          trySelectTargetPanel();
        });
        window.addEventListener('hashchange', handleHashChange);
        scheduleRuntimeCatalog();

        if (!trySelectTargetPanel()) {
          armReadyFallback();
        }

        return () => {
          if (readyTimer !== null) {
            window.clearTimeout(readyTimer);
            readyTimer = null;
          }
          clearCatalogTimer();
          clearSessionViewSyncTimer();
          detachSettingsGuard();
          window.removeEventListener('hashchange', handleHashChange);
          offConversationSession();
          offHeaderUtilities();
          offHeaderActions();
          offConversationView();
          offPluginsTab();
          if (offSettingsItems) offSettingsItems();
          offSettingsSection();
          offSidebarSettings();
          offSidebar();
          offMain();
          removeStyles();
        };
      }, 'lobster-embed-shell: chromeless panel host');
    }

    return module.exports;
  },
});
