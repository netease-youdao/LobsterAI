// Unified right-sidebar extension for LobsterAI workbench previews.
// Projects trusted desktop tabs into the native DSH dock, reports layout
// and occlusion, and intercepts closes while a document has pending edits.
window.__ModuleLoader__.load({
  id: '@lobsterai/dsh-right-sidebar',
  factory: require => {
    const preview = window.lobsterWorkbenchPreview;
    if (typeof preview?.canOpen !== 'function') return { isPlugin: true, apply() {} };
    const {
      createElement: h, useCallback, useEffect, useRef, useState, useSyncExternalStore,
    } = require('react');

    // Mirrors src/shared/dshEngine/rightSidebarSlots.ts and workbench.ts.
    const ipc = {
      navigate: 'dshHost:workbench:navigate',
      openSlot: 'dshHost:rightSidebar:openSlot',
      updateSlotMeta: 'dshHost:rightSidebar:updateSlotMeta',
      pushSnapshot: 'dshHost:rightSidebar:pushSnapshot',
      forceCloseTab: 'dshHost:rightSidebar:forceCloseTab',
      toggle: 'dshHost:rightSidebar:toggle',
      guideQueryResult: 'dshHost:rightSidebar:guideQueryResult',
      clientReady: 'dshHost:rightSidebar:clientReady',
      reportLayout: 'dshHost:rightSidebar:reportLayout',
      reportSlotBounds: 'dshHost:rightSidebar:reportSlotBounds',
      slotLifecycle: 'dshHost:rightSidebar:slotLifecycle',
      requestCloseConfirm: 'dshHost:rightSidebar:requestCloseConfirm',
      guideQuery: 'dshHost:rightSidebar:guideQuery',
      guideInvoke: 'dshHost:rightSidebar:guideInvoke',
      agentBrowserCommand: 'dshHost:rightSidebar:agentBrowserCommand',
    };

    const kinds = {
      guide: 'lobster-guide',
      browser: 'lobster-browser',
      sidechat: 'lobster-sidechat',
      subagents: 'lobster-subagents',
      attachment: 'lobster-attachment',
      terminal: 'lobster-terminal',
      word: 'lobster-word',
      office: 'lobster-office',
      artifact: 'lobster-artifact',
      files: 'lobster-files',
      agentBrowser: 'lobster-agent-browser',
    };
    const ids = {
      word: '@lobsterai/tab-word',
      office: '@lobsterai/tab-office',
      artifact: '@lobsterai/tab-artifact',
      files: '@lobsterai/tab-files',
      agentBrowser: '@lobsterai/tab-agent-browser',
    };
    const guardedKinds = Object.values(kinds).filter(kind => kind !== kinds.guide);
    const lifecycle = {
      mounted: 'mounted',
      unmounted: 'unmounted',
      refresh: 'refresh',
      retry: 'retry',
    };
    const guideAction = { openGuide: 'openGuide', toggleInput: 'toggleInput' };
    const browserCmd = {
      back: 'back',
      forward: 'forward',
      reload: 'reload',
      navigate: 'navigate',
    };

    const copy = {
      zh: {
        toggleInput: '切换输入框',
        loading: '正在加载...',
        expired: '此标签页会话已失效，请重新打开。',
        failed: '加载内容失败',
        retry: '重试',
        close: '关闭',
        wordFallback: 'Word 文档',
        officeFallback: 'Office 文档',
        artifactFallback: '文件预览',
        filesFallback: '文件',
        browserFallback: '浏览器',
        browserUrlPlaceholder: '输入网址...',
        back: '后退',
        forward: '前进',
        reload: '刷新',
        unsavedTitle: '有未保存的修改',
      },
      en: {
        toggleInput: 'Toggle input',
        loading: 'Loading...',
        expired: 'This tab session has expired. Please reopen the item.',
        failed: 'Failed to load view',
        retry: 'Retry',
        close: 'Close',
        wordFallback: 'Word Document',
        officeFallback: 'Office Document',
        artifactFallback: 'Preview',
        filesFallback: 'Files',
        browserFallback: 'Browser',
        browserUrlPlaceholder: 'Enter URL...',
        back: 'Back',
        forward: 'Forward',
        reload: 'Reload',
        unsavedTitle: 'Unsaved changes',
      },
    };

    const post = message => window.postMessage(message, window.location.origin);

    const extractSlotToken = address => {
      if (typeof address !== 'string') return '';
      const marker = '/content/';
      const idx = address.indexOf(marker);
      if (idx < 0) return '';
      try { return decodeURIComponent(address.slice(idx + marker.length)); }
      catch { return ''; }
    };

    const css = `
      body {
        --lob-tile-surface:rgb(15 23 42 / .038);
        --lob-tile-surface-hover:rgb(15 23 42 / .072);
        --lob-hairline:rgb(15 23 42 / .085);
        --lob-hairline-strong:rgb(15 23 42 / .14);
        --lob-pill-bg:var(--dsw-alias-bg-base, #fff);
        --lob-pill-shadow:0 2px 10px rgb(15 23 42 / .045), 0 .5px 1.5px rgb(15 23 42 / .04);
        --lob-pill-shadow-hover:0 4px 16px rgb(15 23 42 / .068), 0 1px 2px rgb(15 23 42 / .04);
        --lob-pill-shadow-focus:0 6px 22px rgb(15 23 42 / .09), 0 0 0 3px color-mix(in srgb, var(--lob-accent, #5084e9) 10%, transparent);
        --lob-popover-bg:var(--dsw-alias-bg-layer-2, #fff);
        --lob-popover-shadow:0 12px 32px rgb(15 23 42 / .11), 0 2px 6px rgb(15 23 42 / .05);
        --lob-c-word:#2b579a; --lob-bg-word:rgb(43 87 154 / .11);
        --lob-c-slides:#d24726; --lob-bg-slides:rgb(210 71 38 / .11);
        --lob-c-sheet:#217346; --lob-bg-sheet:rgb(33 115 70 / .11);
        --lob-c-md:#6366f1; --lob-bg-md:rgb(99 102 241 / .11);
        --lob-c-files:#e59312; --lob-bg-files:rgb(245 158 11 / .13);
        --lob-c-browser:#0ea5e9; --lob-bg-browser:rgb(14 165 233 / .12);
        --lob-c-chat:#8b5cf6; --lob-bg-chat:rgb(139 92 246 / .12);
        --lob-c-pdf:#dc2626; --lob-bg-pdf:rgb(220 38 38 / .11);
        --lob-c-html:#0284c7; --lob-bg-html:rgb(2 132 199 / .11);
        --lob-c-image:#ec4899; --lob-bg-image:rgb(236 72 153 / .11);
        --lob-c-video:#9333ea; --lob-bg-video:rgb(147 51 234 / .11);
        --lob-c-code:#059669; --lob-bg-code:rgb(5 150 105 / .11);
        --lob-c-plugin:#5084e9; --lob-bg-plugin:rgb(80 132 233 / .11);
      }
      body[data-ds-dark-theme] {
        --lob-tile-surface:rgb(255 255 255 / .052);
        --lob-tile-surface-hover:rgb(255 255 255 / .092);
        --lob-hairline:rgb(255 255 255 / .095);
        --lob-hairline-strong:rgb(255 255 255 / .16);
        --lob-pill-bg:rgb(255 255 255 / .055);
        --lob-pill-shadow:0 2px 12px rgb(0 0 0 / .24);
        --lob-pill-shadow-hover:0 4px 16px rgb(0 0 0 / .3);
        --lob-pill-shadow-focus:0 6px 22px rgb(0 0 0 / .36), 0 0 0 3px color-mix(in srgb, var(--lob-accent, #6ea1ff) 18%, transparent);
        --lob-popover-bg:var(--dsw-alias-bg-layer-2, #23262d);
        --lob-popover-shadow:0 16px 36px rgb(0 0 0 / .44), 0 2px 8px rgb(0 0 0 / .24);
        --lob-c-word:#60a5fa; --lob-bg-word:rgb(96 165 250 / .16);
        --lob-c-slides:#fb923c; --lob-bg-slides:rgb(251 146 60 / .16);
        --lob-c-sheet:#34d399; --lob-bg-sheet:rgb(52 211 153 / .16);
        --lob-c-md:#818cf8; --lob-bg-md:rgb(129 140 248 / .16);
        --lob-c-files:#fbbf24; --lob-bg-files:rgb(251 191 36 / .16);
        --lob-c-browser:#38bdf8; --lob-bg-browser:rgb(56 189 248 / .16);
        --lob-c-chat:#a78bfa; --lob-bg-chat:rgb(167 139 250 / .16);
        --lob-c-pdf:#f87171; --lob-bg-pdf:rgb(248 113 113 / .16);
        --lob-c-html:#38bdf8; --lob-bg-html:rgb(56 189 248 / .16);
        --lob-c-image:#f472b6; --lob-bg-image:rgb(244 114 182 / .16);
        --lob-c-video:#c084fc; --lob-bg-video:rgb(192 132 252 / .16);
        --lob-c-code:#34d399; --lob-bg-code:rgb(52 211 153 / .16);
        --lob-c-plugin:#6ea1ff; --lob-bg-plugin:rgb(110 161 255 / .16);
      }
      /* The native surface needs the final column geometry to be interactive.
         Keep both grid and resize handle in step, without adding a transition
         to instant resizes or reduced-motion layouts. */
      @media (prefers-reduced-motion: no-preference) {
        body [data-animating]:has(> [data-rightbar-col]),
        body [data-animating]:has(> [data-rightbar-col]) [data-side="rightbar"] { transition-duration:110ms; }
      }
      .lob-rs-slot { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-width:0; min-height:0; overflow:hidden; background:var(--dsw-alias-bg-base, var(--lob-card, #fff)); color:var(--dsw-alias-label-primary, var(--lob-text, inherit)); }
      .lob-rs-viewport { position:relative; flex:1 1 auto; min-width:0; min-height:0; overflow:hidden; }
      .lob-rs-snapshot { pointer-events:none; position:absolute; inset:0; width:100%; height:100%; object-fit:contain; display:block; }
      .lob-rs-notice { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:10px; height:100%; padding:24px; text-align:center; font-size:13px; color:var(--dsw-alias-label-secondary, var(--lob-muted, #808080)); }
      .lob-rs-notice button { appearance:none; border:0; background:var(--lob-tile-surface); color:var(--dsw-alias-label-primary, var(--lob-text, #1b1b1b)); border-radius:10px; padding:7px 14px; font-size:12.5px; font-weight:500; cursor:pointer; transition:background .15s; }
      .lob-rs-notice button:hover { background:var(--lob-tile-surface-hover); }
      .lob-rs-title { display:inline-flex; align-items:center; gap:6px; min-width:0; max-width:100%; }
      .lob-rs-title-icon { display:inline-flex; align-items:center; justify-content:center; width:15px; height:15px; flex-shrink:0; }
      .lob-rs-title-text { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .lob-rs-dirty { width:6px; height:6px; border-radius:9999px; background:var(--lob-accent, #5084e9); flex-shrink:0; }
      .lob-rs-browser-bar { display:flex; align-items:center; gap:6px; padding:7px 10px; border-bottom:0.5px solid var(--lob-hairline); background:var(--dsw-alias-bg-base, var(--lob-card, #fff)); flex-shrink:0; }
      .lob-rs-browser-bar button { appearance:none; border:0; background:transparent; color:var(--dsw-alias-label-secondary, var(--lob-muted, #808080)); width:26px; height:26px; border-radius:9999px; display:grid; place-items:center; cursor:pointer; flex-shrink:0; transition:background .15s, color .15s; }
      .lob-rs-browser-bar button:hover:not(:disabled) { background:var(--lob-tile-surface-hover); color:var(--dsw-alias-label-primary, var(--lob-text, #1b1b1b)); }
      .lob-rs-browser-bar button:disabled { opacity:.32; cursor:default; }
      .lob-rs-browser-input { flex:1; min-width:0; height:30px; border-radius:9999px; border:0.5px solid transparent; background:var(--lob-tile-surface); color:var(--dsw-alias-label-primary, var(--lob-text, #1b1b1b)); padding:0 12px; font-size:12.5px; outline:none; transition:background .15s, border-color .15s, box-shadow .15s; }
      .lob-rs-browser-input:focus { border-color:var(--lob-hairline-strong); background:var(--lob-pill-bg); box-shadow:0 1px 4px rgb(15 23 42 / .06); }
      .lob-rs-badge-pill { display:inline-flex; align-items:center; justify-content:center; width:18px; height:18px; border-radius:5px; font-size:10px; font-weight:700; letter-spacing:-.02em; flex-shrink:0; }
    `;

    const svgIcon = (d, size = 18, strokeWidth = 1.65, color) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: color || 'currentColor',
      strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
    }, h('path', { d }));

    const folderIcon = (size = 20) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true,
    },
      h('path', { d: 'M3 7.5a2 2 0 0 1 2-2h4.2l1.8 2H19a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9.5Z', fill: 'currentColor', opacity: '0.2' }),
      h('path', { d: 'M3 7.5a2 2 0 0 1 2-2h4.2l1.8 2H19a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9.5Z', stroke: 'currentColor', strokeWidth: '1.65', strokeLinejoin: 'round' }),
    );

    const iconPaths = {
      search: 'M21 21l-4.35-4.35M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16Z',
      close: 'M18 6L6 18M6 6l12 12',
      chevronRight: 'M9 6l6 6-6 6',
      doc: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M9 13h6M9 17h4',
      slides: 'M3 4h18M4 4v13h16V4M12 17v4M9 21h6M9 13v-2M12 13V9M15 13v-3',
      sheet: 'M4 5h16v14H4zM4 10h16M10 5v14',
      markdown: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M8 14h8M8 18h5',
      files: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
      browser: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z',
      chat: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z',
      openFolder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3V7Zm0 3h18l-1.5 8a2 2 0 0 1-2 1.6H6.5a2 2 0 0 1-2-1.6L3 10Z',
      plugin: 'M12 2l3 6 6 .9-4.5 4.3 1.1 6.1L12 16.4l-5.6 2.9 1.1-6.1L3 8.9 9 8l3-6Z',
      back: 'M15 18l-6-6 6-6',
      forward: 'M9 18l6-6-6-6',
      reload: 'M21 12a9 9 0 1 1-2.64-6.36L21 8m0-5v5h-5',
      more: 'M5 12h.01M12 12h.01M19 12h.01',
    };

    const iconKindStyles = {
      word: { color: 'var(--lob-c-word)', bg: 'var(--lob-bg-word)', badge: 'W' },
      sheet: { color: 'var(--lob-c-sheet)', bg: 'var(--lob-bg-sheet)', badge: 'X' },
      slides: { color: 'var(--lob-c-slides)', bg: 'var(--lob-bg-slides)', badge: 'P' },
      markdown: { color: 'var(--lob-c-md)', bg: 'var(--lob-bg-md)', badge: 'M' },
      pdf: { color: 'var(--lob-c-pdf)', bg: 'var(--lob-bg-pdf)', badge: 'PDF' },
      html: { color: 'var(--lob-c-html)', bg: 'var(--lob-bg-html)', badge: '</>' },
      image: { color: 'var(--lob-c-image)', bg: 'var(--lob-bg-image)', badge: 'IMG' },
      video: { color: 'var(--lob-c-video)', bg: 'var(--lob-bg-video)', badge: 'VID' },
      code: { color: 'var(--lob-c-code)', bg: 'var(--lob-bg-code)', badge: '{}' },
      browser: { color: 'var(--lob-c-browser)', bg: 'var(--lob-bg-browser)', icon: 'browser' },
      url: { color: 'var(--lob-c-browser)', bg: 'var(--lob-bg-browser)', icon: 'browser' },
      files: { color: 'var(--lob-c-files)', bg: 'var(--lob-bg-files)', icon: 'files' },
      file: { color: 'var(--lob-c-plugin)', bg: 'var(--lob-bg-plugin)', icon: 'doc' },
    };

    function renderKindBadge(iconKind, size = 15) {
      const style = iconKindStyles[iconKind] || iconKindStyles.file;
      if (style.icon === 'files') {
        return h('span', { className: 'lob-rs-title-icon', style: { color: style.color } }, folderIcon(size));
      }
      if (style.icon) {
        return h('span', { className: 'lob-rs-title-icon', style: { color: style.color } }, svgIcon(iconPaths[style.icon], size, 1.75));
      }
      const isShort = style.badge.length <= 1;
      return h('span', {
        className: 'lob-rs-badge-pill',
        style: {
          width: `${Math.max(16, size + 2)}px`,
          height: `${Math.max(16, size + 2)}px`,
          background: style.bg,
          color: style.color,
          fontSize: isShort ? '10px' : '8px',
        },
        'aria-hidden': true,
      }, style.badge);
    }

    // 5-point hit test + overlay/dropzone/float occlusion check (generalized from wordPanelBounds.ts).
    function observeSlotBounds(element, onChange) {
      let frame = 0;
      let scheduled = false;
      let previous = undefined;
      const measure = () => {
        scheduled = false;
        frame = 0;
        const rect = element.getBoundingClientRect();
        const { top, bottom, height } = rect;
        let right = rect.right;
        let left = rect.left;
        if (right - left > 4 && height > 4) {
          // DockKit draws its resize target with a pseudo-element wider
          // than the divider's box. Keep the hit area clickable on both
          // sides. Never crop around menus or arbitrary overlays.
          const dividerAt = x => {
            const edge = document.elementFromPoint(x, (top + bottom) / 2);
            const divider = edge?.closest?.('[data-side="rightbar"], [data-dockkit-divider], [role="separator"][aria-orientation="vertical"]');
            return divider && !element.contains(divider);
          };
          while (left - rect.left < 16 && dividerAt(left + 0.5)) left += 1;
          while (rect.right - right < 16 && dividerAt(right - 0.5)) right -= 1;
        }
        const width = right - left;
        const overlays = document.querySelectorAll(
          '[role="menu"], [role="dialog"], [aria-modal="true"], [data-dockkit-dropzone], [data-dockkit-drag-shield]',
        );
        const covered = Array.from(overlays).some(overlay => {
          if (overlay.contains(element) || element.contains(overlay)) return false;
          const box = overlay.getBoundingClientRect();
          const x = Math.max(left, box.left), y = Math.max(top, box.top);
          const endX = Math.min(right, box.right), endY = Math.min(bottom, box.bottom);
          return endX > x && endY > y && overlay.contains(document.elementFromPoint((x + endX) / 2, (y + endY) / 2));
        });
        const points = [
          [left + 2, top + 2],
          [right - 2, top + 2],
          [left + 2, bottom - 2],
          [right - 2, bottom - 2],
          [(left + right) / 2, (top + bottom) / 2],
        ];
        const visible = !covered && width > 20 && height > 20 && !element.closest('[aria-hidden="true"]')
          && points.every(([x, y]) => {
            const hit = document.elementFromPoint(x, y);
            return hit && (hit === element || element.contains(hit));
          });
        const bounds = visible ? { x: left, y: top, width, height } : null;
        const key = JSON.stringify(bounds);
        if (key !== previous) {
          previous = key;
          onChange(bounds);
        }
        if (typeof element.getAnimations === 'function' && element.getAnimations({ subtree: false }).length) schedule();
      };
      const schedule = () => {
        if (scheduled) return;
        scheduled = true;
        frame = window.requestAnimationFrame(measure);
      };
      const resize = new ResizeObserver(schedule);
      resize.observe(element);
      const mutation = new MutationObserver(schedule);
      mutation.observe(document.body, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'style', 'open', 'aria-hidden', 'data-state', 'data-sidebar-right-open'],
      });
      window.addEventListener('resize', schedule);
      window.addEventListener('scroll', schedule, true);
      window.addEventListener('transitionrun', schedule, true);
      window.addEventListener('transitionend', schedule, true);
      measure();
      return () => {
        window.cancelAnimationFrame(frame);
        mutation.disconnect();
        resize.disconnect();
        window.removeEventListener('resize', schedule);
        window.removeEventListener('scroll', schedule, true);
        window.removeEventListener('transitionrun', schedule, true);
        window.removeEventListener('transitionend', schedule, true);
      };
    }

    function apply(ctx) {
      let enabled = false;
      let language = 'zh';
      let currentSessionId = '';
      let disposes = [];
      let styleEl = null;

      const metaMap = new Map();
      const snapshotMap = new Map();
      const approvedCloseTokens = new Set();
      const guideTokens = new Map();
      let storeVersion = 0;
      const listeners = new Set();
      const notify = () => {
        storeVersion += 1;
        for (const fn of listeners) fn();
      };
      const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
      const useStoreVersion = () => useSyncExternalStore(subscribe, () => storeVersion);
      const getLabels = () => copy[language] || copy.zh;

      const escapeAttr = value => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(value)
        : String(value).replace(/["\\]/g, '\\$&'));
      const findActiveRightbarPanel = sessionId => {
        if (sessionId) {
          const escaped = escapeAttr(sessionId);
          const exact = document.querySelector(`[data-sidebar-right-panel][data-sidebar-right-session="${escaped}"][data-sidebar-right-open]`)
            || document.querySelector(`[data-sidebar-right-panel][data-sidebar-right-session="${escaped}"]`);
          if (exact) return exact;
        }
        return document.querySelector('[data-sidebar-right-session]:not([hidden]) [data-sidebar-right-panel][data-sidebar-right-open]')
          || document.querySelector('[data-sidebar-right-panel][data-sidebar-right-open]')
          || document.querySelector('[data-rightbar-col]');
      };

      let inputToggle;
      // The main renderer sits behind WebContentsView in fullscreen. Attach
      // the input toggle to the visible native dock controls, outside the
      // editor's projected bounds. Reattach after a pane layout change.
      const updateInputToggle = (sessionId, fullscreen) => {
        const mode = fullscreen && findActiveRightbarPanel(sessionId)?.querySelector?.('[data-sidebar-right-mode]');
        if (!mode) {
          inputToggle?.remove();
          inputToggle = undefined;
          return;
        }
        if (inputToggle?.nextSibling === mode && inputToggle.title === getLabels().toggleInput) return;
        inputToggle?.remove();
        inputToggle = document.createElement('button');
        inputToggle.type = 'button';
        inputToggle.className = mode.className;
        inputToggle.title = getLabels().toggleInput;
        inputToggle.setAttribute('aria-label', inputToggle.title);
        inputToggle.setAttribute('data-lob-toggle-input', '');
        inputToggle.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="1.5" y="3" width="13" height="10" rx="2"/><path d="M4 6h1m2 0h2m2 0h1M4 8h1m2 0h2m2 0h1M5 10.5h6"/></svg>';
        inputToggle.onclick = () => post({ type: ipc.guideInvoke, payload: {
          sessionId: currentSessionId, action: guideAction.toggleInput,
        } });
        mode.before(inputToggle);
      };

      let lastLayoutKey = '';
      const resetLayoutCache = () => { lastLayoutKey = ''; };
      // DSH 0.4 initializes its width from the preview's offscreen bounds.
      // Use the same preference as the desktop after the frame is measured.
      // Keep DockKit in charge of the actual grid, drag and narrow-window mode.
      let preferredWidth;
      let widthFrame = 0;
      const applyPreferredWidth = () => {
        if (!preferredWidth || !enabled) return;
        window.cancelAnimationFrame(widthFrame);
        widthFrame = window.requestAnimationFrame(() => {
          if (enabled && preferredWidth) ctx.layout?.panels?.setRightbar?.(preferredWidth);
        });
      };
      const reportLayout = (userResized = false) => {
        if (!enabled) return;
        const sessionId = ctx.sidebarRight.mounted.getSnapshot();
        if (!sessionId || sessionId !== currentSessionId) return;
        const expanded = Boolean(ctx.sidebarRight.isExpanded?.());
        const fullscreen = expanded && Boolean(ctx.sidebarRight.isFullscreen?.());
        updateInputToggle(sessionId, fullscreen);
        let rightbarWidth = 0;
        if (expanded && !fullscreen) {
          const col = findActiveRightbarPanel(sessionId);
          const rect = col?.getBoundingClientRect?.();
          if (rect && rect.width > 0) rightbarWidth = Math.round(rect.width);
        }
        const payload = { sessionId, expanded, fullscreen, rightbarWidth };
        const key = JSON.stringify(payload);
        if (key === lastLayoutKey && !userResized) return;
        lastLayoutKey = key;
        if (userResized && rightbarWidth > 0) {
          preferredWidth = rightbarWidth;
          payload.userResized = true;
        }
        post({ type: ipc.reportLayout, payload });
      };

      function defaultIconKindForTab(kind) {
        if (kind === kinds.word) return 'word';
        if (kind === kinds.files) return 'files';
        if (kind === kinds.agentBrowser) return 'browser';
        return 'file';
      }

      function TrustedSlotTitle({ useTabInfo }) {
        useStoreVersion();
        const { tab } = useTabInfo();
        const token = tab.navigation?.params?.slotToken || extractSlotToken(tab.contentId);
        const meta = metaMap.get(token);
        const iconKind = meta?.iconKind || tab.navigation?.params?.iconKind || defaultIconKindForTab(tab.kind);
        const text = meta?.title || tab.title || getLabels().artifactFallback;
        return h('span', { className: 'lob-rs-title', title: meta?.dirty ? `${text} · ${getLabels().unsavedTitle}` : text },
          renderKindBadge(iconKind, 14),
          h('span', { className: 'lob-rs-title-text' }, text),
          meta?.dirty ? h('span', { className: 'lob-rs-dirty', 'aria-label': getLabels().unsavedTitle }) : null,
        );
      }

      function TrustedSlotBody({ useTabInfo, kind, guideToken }) {
        useStoreVersion();
        const labels = getLabels();
        const { panel, tab } = useTabInfo();
        const viewportRef = useRef(null);
        const occurrenceRef = useRef(`${tab.id}:${Math.random().toString(36).slice(2, 8)}`);
        const slotToken = kind === kinds.guide ? guideToken : tab.navigation?.params?.slotToken || extractSlotToken(tab.contentId);
        const sessionId = ctx.sidebarRight.mounted.getSnapshot() || currentSessionId;
        const meta = metaMap.get(slotToken) || {};
        const snapshot = snapshotMap.get(slotToken) || null;
        const isBrowser = kind === kinds.agentBrowser;
        const [urlInput, setUrlInput] = useState(meta.browserUrl || '');
        const inputFocusedRef = useRef(false);

        useEffect(() => {
          if (isBrowser && !inputFocusedRef.current && typeof meta.browserUrl === 'string') {
            setUrlInput(meta.browserUrl);
          }
        }, [isBrowser, meta.browserUrl]);

        useEffect(() => {
          if (!slotToken || !sessionId) return undefined;
          const occurrenceId = occurrenceRef.current;
          post({
            type: ipc.slotLifecycle,
            payload: { sessionId, slotToken, tabId: tab.id, occurrenceId, event: lifecycle.mounted },
          });
          return () => {
            post({
              type: ipc.slotLifecycle,
              payload: { sessionId, slotToken, tabId: tab.id, occurrenceId, event: lifecycle.unmounted },
            });
          };
        }, [sessionId, slotToken, tab.id]);

        // DockKit can replace its command bindings while keeping the same
        // mounted element. Don't hide the projection in that case.
        useEffect(() => {
          if (!slotToken || !sessionId) return undefined;
          const occurrenceId = occurrenceRef.current;
          return tab.actions?.bindCommands?.({
            refresh: () => post({
              type: ipc.slotLifecycle,
              payload: { sessionId, slotToken, tabId: tab.id, occurrenceId, event: lifecycle.refresh },
            }),
          });
        }, [sessionId, slotToken, tab.id, tab.actions]);

        useEffect(() => {
          const el = viewportRef.current;
          if (!el || !slotToken || !sessionId) return undefined;
          const occurrenceId = occurrenceRef.current;
          if (!tab.visible || meta.expired || meta.failed) {
            post({
              type: ipc.reportSlotBounds,
              payload: {
                sessionId, slotToken, tabId: tab.id, occurrenceId,
                bounds: null, visible: false, isFloating: Boolean(panel.isFloating),
              },
            });
            return undefined;
          }
          return observeSlotBounds(el, bounds => {
            post({
              type: ipc.reportSlotBounds,
              payload: {
                sessionId, slotToken, tabId: tab.id, occurrenceId,
                bounds, visible: Boolean(tab.visible), isFloating: Boolean(panel.isFloating),
              },
            });
          });
        }, [sessionId, slotToken, tab.id, tab.visible, panel.isFloating, meta.expired, meta.failed]);

        const sendBrowserCommand = useCallback((command, url) => {
          if (!slotToken || !sessionId) return;
          post({
            type: ipc.agentBrowserCommand,
            payload: { sessionId, slotToken, command, ...(url !== undefined ? { url } : {}) },
          });
        }, [sessionId, slotToken]);

        const onRetry = useCallback(() => {
          if (!slotToken || !sessionId) return;
          post({
            type: ipc.slotLifecycle,
            payload: { sessionId, slotToken, tabId: tab.id, occurrenceId: occurrenceRef.current, event: lifecycle.retry },
          });
        }, [sessionId, slotToken, tab.id]);

        const onClose = useCallback(() => { tab.actions?.close?.(); }, [tab.actions]);

        return h('div', { className: 'lob-rs-slot', 'data-lob-trusted-slot': kind },
          isBrowser && h('form', {
            className: 'lob-rs-browser-bar',
            onSubmit: event => {
              event.preventDefault();
              sendBrowserCommand(browserCmd.navigate, urlInput);
            },
          },
            h('button', {
              type: 'button', title: labels.back, disabled: !meta.browserCanGoBack,
              onClick: () => sendBrowserCommand(browserCmd.back),
            }, svgIcon(iconPaths.back, 14)),
            h('button', {
              type: 'button', title: labels.forward, disabled: !meta.browserCanGoForward,
              onClick: () => sendBrowserCommand(browserCmd.forward),
            }, svgIcon(iconPaths.forward, 14)),
            h('button', {
              type: 'button', title: labels.reload,
              onClick: () => sendBrowserCommand(browserCmd.reload),
            }, svgIcon(iconPaths.reload, 14)),
            h('input', {
              className: 'lob-rs-browser-input',
              value: urlInput,
              placeholder: labels.browserUrlPlaceholder,
              onFocus: () => { inputFocusedRef.current = true; },
              onBlur: () => { inputFocusedRef.current = false; },
              onChange: event => setUrlInput(event.target.value),
            }),
          ),
          h('div', { ref: viewportRef, className: 'lob-rs-viewport' },
            meta.expired
              ? h('div', { className: 'lob-rs-notice', role: 'status' },
                h('span', null, labels.expired),
                h('button', { type: 'button', onClick: onClose }, labels.close))
              : meta.failed
                ? h('div', { className: 'lob-rs-notice', role: 'alert' },
                  h('span', null, labels.failed),
                  h('button', { type: 'button', onClick: onRetry }, labels.retry))
                : snapshot
                  ? h('img', { className: 'lob-rs-snapshot', alt: '', 'aria-hidden': true, src: snapshot })
                  : h('div', { className: 'lob-rs-notice', role: 'status' }, h('span', null, labels.loading)),
          ),
        );
      }

      // The guide and all desktop actions are rendered by the same trusted
      // component as the unbound home. No search results or file paths enter DSH.
      function UnifiedGuide({ useTabInfo }) {
        useStoreVersion();
        const { tab } = useTabInfo();
        const sessionId = ctx.sidebarRight.mounted.getSnapshot() || currentSessionId;
        const template = guideTokens.get(sessionId);
        const key = JSON.stringify([sessionId, tab.id]);
        const token = guideTokens.get(key);
        const [attempt, setAttempt] = useState(0);
        const [timedOut, setTimedOut] = useState(false);
        useEffect(() => {
          if (!sessionId || !tab.visible || token) return undefined;
          // A restored pane can appear before the host sends its template,
          // or the initial message may precede DockKit mounting this session.
          // The host resolves a request only against the current desktop tab.
          setTimedOut(false);
          const request = () => post({
            type: ipc.guideInvoke, payload: { sessionId, tabId: tab.id, action: guideAction.openGuide },
          });
          request();
          const timers = [150, 600, 1800, 4000].map(ms => window.setTimeout(request, ms));
          timers.push(window.setTimeout(() => setTimedOut(true), 6500));
          return () => timers.forEach(timer => window.clearTimeout(timer));
        }, [sessionId, tab.id, tab.visible, template, token, attempt]);
        useEffect(() => {
          if (!sessionId || !tab.visible) return undefined;
          return () => {
            const slotToken = guideTokens.get(key);
            guideTokens.delete(key);
            if (slotToken) post({ type: ipc.slotLifecycle, payload: {
              sessionId, slotToken, tabId: tab.id, occurrenceId: tab.id, event: 'closed',
            } });
          };
        }, [sessionId, key, tab.id, tab.visible]);
        if (!token && timedOut) return h('div', { className: 'lob-rs-notice', role: 'alert' },
          h('span', null, getLabels().failed),
          h('button', { type: 'button', onClick: () => setAttempt(i => i + 1) }, getLabels().retry));
        return h(TrustedSlotBody, { useTabInfo, kind: kinds.guide, guideToken: token });
      }

      const WordBody = props => h(TrustedSlotBody, { ...props, kind: kinds.word });
      const OfficeBody = props => h(TrustedSlotBody, { ...props, kind: kinds.office });
      const ArtifactBody = props => h(TrustedSlotBody, { ...props, kind: kinds.artifact });
      const FilesBody = props => h(TrustedSlotBody, { ...props, kind: kinds.files });
      const AgentBrowserBody = props => h(TrustedSlotBody, { ...props, kind: kinds.agentBrowser });

      function activate() {
        if (enabled) return;
        enabled = true;
        styleEl = document.createElement('style');
        styleEl.textContent = css;
        document.head.append(styleEl);

        const cleanup = [];
        const add = fn => { if (typeof fn === 'function') cleanup.push(fn); };

        // 1. Register LobsterAI trusted tab types in DSH's right sidebar.
        const tabDefs = [
          { id: ids.word, kind: kinds.word, fallback: () => getLabels().wordFallback, body: WordBody },
          { id: ids.office, kind: kinds.office, fallback: () => getLabels().officeFallback, body: OfficeBody },
          { id: ids.artifact, kind: kinds.artifact, fallback: () => getLabels().artifactFallback, body: ArtifactBody },
          { id: ids.files, kind: kinds.files, fallback: () => getLabels().filesFallback, body: FilesBody },
          { id: ids.agentBrowser, kind: kinds.agentBrowser, fallback: () => getLabels().browserFallback, body: AgentBrowserBody },
          ...[kinds.browser, kinds.sidechat, kinds.subagents, kinds.attachment, kinds.terminal].map(kind => ({
            id: '@lobsterai/tab-' + kind.slice('lobster-'.length), kind,
            fallback: () => getLabels().artifactFallback,
            body: props => h(TrustedSlotBody, { ...props, kind }),
          })),
        ];
        for (const def of tabDefs) {
          add(ctx.sidebarRightTabs.register({
            id: def.id,
            kind: def.kind,
            keepMounted: true,
            priority: 'extension',
            title: address => metaMap.get(extractSlotToken(address))?.title || def.fallback(),
          }));
          add(ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab', key: def.id,
          }, def.body)));
          add(ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab.title', key: def.id,
          }, TrustedSlotTitle)));
        }

        // 2. Replace the default guide tab body with LobsterAI's unified guide.
        add(ctx.slots.inject('sidebar.right.tab.guide', () => ctx.slots.register({
          name: 'sidebar.right.tab.guide',
          id: 'lobster-unified-guide',
          priority: -100,
          select: () => true,
        }, UnifiedGuide)));

        // 3. Synchronous dirty-close guard for editable tabs (throw preserves tab in DSH).
        if (typeof ctx.sidebarRight.registerCloseHandler === 'function') {
          for (const guardedKind of guardedKinds) {
            add(ctx.sidebarRight.registerCloseHandler(guardedKind, (sessionId, tab) => {
              const token = extractSlotToken(tab?.contentId || '');
              if (!token) return;
              if (approvedCloseTokens.has(token)) {
                approvedCloseTokens.delete(token);
                return;
              }
              if (metaMap.get(token)?.dirty) {
                post({
                  type: ipc.requestCloseConfirm,
                  payload: { sessionId, slotToken: token, tabId: tab.id },
                });
                throw new Error('UNSAVED_CONFIRM_REQUIRED');
              }
              post({ type: ipc.slotLifecycle, payload: {
                sessionId, slotToken: token, tabId: tab.id, occurrenceId: tab.id, event: 'closed',
              } });
              metaMap.delete(token);
              snapshotMap.delete(token);
            }));
          }
        }

        // 4. Subscribe to plugin guide list changes & layout changes.
        add(ctx.sidebarRightTabs.subscribe?.(notify));
        let layoutFrame = 0;
        let layoutScheduled = false;
        const scheduleLayout = () => {
          if (layoutScheduled) return;
          layoutScheduled = true;
          layoutFrame = window.requestAnimationFrame(() => {
            layoutScheduled = false;
            layoutFrame = 0;
            reportLayout();
          });
        };
        let resizeObserver = null;
        let observedTarget = null;
        const attachRightbarResize = () => {
          const sessionId = ctx.sidebarRight.mounted.getSnapshot() || currentSessionId;
          const target = findActiveRightbarPanel(sessionId);
          if (target === observedTarget && target?.isConnected) return;
          resizeObserver?.disconnect();
          observedTarget = target || null;
          if (target && typeof ResizeObserver === 'function') {
            resizeObserver = new ResizeObserver(scheduleLayout);
            resizeObserver.observe(target);
          }
        };
        const onDomMutation = () => {
          attachRightbarResize();
          scheduleLayout();
        };
        add(ctx.sidebarRight.mounted.subscribe?.(onDomMutation));
        const observer = typeof MutationObserver === 'function' ? new MutationObserver(onDomMutation) : null;
        observer?.observe(document.body, {
          subtree: true, childList: true, attributes: true,
          attributeFilter: ['data-sidebar-right-open', 'hidden', 'style', 'class'],
        });
        attachRightbarResize();
        const onResizeEnd = event => {
          if (!event.target?.closest?.('[data-side="rightbar"]')) return;
          const owner = currentSessionId;
          window.requestAnimationFrame(() => {
            if (currentSessionId === owner) reportLayout(true);
          });
        };
        window.addEventListener('pointerup', onResizeEnd, true);
        window.addEventListener('resize', applyPreferredWidth);
        window.addEventListener('resize', scheduleLayout);
        cleanup.push(() => {
          window.removeEventListener('pointerup', onResizeEnd, true);
          window.removeEventListener('resize', applyPreferredWidth);
          window.cancelAnimationFrame(widthFrame);
          preferredWidth = undefined;
          window.cancelAnimationFrame(layoutFrame);
          observer?.disconnect();
          resizeObserver?.disconnect();
          window.removeEventListener('resize', scheduleLayout);
        });
        disposes = cleanup;
        scheduleLayout();
      }

      function deactivate() {
        if (!enabled) return;
        enabled = false;
        for (const fn of disposes.reverse()) {
          try { fn(); } catch { /* Best-effort cleanup. */ }
        }
        disposes = [];
        inputToggle?.remove();
        inputToggle = undefined;
        guideTokens.clear();
        metaMap.clear();
        snapshotMap.clear();
        approvedCloseTokens.clear();
        styleEl?.remove();
        styleEl = null;
      }

      ctx.effect(() => {
        const receive = event => {
          if (event.source !== window || event.origin !== window.location.origin) return;
          const data = event.data;
          if (!data || typeof data !== 'object') return;

          if (data.type === ipc.navigate) {
            const req = data.request;
            if (!req?.preview) return;
            currentSessionId = req.sessionId || '';
            resetLayoutCache();
            if (req.preview.language === 'en' || req.preview.language === 'zh') {
              language = req.preview.language;
            }
            if (req.preview.unifiedRightbar) activate();
            else deactivate();
            notify();
            reportLayout();
            window.setTimeout(reportLayout, 50);
            return;
          }

          if (!enabled) return;

          if (data.type === ipc.toggle) {
            const sessionId = data.payload?.sessionId;
            if (sessionId && ctx.sidebarRight.mounted.getSnapshot() === sessionId) {
              ctx.sidebarRight.toggleExpanded();
              window.setTimeout(reportLayout, 32);
            }
            return;
          }

          if (data.type === ipc.openSlot) {
            const payload = data.payload;
            if (!payload?.slotToken || !payload.kind || !payload.sessionId) return;
            if (ctx.sidebarRight.mounted.getSnapshot() !== payload.sessionId) return;
            if (payload.kind === kinds.guide) {
              const key = payload.guideTabId ? JSON.stringify([payload.sessionId, payload.guideTabId]) : payload.sessionId;
              guideTokens.set(key, payload.slotToken);
              if (Number.isFinite(payload.preferredWidth) && payload.preferredWidth > 0
                && payload.preferredWidth !== preferredWidth) {
                preferredWidth = payload.preferredWidth;
                applyPreferredWidth();
              }
              if (payload.activate && ctx.sidebarRight.active?.()?.kind !== 'guide') ctx.sidebarRight.openTab('guide');
              else if (payload.activate && !ctx.sidebarRight.isExpanded?.()) ctx.sidebarRight.toggleExpanded();
              notify();
              return;
            }
            const prev = metaMap.get(payload.slotToken) || {};
            metaMap.set(payload.slotToken, {
              ...prev,
              title: payload.title || prev.title,
              iconKind: payload.iconKind || prev.iconKind,
              expired: false,
              failed: false,
            });
            notify();
            if (payload.activate !== undefined && typeof ctx.sidebarRight.openResource === 'function') {
              const active = ctx.sidebarRight.active?.();
              // DSH's resource placement supports both background-lazy and
              // atomic guide replacement. The address contains only a token.
              ctx.sidebarRight.openResource('dsh-resource://lobsterai/content/' + encodeURIComponent(payload.slotToken), {
                kind: payload.kind,
                params: { slotToken: payload.slotToken, title: payload.title, iconKind: payload.iconKind },
                openMode: payload.activate ? 'foreground' : 'background-lazy',
                ...(payload.activate && active?.kind === 'guide' ? { replaceTab: active.id } : {}),
              });
              // Revealing a tab already present in the dock bypasses DSH's
              // replacement path. Retire just the originating guide.
              if (payload.activate && active?.kind === 'guide' && ctx.sidebarRight.openTabs?.getSnapshot()
                .some(tab => tab.sessionId === payload.sessionId && tab.tabId === active.id && tab.kind === 'guide')) {
                ctx.sidebarRight.close(active.id);
              }
            } else if (typeof ctx.sidebarRight.openContent === 'function') {
              const active = ctx.sidebarRight.active?.();
              const replaceTab = payload.replaceTabId || (active?.kind === 'guide' ? active.id : undefined);
              ctx.sidebarRight.openContent(
                payload.kind,
                { slotToken: payload.slotToken, title: payload.title, iconKind: payload.iconKind },
                { key: payload.slotToken, destination: 'sidebar' },
              );
              // openContent accepts a destination, not an openTab placement.
              if (replaceTab) {
                try { ctx.sidebarRight.close(replaceTab); } catch { /* Already replaced. */ }
              }
            }
            window.setTimeout(reportLayout, 32);
            return;
          }

          if (data.type === ipc.updateSlotMeta) {
            const payload = data.payload;
            if (!payload?.slotToken) return;
            const prev = metaMap.get(payload.slotToken) || {};
            metaMap.set(payload.slotToken, { ...prev, ...payload });
            notify();
            return;
          }

          if (data.type === ipc.pushSnapshot) {
            const payload = data.payload;
            if (!payload?.slotToken) return;
            if (payload.dataUrl) snapshotMap.set(payload.slotToken, payload.dataUrl);
            else snapshotMap.delete(payload.slotToken);
            notify();
            return;
          }

          if (data.type === ipc.forceCloseTab) {
            const payload = data.payload;
            if (!payload?.slotToken || !payload.tabId) return;
            if (ctx.sidebarRight.mounted.getSnapshot() !== payload.sessionId) return;
            approvedCloseTokens.add(payload.slotToken);
            metaMap.delete(payload.slotToken);
            snapshotMap.delete(payload.slotToken);
            try { ctx.sidebarRight.close(payload.tabId); } catch { /* Tab may already be closed. */ }
            window.setTimeout(reportLayout, 32);
            return;
          }

        };

        window.addEventListener('message', receive);
        // Pre-activate immediately during warm preview boot when the flag is set,
        // and request replay of any Navigate message delivered before mount.
        if (preview.unifiedRightbar === true) activate();
        post({ type: ipc.clientReady });
        return () => {
          window.removeEventListener('message', receive);
          deactivate();
        };
      });
    }

    return {
      isPlugin: true,
      inject: ['slots', 'sidebarRight', 'sidebarRightTabs', 'layout'],
      apply,
    };
  },
});
