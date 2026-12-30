// Shipped as a DSH client module, using the host's React and slot registry.
// No changes to the standalone, embedded or plugin-management clients.
window.__ModuleLoader__.load({
  id: '@lobsterai/dsh-product-shell',
  factory: require => {
    const preview = window.lobsterWorkbenchPreview;
    if (typeof preview?.canOpen !== 'function') return { isPlugin: true, apply() {} };
    const {
      createElement: h, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore,
    } = require('react');
    const reactDom = (() => {
      try { return require('react-dom'); } catch { return null; }
    })();
    const createPortal = typeof reactDom?.createPortal === 'function' ? reactDom.createPortal : null;

    // Mirrors the narrow, display-only protocol in src/shared/dshEngine/workbench.ts.
    const channel = {
      sidebar: 'dshHost:workbench:previewSidebar',
      openPreviewTab: 'dshHost:workbench:openPreviewTab',
      interaction: 'dshHost:workbench:previewInteraction',
      turnMeta: 'dshHost:workbench:previewTurnMeta',
      turnCommand: 'dshHost:workbench:previewTurnCommand',
      ready: 'dshHost:workbench:ready', navigate: 'dshHost:workbench:navigate',
      reply: 'dshHost:workbench:reply', action: 'dshHost:workbench:previewAction',
    };
    const post = message => window.postMessage(message, window.location.origin);
    const strings = {
      zh: {
        expand: '展开侧栏', create: '新建任务', ask: '分配一个任务或提问任何问题', followUp: '继续对话...',
        headline: '我能为你做什么？', artifacts: '打开预览面板',
        cards: ['制作幻灯片', '深度调研', '创建网站', '图像创作', '探索更多'],
        submitted: '已提交', canceled: '已取消', confirmed: '确认', declined: '取消',
        revealFile: '点击在文件夹中显示', file: '文件', folder: '文件夹',
        moreFiles: '展开其余 {count} 个文件', fewerFiles: '收起文件',
        openPreview: '打开预览', documents: { docx: '文档', xlsx: '表格', pptx: '幻灯片' },
        readOnly: '只读', showSource: '查看原文', backToPreview: '返回预览', noPreview: '此文件暂时无法预览',
        markdown: { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' },
        readAloud: '朗读', readAloudStop: '停止朗读',
        readAloudPreparing: '正在准备朗读，点击停止', readAloudLoginHint: '登录后可朗读',
      },
      en: {
        expand: 'Expand sidebar', create: 'New task', ask: 'Assign a task or ask anything', followUp: 'Continue the conversation...',
        headline: 'How can I help?', artifacts: 'Show preview panel',
        cards: ['Make slides', 'Research', 'Build a website', 'Create images', 'Explore more'],
        submitted: 'Submitted', canceled: 'Canceled', confirmed: 'Confirm', declined: 'Cancel',
        revealFile: 'Click to reveal in folder', file: 'File', folder: 'Folder',
        moreFiles: 'Show remaining files ({count})', fewerFiles: 'Show fewer files',
        openPreview: 'Open preview', documents: { docx: 'Document', xlsx: 'Spreadsheet', pptx: 'Presentation' },
        readOnly: 'Read-only', showSource: 'Show source', backToPreview: 'Back to preview', noPreview: 'Preview unavailable',
        markdown: { code: { copyLabel: 'Copy', copiedLabel: 'Copied' }, footnotes: 'Footnotes' },
        readAloud: 'Read aloud', readAloudStop: 'Stop reading',
        readAloudPreparing: 'Preparing audio. Click to stop', readAloudLoginHint: 'Sign in to read aloud',
      },
    };
    const paths = {
      expand: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2 M10 4v16',
      create: 'M12 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7 M9 15l4-1 9-9-3-3-9 9Z',
      slides: 'M2 4h20M4 4v14h16V4M12 18v3M9 21h6M9 14v-3M12 14V9M15 14V7',
      research: 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0 M16 16l6 6 M13 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
      web: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M2 12h20M12 2c-6 5-6 15 0 20 6-5 6-15 0-20',
      image: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 16l6-6 6 6 3-3 3 3M16 8h.1',
      more: 'M5 12h.1M12 12h.1M19 12h.1',
    };
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const ICON_ATTRS = ['viewBox', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'];
    // Mirrors LobsterAI's native icon artwork so header and message actions
    // stay visually consistent with src/renderer/components/icons/.
    const iconOverrides = {
      'dsw-icon-flat-list-outline-regular': {
        tag: 'session-context',
        attrs: { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
        nodes: [
          ['circle', { cx: '4.25', cy: '5.25', r: '1.65' }],
          ['line', { x1: '8.25', y1: '5.25', x2: '13.25', y2: '5.25' }],
          ['circle', { cx: '4.25', cy: '10.75', r: '1.65' }],
          ['line', { x1: '8.25', y1: '10.75', x2: '13.25', y2: '10.75' }],
        ],
      },
      'dsw-icon-copy-outline-regular': {
        tag: 'message-copy',
        attrs: { viewBox: '0 0 34 34', fill: 'none' },
        nodes: [[
          'path',
          {
            fill: 'currentColor',
            d: 'M23.4023 3.55371C24.5026 3.55371 25.4008 3.55291 26.1279 3.6123C26.8689 3.67286 27.5381 3.8027 28.1631 4.12109C29.1415 4.6196 29.937 5.4152 30.4355 6.39355C30.7539 7.01852 30.8838 7.6878 30.9443 8.42871C31.0037 9.15583 31.0029 10.0542 31.0029 11.1543V17.8359C31.0029 18.936 31.0037 19.8344 30.9443 20.5615C30.8838 21.3024 30.7539 21.9717 30.4355 22.5967C29.937 23.575 29.1414 24.3716 28.1631 24.8701C27.5382 25.1883 26.8687 25.3174 26.1279 25.3779C25.9067 25.396 25.6697 25.407 25.416 25.415C25.4074 25.6691 25.397 25.9065 25.3789 26.1279C25.3184 26.8688 25.1884 27.5381 24.8701 28.1631C24.3716 29.1414 23.5759 29.938 22.5977 30.4365C21.9728 30.7548 21.3033 30.8838 20.5625 30.9443C19.8354 31.0037 18.9371 31.0029 17.8369 31.0029H11.1553C10.0551 31.0029 9.15684 31.0037 8.42969 30.9443C7.68883 30.8838 7.01945 30.7548 6.39453 30.4365C5.41609 29.938 4.61963 29.1415 4.12109 28.1631C3.80283 27.5382 3.67383 26.8688 3.61328 26.1279C3.55389 25.4008 3.55469 24.5025 3.55469 23.4023V16.7207C3.55469 15.6205 3.55387 14.7223 3.61328 13.9951C3.67385 13.2544 3.80283 12.5848 4.12109 11.96C4.61965 10.9817 5.41622 10.186 6.39453 9.6875C7.01949 9.36921 7.68879 9.23926 8.42969 9.17871C8.65059 9.16067 8.88731 9.14926 9.14062 9.14062C9.14868 8.88701 9.16065 8.64984 9.17871 8.42871C9.23926 7.688 9.36833 7.01838 9.68652 6.39355C10.185 5.41527 10.9817 4.61961 11.96 4.12109C12.585 3.80271 13.2542 3.67287 13.9951 3.6123C14.7223 3.55289 15.6205 3.55371 16.7207 3.55371H23.4023ZM11.1553 11.5205C10.0156 11.5205 9.23176 11.5217 8.625 11.5713C8.03278 11.6197 7.71378 11.7079 7.4834 11.8252C6.95676 12.0935 6.52822 12.5222 6.25977 13.0488C6.14239 13.2792 6.05333 13.5981 6.00488 14.1904C5.95531 14.7972 5.95508 15.581 5.95508 16.7207V23.4023C5.95508 24.5421 5.95533 25.3258 6.00488 25.9326C6.05331 26.5251 6.14239 26.8438 6.25977 27.0742C6.5282 27.601 6.95662 28.0294 7.4834 28.2979C7.71381 28.4152 8.03251 28.5043 8.625 28.5527C9.23176 28.6023 10.0156 28.6025 11.1553 28.6025H17.8369C18.9766 28.6025 19.7604 28.6023 20.3672 28.5527C20.9595 28.5043 21.2784 28.4152 21.5088 28.2979C22.0354 28.0294 22.4641 27.6009 22.7324 27.0742C22.8497 26.8438 22.9379 26.5248 22.9863 25.9326C23.0359 25.3259 23.0371 24.542 23.0371 23.4023V16.7207C23.0371 15.581 23.0359 14.7972 22.9863 14.1904C22.9379 13.5981 22.8498 13.2792 22.7324 13.0488C22.464 12.5222 22.0354 12.0936 21.5088 11.8252C21.2784 11.7078 20.9595 11.6197 20.3672 11.5713C19.7604 11.5217 18.9766 11.5205 17.8369 11.5205H11.1553ZM16.7207 5.9541C15.5809 5.9541 14.7972 5.95531 14.1904 6.00488C13.5981 6.05332 13.2792 6.14142 13.0488 6.25879C12.5222 6.52719 12.0936 6.95582 11.8252 7.48242C11.7079 7.71279 11.6187 8.03182 11.5703 8.62402C11.5578 8.77709 11.5495 8.94167 11.543 9.12012H17.8369C18.9371 9.12012 19.8354 9.1193 20.5625 9.17871C21.3034 9.23929 21.9727 9.36909 22.5977 9.6875C23.576 10.186 24.3716 10.9816 24.8701 11.96C25.1885 12.5849 25.3183 13.2542 25.3789 13.9951C25.4383 14.7223 25.4375 15.6205 25.4375 16.7207V23.0137C25.6157 23.0071 25.7798 22.9988 25.9326 22.9863C26.525 22.9379 26.8438 22.8488 27.0742 22.7314C27.6009 22.463 28.0294 22.0344 28.2979 21.5078C28.4152 21.2774 28.5033 20.9585 28.5518 20.3662C28.6013 19.7595 28.6025 18.9756 28.6025 17.8359V11.1543C28.6025 10.0146 28.6013 9.23076 28.5518 8.62402C28.5033 8.03175 28.4152 7.71279 28.2979 7.48242C28.0294 6.95576 27.6009 6.52718 27.0742 6.25879C26.8438 6.14143 26.525 6.05331 25.9326 6.00488C25.3258 5.95532 24.5421 5.9541 23.4023 5.9541H16.7207Z',
          },
        ]],
      },
      'dsw-icon-branch-outline-regular': {
        tag: 'message-fork',
        attrs: { viewBox: '1.5 1.5 21 21', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
        nodes: [
          ['path', { d: 'M4.94116 11.2943H12.3361L18.7059 4.58838' }],
          ['path', { d: 'M14.1177 4.23535H19.0589V9.17653' }],
          ['path', { d: 'M13.4117 14.1177L19.0588 19.7647' }],
          ['path', { d: 'M19.0589 14.8235V19.7647H14.1177' }],
        ],
      },
      'dsw-icon-database-outline-regular': {
        tag: 'turn-credits',
        attrs: { viewBox: '-0.5 -0.5 26 26', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
        nodes: [
          ['ellipse', { cx: '9', cy: '6.5', rx: '6', ry: '2.5' }],
          ['path', { d: 'M3 6.5v9c0 1.38 2.69 2.5 6 2.5' }],
          ['path', { d: 'M3 11c0 1.38 2.69 2.5 6 2.5' }],
          ['path', { d: 'M15 6.5v3' }],
          ['circle', { cx: '16.5', cy: '15.5', r: '5.5' }],
          ['path', { d: 'M17.4 12.4 15 15.9h3l-2.4 3.5' }],
        ],
      },
    };
    const icon = (name, size = 18) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: name === 'more' ? 3.2 : 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
    }, h('path', { d: paths[name] }));
    const svgPath = (d, size = 14, strokeWidth = 1.5, className) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round', className, 'aria-hidden': true,
    }, h('path', { d }));
    const creditsIcon = className => h('svg', {
      width: 16, height: 16, viewBox: '-0.5 -0.5 26 26', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', className, 'aria-hidden': true,
    },
      h('ellipse', { cx: '9', cy: '6.5', rx: '6', ry: '2.5' }),
      h('path', { d: 'M3 6.5v9c0 1.38 2.69 2.5 6 2.5' }),
      h('path', { d: 'M3 11c0 1.38 2.69 2.5 6 2.5' }),
      h('path', { d: 'M15 6.5v3' }),
      h('circle', { cx: '16.5', cy: '15.5', r: '5.5' }),
      h('path', { d: 'M17.4 12.4 15 15.9h3l-2.4 3.5' }),
    );
    const uiPaths = {
      balanced: 'M14 2 4 14h7l-1 8 10-12h-7l1-8Z',
      speaker: 'M19.114 5.636a9 9 0 0 1 0 12.728M16.463 8.288a5.25 5.25 0 0 1 0 7.424M6.75 8.25l4.72-4.72a.75.75 0 0 1 1.28.53v15.88a.75.75 0 0 1-1.28.53l-4.72-4.72H4.51c-.88 0-1.704-.507-1.938-1.354A9.009 9.009 0 0 1 2.25 12c0-.83.112-1.633.322-2.396C2.806 8.756 3.63 8.25 4.51 8.25H6.75Z',
      stop: 'M5.25 7.5A2.25 2.25 0 0 1 7.5 5.25h9a2.25 2.25 0 0 1 2.25 2.25v9a2.25 2.25 0 0 1-2.25 2.25h-9a2.25 2.25 0 0 1-2.25-2.25v-9Z',
      clock: 'M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
      info: 'm11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z',
      external: 'M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25',
      duplicate: 'M15.75 17.25v3.375c0 .621-.504 1.125-1.125 1.125h-9.75a1.125 1.125 0 0 1-1.125-1.125V7.875c0-.621.504-1.125 1.125-1.125H6.75a9.06 9.06 0 0 1 1.5.124m7.5 10.376h3.375c.621 0 1.125-.504 1.125-1.125V11.25c0-4.46-3.243-8.161-7.5-8.876a9.06 9.06 0 0 0-1.5-.124H9.375c-.621 0-1.125.504-1.125 1.125v3.5m7.5 10.375H9.375a1.125 1.125 0 0 1-1.125-1.125v-9.25m12 6.625v-1.875a3.375 3.375 0 0 0-3.375-3.375h-1.5a1.125 1.125 0 0 1-1.125-1.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H9.75',
      check: 'm4.5 12.75 6 6 9-13.5',
    };
    const pad2 = value => String(value).padStart(2, '0');
    const formatFullDate = timestamp => {
      const date = new Date(timestamp);
      if (!Number.isFinite(date.getTime())) return '';
      return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
    };
    const formatShortDate = timestamp => {
      const date = new Date(timestamp);
      if (!Number.isFinite(date.getTime())) return '';
      if (date.getFullYear() !== new Date().getFullYear()) return formatFullDate(timestamp);
      return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
    };
    const collectTailText = blocks => (Array.isArray(blocks)
      ? blocks.filter(block => block?.kind === 'text' && typeof block.text === 'string').map(block => block.text).join('')
      : '');
    const locateTail = (timeline, messageId) => {
      if (!timeline || !messageId) return { tail: null, pos: -1, total: 0 };
      const order = Array.isArray(timeline.turnOrder) ? timeline.turnOrder : [];
      const turns = timeline.turns;
      if (!turns || typeof turns.get !== 'function') return { tail: null, pos: -1, total: 0 };
      const closed = [];
      let found = null;
      let pos = -1;
      for (const turnId of order) {
        const tail = turns.get(turnId)?.data?.get?.('turn-tail');
        if (!tail || !tail.closing) continue;
        if (tail.closing.finalNode?.messageId === messageId) {
          found = tail;
          pos = closed.length;
        }
        closed.push(tail);
      }
      return { tail: found, pos, total: closed.length };
    };
    const matchTurnMeta = (footer, tail, pos, total) => {
      const turns = Array.isArray(footer?.turns) ? footer.turns : [];
      if (!turns.length || !tail) return null;
      const closingTime = typeof tail.closing?.time === 'number' ? tail.closing.time : null;
      const endTime = typeof tail.time === 'number' ? tail.time : null;
      const deltaOf = meta => {
        if (typeof meta?.timestamp !== 'number') return Number.POSITIVE_INFINITY;
        let best = Number.POSITIVE_INFINITY;
        if (closingTime !== null) best = Math.min(best, Math.abs(meta.timestamp - closingTime));
        if (endTime !== null) best = Math.min(best, Math.abs(meta.timestamp - endTime));
        return best;
      };
      const alignedIdx = pos >= 0 && total > 0 ? turns.length - (total - pos) : -1;
      const aligned = alignedIdx >= 0 && alignedIdx < turns.length ? turns[alignedIdx] : null;
      if (aligned && (deltaOf(aligned) <= 60_000 || (closingTime === null && endTime === null))) return aligned;
      let bestMeta = null;
      let bestDelta = 30_000;
      for (const candidate of turns) {
        const delta = deltaOf(candidate);
        if (delta <= bestDelta) {
          bestDelta = delta;
          bestMeta = candidate;
        }
      }
      return bestMeta ?? aligned;
    };
    const isSpeechActive = status => status === 'playing' || status === 'paused' || status === 'loading';
    const css = `
      .lob-shell { color:var(--dsw-alias-label-primary); font-size:14px; line-height:1.45; }
      .lob-shell button { appearance:none; cursor:pointer; font:inherit; text-align:left; color:inherit; background:none; border:0; padding:0; }
      .lob-shell button:focus-visible,.lob-shell input:focus-visible { outline:2px solid #5084e9; outline-offset:-2px; }
      .lob-shell svg { flex-shrink:0; }
      .lob-file-reader { display:flex; flex-direction:column; flex:1; min-width:0; min-height:0; height:100%; color:var(--lob-text); }
      .lob-file-pager { display:contents; }
      .lob-file-pager a[download] { display:none; }
      .lob-reader-bar { display:flex; align-items:center; justify-content:space-between; padding:6px 14px; gap:8px; font-size:12px; color:var(--lob-muted); border-bottom:1px solid var(--lob-line); }
      .lob-reader-bar button { border:0; color:var(--lob-text); background:var(--lob-shelf); border-radius:6px; padding:3px 8px; cursor:pointer; font:inherit; }
      .lob-reader-body { flex:1; overflow:auto; padding:14px 16px; overflow-wrap:anywhere; user-select:text; }
      .lob-reader-body > pre { white-space:pre-wrap; margin:0; font:13px/1.6 ui-monospace,monospace; }
      /* The host already owns navigation. Hide DSH's sidebar column and span its
         unused grid track unconditionally (not only under [data-sidebar-collapsed]),
         leaving the live rightbar, splitter, overlay and all conversation slots intact. */
      :has(> [data-rightbar-col]) > :has(> [data-slot="sidebar"]),
      [data-sidebar-collapsed] > :has(> [data-slot="sidebar"]),
      [data-side="sidebar"], [data-shell-leading], [data-sidebar-mask],
      [data-mobile-nav="toggle"], [data-mobile-nav="files"], [data-mobile-nav="fab"] { display:none !important; }
      :has(> [data-rightbar-col]) > :has([data-slot="main"]),
      [data-sidebar-collapsed] > :has([data-slot="main"]) { grid-column:1 / 3 !important; }
      :has(> [data-rightbar-col]),
      [data-sidebar-collapsed] { --dsh-frame-leading-clearance:0px !important; }
      body { --lob-text:#1b1b1b; --lob-muted:#808080; --lob-card:#fff; --lob-shelf:#f5f5f5; --lob-line:rgb(0 0 0 / .07); --lob-accent:#5084e9; --lob-warn:#d97706; --lob-ok:#10b981; --lob-inset:0px; }
      body[data-ds-dark-theme] { --lob-text:var(--dsw-alias-label-primary); --lob-muted:var(--dsw-alias-label-secondary); --lob-card:var(--dsw-specific-input-major); --lob-shelf:var(--dsw-alias-interactive-bg-hover); --lob-line:rgb(255 255 255 / .12); --lob-accent:#6ea1ff; --lob-warn:#f59e0b; --lob-ok:#34d399; }
      body[data-lob-collapsed] { --lob-inset:74px; }
      body[data-lob-mac][data-lob-collapsed] { --lob-inset:150px; }
      .lob-leading { position:fixed; left:calc(var(--lob-inset) - 64px); top:9px; display:flex; pointer-events:auto; -webkit-app-region:no-drag; app-region:no-drag; }
      .lob-leading * { -webkit-app-region:no-drag; app-region:no-drag; }
      .lob-leading button, .lob-preview { display:grid; place-items:center; width:32px; height:32px; color:var(--lob-muted); border-radius:8px; }
      .lob-leading button:hover, .lob-preview:hover { background:var(--lob-shelf); color:var(--lob-text); }
      [data-slot="main.conversation"] > [data-phase] { container:lob-conversation / inline-size; }
      [data-slot="conversation.header"] > header {
        min-height:48px; align-items:center; padding:0 16px 0 calc(16px + var(--lob-inset));
        border:0; color:var(--lob-text); -webkit-app-region:drag; app-region:drag;
      }
      [data-slot="conversation.header"] :is(button,a,nav,input,[role],[contenteditable]),
      [data-slot="conversation.header"] :is(button,a,nav,input,[role],[contenteditable]) * { -webkit-app-region:no-drag; app-region:no-drag; }
      [data-slot="conversation.session.header"] > div:first-child { padding-left:0 !important; }
      [data-slot="conversation.session.header"] nav { margin-left:-8px; }
      [data-slot="conversation.session.header"] nav span { color:var(--lob-text); font-size:15px; font-weight:500; }
      [data-slot="conversation.session.header"] > div:has(> [role="tablist"]) { align-items:center; gap:2px; }
      [data-slot="conversation.session.header"] > div:has(> [role="tablist"]) button[aria-haspopup="menu"] {
        margin-top:0; width:28px; height:28px; border-radius:8px; padding:0; color:var(--lob-muted);
      }
      [data-slot="conversation.session.header"] > div:has(> [role="tablist"]) button[aria-haspopup="menu"]:is(:hover,[aria-expanded="true"]) {
        color:var(--lob-text); background:var(--lob-shelf);
      }
      [data-slot="conversation.session.header"] > div:has(> [role="tablist"]) button[aria-haspopup="menu"] svg { display:none; }
      [data-slot="conversation.session.header"] > div:has(> [role="tablist"]) button[aria-haspopup="menu"]::before {
        content:''; display:block; width:6px; height:6px;
        border-right:1.5px solid currentColor; border-bottom:1.5px solid currentColor;
        border-bottom-right-radius:1px; transform:translateY(-1.5px) rotate(45deg);
      }
      [data-slot="conversation.session.header"] div:has(> [data-slot="conversation.session.header.utilities"]) { margin-left:8px; gap:4px; }
      [data-slot="conversation.session.header"] [data-context-menu-trigger] { display:none !important; }
      [data-slot="conversation.session.header"] [data-session-panel-toggle] { height:32px; min-width:32px; border-radius:8px; color:var(--lob-muted); }
      [data-slot="conversation.session.header"] [data-session-panel-toggle]:not([aria-disabled="true"]):is(:hover,[aria-expanded="true"]) {
        color:var(--lob-text); background:var(--lob-shelf);
      }
      [data-slot="conversation.session.header"] [data-session-panel-toggle] > span:first-child:not([data-collapsed]) > span { padding-inline:8px; }
      [data-slot="conversation.session.header"] [data-conversation-header-corner] { margin-left:4px; margin-right:0; }
      .lob-preview { background:none; border:0; padding:0; cursor:pointer; }
      /* Don't paint a dock sliding across the shrinking conversation during
         an Artifact handoff. Floating plugin windows keep their own layout. */
      body[data-lob-artifacts-open] [data-sidebar-right-panel] :is([data-dockkit-host="dock"],[data-dockkit-divider],[data-dockkit-empty]) {
        visibility:hidden !important; transition:none !important;
      }
      /* The trusted editor and controls live outside this WebContentsView.
         A narrow plugin pane occupies the remaining width without a clipped chat column. */
      @media (max-width:759px) {
        body[data-lob-beside] [data-sidebar-right-panel][data-sidebar-right-open] {
          width:100vw !important; max-width:100vw !important; --dsh-sidebar-right-panel-width:100vw !important;
        }
        body[data-lob-beside] [data-sidebar-right-open] [data-dockkit-host="dock"] {
          transition:none !important; transform:none !important;
        }
      }
      @container lob-conversation (min-width:640px) {
        [data-slot="conversation.header"] > header:has([role="tablist"]) { grid-template-columns:auto minmax(0,1fr) auto auto auto; }
        [data-slot="conversation.session.header"]:has([role="tablist"]) > div:first-child { display:contents; }
        [data-slot="conversation.session.header"] > div:has(> [role="tablist"]) { grid-column:3; grid-row:1; width:clamp(168px,calc(100cqw - 440px - var(--lob-inset)),528px); justify-content:flex-end; margin:0; padding:0; }
        [data-slot="conversation.session.header"] [role="tablist"] { gap:3px; align-items:center; }
        [data-slot="conversation.session.header"] [role="tab"] { margin:0; min-height:28px; padding:5px 9px; border-radius:8px; color:var(--lob-muted); }
        [data-slot="conversation.session.header"] [role="tab"]:is(:hover,[aria-selected=true]) { color:var(--lob-text); background:var(--lob-shelf); }
        [data-slot="conversation.session.header"] [role="tab"]::after { display:none; }
      }

      /* Keep DSH's user-adjustable transcript width, editor, slash commands and
         tool pickers. Scope all composer styling to the main conversation. */
      [data-slot="main.conversation"] [style*="--dsh-conversation-column-width"] {
        --dsh-chat-content-width-resolved:var(--dsh-chat-user-width,760px);
        --dsh-composer-card-max-width:var(--dsh-chat-content-width-resolved);
        --dsh-content-font-size:15px;
      }
      [data-slot="main.conversation"] [data-conversation-scroll] { margin-right:0; scrollbar-gutter:auto; }
      /* The turn rail changes the active tick as the reader scrolls. Keep its
         size animation, but switch color once to avoid repainting every frame. */
      @media (prefers-reduced-motion:no-preference) {
        [data-plugin="@deepseek-ai/dsh-client-ui-chat"] > div > div > nav[aria-label] button[data-index]::before {
          transition-property:transform;
        }
      }
      [data-chat-flow] [data-message-bubble] { background:var(--lob-shelf); color:var(--lob-text); border-radius:16px; padding:11px 16px; corner-shape:round; }
      /* Keep scrollHeight stable when DSH releases or resumes tail following. */
      [data-conversation-overscroll] > div:has(> [data-chat-flow]) { padding-top:20px; }
      .lob-file-list { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; white-space:normal; }
      .lob-file-list[data-files-only] { margin-top:0; }
      .lob-file-list .lob-file {
        display:flex; width:200px; max-width:100%; min-width:0; height:52px; align-items:center; gap:10px;
        padding:0 10px; border:1px solid var(--lob-line); border-radius:12px; background:var(--lob-card);
        color:var(--lob-text); text-align:left; box-shadow:0 1px 2px rgb(0 0 0 / .06);
      }
      .lob-file-list button.lob-file { cursor:pointer; }
      .lob-file-list:not(.lob-documents) button.lob-file:is(:hover,:focus-visible) { border-color:var(--lob-accent); }
      .lob-file-icon { display:grid; place-items:center; width:36px; height:36px; flex-shrink:0; border-radius:8px; background:var(--lob-line); }
      .lob-file-info { min-width:0; font-size:13px; font-weight:500; line-height:16px; }
      .lob-file-info > * { display:block; text-overflow:ellipsis; overflow:hidden; white-space:nowrap; }
      .lob-file-info small { font-size:11px; font-weight:400; margin-top:2px; color:var(--lob-muted); }
      .lob-documents .lob-file {
        width:100%; height:68px; gap:14px; padding:12px 14px; border-radius:16px;
        border-color:color-mix(in srgb, var(--lob-text) 8%, transparent);
        box-shadow:0 1px 2px rgb(0 0 0 / .035);
        transition:background-color 140ms ease,border-color 140ms ease,box-shadow 160ms ease;
      }
      .lob-documents[data-multiple] .lob-file {
        flex:1 1 calc(50% - 4px); min-width:min(100%, 244px); height:60px; gap:10px;
      }
      .lob-documents .lob-more-files {
        display:flex; justify-content:center; align-items:center; gap:4px; flex-basis:100%; padding:4px 0;
        color:var(--lob-muted); background:transparent; border:0; border-radius:8px; font-size:13px; cursor:pointer;
      }
      .lob-documents .lob-more-files:hover { color:var(--lob-text); }
      .lob-documents button.lob-file:hover {
        background-color:color-mix(in srgb, var(--lob-shelf) 36%, var(--lob-card));
        border-color:color-mix(in srgb, var(--lob-text) 13%, transparent);
        box-shadow:0 2px 8px rgb(0 0 0 / .055);
      }
      body[data-ds-dark-theme] .lob-documents .lob-file {
        border-color:rgb(255 255 255 / .09);
        background-color:color-mix(in srgb, var(--lob-card) 88%, var(--lob-background, var(--dsw-alias-bg-base, #0f1117)));
        box-shadow:0 1px 3px rgb(0 0 0 / .24);
      }
      body[data-ds-dark-theme] .lob-documents button.lob-file:hover {
        border-color:rgb(255 255 255 / .15);
        background-color:var(--lob-shelf);
        box-shadow:0 4px 12px rgb(0 0 0 / .32);
      }
      .lob-documents button.lob-file:focus-visible {
        outline:2px solid color-mix(in srgb, var(--lob-accent) 50%, transparent);
        outline-offset:-2px;
      }
      .lob-documents .lob-file-icon {
        box-sizing:border-box; width:42px; height:42px; border-radius:12px;
        border:1px solid color-mix(in srgb, var(--lob-text) 5.5%, transparent);
        background-color:color-mix(in srgb, var(--lob-shelf) 76%, var(--lob-card));
      }
      body[data-ds-dark-theme] .lob-documents .lob-file-icon {
        border-color:rgb(255 255 255 / .08);
        background-color:rgb(255 255 255 / .06);
      }
      .lob-documents .lob-file-info { flex:1; font-size:14px; line-height:18px; }
      .lob-documents .lob-file-info small { font-size:12px; }
      .lob-documents .lob-doc-hover { display:none; }
      .lob-documents button.lob-file:hover .lob-doc-meta { display:none; }
      .lob-documents button.lob-file:hover .lob-doc-hover { display:block; }
      .lob-documents button > svg { color:var(--lob-muted); flex-shrink:0; }
      [data-chat-flow-kind="user"]:not(:hover,:focus-within) [data-clock="start"] { opacity:0; }
      [data-chat-flow] [data-clock] > button { width:26px; height:26px; padding:0; border-radius:6px; color:var(--lob-muted); }
      [data-chat-flow] [data-clock] > button:not([data-unavailable]):hover { background:var(--lob-shelf); color:var(--lob-text); }
      [data-chat-flow] [data-clock] > button svg { width:14px; height:14px; }
      [data-turn-tail] [data-clock="end"] {
        container-type:inline-size; display:flex; align-items:center; gap:0; margin:4px 0 0; padding:0;
        height:auto; min-height:28px; width:100%; min-width:0; opacity:1 !important;
        font-size:12px; font-weight:400; line-height:20px; color:var(--lob-muted); white-space:nowrap; user-select:none;
      }
      [data-turn-tail] [data-clock="end"] > span:last-child:not([data-slot]) { display:none !important; }
      [data-turn-tail] [data-clock="end"] > button:has([data-icon="dsw-icon-branch-outline-regular"]) { order:2; }
      [data-turn-tail] [data-clock="end"] > button:first-child { order:3; }
      [data-turn-tail] [data-clock="end"] > button:first-child:has([data-icon="dsw-icon-check-outline-regular"]) { color:var(--lob-ok); }
      [data-turn-tail] [data-clock="end"] [data-slot="conversation.chat.assistant-actions"] > [data-slot-item] > :not(.lob-turn-meta):not(.lob-tts-btn) { order:5; }
      .lob-turn-meta { order:1; display:inline-flex; align-items:center; gap:12px; min-width:0; margin-right:6px; color:var(--lob-muted); }
      .lob-meta-date { flex-shrink:0; font-variant-numeric:tabular-nums; }
      .lob-meta-short-date { display:none; }
      @container (max-width:459px) {
        .lob-meta-full-date { display:none; }
        .lob-meta-short-date { display:inline; }
      }
      .lob-meta-model { display:inline-flex; align-items:center; gap:4px; min-width:0; overflow:hidden; }
      .lob-meta-model-pair { display:flex; min-width:0; }
      .lob-meta-model-fixed { flex-shrink:0; }
      .lob-meta-model-trunc { min-width:0; overflow:hidden; text-overflow:ellipsis; }
      .lob-credits-pending { display:inline-flex; align-items:center; gap:4px; height:28px; margin-inline:-4px; padding-inline:4px; white-space:nowrap; color:var(--lob-muted); }
      .lob-credits-chip {
        appearance:none; border:0; background:transparent; cursor:pointer; font:inherit; color:var(--lob-muted);
        display:inline-flex; align-items:center; gap:4px; height:28px; margin-inline:-8px; padding-inline:8px;
        border-radius:8px; white-space:nowrap; font-variant-numeric:tabular-nums; transition:background .15s,color .15s;
      }
      .lob-credits-chip:hover, .lob-credits-chip[aria-expanded="true"] { background:var(--lob-shelf); color:var(--lob-text); }
      .lob-credits-chip[data-failed] { color:var(--lob-warn); opacity:.85; }
      .lob-credits-chip[data-failed]:hover, .lob-credits-chip[data-failed][aria-expanded="true"] { opacity:1; color:var(--lob-warn); background:var(--lob-shelf); }
      .lob-credits-chip:focus-visible, .lob-tts-btn:focus-visible { outline:2px solid var(--lob-accent); outline-offset:-2px; }
      .lob-tts-btn {
        order:4; appearance:none; border:0; background:transparent; cursor:pointer; padding:0;
        display:inline-flex; align-items:center; justify-content:center; width:26px; height:26px; flex-shrink:0;
        border-radius:6px; color:var(--lob-muted); transition:background .15s,color .15s;
      }
      .lob-tts-btn:hover { background:var(--lob-shelf); color:var(--lob-text); }
      .lob-tts-btn[data-active] { color:var(--lob-text); }
      .lob-tts-btn svg { width:14px; height:14px; flex-shrink:0; }
      .lob-spin { width:14px; height:14px; border-radius:9999px; border:1.5px solid currentColor; border-top-color:transparent; animation:lob-spin .8s linear infinite; }
      .lob-pulse { animation:lob-pulse 1.5s ease-in-out infinite; }
      @keyframes lob-spin { to { transform:rotate(360deg); } }
      @keyframes lob-pulse { 0%,100% { opacity:1; } 50% { opacity:.45; } }
      .lob-credits-popover {
        position:fixed; z-index:120; display:flex; flex-direction:column; overflow:hidden;
        border-radius:12px; border:1px solid var(--lob-line); background:var(--lob-card);
        color:var(--lob-text); font-size:12px; font-weight:400; line-height:20px;
        box-shadow:0 12px 32px rgb(0 0 0 / .14),0 2px 8px rgb(0 0 0 / .08);
      }
      .lob-credits-popover:focus { outline:none; }
      .lob-credits-body { min-height:0; overflow-y:auto; overscroll-behavior:contain; padding:12px; }
      .lob-credits-head { display:flex; align-items:center; justify-content:space-between; gap:8px; color:var(--lob-muted); }
      .lob-credits-title { font-weight:500; }
      .lob-credits-badge { display:inline-flex; align-items:center; gap:4px; white-space:nowrap; border-radius:9999px; background:var(--lob-shelf); padding:2px 8px; font-size:11px; }
      .lob-credits-total { display:flex; align-items:baseline; gap:4px; margin:4px 0 8px; }
      .lob-credits-total-val { font-size:26px; font-weight:600; line-height:1.2; letter-spacing:-.02em; font-variant-numeric:tabular-nums; }
      .lob-credits-total-unit { color:var(--lob-muted); }
      .lob-credits-bars { display:flex; height:3px; width:100%; gap:2px; overflow:hidden; border-radius:9999px; margin-bottom:8px; }
      .lob-credits-bar { height:100%; min-width:3px; border-radius:9999px; flex-basis:0; }
      .lob-credits-models { display:flex; flex-direction:column; gap:8px; }
      .lob-credits-model { display:flex; align-items:baseline; gap:6px; }
      .lob-credits-dot { width:6px; height:6px; border-radius:9999px; flex-shrink:0; align-self:flex-start; margin-top:8px; }
      .lob-credits-model-main { min-width:0; flex:1; }
      .lob-credits-row { display:flex; align-items:baseline; justify-content:space-between; gap:8px; }
      .lob-credits-strong { font-weight:500; }
      .lob-credits-num { flex-shrink:0; font-variant-numeric:tabular-nums; }
      .lob-credits-model-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--lob-muted); }
      .lob-credits-tokens { margin-top:6px; border-left:1px solid var(--lob-line); padding-left:8px; color:var(--lob-muted); }
      .lob-credits-note { margin-top:10px; display:flex; align-items:flex-start; gap:6px; color:var(--lob-muted); }
      .lob-credits-note svg { margin-top:3px; flex-shrink:0; }
      .lob-credits-warn { margin-top:8px; color:var(--lob-warn); }
      .lob-credits-status-row { margin-top:10px; display:flex; align-items:center; justify-content:space-between; gap:8px; color:var(--lob-muted); }
      .lob-credits-status-row[data-warn] { color:var(--lob-warn); }
      .lob-credits-link-btn {
        appearance:none; border:0; background:transparent; cursor:pointer; font:inherit;
        border-radius:6px; padding:2px 6px; font-weight:500; color:var(--lob-accent); flex-shrink:0;
      }
      .lob-credits-link-btn:hover { background:var(--lob-shelf); }
      .lob-credits-foot {
        display:flex; flex-shrink:0; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px;
        border-top:1px solid var(--lob-line); padding:6px 12px;
      }
      .lob-credits-foot button {
        appearance:none; border:0; background:transparent; cursor:pointer; font:inherit;
        display:inline-flex; align-items:center; gap:6px; border-radius:6px; padding:4px 0;
      }
      .lob-credits-foot-copy { color:var(--lob-muted); }
      .lob-credits-foot-copy:hover { color:var(--lob-text); }
      .lob-credits-foot-details { font-weight:500; color:var(--lob-accent); }
      .lob-credits-foot-details:hover:not(:disabled) { opacity:.8; }
      .lob-credits-foot-details:disabled { opacity:.4; cursor:default; }
      [data-chat-flow-kind] [data-text-interaction-source] { font-size:15px; color:var(--lob-text); }
      /* Omit only the inert timing strip on a plain answer. Tool steps, active
         turns, errors and expandable processes still belong to the native view. */
      [data-chat-flow-kind="turn-process"]:has([data-turn-process-messages="0"][data-turn-process-tool-calls="0"][data-turn-process-subagents="0"]:disabled):has(+ [data-chat-flow-kind="assistant-step"]) { display:none; }
      [data-slot="conversation.input.left"] [role="note"]:has([data-icon="dsw-icon-agent-preset-outline-regular"]) { display:none; }
      [data-composer-card] button[aria-haspopup="listbox"]:not(:hover) { background:transparent; color:var(--lob-muted); }
      [data-slot="conversation.composer.bar"] [data-composer-card] {
        border-radius:24px; background:var(--lob-card); font-size:15px; color:var(--lob-text); padding-top:8px;
        gap:8px; box-shadow:inset 0 0 0 1px var(--lob-line),0 3px 16px rgb(0 0 0 / .045),0 1px 2px rgb(0 0 0 / .03);
      }
      [data-slot="conversation.composer.bar"] [data-composer-input] { padding-left:17px; }
      [data-slot="conversation.composer.bar"] [data-composer-placeholder] { left:17px; color:var(--lob-muted); opacity:.75; }
      [data-composer-card] > :has(> button[aria-busy]) { padding:2px 16px 10px; }
      [data-composer-card] > div > :has(> button[aria-haspopup="listbox"]) { gap:6px; }
      [data-slot="conversation.composer.bar"] [data-slot="conversation.input.permission"] button { font-weight:400; color:var(--lob-muted); }
      .lob-cards button, [data-phase="hero"] div:has(> [data-slot="conversation.hero.workspace"]), [data-slot="conversation.composer.bar"] [data-composer-card] { corner-shape:round; }
      [data-composer-card] button[aria-busy] {
        width:28px; height:28px; background:var(--lob-text); color:var(--lob-card);
      }
      [data-composer-card] button[aria-busy]:disabled { opacity:.18; }
      [data-phase="active"] [data-slot="conversation.composer.bar"] > div { padding-bottom:6px; }

      /* Keep contributions to the dock and composer slots alive. Hide only the editor. */
      body[data-lob-product-input] [data-slot="conversation.composer.bar"] > div:has([data-composer-input]) { display:none !important; }

      /* Unify the workspace and agent row with the editor as on the LobsterAI home. */
      [data-phase="hero"] [data-slot="conversation.composer"] div:has(> [data-slot="conversation.composer.bar"]) { gap:0; padding-bottom:24px; }
      [data-phase="hero"] div:has(> [data-slot="conversation.hero.workspace"]) {
        margin:0 16px -24px; padding:7px 14px 31px; border-radius:24px 24px 0 0;
        background:var(--lob-shelf); box-shadow:inset 0 0 0 1px var(--lob-line),0 -2px 12px rgb(0 0 0 / .025);
      }
      [data-phase="hero"] div:has(> [data-slot="conversation.hero.workspace"]) button { color:var(--lob-muted); font-size:13px; }
      [data-phase="hero"] [data-slot="conversation.composer.bar"] [data-composer-card] { gap:14px; }
      [data-phase="hero"] [data-slot="conversation.composer.bar"] [data-composer-input] { min-height:56px; }
      [data-phase="hero"] div:has(> [data-slot="conversation.composer"] .lob-home) { margin-top:auto; }
      [data-phase="hero"] div:has(> [data-slot="conversation.composer.bar"]) > div:has(.lob-home) { padding:0 16px; }
      [data-phase="hero"] div:has(> span > [data-slot="conversation.hero.brand.mark"] .lob-home) + :empty { display:none; }
      span:has(> [data-slot="conversation.hero.brand.mark"] .lob-home) { width:100%; min-width:0; }
      span:has(> [data-slot="conversation.hero.brand.mark"] .lob-home) + span { display:none; }
      .lob-home { width:100%; min-width:0; padding:12px 0 clamp(32px,calc(33.333vh - 130px),320px); container-type:inline-size; }
      .lob-home strong { display:block; text-align:center; color:var(--lob-text); font:500 clamp(24px,4.6cqw,32px)/1.3 "Noto Serif CJK SC","Noto Serif SC","Songti SC",Georgia,serif; letter-spacing:-.015em; margin-bottom:30px; text-indent:.42em; -webkit-text-stroke:.3px; }
      .lob-cards { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:12px; }
      .lob-cards button { min-height:112px; color:var(--lob-text); border:1px solid var(--lob-line); border-radius:16px; font-size:14px; line-height:20px; display:flex; flex-direction:column; justify-content:space-between; gap:6px; padding:16px 14px; font-weight:500; box-shadow:0 2px 4px rgb(0 0 0 / .03); transition:background .15s,border-color .15s; }
      .lob-cards button:hover { background:var(--dsw-alias-interactive-bg-hover); border-color:var(--lob-color); }
      .lob-cards svg { color:var(--lob-color); }
      @container(max-width:559px) { .lob-cards { grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; } .lob-cards button { min-height:80px; padding:10px; } }
      @container(max-width:399px) { .lob-cards { grid-template-columns:repeat(2,minmax(0,1fr)); } }
      @media(max-height:640px) { .lob-home { padding:0 0 8px; } .lob-home strong { margin-bottom:10px; font-size:23px; } .lob-cards button { min-height:68px; padding:8px; } }
    `;

    function apply(ctx) {
      let labels = strings.zh;
      let initialized = false;
      let selection = 0;
      let lastHostSession;
      let catalog = {};
      let turnFooter = null;
      const changes = new Set();
      const rightbarChanges = new Set();
      const observe = fn => { changes.add(fn); return () => changes.delete(fn); };
      const observeRightbar = fn => { rightbarChanges.add(fn); return () => rightbarChanges.delete(fn); };
      const notifyRightbar = () => { rightbarChanges.forEach(fn => fn()); };
      const useCatalog = () => useSyncExternalStore(observe, () => catalog);
      const escapeAttr = value => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(value)
        : String(value).replace(/["\\]/g, '\\$&'));
      const isSessionRightbarExpanded = sessionId => {
        const activeId = ctx.sidebarRight?.mounted?.getSnapshot?.();
        if (sessionId) {
          if (activeId === sessionId) return Boolean(ctx.sidebarRight?.isExpanded?.());
          const panel = document.querySelector(
            `[data-sidebar-right-panel][data-sidebar-right-session="${escapeAttr(sessionId)}"][data-sidebar-right-open]`,
          );
          return Boolean(panel && typeof panel === 'object' && !panel.closest?.('[hidden]'));
        }
        if (lastHostSession && activeId && activeId !== lastHostSession) return false;
        return Boolean(ctx.sidebarRight?.isExpanded?.());
      };
      const useRightbarExpanded = sessionId => useSyncExternalStore(
        observeRightbar,
        () => isSessionRightbarExpanded(sessionId),
      );
      // A sidebar resize or a task change should not redraw every turn footer.
      const useLabels = () => useSyncExternalStore(observe, () => labels);
      let MarkdownText, FileTypeIcon;
      try { ({ MarkdownText, FileTypeIcon } = require('@deepseek-ai/dsh-client-ui-primitives/client')); }
      catch { /* Older clients still have the plain-text reader and a generic file icon. */ }
      // The real plugin's editor offers save even if its Host writes are
      // blocked. Its viewer registry lets us keep navigation and the file
      // tree, but mount a reader in the restricted preview only.
      ctx.inject?.(['betterSidebar'], scope => {
        const service = scope.betterSidebar;
        if (typeof service?.registerFileViewer !== 'function') return;

        function FileReaderView(props) {
          const copy = useLabels();
          const [source, setSource] = useState(false);
          const { path, content, largeFile } = props;
          // The plugin already implements bounded reads for over-limit files.
          if (largeFile) {
            const pager = service.getFileViewers?.().find(item => item.id === 'code');
            // Download URLs are outside the allowed, session-bound read API.
            if (pager?.component) return h('div', { className: 'lob-file-pager' },
              h(pager.component, { ...props, viewerId: pager.id }));
          }
          if (typeof content !== 'string') return h('div', { className: 'lob-file-reader' }, copy.noPreview);
          const markdown = MarkdownText && /\.(?:md|markdown|mdx)$/i.test(path) && content.length <= 262144;
          return h('section', { className: 'lob-file-reader', 'aria-label': copy.readOnly },
            h('div', { className: 'lob-reader-bar' }, h('span', null, copy.readOnly),
              markdown && h('button', { type: 'button', onClick: () => setSource(value => !value) },
                source ? copy.backToPreview : copy.showSource)),
            h('div', { className: 'lob-reader-body', tabIndex: 0, key: String(source) },
              markdown && !source
                ? h(MarkdownText, { text: content, omitHtml: true, labels: copy.markdown })
                : h('pre', null, content)));
        }

        return service.registerFileViewer({
          id: 'lobsterai-read-only', title: () => labels.readOnly, exts: [], priority: 100, fetchStrategy: 'fsRead',
          component: props => h(FileReaderView, { ...props, key: props.path }),
        });
      });
      const turnFooterChanges = new Set();
      const observeTurnFooter = fn => { turnFooterChanges.add(fn); return () => turnFooterChanges.delete(fn); };
      const useTurnFooter = () => useSyncExternalStore(observeTurnFooter, () => turnFooter);
      const emitTurnCommand = command => post({ type: channel.turnCommand, command });
      // Use the public inline text slot. Only the final, composer-generated
      // block is decorated. DSH keeps the complete event for history and copy.
      const attachmentKey = 'lobster-attachments';
      function FileCards({ node, interactive }) {
        const copy = useLabels();
        const files = useTurnFooter()?.files;
        const { nativeInput } = useCatalog();
        return h('span', { className: 'lob-file-list', 'data-files-only': node.start === 0 ? '' : undefined }, node.data.attachments.map(file => {
          const type = Array.isArray(files) && files.find(item =>
            item.name === file.name && item.isDirectory === file.isDirectory);
          const active = interactive && nativeInput === false && !!type;
          const shape = file.isDirectory
            ? 'M2 5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z'
            : 'M5 2h9l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 1-2z';
          return h(active ? 'button' : 'span', {
            key: file.path, className: 'lob-file',
            ...(active && { type: 'button', 'data-lob-attachment': file.path, title: file.path + '\n' + copy.revealFile,
              'aria-label': file.name + ' — ' + copy.revealFile }),
          },
            h('span', { className: 'lob-file-icon' }, h('svg', {
              viewBox: '0 0 24 24', width: 20, height: 20, 'aria-hidden': true, fill: type?.color || '#94a3b8',
            }, h('path', { d: shape }), !file.isDirectory && h('path', {
              d: 'M14 2v6h6M8 13h8m-8 3h6', stroke: '#fff', strokeWidth: 1.35, fill: 'none',
            }))),
            h('span', { className: 'lob-file-info' }, h('span', null, file.name),
              h('small', null, type?.label || (file.isDirectory ? copy.folder : copy.file))));
        }));
      }
      register('conversation.user.text.node', FileCards, { key: attachmentKey, priority: 100 });
      // Derive the card from this completed turn, including on history
      // remounts. The isolated preload handles activation just like a file link.
      // Match DSH's collapsed presented-files row for long deliveries.
      const collapsedFileCount = 4;
      function DocumentCards({ turn }) {
        const copy = useLabels();
        const blocks = turn.data.get('turn-tail')?.closing?.blocks;
        const files = useMemo(() => preview.documentLinks?.(collectTailText(blocks)), [blocks]);
        const [expanded, setExpanded] = useState(false);
        if (!files?.length) return null;
        const shown = expanded ? files : files.slice(0, collapsedFileCount);
        const cards = shown.map(file => {
          const folder = file.path.split(/[\\/]/u).at(-2);
          const label = copy.documents[file.format] || folder || copy.file;
          return h('button', {
            key: file.path, className: 'lob-file', type: 'button', title: file.path,
            'data-lob-document': file.format, 'aria-label': file.name + ' — ' + copy.openPreview,
          },
            h('span', { className: 'lob-file-icon', 'aria-hidden': true }, FileTypeIcon
              ? h(FileTypeIcon, { path: file.path, size: 24 }) : svgPath('M5 2h9l6 6v14H5zM14 2v6h6', 20)),
            h('span', { className: 'lob-file-info' }, h('span', null, file.name),
              h('small', { className: 'lob-doc-meta' }, label + ' · ' + file.format.toUpperCase()),
              h('small', { className: 'lob-doc-hover', 'aria-hidden': true }, copy.openPreview)),
            svgPath('M9 6l6 6-6 6', 16));
        });
        if (files.length > collapsedFileCount) {
          cards.push(h('button', {
            key: 'more', type: 'button', className: 'lob-more-files', 'aria-expanded': expanded,
            onClick: () => setExpanded(value => !value),
          }, expanded ? copy.fewerFiles : copy.moreFiles.replace('{count}', String(files.length - collapsedFileCount)),
          svgPath(expanded ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6')));
        }
        return h('div', {
          className: 'lob-file-list lob-documents', 'data-turn-card': '', 'data-multiple': files.length > 1 ? '' : undefined,
        }, cards);
      }
      register('conversation.chat.turnTail', DocumentCards, { id: 'lobster-documents' });
      // The Host receives the structured answer. Use the native text rule
      // to display its summary while leaving the original event intact.
      ctx.inject?.(['uiConversation'], scope => {
        scope.uiConversation?.userText?.register({
          id: attachmentKey, order: 10,
          match(text, from) {
            if (from >= text.length || !text.includes(': ')) return;
            const block = preview.userAttachmentBlock?.(text);
            if (!block || block.start < from) return;
            return { id: attachmentKey, start: block.start, end: text.length, data: { attachments: block.attachments } };
          },
        });
        scope.uiConversation?.userText?.register({
          id: 'lobster-view-answer', order: 0,
          match(text, from) {
            if (from !== 0 || !text.startsWith('{"kind":"answer_to_pending_view",')) return;
            let value;
            try { value = JSON.parse(text); } catch { return; }
            const card = value.views?.[0];
            const answer = value.answers?.[0];
            if (value.tool !== 'show_view' || !card?.id || answer?.id !== card.id || !answer.values) return;
            const find = node => node?.id === answer.action ? node : Array.isArray(node?.children)
              ? node.children.map(find).find(Boolean) : undefined;
            const node = find(card.view);
            if (!node) return;
            const values = answer.values;
            let summary = values.canceled ? labels.canceled : labels.submitted;
            if (typeof values.confirmed === 'boolean') {
              summary = values.confirmed ? node.confirmLabel ?? labels.confirmed : node.cancelLabel ?? labels.declined;
            } else if (Array.isArray(values.selected)) {
              summary = values.selected.join(', ');
            } else if (values.fields && Array.isArray(node.fields)) {
              const fields = node.fields.filter(field => !field.readOnly && values.fields[field.id])
                .map(field => [field.label ?? field.id, values.fields[field.id]].join(' '));
              if (fields.length) summary = fields.join(' · ');
            }
            const display = [card.title, summary].filter(Boolean).join(' · ');
            if (!display) return;
            return { id: 'text', start: 0, end: text.length, data: { text, display } };
          },
        });
      });
      const savedSymbols = new Map();
      const applyIcons = () => {
        if (typeof document.createElementNS !== 'function') return;
        for (const [id, spec] of Object.entries(iconOverrides)) {
          const symbol = document.querySelector?.(`svg[data-dsh-icon-sprite] #${id}`);
          if (!symbol || typeof symbol.setAttribute !== 'function' || typeof symbol.replaceChildren !== 'function') continue;
          if (symbol.getAttribute?.('data-lob-icon') === spec.tag) continue;
          if (!savedSymbols.has(id) && typeof symbol.cloneNode === 'function') savedSymbols.set(id, symbol.cloneNode(true));
          if (typeof symbol.removeAttribute === 'function') {
            for (const attr of ICON_ATTRS) symbol.removeAttribute(attr);
          }
          for (const [key, value] of Object.entries(spec.attrs)) symbol.setAttribute(key, value);
          symbol.setAttribute('data-lob-icon', spec.tag);
          symbol.replaceChildren(...spec.nodes.map(([tag, attrs]) => {
            const node = document.createElementNS(SVG_NS, tag);
            for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
            return node;
          }));
        }
      };
      const restoreIcons = () => {
        for (const [id, original] of savedSymbols) {
          const symbol = document.querySelector?.(`svg[data-dsh-icon-sprite] #${id}`);
          if (symbol && typeof symbol.replaceWith === 'function') symbol.replaceWith(original);
        }
        savedSymbols.clear();
      };
      // Keep this browser's palette local. Calling theme.setTheme would
      // persist a preference in the shared DSH Host.
      const paletteTokens = {
        background: ['--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--lob-background'],
        surface: ['--dsw-alias-bg-module-platform', '--dsw-specific-input-major', '--lob-card'],
        'surface-raised': ['--dsw-alias-interactive-bg-hover', '--lob-shelf'],
        'text-primary': ['--dsw-alias-label-primary', '--lob-text'],
        'text-secondary': ['--dsw-alias-label-secondary', '--lob-muted'],
        accent: ['--dsw-alias-state-business-primary', '--lob-accent'],
      };
      const applyAppearance = () => {
        applyIcons();
        if (typeof catalog.dark !== 'boolean') return;
        document.body.toggleAttribute('data-ds-dark-theme', catalog.dark);
        document.body.toggleAttribute('data-lob-collapsed', catalog.collapsed);
        document.body.toggleAttribute('data-lob-mac', catalog.mac);
        document.body.toggleAttribute('data-lob-product-input', catalog.nativeInput === false);
        document.body.toggleAttribute('data-lob-artifacts-open', catalog.artifactsOpen === true && !catalog.mixed);
        document.body.toggleAttribute('data-lob-beside', !!catalog.artifactsOpen && catalog.mixed === 'beside');
        document.documentElement.style.colorScheme = catalog.dark ? 'dark' : 'light';
        for (const [key, names] of Object.entries(paletteTokens)) {
          const color = catalog.palette?.[key];
          for (const name of names) {
            if (typeof color === 'string' && /^#[a-f\d]{6}$/i.test(color)) document.body.style?.setProperty(name, color);
            else document.body.style?.removeProperty?.(name);
          }
        }
      };
      ctx.on('theme/change', () => queueMicrotask(applyAppearance));
      const mounted = ctx.sidebarRight.mounted;
      // Observe the interaction elected by DSH's composer. Its native card
      // retains the waterfall, timeout and answer logic. Only forward identity.
      let syncQuestion = () => {};
      ctx.inject?.(['uiSession'], scope => {
        const pending = scope.uiSession.pendingInteractions;
        if (!pending?.subscribe) return;
        // A blocking card can reach the WebUI before the desktop adapter has
        // registered its local request. Re-advertise only that same live card.
        let retry;
        syncQuestion = () => {
          window.clearTimeout(retry);
          const sessionId = mounted.getSnapshot();
          if (!initialized || catalog.nativeInput !== false || !sessionId || sessionId !== lastHostSession) return;
          const current = pending.getSnapshot().get(sessionId);
          const question = current?.kind === 'question' && Array.isArray(current.questions)
            ? { ids: current.questions.map(item => item.id), callId: current.callId } : null;
          const announce = attempt => {
            if (!initialized || catalog.nativeInput !== false || sessionId !== lastHostSession
              || mounted.getSnapshot() !== sessionId || pending.getSnapshot().get(sessionId) !== current) return;
            post({ type: channel.interaction, sessionId, question });
            if (question && !question.callId && attempt < 2) {
              retry = window.setTimeout(() => announce(attempt + 1), attempt ? 400 : 100);
            }
          };
          announce(0);
        };
        const off = pending.subscribe(syncQuestion);
        syncQuestion();
        return () => {
          window.clearTimeout(retry);
          off();
          syncQuestion = () => {};
          if (lastHostSession) post({ type: channel.interaction, sessionId: lastHostSession, question: null });
        };
      });
      const create = () => {
        selection++;
        ctx.uiWorkspace.startSession(undefined, { whenDraftExists: 'keep', clearPreviousDraft: false });
      };
      const listed = id => ctx.sessions.list.getSnapshot().byId[id]?.id === id
        && !ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(id);
      const SessionOpenState = { Open: 'open', Error: 'error' };
      // The right pane publishes its selection before Chat has replayed history.
      // Check again after layout, when ResizeObserver has had a chance to fill
      // a short first page. Hidden Electron views throttle requestAnimationFrame
      // (up to ~1s on macOS) even with backgroundThrottling disabled, so race
      // rAF against a 16ms timer and subscribe to session/resize signals.
      const waitForTranscript = (id, isCurrent) => new Promise(resolve => {
        let done = false;
        let timer;
        let frame;
        let measurement;
        let unsubSession;
        let subscribedSession = null;
        const clearScheduled = () => {
          measurement?.disconnect();
          measurement = undefined;
          window.clearTimeout(timer);
          timer = undefined;
          if (frame !== undefined && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(frame);
          }
          frame = undefined;
        };
        const finish = value => {
          if (done) return;
          done = true;
          clearScheduled();
          window.removeEventListener?.('resize', onSignal);
          unsubSession?.();
          resolve(value);
        };
        const scheduleNext = () => {
          if (done || timer !== undefined || frame !== undefined) return;
          let fired = false;
          const run = () => {
            if (fired || done) return;
            fired = true;
            clearScheduled();
            check(false);
          };
          timer = window.setTimeout(run, 16);
          if (typeof window.requestAnimationFrame === 'function') {
            frame = window.requestAnimationFrame(run);
          }
        };
        const onSignal = () => {
          if (done) return;
          clearScheduled();
          check(false);
        };
        const afterMeasure = () => {
          clearScheduled();
          timer = window.setTimeout(() => {
            timer = undefined;
            check(true);
          }, 0);
        };
        const ensureSessionSub = session => {
          if (session === subscribedSession) return;
          unsubSession?.();
          unsubSession = undefined;
          subscribedSession = session;
          if (typeof session?.subscribe === 'function') {
            unsubSession = session.subscribe(onSignal);
          }
        };
        const check = afterLayout => {
          if (done) return;
          if (!isCurrent()) return finish(false);
          const session = mounted.getSnapshot() === id ? ctx.sessions.binding(id)?.session : null;
          ensureSessionSub(session);
          const state = session?.getSnapshot?.() ?? null;
          if (state?.openState === SessionOpenState.Error) return finish(false);
          if (state?.openState !== SessionOpenState.Open || state.loadingOlder || !window.innerWidth || !window.innerHeight) {
            scheduleNext();
          } else if (afterLayout) {
            finish(true);
          } else {
            // DSH starts the short-page fill from ResizeObserver, after rAF.
            // A timer can win before either runs. Wait for that same layout
            // pass only when the first page could need filling.
            const viewport = state.hasMore && document.querySelector('[data-slot="main.conversation"] [data-conversation-scroll]');
            if (viewport?.clientHeight && viewport.scrollHeight <= viewport.clientHeight && window.ResizeObserver) {
              measurement = new window.ResizeObserver(afterMeasure);
              measurement.observe(viewport);
              // A hidden or detached view may never deliver a resize.
              timer = window.setTimeout(afterMeasure, 100);
            } else afterMeasure();
          }
        };
        window.addEventListener?.('resize', onSignal);
        scheduleNext();
      });
      async function selectSession(id, allowed, onFailure) {
        const sequence = ++selection;
        try {
          if (!(await allowed) || !listed(id)) throw new Error('Unavailable session');
          if (sequence !== selection) return false;
          if (mounted.getSnapshot() !== id) {
            // This selection arrived via postMessage, outside React's discrete
            // click event. Commit the workspace selection in the current turn.
            if (initialized && typeof reactDom?.flushSync === 'function') reactDom.flushSync(() => ctx.uiWorkspace.openSession(id));
            else ctx.uiWorkspace.openSession(id);
          }
          if (await waitForTranscript(id, () => sequence === selection)) return true;
        } catch { /* Display the same recovery action for missing and inaccessible tasks. */ }
        if (sequence === selection) onFailure();
        return false;
      }
      const action = name => post({ type: channel.action, action: name });
      // The approval and first-use cards ask DSH to open this item. Route
      // only that item to the product's settings, just like the kit shortcut.
      ctx.inject?.(['pluginNavigation'], scope => {
        const navigation = scope.pluginNavigation;
        const openItem = navigation.openItem;
        navigation.openItem = id => id === 'ui-cua' ? action('computerUse') : openItem.call(navigation, id);
        scope.effect(() => () => { navigation.openItem = openItem; });
      });
      function Leading() {
        const { collapsed } = useCatalog();
        if (!collapsed) return null;
        return h('div', { className: 'lob-shell lob-leading' },
          ...[['expand', 'toggleSidebar'], ['create', 'newTask']].map(([name, command]) =>
            h('button', { key: name, type: 'button', title: labels[name], 'aria-label': labels[name],
              onClick: () => action(command) }, icon(name))));
      }

      // These identifiers are the host's existing homeShowcase categories.
      // Never replace the real style galleries and skill selection with canned prompts.
      const cards = [
        ['pptx', 'slides', '#f3455d'], ['deep-research', 'research', '#7369fc'],
        ['website', 'web', '#2685ff'], ['image-creation', 'image', '#ec940d'], ['explore-more', 'more', '#858585'],
      ];
      function Home() {
        useCatalog();
        return h('span', { className: 'lob-shell lob-home' }, h('strong', null, labels.headline),
          h('span', { className: 'lob-cards' },
            cards.map(([id, name, color], index) => h('button', {
              key: id, type: 'button', onClick: () => action(id), style: { '--lob-color': color },
            }, icon(name, 22), h('span', null, labels.cards[index])))));
      }

      function LobsterCreditsChip({ credits, userMessageId }) {
        const [open, setOpen] = useState(false);
        const [copied, setCopied] = useState(false);
        const [pos, setPos] = useState({});
        const rootRef = useRef(null);
        const popoverRef = useRef(null);
        const copiedTimer = useRef(null);
        const popoverId = useId();
        const updatePosition = useCallback(() => {
          const el = rootRef.current;
          if (!el || typeof el.getBoundingClientRect !== 'function') return;
          const rect = el.getBoundingClientRect();
          const vw = window.innerWidth || 800;
          const vh = window.innerHeight || 600;
          const margin = 12;
          const gap = 8;
          const width = Math.min(260, Math.max(200, vw - margin * 2));
          const left = Math.max(margin, Math.min(rect.left, vw - width - margin));
          const spaceBelow = vh - rect.bottom - gap - margin;
          const spaceAbove = rect.top - gap - margin;
          const openUp = spaceBelow < 320 && spaceAbove > spaceBelow;
          setPos({
            width: `${width}px`,
            left: `${left}px`,
            ...(openUp
              ? { bottom: `${vh - rect.top + gap}px`, maxHeight: `${Math.max(120, spaceAbove)}px` }
              : { top: `${rect.bottom + gap}px`, maxHeight: `${Math.max(120, spaceBelow)}px` }),
          });
        }, []);
        useEffect(() => {
          if (!open) return undefined;
          popoverRef.current?.focus?.({ preventScroll: true });
          const onPointerDown = event => {
            const target = event.target;
            if (rootRef.current?.contains?.(target) || popoverRef.current?.contains?.(target)) return;
            setOpen(false);
          };
          const onKeyDown = event => {
            if (event.key !== 'Escape') return;
            setOpen(false);
            rootRef.current?.focus?.();
          };
          const onViewportChange = event => {
            if (popoverRef.current?.contains?.(event.target)) return;
            setOpen(false);
          };
          document.addEventListener?.('pointerdown', onPointerDown);
          document.addEventListener?.('keydown', onKeyDown);
          window.addEventListener?.('resize', onViewportChange);
          window.addEventListener?.('scroll', onViewportChange, true);
          return () => {
            document.removeEventListener?.('pointerdown', onPointerDown);
            document.removeEventListener?.('keydown', onKeyDown);
            window.removeEventListener?.('resize', onViewportChange);
            window.removeEventListener?.('scroll', onViewportChange, true);
          };
        }, [open]);
        useEffect(() => () => {
          if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
        }, []);

        if (credits.state === 'pending') {
          return h('span', { className: 'lob-credits-pending', role: 'status' },
            creditsIcon('lob-pulse'),
            h('span', null, credits.chipLabel));
        }

        const isFailed = credits.state === 'failed';
        const requestRefresh = () => {
          if (userMessageId) emitTurnCommand({ kind: 'refreshTurnUsage', userMessageId });
        };
        const toggle = event => {
          event?.stopPropagation?.();
          if (!open) {
            updatePosition();
            if (isFailed || !credits.models?.length) requestRefresh();
          }
          setOpen(prev => !prev);
        };
        const copyDiagnostics = () => {
          const text = credits.diagnosticsJson || '';
          const writer = navigator?.clipboard?.writeText;
          if (typeof writer === 'function') void Promise.resolve(writer.call(navigator.clipboard, text)).catch(() => {});
          setCopied(true);
          if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
          copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
        };
        const openDetails = () => {
          if (!credits.detailsUrl) return;
          window.open?.(credits.detailsUrl, '_blank', 'noopener,noreferrer');
          setOpen(false);
        };
        const popover = open ? h('div', {
          ref: popoverRef,
          id: popoverId,
          role: 'dialog',
          tabIndex: -1,
          'data-lob-credits-popover': 'true',
          className: 'lob-credits-popover',
          style: pos,
        },
          h('div', { className: 'lob-credits-body' },
            h('div', { className: 'lob-credits-head' },
              h('span', { className: 'lob-credits-title' }, credits.title),
              credits.periodLabel && h('span', { className: 'lob-credits-badge' },
                svgPath(uiPaths.clock, 12, 1.5),
                credits.periodLabel)),
            isFailed
              ? h('div', { className: 'lob-credits-status-row' },
                h('span', null, credits.failedLabel),
                userMessageId && credits.refreshLabel && h('button', {
                  type: 'button', className: 'lob-credits-link-btn', onClick: requestRefresh,
                }, credits.refreshLabel))
              : h('div', null,
                h('div', { className: 'lob-credits-total' },
                  h('span', { className: 'lob-credits-total-val' }, credits.totalValue),
                  h('span', { className: 'lob-credits-total-unit' }, credits.unitLabel)),
                credits.bars?.length > 0 && h('div', { className: 'lob-credits-bars', 'aria-hidden': true },
                  credits.bars.map((bar, idx) => h('div', {
                    key: idx, className: 'lob-credits-bar',
                    style: { backgroundColor: bar.color, flexGrow: bar.ratio },
                  }))),
                h('div', { className: 'lob-credits-models' },
                  (credits.models || []).map((model, idx) => h('div', { key: idx, className: 'lob-credits-model' },
                    h('span', { className: 'lob-credits-dot', style: { backgroundColor: model.dotColor }, 'aria-hidden': true }),
                    h('div', { className: 'lob-credits-model-main' },
                      h('div', { className: 'lob-credits-row' },
                        h('span', { className: 'lob-credits-strong' }, model.label),
                        h('span', { className: 'lob-credits-strong lob-credits-num', title: model.creditsTitle }, model.credits)),
                      model.modelName && h('div', { className: 'lob-credits-model-name', title: model.modelName }, model.modelName),
                      model.tokens?.length > 0 && h('div', { className: 'lob-credits-tokens' },
                        model.tokens.map((row, rowIdx) => h('div', { key: rowIdx, className: 'lob-credits-row' },
                          h('span', null, row.label),
                          row.credits !== undefined && h('span', { className: 'lob-credits-num', title: row.creditsTitle }, row.credits)))))))),
                credits.cacheSavingsLabel && h('div', { className: 'lob-credits-note' },
                  svgPath(uiPaths.info, 14, 1.5),
                  h('span', { title: credits.cacheSavingsTitle }, credits.cacheSavingsLabel)),
                credits.failedRequestsLabel && h('div', { className: 'lob-credits-warn' }, credits.failedRequestsLabel)),
            credits.partialLabel && h('div', { className: 'lob-credits-status-row', 'data-warn': '', role: 'status' },
              h('span', null, credits.partialLabel),
              userMessageId && credits.refreshLabel && h('button', {
                type: 'button', className: 'lob-credits-link-btn', onClick: requestRefresh,
              }, credits.refreshLabel))),
          h('div', { className: 'lob-credits-foot' },
            h('button', { type: 'button', className: 'lob-credits-foot-copy', onClick: copyDiagnostics },
              svgPath(copied ? uiPaths.check : uiPaths.duplicate, 14, 1.5),
              copied ? credits.copiedLabel : credits.copyLabel),
            h('button', {
              type: 'button', className: 'lob-credits-foot-details',
              disabled: !credits.detailsUrl, onClick: openDetails,
            }, credits.detailsLabel, svgPath(uiPaths.external, 12, 1.5))),
        ) : null;

        return h('span', { style: { display: 'contents' } },
          h('button', {
            ref: rootRef,
            type: 'button',
            className: 'lob-credits-chip',
            'data-failed': isFailed ? '' : undefined,
            'data-action-ongoing': open ? '' : undefined,
            'aria-expanded': open,
            'aria-haspopup': 'dialog',
            'aria-controls': open ? popoverId : undefined,
            title: credits.viewDetailsLabel,
            onClick: toggle,
          }, creditsIcon(), h('span', null, credits.chipLabel)),
          popover && createPortal && document.body ? createPortal(popover, document.body) : popover);
      }

      function LobsterTurnMeta({ messageId, useChat }) {
        useLabels();
        const footer = useTurnFooter();
        const timeline = useChat(snapshot => snapshot?.timeline);
        const { tail, pos, total } = useMemo(() => locateTail(timeline, messageId), [timeline, messageId]);
        const meta = useMemo(() => matchTurnMeta(footer, tail, pos, total), [footer, tail, pos, total]);
        const fallbackTs = tail?.closing?.time ?? tail?.time;
        const fullDate = meta?.fullDate || (typeof fallbackTs === 'number' ? formatFullDate(fallbackTs) : '');
        const shortDate = meta?.shortDate || (typeof fallbackTs === 'number' ? formatShortDate(fallbackTs) : '');
        if (!fullDate && !meta?.modelName && !meta?.credits) return null;
        return h('div', { className: 'lob-turn-meta' },
          fullDate && h('span', { className: 'lob-meta-date', title: fullDate },
            h('span', { className: 'lob-meta-full-date' }, fullDate),
            h('span', { className: 'lob-meta-short-date' }, shortDate)),
          meta?.modelName && h('span', { className: 'lob-meta-model', title: meta.modelFullLabel || meta.modelName },
            meta.isBalanced && svgPath(uiPaths.balanced, 14, 1.75),
            meta.modelDetail
              ? h('span', { className: 'lob-meta-model-pair' },
                h('span', { className: 'lob-meta-model-fixed' }, `${meta.modelName}（`),
                h('span', { className: 'lob-meta-model-trunc' }, meta.modelDetail),
                h('span', { className: 'lob-meta-model-fixed' }, '）'))
              : h('span', { className: 'lob-meta-model-trunc' }, meta.modelName)),
          meta?.credits && h(LobsterCreditsChip, { credits: meta.credits, userMessageId: meta.userMessageId }));
      }

      function LobsterReadAloud({ messageId, useChat }) {
        useLabels();
        const footer = useTurnFooter();
        const timeline = useChat(snapshot => snapshot?.timeline);
        const { tail, pos, total } = useMemo(() => locateTail(timeline, messageId), [timeline, messageId]);
        const meta = useMemo(() => matchTurnMeta(footer, tail, pos, total), [footer, tail, pos, total]);
        if (!meta?.canSpeak) return null;
        const text = collectTailText(tail?.closing?.blocks);
        if (!text.trim()) return null;
        const speechId = meta.replyMessageId || messageId;
        const active = footer?.speechMessageId === speechId && isSpeechActive(footer?.speechStatus);
        const loading = active && footer?.speechStatus === 'loading';
        const label = loading ? labels.readAloudPreparing
          : active ? labels.readAloudStop
          : footer?.isLoggedIn === false ? labels.readAloudLoginHint
          : labels.readAloud;
        return h('button', {
          type: 'button',
          className: 'lob-tts-btn',
          'data-active': active ? '' : undefined,
          'data-action-ongoing': active ? '' : undefined,
          'aria-pressed': active,
          title: label,
          'aria-label': label,
          onClick: event => {
            event?.stopPropagation?.();
            emitTurnCommand({ kind: 'toggleSpeech', messageId: speechId, text });
          },
        }, loading
          ? h('span', { className: 'lob-spin', 'aria-hidden': true })
          : active
            ? svgPath(uiPaths.stop, 14, 1.5)
            : svgPath(uiPaths.speaker, 14, 1.5));
      }

      function register(name, component, options = {}) {
        ctx.slots.inject(name, () => ctx.slots.register({ name, priority: -100, ...options }, component));
      }
      // Cowork owns the left rail. Shadow only the mounted component so
      // registrations (including plugin commands) stay in DSH's slot registry.
      register('sidebar', () => null);
      // Install the panel in place of the conversation root before selection.
      // Never construct a hidden transcript, header, composer or drop target.
      if (preview.pluginPanel) {
        register('main.conversation', ({ sessionId, renderSlot }) => {
          const { panel, panelSession } = useCatalog();
          return h('main', {
            'data-lobster-plugin-panel': sessionId || '',
            style: { width: '100%', height: '100%', minWidth: 0, overflow: 'auto' },
          }, panel?.callId && sessionId && sessionId === panelSession
            ? renderSlot('lobster.plugin.content', { target: panel }) : null);
        }, { children: { 'lobster.plugin.content': { kind: 'single', scope: 'session' } } });
      }
      // Keep the dock and questions. The native bar owns its attachment slot,
      // so let it install DSH's document drop handlers on the first file drag.
      let showEditor = ctx.slots.inject('conversation.composer.bar', () =>
        ctx.slots.register({ name: 'conversation.composer.bar', priority: -100 }, () => null));
      const activateEditor = () => {
        showEditor?.();
        showEditor = undefined;
      };
      const prepareFileDrop = event => {
        const types = event.dataTransfer?.types;
        if (!showEditor || !initialized || !lastHostSession || catalog.nativeInput !== false
          || !event.isTrusted || !types?.includes('Files') || types.includes('application/x-dsh-file')
          || !event.target?.closest?.('[data-slot="main.conversation"] [data-conversation-scroll]')
          || document.querySelector('[aria-modal="true"]')) return;
        // Mount before dragenter reaches the document. The preload still owns
        // the actual drop, so a file goes to the visible Cowork draft only.
        if (typeof reactDom?.flushSync === 'function') reactDom.flushSync(activateEditor);
        else activateEditor();
      };
      if (!preview.pluginPanel) register('shell.overlay', Leading, { id: 'lobster-navigation' });
      register('conversation.hero.frame', ({ children }) => children, { id: 'pixel-whale' });
      register('conversation.hero.brand.mark', Home);
      register('conversation.input.placeholder', ({ matched }) => {
        useCatalog();
        return matched ? labels.ask : labels.followUp;
      }, {
        id: 'lobster-placeholder', priority: 1000,
        select: ({ sessionId }) => {
          const values = ctx.sessions.list.getSnapshot().byId[sessionId]?.projectionValues;
          if (!values || values.plan?.active || values.plan?.pending) return null;
          return values.sessionListMetadata?.blank ?? null;
        },
      });
      register('conversation.session.header.actions', () => null, { id: 'agent-preset', order: -10 });
      register('conversation.session.header.actions', () => null, { id: 'mobile-nav-toggle', order: 10 });
      // Replace the corner toggle only. In unified rightbar mode, toggle DSH's
      // single right sidebar directly so no second panel system competes here.
      register('conversation.session.header.corner', ({ sessionId } = {}) => {
        const { artifactsOpen, unifiedRightbar } = useCatalog();
        const expanded = useRightbarExpanded(sessionId);
        if (artifactsOpen) return null;
        if (unifiedRightbar && expanded) return null;
        return h('button', {
          className: 'lob-preview', type: 'button', title: labels.artifacts, 'aria-label': labels.artifacts,
          onClick: () => {
            if (unifiedRightbar) {
              ctx.sidebarRight.toggleExpanded();
              notifyRightbar();
            } else {
              action('artifacts');
            }
          },
        }, h('svg', {
          width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        },
          h('rect', { x: 1.5, y: 2, width: 13, height: 12, rx: 2 }),
          h('line', { x1: 12.5, y1: 2, x2: 12.5, y2: 14 }),
        ));
      });
      register('conversation.chat.assistant-actions', LobsterTurnMeta, { id: 'lobster-turn-meta', order: -100 });
      register('conversation.chat.assistant-actions', () => null, { id: 'feedback', order: 10 });
      register('conversation.chat.assistant-actions', LobsterReadAloud, { id: 'read-aloud', order: 20 });
      register('settings.onboarding', () => null, { id: 'welcome-notice' });

      ctx.effect(() => {
        const style = document.createElement('style');
        // Keep every plugin-owned control. Only the outer Dockkit strip is
        // redundant when a single plugin fills the desktop panel.
        style.textContent = css + (preview.pluginPanel ? `
          [data-sidebar-right-panel][data-sidebar-right-open] {
            width:100vw !important; max-width:100vw !important; --dsh-sidebar-right-panel-width:100vw !important;
          }
          [data-sidebar-right-open] [data-dockkit-host="dock"] { transition:none !important; transform:none !important; }
          [data-sidebar-right-panel] [data-dockkit-strip]:not(:has([data-dockkit-tab] ~ [data-dockkit-tab])),
          [data-sidebar-right-panel] :is([data-dockkit-add-tab],[data-dockkit-strip-chrome],[data-dockkit-split-control]),
          [data-lobster-result]:not(:empty) + [data-lobster-result-empty] { display:none !important; }
        ` : '');
        document.head.append(style);
        applyIcons();
        let current = 0;
        let confirmed = false;
        let timer;
        let checkReady;
        // Project desktop display choices into this client only. Preserve the
        // Host's other chat preferences and its settings for independent clients.
        let settings;
        const projectDisplay = () => {
          if (!settings || !Object.hasOwn(strings, catalog.language)) return;
          const project = (ns, key, value) => {
            const row = settings.getSnapshot().view?.namespaces.find(item => item.ns === ns);
            if (row && row.value?.[key] !== value) {
              settings.acceptView({ ...row, value: { ...row.value, [key]: value } });
            }
          };
          project('locale', 'preference', catalog.language);
          if (catalog.transcriptView) project('ui-chat', 'transcriptView', catalog.transcriptView);
        };
        // Cordis owns the child Fiber and runs its cleanup when this shell unloads.
        // Calling the Fiber as a disposer would leave the navigation listener alive.
        ctx.inject?.(['configForms'], scope => {
          settings = scope.configForms.describe();
          const stop = settings.subscribe(() => queueMicrotask(projectDisplay));
          projectDisplay();
          return () => {
            stop();
            settings = undefined;
          };
        });
        const onCatalog = () => checkReady?.();
        const stopSessions = ctx.sessions.list.subscribe?.(onCatalog);
        const stopWorkspaces = ctx.workspaces.list.subscribe?.(onCatalog);
        // The right pane can also be opened by a tool card or a plugin,
        // independently of the Artifact launcher. DSH's mounted snapshot only
        // changes on session switches, so observe its expansion flag as well.
        const pluginPaneOpen = () => lastHostSession && mounted.getSnapshot() === lastHostSession
          && ctx.sidebarRight.isExpanded();
        const stopMounted = mounted.subscribe?.(notifyRightbar);
        const panelObserver = typeof MutationObserver === 'function' ? new MutationObserver(() => {
          notifyRightbar();
          if (catalog.mixed === 'beside' && lastHostSession && mounted.getSnapshot() === lastHostSession
              && !ctx.sidebarRight.isExpanded()) {
            catalog = { ...catalog, mixed: null };
            applyAppearance();
            post({ type: channel.interaction, sessionId: lastHostSession, pluginPanelOpen: false });
          } else if (!catalog.unifiedRightbar && catalog.artifactsOpen && !catalog.mixed && pluginPaneOpen()) {
            post({ type: channel.interaction, sessionId: lastHostSession, pluginPanelOpen: true });
          }
        }) : null;
        panelObserver?.observe(document.body, {
          attributes: true, childList: true, subtree: true,
          attributeFilter: ['data-sidebar-right-open', 'hidden'],
        });
        let reportedChineseSlash = false;
        let reportAfterReveal = false;
        const reportInputExtensions = () => {
          if (!initialized || !lastHostSession || mounted.getSnapshot() !== lastHostSession) return;
          const entries = ctx.slots.entriesOfSlot?.('conversation.input.overlay')
            ?? ctx.slots.entries?.('conversation.input.overlay') ?? [];
          const chineseSlash = entries.some(entry => entry.options?.id === 'zh-slash');
          if (!chineseSlash && !reportedChineseSlash) return;
          reportedChineseSlash = chineseSlash;
          post({ type: channel.interaction, sessionId: lastHostSession, chineseSlash });
        };
        const stopInputUpdates = ctx.slots.subscribe?.('conversation.input.overlay', reportInputExtensions);
        const receive = event => {
          if (event.source !== window || event.origin !== location.origin) return;
          if (event.data?.type === channel.openPreviewTab) {
            const request = event.data.request;
            if (!lastHostSession || lastHostSession !== request?.sessionId || mounted.getSnapshot() !== lastHostSession) return;
            const mixed = ['beside', 'float'].includes(request.placement) ? request.placement : null;
            catalog = { ...catalog, mixed };
            applyAppearance();
            return;
          }
          if (event.data?.type === channel.sidebar && typeof event.data.collapsed === 'boolean') {
            // The host sends sidebar state once it has accepted the selection
            // and the Cowork composer is mounted. Earlier interactions are gated.
            if (reportAfterReveal) {
              reportAfterReveal = false;
              if (preview.pluginPanel) {
                // Session-bound editor leases are only available after main has
                // accepted the mount. An earlier Deep View pending read is denied.
                catalog = { ...catalog, panelSession: lastHostSession };
                changes.forEach(fn => fn());
              } else {
                reportInputExtensions();
                syncQuestion();
              }
            }
            const { collapsed, artifactsOpen = false } = event.data;
            if (collapsed === catalog.collapsed && artifactsOpen === Boolean(catalog.artifactsOpen)
                && (artifactsOpen || !catalog.mixed)) return;
            if (!catalog.unifiedRightbar && artifactsOpen && !catalog.artifactsOpen && pluginPaneOpen()) {
              ctx.sidebarRight.toggleExpanded();
            }
            catalog = { ...catalog, collapsed, artifactsOpen: artifactsOpen === true,
              mixed: artifactsOpen ? catalog.mixed : null };
            applyAppearance();
            changes.forEach(fn => fn());
            return;
          }
          if (event.data?.type === channel.turnMeta) {
            turnFooter = event.data.state ?? null;
            turnFooterChanges.forEach(fn => fn());
            return;
          }
          if (event.data?.type !== channel.navigate) return;
          const request = event.data.request;
          const generation = ++current;
          reportAfterReveal = false;
          selection++;
          window.clearTimeout(timer);
          checkReady = undefined;
          if (!request?.preview) return;
          if (Boolean(request.preview.panel) !== Boolean(preview.pluginPanel)) {
            post({ type: channel.reply, id: request.id, matched: false });
            return;
          }
          if (turnFooter && lastHostSession !== request.sessionId) {
            turnFooter = null;
            turnFooterChanges.forEach(fn => fn());
          }
          const previous = catalog;
          catalog = request.preview;
          if (catalog.nativeInput !== false && showEditor) activateEditor();
          const localeChanged = catalog.language !== previous.language;
          if (localeChanged) labels = strings[catalog.language] || strings.zh;
          if (localeChanged || catalog.transcriptView !== previous.transcriptView) projectDisplay();
          // A session-only switch need not rescan the icon sprite, write
          // every color variable, or invalidate the entire shell.
          if (!initialized || localeChanged || previous.dark !== catalog.dark
              || previous.nativeInput !== catalog.nativeInput || previous.mac !== catalog.mac
              || previous.collapsed !== catalog.collapsed || previous.artifactsOpen || previous.mixed
              || Object.keys(paletteTokens).some(key => previous.palette?.[key] !== catalog.palette?.[key])) {
            applyAppearance();
            changes.forEach(fn => fn());
          }
          // A cancelled selection can already own the sidebar while its
          // transcript is still loading. Only resume a confirmed selection.
          const navigate = !confirmed || lastHostSession !== request.sessionId || (request.sessionId && mounted.getSnapshot() !== request.sessionId);
          const target = navigate && request.sessionId;
          // Check access while the session list refreshes. The main process
          // checks the binding again before revealing the selected view.
          const allowed = target && Promise.resolve(preview.canOpen(target)).catch(() => false);
          if (initialized && navigate && !target) create();
          lastHostSession = request.sessionId;
          let opening = false;
          let selected = false;
          let failed = false;
          let refreshed = false;
          confirmed = false;
          const confirm = () => {
            if (current !== generation || failed || confirmed) return;
            const sessions = ctx.sessions.list.getSnapshot();
            const sessionsReady = sessions.phase === 'ready';
            const workspacesReady = ctx.workspaces.list.getSnapshot().phase === 'ready';
            if (target && !opening && sessionsReady && workspacesReady) {
              if (listed(target)) {
                opening = true;
                void selectSession(target, allowed, () => {
                  if (current !== generation) return;
                  failed = true;
                  window.clearTimeout(timer);
                  post({ type: channel.reply, id: request.id, matched: false });
                }).then(ok => {
                  if (current !== generation || failed) return;
                  selected = ok;
                  if (ok) {
                    window.clearTimeout(timer);
                    confirm();
                  }
                });
              } else if (!refreshed && sessions.state !== 'loading' && typeof ctx.sessions.refresh === 'function') {
                // RC.1 shares the in-flight list pull. Wait for its notification
                // before spending this navigation's refresh on the new scope.
                refreshed = true;
                // A list refresh can complete well before the polling fallback.
                // Resume only the navigation that requested the refresh.
                void Promise.resolve(ctx.sessions.refresh()).then(confirm, () => {});
              }
            }
            const ready = sessionsReady && workspacesReady
              && (!target || (selected && mounted.getSnapshot() === target))
              && document.querySelector('[data-slot="main"]')
              && (preview.pluginPanel
                ? document.querySelector('[data-lobster-plugin-panel]')?.dataset.lobsterPluginPanel === request.sessionId
                  && !document.querySelector('[data-conversation-scroll], [data-composer-seat]')
                : initialized || document.querySelector('[data-slot="conversation.composer.bar"]'));
            if (!ready) {
              window.clearTimeout(timer);
              timer = window.setTimeout(confirm, 32);
              return;
            }
            window.clearTimeout(timer);
            confirmed = true;
            checkReady = undefined;
            if (!initialized) applyIcons();
            initialized = true;
            reportAfterReveal = true;
            notifyRightbar();
            post({ type: channel.reply, id: request.id, matched: true });
          };
          checkReady = confirm;
          confirm();
        };
        const shortcut = event => {
          if (event.isComposing || event.repeat || event.defaultPrevented || !catalog.shortcuts) return;
          if (event.target?.closest?.('[role="dialog"], [role="menu"], [contenteditable="true"], input, textarea')) return;
          const key = event.altKey && /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
          const shortcut = catalog.shortcuts.find(binding => binding.key === key
            && binding.alt === event.altKey && binding.shift === event.shiftKey
            && (binding.commandOrControl
              ? event.ctrlKey || event.metaKey
              : binding.ctrl === event.ctrlKey && binding.meta === event.metaKey));
          if (!shortcut) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          action(shortcut.action);
        };
        if (!preview.pluginPanel) window.addEventListener('dragenter', prepareFileDrop, true);
        window.addEventListener('keydown', shortcut, true);
        window.addEventListener('message', receive);
        post({ type: channel.ready, preview: true });
        return () => {
          current++;
          selection++;
          checkReady = undefined;
          stopSessions?.();
          stopWorkspaces?.();
          stopMounted?.();
          panelObserver?.disconnect();
          stopInputUpdates?.();
          window.clearTimeout(timer);
          restoreIcons();
          style.remove();
          window.removeEventListener('message', receive);
          window.removeEventListener('dragenter', prepareFileDrop, true);
          window.removeEventListener('keydown', shortcut, true);
        };
      });
    }
    return { isPlugin: true, inject: ['slots', 'conversation', 'uiWorkspace', 'sessions', 'workspaces', 'sidebarRight'], apply };
  },
});
