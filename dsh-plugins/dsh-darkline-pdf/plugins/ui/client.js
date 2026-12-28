window.__ModuleLoader__.load({
  id: 'dsh-darkline-pdf',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const { useCallback, useEffect, useMemo, useRef, useState } = React;

    const PANEL_ID = 'darkline-pdf';
    const RPC_URL = '/api/dsh-pdf/rpc';
    const THUMB_URL = '/api/dsh-pdf/thumbnail';
    const PAGE_URL = '/api/dsh-pdf/page';
    const STYLE_ID = 'dsh-darkline-pdf-workbench-style';
    const STROKE_PATH = 'M18 104 C60 84 140 82 214 88 C246 90 270 94 284 99 C262 101 236 101 210 103 C150 107 90 112 26 120 C16 121 12 110 18 104Z';

    const h = React.createElement;

    function detectZh() {
      try {
        const lang = (document.documentElement.lang || navigator.language || '').toLowerCase();
        return lang.startsWith('zh');
      } catch {
        return true;
      }
    }

    const STRINGS = {
      zh: {
        panelTitle: 'Darkline PDF',
        recent: '最近使用',
        dropHere: '将 PDF 拖放到此处',
        openPdfTitle: '打开 PDF',
        openPdfSub: '将 PDF 拖放到此处，或按 {key}',
        openAnother: '打开其他文件',
        orPress: '或按 {key}',
        openBtn: '打开…',
        newBlank: '新建空白文档',
        mergePdfs: '合并 PDF…',
        installEngine: '下载 Darkline 引擎',
        installingEngine: '正在下载…',
        pagesUnit: '页',
        backToStart: '返回起始页',
        toggleSidebar: '展开/收起侧栏',
        searchPlaceholder: '查找文本…',
        searchNoHits: '无匹配',
        tabPages: '页面',
        tabOutline: '目录',
        tabSearch: '搜索',
        outlineEmpty: '当前文档暂无目录',
        outlineGenerated: '已由 Darkline 自动识别章节目录',
        ocrPage: 'OCR 识别当前页',
        exportMd: '导出 Markdown (.md)',
        exportDocx: '导出 Word (.docx)',
        exportXlsx: '导出 Excel (.xlsx)',
        rotatePage: '顺时针旋转当前页 90°',
        compressPdf: '压缩体积至 2MB 以内',
        tools: '工具',
        close: '关闭',
        cancel: '取消',
        mergeTitle: '合并 PDF',
        mergeHint: '选择 2 个或更多 PDF 文件按顺序合并为一份新文档',
        mergeAddFiles: '添加文件…',
        mergeConfirm: '合并为新 PDF',
        mergeEmpty: '请至少选择 2 个 PDF 文件',
        themeLight: '纸张原色',
        themeSepia: '护眼纸张',
        themeDark: '夜间反色',
        removeRecent: '从最近使用中移除',
        ocrResult: '第 {page} 页 OCR 文本',
        copy: '复制',
        copied: '已复制到剪贴板',
        exportedTo: '已保存至 {path}',
        engineMissing: '尚未安装本地 Darkline 引擎，点击下载即可解锁全文搜索、OCR、导出与合并。',
        readingMode: '阅读模式',
        readingExit: '退出阅读模式',
        toolMarkup: '标记文本 (框选区域)',
        toolNote: '贴纸便签',
        toolDraw: '手绘与形状',
        toolEditText: '修改原文',
        toolAddText: '添加文本框',
        toolSign: '手写签名',
        toolStamp: '图章',
        toolRedact: '隐私涂黑',
        undo: '撤销',
        done: '完成',
        layoutDouble: '单/双页切换',
        signTitle: '创建签名',
        signClear: '清空',
        signUse: '使用签名',
        stampApproved: '已批准',
        stampDraft: '草稿',
        stampConfidential: '机密',
        stampReviewed: '已审阅',
        promptNote: '输入便签内容：',
        promptAddText: '输入要插入的文字：',
        promptEditText: '修改原文：',
        hintMarkup: '在页面上按住拖动框选区域以写入标记',
        hintNote: '点击页面任意位置钉入便签',
        hintDraw: '在页面上按住拖动绘制',
        hintEditText: '点击页面上虚线高亮的原文块即可原地修改',
        hintAddText: '点击页面任意位置插入文字',
        hintSign: '点击页面任意位置落章签名',
        hintStamp: '点击页面任意位置盖上印章',
        hintRedact: '在页面上框选敏感区域进行永久涂黑',
      },
      en: {
        panelTitle: 'Darkline PDF',
        recent: 'Recent',
        dropHere: 'Drop PDFs here',
        openPdfTitle: 'Open a PDF',
        openPdfSub: 'Drop PDFs here, or press {key}',
        openAnother: 'Open another file',
        orPress: 'or press {key}',
        openBtn: 'Open…',
        newBlank: 'New blank',
        mergePdfs: 'Merge PDFs…',
        installEngine: 'Install Darkline Engine',
        installingEngine: 'Installing…',
        pagesUnit: 'pages',
        backToStart: 'Back to start',
        toggleSidebar: 'Toggle sidebar',
        searchPlaceholder: 'Find in document…',
        searchNoHits: 'No matches',
        tabPages: 'Pages',
        tabOutline: 'Outline',
        tabSearch: 'Find',
        outlineEmpty: 'No outline entries',
        outlineGenerated: 'Outline inferred locally by Darkline',
        ocrPage: 'OCR current page',
        exportMd: 'Export Markdown (.md)',
        exportDocx: 'Export Word (.docx)',
        exportXlsx: 'Export Excel (.xlsx)',
        rotatePage: 'Rotate current page 90° CW',
        compressPdf: 'Compress under 2 MB',
        tools: 'Tools',
        close: 'Close',
        cancel: 'Cancel',
        mergeTitle: 'Merge PDFs',
        mergeHint: 'Choose two or more PDFs to join in order into a new document',
        mergeAddFiles: 'Add files…',
        mergeConfirm: 'Merge PDFs',
        mergeEmpty: 'Select at least 2 PDF files',
        themeLight: 'Original paper',
        themeSepia: 'Sepia paper',
        themeDark: 'Night paper',
        removeRecent: 'Remove from recent',
        ocrResult: 'Page {page} OCR text',
        copy: 'Copy',
        copied: 'Copied to clipboard',
        exportedTo: 'Saved to {path}',
        engineMissing: 'Local Darkline engine not installed yet. Download to enable search, OCR, export, and merge.',
        readingMode: 'Reading mode',
        readingExit: 'Exit reading mode',
        toolMarkup: 'Text markup (drag box)',
        toolNote: 'Sticky note',
        toolDraw: 'Draw & shapes',
        toolEditText: 'Edit text',
        toolAddText: 'Add text',
        toolSign: 'Signature',
        toolStamp: 'Stamp',
        toolRedact: 'Redact',
        undo: 'Undo',
        done: 'Done',
        layoutDouble: 'Toggle single/two-up',
        signTitle: 'Create signature',
        signClear: 'Clear',
        signUse: 'Use signature',
        stampApproved: 'APPROVED',
        stampDraft: 'DRAFT',
        stampConfidential: 'CONFIDENTIAL',
        stampReviewed: 'REVIEWED',
        promptNote: 'Note text:',
        promptAddText: 'Text to insert:',
        promptEditText: 'Edit text:',
        hintMarkup: 'Drag a box over text on any page to apply markup',
        hintNote: 'Click anywhere on a page to pin a sticky note',
        hintDraw: 'Drag on a page to draw',
        hintEditText: 'Click any outlined text run to edit PDF text in place',
        hintAddText: 'Click anywhere on a page to add text',
        hintSign: 'Click anywhere on a page to place your signature',
        hintStamp: 'Click anywhere on a page to place the stamp',
        hintRedact: 'Drag a box over sensitive content to permanently redact it',
      },
    };

    function isMac() {
      try {
        return /mac/i.test(navigator.platform || navigator.userAgent || '');
      } catch {
        return true;
      }
    }

    function ensureStyles() {
      if (document.getElementById(STYLE_ID)) return;
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = `
.dl-wb {
  --dl-bg: #18181a;
  --dl-surface: #222226;
  --dl-surface-hover: rgba(255, 255, 255, 0.06);
  --dl-border: rgba(255, 255, 255, 0.11);
  --dl-border-strong: rgba(255, 255, 255, 0.18);
  --dl-text: #f2f2f4;
  --dl-text-muted: #98989f;
  --dl-text-faint: #6e6e75;
  --dl-primary: #006f53;
  --dl-primary-hover: #008262;
  --dl-accent: #3fcfa4;
  --dl-accent-soft: rgba(63, 207, 164, 0.16);
  --dl-stroke-alpha: 0.06;
  --dl-pill-bg: rgba(34, 34, 38, 0.92);
  --dl-shadow: 0 8px 28px rgba(0, 0, 0, 0.48);
  --dl-paper-shadow: 0 6px 22px rgba(0, 0, 0, 0.42), 0 0 0 0.5px rgba(255, 255, 255, 0.08);
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--dl-bg);
  color: var(--dl-text);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", system-ui, sans-serif;
  font-size: 13px;
  -webkit-font-smoothing: antialiased;
}
.dl-wb[data-appearance="light"] {
  --dl-bg: #f3f3f5;
  --dl-surface: #ffffff;
  --dl-surface-hover: rgba(0, 0, 0, 0.045);
  --dl-border: rgba(0, 0, 0, 0.10);
  --dl-border-strong: rgba(0, 0, 0, 0.18);
  --dl-text: #1c1c1e;
  --dl-text-muted: #636368;
  --dl-text-faint: #8c8c92;
  --dl-primary: #218467;
  --dl-primary-hover: #1b6f56;
  --dl-accent: #0a7659;
  --dl-accent-soft: rgba(10, 118, 89, 0.13);
  --dl-stroke-alpha: 0.07;
  --dl-pill-bg: rgba(252, 252, 253, 0.92);
  --dl-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
  --dl-paper-shadow: 0 4px 16px rgba(0, 0, 0, 0.12), 0 0 0 0.5px rgba(0, 0, 0, 0.07);
}
.dl-wb * { box-sizing: border-box; }
.dl-wb button { font-family: inherit; }
.dl-wb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 34px;
  padding: 0 14px;
  border-radius: 9px;
  border: 1px solid var(--dl-border-strong);
  background: var(--dl-surface);
  color: var(--dl-text);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 100ms ease-out, border-color 100ms ease-out;
}
.dl-wb-btn:hover { background: var(--dl-surface-hover); transition-duration: 0ms; }
.dl-wb-btn:disabled { opacity: 0.45; cursor: default; }
.dl-wb-btn-primary {
  background: var(--dl-primary);
  border-color: transparent;
  color: #ffffff;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
}
.dl-wb-btn-primary:hover { background: var(--dl-primary-hover); }
.dl-wb-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: var(--dl-text-muted);
  cursor: pointer;
  transition: background-color 100ms ease-out, color 100ms ease-out;
}
.dl-wb-icon-btn:hover { background: var(--dl-surface-hover); color: var(--dl-text); transition-duration: 0ms; }
.dl-wb-icon-btn[data-active="true"] { background: var(--dl-accent-soft); color: var(--dl-accent); }
.dl-wb-card {
  position: relative;
  display: flex;
  flex-direction: column;
  text-align: left;
  background: transparent;
  border: none;
  padding: 0;
  color: inherit;
  cursor: pointer;
}
.dl-wb-card-paper {
  position: relative;
  border-radius: 6px;
  overflow: hidden;
  background: #ffffff;
  box-shadow: var(--dl-paper-shadow);
  transition: transform 120ms ease-out, box-shadow 120ms ease-out;
}
.dl-wb-card:hover .dl-wb-card-paper {
  box-shadow: 0 0 0 2px var(--dl-accent), var(--dl-paper-shadow);
  transition-duration: 0ms;
}
.dl-wb-card-remove {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  border: none;
  background: rgba(20, 20, 22, 0.72);
  color: #ffffff;
  font-size: 13px;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  cursor: pointer;
}
.dl-wb-card:hover .dl-wb-card-remove { opacity: 1; }
.dl-wb-drop-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px;
  border-radius: 6px;
  border: 1px dashed var(--dl-border-strong);
  background: transparent;
  color: var(--dl-text-muted);
  text-align: center;
  cursor: pointer;
  transition: background-color 100ms ease-out, border-color 100ms ease-out;
}
.dl-wb-drop-tile:hover, .dl-wb-drop-tile[data-drag="true"] {
  background: var(--dl-surface-hover);
  border-color: var(--dl-accent);
  transition-duration: 0ms;
}
.dl-wb-capsule {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 40px;
  padding: 4px;
  border-radius: 20px;
  background: var(--dl-pill-bg);
  border: 1px solid var(--dl-border);
  box-shadow: var(--dl-shadow);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
}
.dl-wb-capsule-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  min-width: 30px;
  padding: 0 8px;
  border-radius: 15px;
  border: none;
  background: transparent;
  color: var(--dl-text-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.dl-wb-capsule-btn:hover { background: var(--dl-surface-hover); color: var(--dl-text); }
.dl-wb-capsule-btn[data-active="true"] { background: var(--dl-accent-soft); color: var(--dl-accent); }
.dl-wb-capsule-btn:disabled { opacity: 0.3; cursor: default; }
.dl-wb-sepia img.dl-wb-page-img { filter: sepia(0.24) contrast(0.97) brightness(0.97); }
`;
      document.head.appendChild(style);
    }

    function detectAppearance() {
      try {
        const html = document.documentElement;
        const theme = (html.getAttribute('data-theme') || html.getAttribute('data-color-scheme') || '').toLowerCase();
        if (theme.includes('light')) return 'light';
        if (theme.includes('dark')) return 'dark';
        if (html.classList.contains('dark')) return 'dark';
        if (html.classList.contains('light')) return 'light';
        if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) return 'light';
      } catch {
        // Default to dark
      }
      return 'dark';
    }

    async function callPdfRpc(action, payload = {}) {
      const res = await fetch(RPC_URL, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, payload }),
      });
      const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `RPC ${action} failed (HTTP ${res.status})`);
      }
      return data.result;
    }

    function readFileAsBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const raw = String(reader.result || '');
          const idx = raw.indexOf(',');
          resolve(idx >= 0 ? raw.slice(idx + 1) : raw);
        };
        reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
        reader.readAsDataURL(file);
      });
    }

    function stripPdfExt(name) {
      return String(name || '').replace(/\.pdf$/i, '');
    }

    function truncateMiddle(text, maxLen = 22) {
      const s = String(text || '');
      if (s.length <= maxLen) return s;
      const keep = Math.floor((maxLen - 1) / 2);
      return `${s.slice(0, keep)}…${s.slice(s.length - keep)}`;
    }

    /* ── Crisp Vector Icons ──────────────────────────────────────────────── */
    const IconFolder = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z' }),
    );
    const IconBlankPage = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }),
      h('polyline', { points: '14 2 14 8 20 8' }),
    );
    const IconMerge = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('rect', { x: 3, y: 4, width: 7, height: 16, rx: 1.5 }),
      h('rect', { x: 14, y: 4, width: 7, height: 16, rx: 1.5 }),
    );
    const IconDownload = () => h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }),
      h('polyline', { points: '7 10 12 15 17 10' }),
      h('line', { x1: 12, y1: 15, x2: 12, y2: 3 }),
    );
    const IconBack = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('polyline', { points: '15 18 9 12 15 6' }),
    );
    const IconSidebar = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2.5 }),
      h('line', { x1: 9, y1: 4, x2: 9, y2: 20 }),
    );
    const IconSearch = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('circle', { cx: 11, cy: 11, r: 7 }),
      h('line', { x1: 20, y1: 20, x2: 16.2, y2: 16.2 }),
    );
    const IconMore = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'currentColor' },
      h('circle', { cx: 5, cy: 12, r: 1.5 }),
      h('circle', { cx: 12, cy: 12, r: 1.5 }),
      h('circle', { cx: 19, cy: 12, r: 1.5 }),
    );
    const IconRead = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('rect', { x: 5, y: 3, width: 14, height: 18, rx: 2 }),
      h('line', { x1: 8.5, y1: 8, x2: 15.5, y2: 8 }),
      h('line', { x1: 8.5, y1: 12, x2: 15.5, y2: 12 }),
      h('line', { x1: 8.5, y1: 16, x2: 12.5, y2: 16 }),
    );
    const IconHighlight = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M9 11l6-6 4 4-6 6H9v-4z' }),
      h('line', { x1: 4, y1: 20, x2: 20, y2: 20 }),
    );
    const IconNote = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v10a1.5 1.5 0 0 1-1.5 1.5H13l-4 3v-3H5.5A1.5 1.5 0 0 1 4 15.5v-10z' }),
    );
    const IconDraw = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M12 20h9' }),
      h('path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z' }),
    );
    const IconEditText = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M4 6h10M9 6v12M6.5 18h5' }),
      h('path', { d: 'M17 10v9M15 10h4M15 19h4' }),
    );
    const IconAddText = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M5 6h14M12 6v13M9 19h6' }),
    );
    const IconSign = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M3 16c2.5-5 4.5-8 5.5-8s.5 6 2 6 2.5-4 4-4 1.5 4 3 4c1 0 2-.8 3.5-2' }),
      h('line', { x1: 3, y1: 20, x2: 21, y2: 20 }),
    );
    const IconStamp = () => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('rect', { x: 3, y: 6, width: 18, height: 12, rx: 2.5, transform: 'rotate(-8 12 12)' }),
      h('line', { x1: 7.5, y1: 12, x2: 16.5, y2: 12, transform: 'rotate(-8 12 12)' }),
    );
    const IconUndo = () => h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M3 10h11a5 5 0 0 1 0 10h-3' }),
      h('polyline', { points: '7 6 3 10 7 14' }),
    );
    const IconLayout = ({ dbl }) => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      ...(dbl
        ? [h('rect', { x: 3, y: 4, width: 7.5, height: 16, rx: 1.5 }), h('rect', { x: 13.5, y: 4, width: 7.5, height: 16, rx: 1.5 })]
        : [h('rect', { x: 6, y: 3.5, width: 12, height: 17, rx: 2 })]),
    );

    function DarklinePdfIcon() {
      return h(
        'svg',
        { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }),
        h('polyline', { points: '14 2 14 8 20 8' }),
        h('line', { x1: 8, y1: 13, x2: 16, y2: 13 }),
        h('line', { x1: 8, y1: 17, x2: 13, y2: 17 }),
      );
    }

    function DarklineBrushStroke() {
      return h(
        'svg',
        {
          viewBox: '12 82 272 39',
          style: {
            width: 'min(480px, 78%)',
            height: 'auto',
            color: 'var(--dl-text)',
            opacity: 'var(--dl-stroke-alpha)',
            marginBottom: '40px',
            pointerEvents: 'none',
            userSelect: 'none',
          },
          'aria-hidden': true,
        },
        h('path', { d: STROKE_PATH, fill: 'currentColor' }),
      );
    }

    /* ── Lazy Rendered Page Card (with Darkline Interactive Edit Layer) ──── */
    function DarklinePageCard({
      filePath,
      docRev,
      pageInfo,
      displayWidth,
      darkPages,
      searchHits,
      activeHitIndex,
      activeTool,
      drawKind,
      markupKind,
      strokeColor,
      textRuns,
      signatureDataUrl,
      stampPreset,
      onCommitEdit,
      L,
      registerEl,
      onVisible,
    }) {
      const ref = useRef(null);
      const [inRange, setInRange] = useState(pageInfo.page <= 3);
      const [dragStart, setDragStart] = useState(null);
      const [dragCur, setDragCur] = useState(null);
      const [inkPts, setInkPts] = useState([]);
      const aspect = pageInfo.width > 0 ? pageInfo.height / pageInfo.width : 1.294;
      const displayHeight = Math.round(displayWidth * aspect);

      useEffect(() => {
        registerEl(pageInfo.page, ref.current);
        return () => registerEl(pageInfo.page, null);
      }, [pageInfo.page, registerEl]);

      useEffect(() => {
        const el = ref.current;
        if (!el || typeof IntersectionObserver === 'undefined') {
          setInRange(true);
          return undefined;
        }
        const loadObs = new IntersectionObserver(
          entries => {
            if (entries.some(e => e.isIntersecting)) setInRange(true);
          },
          { rootMargin: '700px 0px' },
        );
        const visObs = new IntersectionObserver(
          entries => {
            for (const e of entries) {
              if (e.isIntersecting && e.intersectionRatio >= 0.35) onVisible(pageInfo.page);
            }
          },
          { threshold: [0.35, 0.6] },
        );
        loadObs.observe(el);
        visObs.observe(el);
        return () => {
          loadObs.disconnect();
          visObs.disconnect();
        };
      }, [onVisible, pageInfo.page]);

      const requestWidth = Math.min(2000, Math.max(600, Math.round(displayWidth * (window.devicePixelRatio || 1.5))));
      const imgSrc = `${PAGE_URL}?path=${encodeURIComponent(filePath)}&page=${pageInfo.page}&width=${requestWidth}&dark=${darkPages ? '1' : '0'}&v=${docRev}`;

      const normPt = (e) => {
        const rect = ref.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return null;
        return {
          x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
          y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
        };
      };

      const isDrag = activeTool === 'highlight' || activeTool === 'draw' || activeTool === 'redact';

      const onDown = (e) => {
        if (activeTool === 'select' || e.button !== 0) return;
        const pt = normPt(e);
        if (!pt) return;
        if (activeTool === 'note') {
          const text = window.prompt(L.promptNote);
          if (text && text.trim()) {
            void onCommitEdit({ action: 'add_note', page: pageInfo.page, point: pt, noteText: text.trim(), colorHex: '#facc15' });
          }
          return;
        }
        if (activeTool === 'add_text') {
          const text = window.prompt(L.promptAddText);
          if (text && text.trim()) {
            void onCommitEdit({ action: 'add_text', page: pageInfo.page, point: pt, text: text.trim(), fontSize: 13, colorHex: strokeColor });
          }
          return;
        }
        if (activeTool === 'sign' && signatureDataUrl) {
          void onCommitEdit({ action: 'sign', page: pageInfo.page, point: pt, imageDataUrl: signatureDataUrl });
          return;
        }
        if (activeTool === 'stamp') {
          void onCommitEdit({ action: 'stamp', page: pageInfo.page, point: pt, stampKind: stampPreset.id, stampWord: stampPreset.word, colorHex: stampPreset.color });
          return;
        }
        if (isDrag) {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragStart(pt);
          setDragCur(pt);
          if (activeTool === 'draw' && drawKind === 'ink') setInkPts([pt]);
        }
      };

      const onMove = (e) => {
        if (!dragStart) return;
        const pt = normPt(e);
        if (!pt) return;
        setDragCur(pt);
        if (activeTool === 'draw' && drawKind === 'ink') {
          setInkPts(prev => [...prev, pt]);
        }
      };

      const onUp = () => {
        if (!dragStart || !dragCur) return;
        const s = dragStart;
        const c = dragCur;
        const pts = inkPts;
        setDragStart(null);
        setDragCur(null);
        setInkPts([]);
        const rect = {
          x: Math.min(s.x, c.x),
          y: Math.min(s.y, c.y),
          width: Math.abs(c.x - s.x),
          height: Math.abs(c.y - s.y),
        };
        if (activeTool === 'highlight' && rect.width > 0.01 && rect.height > 0.006) {
          void onCommitEdit({ action: markupKind, page: pageInfo.page, rects: [rect], colorHex: '#facc15' });
        } else if (activeTool === 'redact' && rect.width > 0.01 && rect.height > 0.006) {
          void onCommitEdit({ action: 'redact', page: pageInfo.page, rect });
        } else if (activeTool === 'draw') {
          if (drawKind === 'ink' && pts.length > 1) {
            void onCommitEdit({ action: 'ink', page: pageInfo.page, points: pts, colorHex: strokeColor, strokeWidth: 2.5 });
          } else if ((drawKind === 'square' || drawKind === 'circle') && rect.width > 0.01 && rect.height > 0.01) {
            void onCommitEdit({ action: drawKind, page: pageInfo.page, rect, colorHex: strokeColor, strokeWidth: 2.2 });
          } else if ((drawKind === 'line' || drawKind === 'arrow') && Math.hypot(c.x - s.x, c.y - s.y) > 0.01) {
            void onCommitEdit({ action: drawKind, page: pageInfo.page, from: s, to: c, colorHex: strokeColor, strokeWidth: 2.2 });
          }
        }
      };

      const boxPx = dragStart && dragCur
        ? {
            x: Math.min(dragStart.x, dragCur.x) * displayWidth,
            y: Math.min(dragStart.y, dragCur.y) * displayHeight,
            w: Math.abs(dragCur.x - dragStart.x) * displayWidth,
            h: Math.abs(dragCur.y - dragStart.y) * displayHeight,
          }
        : null;

      return h(
        'div',
        {
          ref,
          style: {
            position: 'relative',
            width: `${displayWidth}px`,
            height: `${displayHeight}px`,
            margin: '0 auto 18px',
            borderRadius: '3px',
            overflow: 'hidden',
            background: darkPages ? '#1c1d21' : '#ffffff',
            boxShadow: 'var(--dl-paper-shadow)',
          },
        },
        inRange && h('img', {
          src: imgSrc,
          alt: `Page ${pageInfo.page}`,
          className: 'dl-wb-page-img',
          draggable: false,
          style: { width: '100%', height: '100%', display: 'block', objectFit: 'contain' },
        }),
        searchHits.length > 0 && h(
          'div',
          { style: { position: 'absolute', inset: 0, pointerEvents: 'none' } },
          searchHits.flatMap(({ hit, index }) => (hit.rects || []).map((rect, rIdx) => h('div', {
            key: `${index}-${rIdx}`,
            style: {
              position: 'absolute',
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.width * 100}%`,
              height: `${rect.height * 100}%`,
              borderRadius: '2px',
              background: index === activeHitIndex ? 'rgba(234, 88, 12, 0.48)' : 'rgba(245, 158, 11, 0.38)',
              outline: index === activeHitIndex ? '1.5px solid #ea580c' : 'none',
            },
          }))),
        ),
        activeTool !== 'select' && h(
          'div',
          {
            style: {
              position: 'absolute',
              inset: 0,
              zIndex: 15,
              cursor: activeTool === 'edit_text' ? 'default' : activeTool === 'add_text' ? 'text' : 'crosshair',
            },
            onPointerDown: onDown,
            onPointerMove: onMove,
            onPointerUp: onUp,
          },
          activeTool === 'edit_text' && (textRuns || []).map(run => h('button', {
            key: run.index,
            type: 'button',
            title: run.text,
            onClick: (e) => {
              e.stopPropagation();
              const next = window.prompt(L.promptEditText, run.text);
              if (next !== null && next !== run.text) {
                void onCommitEdit({ action: 'edit_text', page: pageInfo.page, runIndex: run.index, text: next });
              }
            },
            style: {
              position: 'absolute',
              left: `${run.rect.x * 100}%`,
              top: `${run.rect.y * 100}%`,
              width: `${Math.max(1.2, run.rect.width * 100)}%`,
              height: `${Math.max(1.2, run.rect.height * 100)}%`,
              border: '1px dashed var(--dl-accent)',
              background: 'var(--dl-accent-soft)',
              padding: 0,
              cursor: 'text',
            },
          })),
          (boxPx || inkPts.length > 1) && h(
            'svg',
            { viewBox: `0 0 ${displayWidth} ${displayHeight}`, style: { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' } },
            activeTool === 'draw' && drawKind === 'ink' && inkPts.length > 1 && h('polyline', {
              fill: 'none', stroke: strokeColor, strokeWidth: 2.5, strokeLinecap: 'round', strokeLinejoin: 'round',
              points: inkPts.map(p => `${p.x * displayWidth},${p.y * displayHeight}`).join(' '),
            }),
            activeTool === 'draw' && drawKind === 'square' && boxPx && h('rect', { x: boxPx.x, y: boxPx.y, width: boxPx.w, height: boxPx.h, fill: 'none', stroke: strokeColor, strokeWidth: 2.2 }),
            activeTool === 'draw' && drawKind === 'circle' && boxPx && h('ellipse', { cx: boxPx.x + boxPx.w / 2, cy: boxPx.y + boxPx.h / 2, rx: boxPx.w / 2, ry: boxPx.h / 2, fill: 'none', stroke: strokeColor, strokeWidth: 2.2 }),
            activeTool === 'draw' && (drawKind === 'line' || drawKind === 'arrow') && dragStart && dragCur && h('line', { x1: dragStart.x * displayWidth, y1: dragStart.y * displayHeight, x2: dragCur.x * displayWidth, y2: dragCur.y * displayHeight, stroke: strokeColor, strokeWidth: 2.2 }),
            activeTool === 'highlight' && boxPx && h('rect', { x: boxPx.x, y: boxPx.y, width: boxPx.w, height: boxPx.h, fill: 'rgba(250, 204, 21, 0.35)', stroke: '#facc15', strokeWidth: 1 }),
            activeTool === 'redact' && boxPx && h('rect', { x: boxPx.x, y: boxPx.y, width: boxPx.w, height: boxPx.h, fill: 'rgba(0,0,0,0.85)', stroke: '#ef4444', strokeWidth: 1.5, strokeDasharray: '4 3' }),
          ),
        ),
      );
    }

    function DarklinePdfWorkbench() {
      const L = useMemo(() => (detectZh() ? STRINGS.zh : STRINGS.en), []);
      const openShortcut = useMemo(() => (isMac() ? '⌘O' : 'Ctrl+O'), []);
      const [appearance, setAppearance] = useState(detectAppearance);
      const [status, setStatus] = useState(null);
      const [installing, setInstalling] = useState(false);
      const [recents, setRecents] = useState([]);
      const [dragOver, setDragOver] = useState(false);

      // Active document state (null = Start Screen)
      const [activeDoc, setActiveDoc] = useState(null); // { filePath, info, outline, outlineSource }
      const [docRev, setDocRev] = useState(0);
      const [currentPage, setCurrentPage] = useState(1);
      const [zoom, setZoom] = useState(1);
      const [paperTheme, setPaperTheme] = useState('light'); // light | sepia | dark
      const [doublePage, setDoublePage] = useState(false);
      const [readingMode, setReadingMode] = useState(false);
      const [readingMd, setReadingMd] = useState(null);
      const [activeTool, setActiveTool] = useState('select');
      const [markupKind, setMarkupKind] = useState('highlight');
      const [drawKind, setDrawKind] = useState('ink');
      const [strokeColor, setStrokeColor] = useState('#0a7659');
      const [signatureDataUrl, setSignatureDataUrl] = useState(null);
      const [signModalOpen, setSignModalOpen] = useState(false);
      const [stampPreset, setStampPreset] = useState({ id: 'approved', word: L.stampApproved, color: '#15803d' });
      const [textRunsByPage, setTextRunsByPage] = useState({});
      const [undoCount, setUndoCount] = useState(0);
      const signCanvasRef = useRef(null);
      const signDrawingRef = useRef(false);
      const [sidebarOpen, setSidebarOpen] = useState(false);
      const [sidebarTab, setSidebarTab] = useState('pages'); // pages | outline | search
      const [findOpen, setFindOpen] = useState(false);
      const [searchQuery, setSearchQuery] = useState('');
      const [searchHits, setSearchHits] = useState([]);
      const [activeHitIndex, setActiveHitIndex] = useState(-1);
      const [searching, setSearching] = useState(false);
      const [toolsOpen, setToolsOpen] = useState(false);
      const [mergeOpen, setMergeOpen] = useState(false);
      const [mergeList, setMergeList] = useState([]);
      const [busyLabel, setBusyLabel] = useState('');
      const [notice, setNotice] = useState(null); // { kind: 'info' | 'error', text }
      const [ocrDrawer, setOcrDrawer] = useState(null);
      const [viewportWidth, setViewportWidth] = useState(760);

      const fileInputRef = useRef(null);
      const mergeInputRef = useRef(null);
      const scrollRef = useRef(null);
      const pageElsRef = useRef(new Map());
      const findInputRef = useRef(null);

      useEffect(() => {
        ensureStyles();
        const sync = () => setAppearance(detectAppearance());
        const mo = new MutationObserver(sync);
        mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme'] });
        return () => mo.disconnect();
      }, []);

      const refreshStartData = useCallback(async () => {
        try {
          const [st, rec] = await Promise.all([
            callPdfRpc('engineStatus'),
            callPdfRpc('listRecents').catch(() => ({ items: [] })),
          ]);
          setStatus(st);
          setRecents(Array.isArray(rec?.items) ? rec.items : []);
        } catch (err) {
          setNotice({ kind: 'error', text: err.message || String(err) });
        }
      }, []);

      useEffect(() => {
        void refreshStartData();
      }, [refreshStartData]);

      // Measure scroll viewport width cleanly for page sizing.
      useEffect(() => {
        const el = scrollRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return undefined;
        const measure = () => setViewportWidth(Math.max(320, el.clientWidth - 48));
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
      }, [activeDoc, sidebarOpen]);

      const openFilePath = useCallback(async (targetPath) => {
        if (!targetPath) return;
        setBusyLabel('…');
        setNotice(null);
        setOcrDrawer(null);
        try {
          const [info, outlineRes] = await Promise.all([
            callPdfRpc('inspect', { filePath: targetPath }),
            callPdfRpc('outline', { filePath: targetPath, generateIfEmpty: true }).catch(() => null),
          ]);
          setActiveDoc({
            filePath: targetPath,
            info,
            outline: outlineRes?.entries || [],
            outlineSource: outlineRes?.source || null,
          });
          setCurrentPage(1);
          setZoom(1);
          setSearchQuery('');
          setSearchHits([]);
          setActiveHitIndex(-1);
          void refreshStartData();
        } catch (err) {
          setNotice({ kind: 'error', text: err.message || String(err) });
        } finally {
          setBusyLabel('');
        }
      }, [refreshStartData]);

      const openBrowserFile = useCallback(async (file) => {
        if (!file) return;
        // In Electron WebContents, File objects may expose `.path` directly.
        if (typeof file.path === 'string' && file.path.toLowerCase().endsWith('.pdf')) {
          await openFilePath(file.path);
          return;
        }
        setBusyLabel('…');
        setNotice(null);
        try {
          const base64 = await readFileAsBase64(file);
          const res = await callPdfRpc('uploadDroppedPdf', { fileName: file.name, base64 });
          await openFilePath(res.filePath);
        } catch (err) {
          setNotice({ kind: 'error', text: err.message || String(err) });
          setBusyLabel('');
        }
      }, [openFilePath]);

      const handleCreateBlank = useCallback(async () => {
        setBusyLabel('…');
        setNotice(null);
        try {
          const res = await callPdfRpc('createBlank', { size: 'a4', pages: 1 });
          await openFilePath(res.filePath);
        } catch (err) {
          setNotice({ kind: 'error', text: err.message || String(err) });
          setBusyLabel('');
        }
      }, [openFilePath]);

      const handleMergeSubmit = useCallback(async () => {
        if (mergeList.length < 2) {
          setNotice({ kind: 'error', text: L.mergeEmpty });
          return;
        }
        setBusyLabel('…');
        setNotice(null);
        try {
          const res = await callPdfRpc('mergePdfs', { inputPaths: mergeList });
          setMergeOpen(false);
          setMergeList([]);
          await openFilePath(res.filePath);
        } catch (err) {
          setNotice({ kind: 'error', text: err.message || String(err) });
          setBusyLabel('');
        }
      }, [L.mergeEmpty, mergeList, openFilePath]);

      const jumpToPage = useCallback((page) => {
        if (!activeDoc) return;
        const clamped = Math.max(1, Math.min(activeDoc.info.pageCount, page));
        setCurrentPage(clamped);
        const el = pageElsRef.current.get(clamped);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, [activeDoc]);

      const runSearch = useCallback(async (q) => {
        if (!activeDoc || !q.trim()) {
          setSearchHits([]);
          setActiveHitIndex(-1);
          return;
        }
        setSearching(true);
        try {
          const res = await callPdfRpc('search', {
            filePath: activeDoc.filePath,
            query: q.trim(),
            maxHits: 100,
          });
          const hits = Array.isArray(res?.hits) ? res.hits : [];
          setSearchHits(hits);
          if (hits.length > 0) {
            setActiveHitIndex(0);
            jumpToPage(hits[0].page);
          } else {
            setActiveHitIndex(-1);
          }
        } catch (err) {
          setNotice({ kind: 'error', text: err.message || String(err) });
        } finally {
          setSearching(false);
        }
      }, [activeDoc, jumpToPage]);

      const stepHit = useCallback((delta) => {
        if (searchHits.length === 0) return;
        const next = activeHitIndex < 0
          ? 0
          : (activeHitIndex + delta + searchHits.length) % searchHits.length;
        setActiveHitIndex(next);
        jumpToPage(searchHits[next].page);
      }, [activeHitIndex, jumpToPage, searchHits]);

      // Load native text runs when Edit Text (`T_I`) mode is active
      useEffect(() => {
        if (!activeDoc || activeTool !== 'edit_text' || textRunsByPage[currentPage]) return;
        void callPdfRpc('listTextRuns', { filePath: activeDoc.filePath, page: currentPage })
          .then(res => setTextRunsByPage(prev => ({ ...prev, [currentPage]: res?.runs || [] })))
          .catch(() => {});
      }, [activeDoc, activeTool, currentPage, textRunsByPage]);

      // Load reflowed Markdown when Reading Mode is active
      useEffect(() => {
        if (!activeDoc || !readingMode || readingMd !== null) return;
        void callPdfRpc('export', { filePath: activeDoc.filePath, format: 'md' })
          .then(res => setReadingMd(res?.content || ''))
          .catch(err => {
            setNotice({ kind: 'error', text: err.message || String(err) });
            setReadingMode(false);
          });
      }, [activeDoc, readingMd, readingMode]);

      const commitEdit = useCallback(async (payload) => {
        if (!activeDoc) return;
        setBusyLabel('…');
        setNotice(null);
        try {
          const res = await callPdfRpc('edit', { ...payload, filePath: activeDoc.filePath, inPlace: true });
          if (typeof res?.undoAvailable === 'number') setUndoCount(res.undoAvailable);
          setTextRunsByPage({});
          setReadingMd(null);
          setDocRev(v => v + 1);
        } catch (err) {
          setNotice({ kind: 'error', text: err.message || String(err) });
        } finally {
          setBusyLabel('');
        }
      }, [activeDoc]);

      const handleUndo = useCallback(async () => {
        if (!activeDoc || undoCount <= 0) return;
        setBusyLabel('…');
        try {
          const res = await callPdfRpc('undoEdit', { filePath: activeDoc.filePath });
          setUndoCount(res?.remainingUndos || 0);
          setTextRunsByPage({});
          setReadingMd(null);
          setDocRev(v => v + 1);
        } catch (err) {
          setNotice({ kind: 'error', text: err.message || String(err) });
        } finally {
          setBusyLabel('');
        }
      }, [activeDoc, undoCount]);

      // Global shortcuts (⌘O open, ⌘F find, ⌘Z undo, Esc close)
      useEffect(() => {
        const onKeyDown = (e) => {
          const mod = e.metaKey || e.ctrlKey;
          if (mod && e.key.toLowerCase() === 'o') {
            e.preventDefault();
            fileInputRef.current?.click();
          } else if (mod && e.key.toLowerCase() === 'f' && activeDoc) {
            e.preventDefault();
            setFindOpen(true);
            setTimeout(() => findInputRef.current?.focus(), 0);
          } else if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey && activeDoc && undoCount > 0) {
            e.preventDefault();
            void handleUndo();
          } else if (e.key === 'Escape') {
            setFindOpen(false);
            setToolsOpen(false);
            setMergeOpen(false);
            setSignModalOpen(false);
            setActiveTool('select');
          }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
      }, [activeDoc, handleUndo, undoCount]);

      const registerPageEl = useCallback((pageNum, el) => {
        if (el) pageElsRef.current.set(pageNum, el);
        else pageElsRef.current.delete(pageNum);
      }, []);

      const hitsByPage = useMemo(() => {
        const map = new Map();
        searchHits.forEach((hit, index) => {
          const arr = map.get(hit.page) || [];
          arr.push({ hit, index });
          map.set(hit.page, arr);
        });
        return map;
      }, [searchHits]);

      const handleDrop = (e) => {
        e.preventDefault();
        setDragOver(false);
        const file = Array.from(e.dataTransfer?.files || []).find(f => f.name.toLowerCase().endsWith('.pdf'));
        if (file) void openBrowserFile(file);
      };

      const hiddenInputs = h(
        React.Fragment,
        null,
        h('input', {
          ref: fileInputRef,
          type: 'file',
          accept: '.pdf,application/pdf',
          style: { display: 'none' },
          onChange: (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void openBrowserFile(file);
          },
        }),
        h('input', {
          ref: mergeInputRef,
          type: 'file',
          accept: '.pdf,application/pdf',
          multiple: true,
          style: { display: 'none' },
          onChange: async (e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            const added = [];
            for (const f of files) {
              if (typeof f.path === 'string' && f.path.toLowerCase().endsWith('.pdf')) {
                added.push(f.path);
              } else {
                const base64 = await readFileAsBase64(f);
                const res = await callPdfRpc('uploadDroppedPdf', { fileName: f.name, base64 });
                if (res?.filePath) added.push(res.filePath);
              }
            }
            if (added.length > 0) {
              setMergeList(prev => [...new Set([...prev, ...added])]);
            }
          },
        }),
      );

      /* ── START SCREEN (1:1 Darkline start.rs) ──────────────────────────── */
      if (!activeDoc) {
        const singleRecent = recents.length === 1;
        const cardW = singleRecent ? 140 : 116;
        const cardH = singleRecent ? 181 : 150;

        return h(
          'div',
          {
            className: 'dl-wb',
            'data-appearance': appearance,
            onDragOver: (e) => { e.preventDefault(); setDragOver(true); },
            onDragLeave: () => setDragOver(false),
            onDrop: handleDrop,
          },
          hiddenInputs,
          h(
            'div',
            {
              style: {
                flex: 1,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '32px 24px 40px',
              },
            },
            h(DarklineBrushStroke),

            status && !status.available && h(
              'div',
              {
                style: {
                  marginBottom: '20px',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid var(--dl-border)',
                  background: 'var(--dl-surface)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                  maxWidth: '540px',
                  fontSize: '12px',
                  color: 'var(--dl-text-muted)',
                },
              },
              h('span', null, L.engineMissing),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dl-wb-btn dl-wb-btn-primary',
                  disabled: installing,
                  style: { height: '28px', padding: '0 12px', fontSize: '12px', flexShrink: 0 },
                  onClick: async () => {
                    setInstalling(true);
                    try {
                      const next = await callPdfRpc('installEngine');
                      setStatus(next);
                      void refreshStartData();
                    } catch (err) {
                      setNotice({ kind: 'error', text: err.message || String(err) });
                    } finally {
                      setInstalling(false);
                    }
                  },
                },
                installing ? L.installingEngine : L.installEngine,
              ),
            ),

            recents.length === 0
              ? h(
                'button',
                {
                  type: 'button',
                  className: 'dl-wb-drop-tile',
                  'data-drag': dragOver ? 'true' : 'false',
                  style: {
                    width: 'min(520px, 100%)',
                    height: '212px',
                    borderRadius: '12px',
                    marginBottom: '24px',
                  },
                  onClick: () => fileInputRef.current?.click(),
                },
                h(IconDownload),
                h('div', { style: { fontSize: '15px', fontWeight: 600, color: 'var(--dl-text)', marginTop: '4px' } }, L.openPdfTitle),
                h('div', { style: { fontSize: '12.5px', color: 'var(--dl-text-muted)' } }, L.openPdfSub.replace('{key}', openShortcut)),
              )
              : h(
                'div',
                { style: { maxWidth: '760px', marginBottom: '28px' } },
                h(
                  'div',
                  { style: { fontSize: '12px', fontWeight: 500, color: 'var(--dl-text-faint)', marginBottom: '12px' } },
                  L.recent,
                ),
                h(
                  'div',
                  { style: { display: 'flex', flexWrap: 'wrap', gap: singleRecent ? '24px' : '20px', alignItems: 'flex-start' } },
                  recents.slice(0, 5).map(item => h(
                    'div',
                    { key: item.filePath, className: 'dl-wb-card', style: { width: `${cardW}px` } },
                    h(
                      'div',
                      {
                        className: 'dl-wb-card-paper',
                        style: { width: `${cardW}px`, height: `${cardH}px` },
                        onClick: () => void openFilePath(item.filePath),
                      },
                      h('img', {
                        src: `${THUMB_URL}?path=${encodeURIComponent(item.filePath)}&size=360`,
                        alt: item.fileName,
                        draggable: false,
                        style: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
                        onError: (e) => { e.currentTarget.style.display = 'none'; },
                      }),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dl-wb-card-remove',
                          title: L.removeRecent,
                          onClick: async (e) => {
                            e.stopPropagation();
                            const res = await callPdfRpc('removeRecent', { filePath: item.filePath });
                            setRecents(res?.items || []);
                          },
                        },
                        '×',
                      ),
                    ),
                    h(
                      'div',
                      {
                        onClick: () => void openFilePath(item.filePath),
                        title: item.fileName,
                        style: {
                          marginTop: '10px',
                          fontSize: '12.5px',
                          fontWeight: 600,
                          color: 'var(--dl-text)',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        },
                      },
                      truncateMiddle(stripPdfExt(item.fileName), singleRecent ? 20 : 16),
                    ),
                    h(
                      'div',
                      {
                        style: {
                          marginTop: '2px',
                          fontSize: '11.5px',
                          color: 'var(--dl-text-faint)',
                          fontVariantNumeric: 'tabular-nums',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        },
                      },
                      `${item.folderName}${item.pageCount ? ` · ${item.pageCount} ${L.pagesUnit}` : ''}`,
                    ),
                  )),

                  // Dashed drop tile right beside the recent cards (start.rs `tile`)
                  h(
                    'div',
                    { style: { width: `${cardW}px` } },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dl-wb-drop-tile',
                        'data-drag': dragOver ? 'true' : 'false',
                        style: { width: `${cardW}px`, height: `${cardH}px` },
                        onClick: () => fileInputRef.current?.click(),
                      },
                      h(IconDownload),
                      h('span', { style: { fontSize: '12px', lineHeight: 1.4 } }, L.dropHere),
                    ),
                    h(
                      'div',
                      { style: { marginTop: '10px', fontSize: '12.5px', fontWeight: 500, color: 'var(--dl-text-muted)' } },
                      L.openAnother,
                    ),
                    h(
                      'div',
                      { style: { marginTop: '2px', fontSize: '11.5px', color: 'var(--dl-text-faint)' } },
                      L.orPress.replace('{key}', openShortcut),
                    ),
                  ),
                ),
              ),

            // Bottom centered action bar (exact Darkline `start.rs` actions)
            h(
              'div',
              { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', justifyContent: 'center' } },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dl-wb-btn dl-wb-btn-primary',
                  disabled: Boolean(busyLabel),
                  onClick: () => fileInputRef.current?.click(),
                },
                h(IconFolder),
                h('span', null, L.openBtn),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dl-wb-btn',
                  disabled: Boolean(busyLabel) || !status?.available,
                  onClick: () => void handleCreateBlank(),
                },
                h(IconBlankPage),
                h('span', null, L.newBlank),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dl-wb-btn',
                  disabled: Boolean(busyLabel) || !status?.available,
                  onClick: () => {
                    setMergeList(recents.slice(0, 2).map(r => r.filePath));
                    setMergeOpen(true);
                  },
                },
                h(IconMerge),
                h('span', null, L.mergePdfs),
              ),
            ),
          ),

          // Merge PDFs dialog
          mergeOpen && h(
            'div',
            {
              style: {
                position: 'absolute',
                inset: 0,
                background: 'rgba(0,0,0,0.52)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 40,
                padding: '20px',
              },
              onClick: () => setMergeOpen(false),
            },
            h(
              'div',
              {
                style: {
                  width: 'min(440px, 100%)',
                  background: 'var(--dl-surface)',
                  border: '1px solid var(--dl-border-strong)',
                  borderRadius: '14px',
                  padding: '18px',
                  boxShadow: 'var(--dl-shadow)',
                },
                onClick: e => e.stopPropagation(),
              },
              h('div', { style: { fontSize: '15px', fontWeight: 600, marginBottom: '4px' } }, L.mergeTitle),
              h('div', { style: { fontSize: '12px', color: 'var(--dl-text-muted)', marginBottom: '12px' } }, L.mergeHint),
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '220px', overflowY: 'auto', marginBottom: '12px' } },
                mergeList.map((fp, idx) => h(
                  'div',
                  {
                    key: fp,
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      padding: '6px 10px',
                      borderRadius: '8px',
                      border: '1px solid var(--dl-border)',
                      fontSize: '12px',
                    },
                  },
                  h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${idx + 1}. ${fp.split(/[\\/]/).pop()}`),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dl-wb-icon-btn',
                      style: { width: '22px', height: '22px' },
                      onClick: () => setMergeList(prev => prev.filter(p => p !== fp)),
                    },
                    '×',
                  ),
                )),
              ),
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
                h(
                  'button',
                  { type: 'button', className: 'dl-wb-btn', onClick: () => mergeInputRef.current?.click() },
                  L.mergeAddFiles,
                ),
                h(
                  'div',
                  { style: { display: 'flex', gap: '8px' } },
                  h('button', { type: 'button', className: 'dl-wb-btn', onClick: () => setMergeOpen(false) }, L.cancel),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dl-wb-btn dl-wb-btn-primary',
                      disabled: mergeList.length < 2 || Boolean(busyLabel),
                      onClick: () => void handleMergeSubmit(),
                    },
                    L.mergeConfirm,
                  ),
                ),
              ),
            ),
          ),

          // Signature Pad Modal inside standalone DSH workbench
        signModalOpen && h(
          'div',
          {
            style: { position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 55, padding: '20px' },
            onClick: () => setSignModalOpen(false),
          },
          h(
            'div',
            {
              style: { width: 'min(420px, 100%)', background: 'var(--dl-surface)', border: '1px solid var(--dl-border-strong)', borderRadius: '14px', padding: '16px', boxShadow: 'var(--dl-shadow)' },
              onClick: e => e.stopPropagation(),
            },
            h('div', { style: { fontSize: '14px', fontWeight: 600, marginBottom: '10px' } }, L.signTitle),
            h('canvas', {
              ref: signCanvasRef,
              width: 560,
              height: 180,
              style: { width: '100%', height: '140px', background: '#ffffff', borderRadius: '10px', cursor: 'crosshair', touchAction: 'none', display: 'block' },
              onPointerDown: e => {
                const c = signCanvasRef.current;
                const ctx2 = c?.getContext('2d');
                if (!c || !ctx2) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                signDrawingRef.current = true;
                const r = c.getBoundingClientRect();
                ctx2.strokeStyle = '#111827';
                ctx2.lineWidth = 4;
                ctx2.lineCap = 'round';
                ctx2.lineJoin = 'round';
                ctx2.beginPath();
                ctx2.moveTo(((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height);
              },
              onPointerMove: e => {
                if (!signDrawingRef.current) return;
                const c = signCanvasRef.current;
                const ctx2 = c?.getContext('2d');
                if (!c || !ctx2) return;
                const r = c.getBoundingClientRect();
                ctx2.lineTo(((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height);
                ctx2.stroke();
              },
              onPointerUp: () => { signDrawingRef.current = false; },
            }),
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', marginTop: '12px' } },
              h('button', { type: 'button', className: 'dl-wb-btn', onClick: () => { const c = signCanvasRef.current; c?.getContext('2d')?.clearRect(0, 0, c.width, c.height); } }, L.signClear),
              h(
                'div',
                { style: { display: 'flex', gap: '8px' } },
                h('button', { type: 'button', className: 'dl-wb-btn', onClick: () => setSignModalOpen(false) }, L.cancel),
                h('button', {
                  type: 'button',
                  className: 'dl-wb-btn dl-wb-btn-primary',
                  onClick: () => {
                    const c = signCanvasRef.current;
                    if (!c) return;
                    setSignatureDataUrl(c.toDataURL('image/png'));
                    setSignModalOpen(false);
                    setActiveTool('sign');
                  },
                }, L.signUse),
              ),
            ),
          ),
        ),

        notice && h(
            'div',
            {
              style: {
                position: 'absolute',
                left: '50%',
                bottom: '16px',
                transform: 'translateX(-50%)',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '8px 14px',
                borderRadius: '999px',
                background: 'var(--dl-surface)',
                border: `1px solid ${notice.kind === 'error' ? '#ef4444' : 'var(--dl-border-strong)'}`,
                boxShadow: 'var(--dl-shadow)',
                fontSize: '12px',
                maxWidth: 'calc(100% - 32px)',
                zIndex: 50,
              },
            },
            h('span', { style: { color: notice.kind === 'error' ? '#f87171' : 'var(--dl-text)' } }, notice.text),
            h('button', { type: 'button', className: 'dl-wb-icon-btn', style: { width: '22px', height: '22px' }, onClick: () => setNotice(null) }, '×'),
          ),
        );
      }

      /* ── READER VIEW (Darkline Chrome + Floating Concentric Capsule) ──── */
      const docInfo = activeDoc.info;
      const pages = docInfo.pages && docInfo.pages.length > 0
        ? docInfo.pages
        : Array.from({ length: docInfo.pageCount || 1 }, (_, i) => ({ page: i + 1, width: 612, height: 792 }));
      const baseWidth = doublePage && viewportWidth >= 680
        ? Math.floor((viewportWidth - 20) / 2)
        : Math.min(820, viewportWidth);
      const displayWidth = Math.max(240, Math.round(baseWidth * zoom));
      const docName = activeDoc.filePath.split(/[\\/]/).pop() || 'document.pdf';
      const toggleWorkbenchTool = (tool) => setActiveTool(prev => (prev === tool ? 'select' : tool));
      const hintByTool = {
        highlight: L.hintMarkup,
        note: L.hintNote,
        draw: L.hintDraw,
        edit_text: L.hintEditText,
        add_text: L.hintAddText,
        sign: L.hintSign,
        stamp: L.hintStamp,
        redact: L.hintRedact,
      };

      const runQuickAction = async (fn) => {
        setToolsOpen(false);
        setBusyLabel('…');
        setNotice(null);
        try {
          await fn();
        } catch (err) {
          setNotice({ kind: 'error', text: err.message || String(err) });
        } finally {
          setBusyLabel('');
        }
      };

      return h(
        'div',
        {
          className: `dl-wb${paperTheme === 'sepia' ? ' dl-wb-sepia' : ''}`,
          'data-appearance': appearance,
          onDragOver: (e) => { e.preventDefault(); setDragOver(true); },
          onDragLeave: () => setDragOver(false),
          onDrop: handleDrop,
        },
        hiddenInputs,

        // Full Darkline 1:1 Top Bar matching screenshot:
        // Left: Back · Sidebar · 1 / 15 · Reading Mode
        // Center: Highlight · Note · Draw · Edit Text · Add Text · Sign · Stamp · Undo
        // Right: Layout · − 100% + · Search · More
        h(
          'div',
          {
            style: {
              height: '44px',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '0 10px',
              borderBottom: '1px solid var(--dl-border)',
              background: 'var(--dl-surface)',
              userSelect: 'none',
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 } },
            h('button', { type: 'button', className: 'dl-wb-icon-btn', title: L.backToStart, onClick: () => { setActiveDoc(null); setOcrDrawer(null); setActiveTool('select'); setReadingMode(false); } }, h(IconBack)),
            h('button', { type: 'button', className: 'dl-wb-icon-btn', 'data-active': sidebarOpen ? 'true' : 'false', title: L.toggleSidebar, onClick: () => setSidebarOpen(v => !v) }, h(IconSidebar)),
            h('span', { title: docName, style: { padding: '0 6px', fontWeight: 600, fontSize: '12.5px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, `${currentPage} / ${docInfo.pageCount}`),
            h('button', { type: 'button', className: 'dl-wb-icon-btn', 'data-active': readingMode ? 'true' : 'false', title: L.readingMode, onClick: () => { setActiveTool('select'); setReadingMode(v => !v); } }, h(IconRead)),
          ),

          !readingMode && h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '2px' } },
            h('button', { type: 'button', className: 'dl-wb-icon-btn', 'data-active': activeTool === 'highlight' ? 'true' : 'false', title: L.toolMarkup, onClick: () => toggleWorkbenchTool('highlight') }, h(IconHighlight)),
            h('button', { type: 'button', className: 'dl-wb-icon-btn', 'data-active': activeTool === 'note' ? 'true' : 'false', title: L.toolNote, onClick: () => toggleWorkbenchTool('note') }, h(IconNote)),
            h('button', { type: 'button', className: 'dl-wb-icon-btn', 'data-active': activeTool === 'draw' ? 'true' : 'false', title: L.toolDraw, onClick: () => toggleWorkbenchTool('draw') }, h(IconDraw)),
            h('button', { type: 'button', className: 'dl-wb-icon-btn', 'data-active': activeTool === 'edit_text' ? 'true' : 'false', title: L.toolEditText, onClick: () => toggleWorkbenchTool('edit_text') }, h(IconEditText)),
            h('button', { type: 'button', className: 'dl-wb-icon-btn', 'data-active': activeTool === 'add_text' ? 'true' : 'false', title: L.toolAddText, onClick: () => toggleWorkbenchTool('add_text') }, h(IconAddText)),
            h('button', {
              type: 'button',
              className: 'dl-wb-icon-btn',
              'data-active': activeTool === 'sign' ? 'true' : 'false',
              title: L.toolSign,
              onClick: () => {
                if (activeTool === 'sign') setActiveTool('select');
                else if (signatureDataUrl) setActiveTool('sign');
                else setSignModalOpen(true);
              },
            }, h(IconSign)),
            h('button', { type: 'button', className: 'dl-wb-icon-btn', 'data-active': activeTool === 'stamp' ? 'true' : 'false', title: L.toolStamp, onClick: () => toggleWorkbenchTool('stamp') }, h(IconStamp)),
            undoCount > 0 && h('button', { type: 'button', className: 'dl-wb-icon-btn', title: `${L.undo} (⌘Z)`, onClick: () => void handleUndo() }, h(IconUndo)),
          ),

          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '3px', position: 'relative' } },
            !readingMode && h('button', { type: 'button', className: 'dl-wb-icon-btn', 'data-active': doublePage ? 'true' : 'false', title: L.layoutDouble, onClick: () => setDoublePage(v => !v) }, h(IconLayout, { dbl: doublePage })),
            !readingMode && h('button', { type: 'button', className: 'dl-wb-icon-btn', onClick: () => setZoom(z => Math.max(0.6, +(z - 0.15).toFixed(2))) }, '−'),
            !readingMode && h('button', { type: 'button', className: 'dl-wb-icon-btn', style: { width: 'auto', padding: '0 6px', fontSize: '12px', fontVariantNumeric: 'tabular-nums' }, onClick: () => setZoom(1) }, `${Math.round(zoom * 100)}%`),
            !readingMode && h('button', { type: 'button', className: 'dl-wb-icon-btn', onClick: () => setZoom(z => Math.min(2.2, +(z + 0.15).toFixed(2))) }, '+'),
            h(
              'button',
              {
                type: 'button',
                className: 'dl-wb-icon-btn',
                'data-active': findOpen ? 'true' : 'false',
                title: `${L.tabSearch} (⌘F)`,
                onClick: () => {
                  setFindOpen(v => !v);
                  setTimeout(() => findInputRef.current?.focus(), 0);
                },
              },
              h(IconSearch),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dl-wb-icon-btn',
                'data-active': toolsOpen ? 'true' : 'false',
                title: L.tools,
                onClick: () => setToolsOpen(v => !v),
              },
              h(IconMore),
            ),

            toolsOpen && h(
              'div',
              {
                style: {
                  position: 'absolute',
                  right: 0,
                  top: '36px',
                  width: '224px',
                  padding: '6px',
                  borderRadius: '12px',
                  background: 'var(--dl-surface)',
                  border: '1px solid var(--dl-border-strong)',
                  boxShadow: 'var(--dl-shadow)',
                  zIndex: 45,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '2px',
                },
              },
              [
                { label: L.toolRedact, onClick: () => { setToolsOpen(false); toggleWorkbenchTool('redact'); } },
                { label: L.signTitle, onClick: () => { setToolsOpen(false); setSignModalOpen(true); } },
                { divider: true },
                {
                  label: L.ocrPage,
                  onClick: () => runQuickAction(async () => {
                    const res = await callPdfRpc('ocr', { filePath: activeDoc.filePath, pages: String(currentPage), force: true });
                    const first = res?.pages?.[0];
                    setOcrDrawer({ page: currentPage, text: first?.text || '', engine: first?.engine || 'darkline' });
                  }),
                },
                { divider: true },
                {
                  label: L.exportMd,
                  onClick: () => runQuickAction(async () => {
                    const out = activeDoc.filePath.replace(/\.pdf$/i, '.exported.md');
                    const res = await callPdfRpc('export', { filePath: activeDoc.filePath, format: 'md', outputPath: out });
                    setNotice({ kind: 'info', text: L.exportedTo.replace('{path}', res.outputPath || out) });
                  }),
                },
                {
                  label: L.exportDocx,
                  onClick: () => runQuickAction(async () => {
                    const res = await callPdfRpc('export', { filePath: activeDoc.filePath, format: 'docx' });
                    setNotice({ kind: 'info', text: L.exportedTo.replace('{path}', res.outputPath || '') });
                  }),
                },
                {
                  label: L.exportXlsx,
                  onClick: () => runQuickAction(async () => {
                    const res = await callPdfRpc('export', { filePath: activeDoc.filePath, format: 'xlsx' });
                    setNotice({ kind: 'info', text: L.exportedTo.replace('{path}', res.outputPath || '') });
                  }),
                },
                { divider: true },
                {
                  label: L.rotatePage,
                  onClick: () => runQuickAction(async () => {
                    const res = await callPdfRpc('edit', { filePath: activeDoc.filePath, action: 'rotate', pages: String(currentPage), degrees: 90 });
                    setNotice({ kind: 'info', text: L.exportedTo.replace('{path}', res.outputPath || '') });
                  }),
                },
                {
                  label: L.compressPdf,
                  onClick: () => runQuickAction(async () => {
                    const res = await callPdfRpc('edit', { filePath: activeDoc.filePath, action: 'compress', targetSize: '2M' });
                    setNotice({ kind: 'info', text: L.exportedTo.replace('{path}', res.outputPath || '') });
                  }),
                },
              ].map((item, idx) => item.divider
                ? h('div', { key: `d-${idx}`, style: { height: '1px', background: 'var(--dl-border)', margin: '4px 0' } })
                : h(
                  'button',
                  {
                    key: item.label,
                    type: 'button',
                    onClick: item.onClick,
                    style: {
                      width: '100%',
                      textAlign: 'left',
                      padding: '7px 10px',
                      borderRadius: '8px',
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--dl-text)',
                      fontSize: '12.5px',
                      cursor: 'pointer',
                    },
                    onMouseEnter: e => { e.currentTarget.style.background = 'var(--dl-surface-hover)'; },
                    onMouseLeave: e => { e.currentTarget.style.background = 'transparent'; },
                  },
                  item.label,
                )),
            ),
          ),
        ),

        // Darkline mode row under toolbar when an editing tool is active
        !readingMode && activeTool !== 'select' && h(
          'div',
          {
            style: {
              height: '36px',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              padding: '0 12px',
              borderBottom: '1px solid var(--dl-border)',
              background: 'var(--dl-bg)',
              fontSize: '12px',
            },
          },
          h('span', { style: { color: 'var(--dl-text-muted)' } }, hintByTool[activeTool] || ''),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
            activeTool === 'highlight' && ['highlight', 'underline', 'strike'].map(k => h('button', {
              key: k, type: 'button', className: 'dl-wb-capsule-btn', 'data-active': markupKind === k ? 'true' : 'false',
              style: { height: '24px', fontSize: '11px' },
              onClick: () => setMarkupKind(k),
            }, k)),
            activeTool === 'draw' && ['ink', 'square', 'circle', 'line', 'arrow'].map(k => h('button', {
              key: k, type: 'button', className: 'dl-wb-capsule-btn', 'data-active': drawKind === k ? 'true' : 'false',
              style: { height: '24px', fontSize: '11px' },
              onClick: () => setDrawKind(k),
            }, k)),
            activeTool === 'draw' && ['#0a7659', '#ef4444', '#2563eb', '#111827'].map(c => h('button', {
              key: c, type: 'button',
              onClick: () => setStrokeColor(c),
              style: { width: '16px', height: '16px', borderRadius: '999px', background: c, border: strokeColor === c ? '2px solid var(--dl-text)' : '1px solid rgba(255,255,255,0.2)', cursor: 'pointer' },
            })),
            activeTool === 'stamp' && [
              { id: 'approved', word: L.stampApproved, color: '#15803d' },
              { id: 'draft', word: L.stampDraft, color: '#6b7280' },
              { id: 'confidential', word: L.stampConfidential, color: '#dc2626' },
              { id: 'reviewed', word: L.stampReviewed, color: '#2563eb' },
            ].map(st => h('button', {
              key: st.id, type: 'button', className: 'dl-wb-capsule-btn', 'data-active': stampPreset.id === st.id ? 'true' : 'false',
              style: { height: '24px', fontSize: '11px', color: st.color },
              onClick: () => setStampPreset(st),
            }, st.word)),
            h('button', { type: 'button', className: 'dl-wb-btn dl-wb-btn-primary', style: { height: '24px', fontSize: '11.5px', padding: '0 12px', borderRadius: '999px' }, onClick: () => setActiveTool('select') }, L.done),
          ),
        ),

        // Main body: Optional Left Rail + Reading Canvas
        h(
          'div',
          { style: { flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden', position: 'relative' } },

          sidebarOpen && h(
            'aside',
            {
              style: {
                width: '224px',
                flexShrink: 0,
                borderRight: '1px solid var(--dl-border)',
                background: 'var(--dl-surface)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              },
            },
            h(
              'div',
              { style: { padding: '8px', borderBottom: '1px solid var(--dl-border)' } },
              h(
                'div',
                { style: { display: 'flex', borderRadius: '999px', padding: '2px', background: 'var(--dl-bg)' } },
                [
                  { id: 'pages', label: L.tabPages },
                  { id: 'outline', label: L.tabOutline },
                  { id: 'search', label: L.tabSearch },
                ].map(tab => h(
                  'button',
                  {
                    key: tab.id,
                    type: 'button',
                    onClick: () => setSidebarTab(tab.id),
                    style: {
                      flex: 1,
                      height: '26px',
                      borderRadius: '999px',
                      border: 'none',
                      background: sidebarTab === tab.id ? 'var(--dl-surface)' : 'transparent',
                      color: sidebarTab === tab.id ? 'var(--dl-text)' : 'var(--dl-text-muted)',
                      fontSize: '11.5px',
                      fontWeight: 500,
                      cursor: 'pointer',
                    },
                  },
                  tab.label,
                )),
              ),
            ),
            h(
              'div',
              { style: { flex: 1, overflowY: 'auto', padding: '10px 8px 24px' } },
              sidebarTab === 'pages' && pages.map(p => h(
                'button',
                {
                  key: p.page,
                  type: 'button',
                  onClick: () => jumpToPage(p.page),
                  style: {
                    width: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '6px 0',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                  },
                },
                h(
                  'div',
                  {
                    style: {
                      width: '132px',
                      aspectRatio: `${p.width || 612} / ${p.height || 792}`,
                      borderRadius: '4px',
                      overflow: 'hidden',
                      background: '#ffffff',
                      boxShadow: p.page === currentPage
                        ? '0 0 0 2px var(--dl-accent), var(--dl-paper-shadow)'
                        : 'var(--dl-paper-shadow)',
                    },
                  },
                  h('img', {
                    src: `${PAGE_URL}?path=${encodeURIComponent(activeDoc.filePath)}&page=${p.page}&width=264&dark=0`,
                    loading: 'lazy',
                    alt: `P.${p.page}`,
                    style: { width: '100%', height: '100%', display: 'block', objectFit: 'cover' },
                  }),
                ),
                h(
                  'span',
                  {
                    style: {
                      padding: '1px 8px',
                      borderRadius: '999px',
                      fontSize: '11px',
                      fontVariantNumeric: 'tabular-nums',
                      background: p.page === currentPage ? 'var(--dl-primary)' : 'transparent',
                      color: p.page === currentPage ? '#ffffff' : 'var(--dl-text-faint)',
                    },
                  },
                  String(p.page),
                ),
              )),

              sidebarTab === 'outline' && (
                activeDoc.outline.length === 0
                  ? h('div', { style: { textAlign: 'center', color: 'var(--dl-text-faint)', padding: '24px 8px', fontSize: '12px' } }, L.outlineEmpty)
                  : h(
                    'div',
                    null,
                    activeDoc.outlineSource === 'generated' && h(
                      'div',
                      { style: { fontSize: '11px', color: 'var(--dl-text-faint)', padding: '0 6px 8px' } },
                      L.outlineGenerated,
                    ),
                    activeDoc.outline.map((entry, idx) => h(
                      'button',
                      {
                        key: `${entry.title}-${idx}`,
                        type: 'button',
                        onClick: () => entry.page && jumpToPage(entry.page),
                        style: {
                          width: '100%',
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: '8px',
                          padding: `6px 8px 6px ${8 + Math.min(entry.level || 0, 3) * 12}px`,
                          borderRadius: '8px',
                          border: 'none',
                          background: entry.page === currentPage ? 'var(--dl-accent-soft)' : 'transparent',
                          color: entry.page === currentPage ? 'var(--dl-accent)' : 'var(--dl-text)',
                          textAlign: 'left',
                          fontSize: '12px',
                          cursor: 'pointer',
                        },
                      },
                      h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.title),
                      entry.page && h('span', { style: { opacity: 0.65, fontVariantNumeric: 'tabular-nums', flexShrink: 0 } }, String(entry.page)),
                    )),
                  )
              ),

              sidebarTab === 'search' && h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                searchHits.length === 0
                  ? h('div', { style: { textAlign: 'center', color: 'var(--dl-text-faint)', padding: '20px 8px', fontSize: '12px' } }, L.searchNoHits)
                  : searchHits.map((hit, idx) => h(
                    'button',
                    {
                      key: `${hit.page}-${idx}`,
                      type: 'button',
                      onClick: () => { setActiveHitIndex(idx); jumpToPage(hit.page); },
                      style: {
                        width: '100%',
                        textAlign: 'left',
                        padding: '8px',
                        borderRadius: '10px',
                        border: `1px solid ${idx === activeHitIndex ? 'var(--dl-accent)' : 'var(--dl-border)'}`,
                        background: idx === activeHitIndex ? 'var(--dl-accent-soft)' : 'transparent',
                        color: 'var(--dl-text)',
                        fontSize: '11.5px',
                        cursor: 'pointer',
                      },
                    },
                    h('div', { style: { color: 'var(--dl-text-faint)', marginBottom: '3px', fontVariantNumeric: 'tabular-nums' } }, `P.${hit.page}`),
                    h('div', { style: { lineHeight: 1.45 } }, `${hit.before || ''}${hit.text || ''}${hit.after || ''}`),
                  )),
              ),
            ),
          ),

          // Reading canvas
          h(
            'div',
            {
              style: {
                flex: 1,
                minWidth: 0,
                position: 'relative',
                display: 'flex',
                flexDirection: 'column',
                background: paperTheme === 'sepia' ? '#e7dfd0' : paperTheme === 'dark' ? '#121214' : 'var(--dl-bg)',
              },
            },

            // Floating top-right Find Bar (⌘F)
            findOpen && h(
              'div',
              {
                style: {
                  position: 'absolute',
                  top: '12px',
                  right: '16px',
                  zIndex: 30,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '4px 10px',
                  borderRadius: '999px',
                  background: 'var(--dl-pill-bg)',
                  border: '1px solid var(--dl-border-strong)',
                  boxShadow: 'var(--dl-shadow)',
                  backdropFilter: 'blur(12px)',
                },
              },
              h(IconSearch),
              h('input', {
                ref: findInputRef,
                type: 'text',
                value: searchQuery,
                placeholder: L.searchPlaceholder,
                onChange: e => setSearchQuery(e.target.value),
                onKeyDown: e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (searchHits.length > 0 && activeHitIndex >= 0) stepHit(e.shiftKey ? -1 : 1);
                    else void runSearch(searchQuery);
                  } else if (e.key === 'Escape') {
                    setFindOpen(false);
                  }
                },
                style: {
                  width: '180px',
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  color: 'var(--dl-text)',
                  fontSize: '12px',
                },
              }),
              h(
                'span',
                { style: { fontSize: '11px', color: 'var(--dl-text-faint)', fontVariantNumeric: 'tabular-nums' } },
                searching ? '…' : searchHits.length > 0 ? `${activeHitIndex + 1}/${searchHits.length}` : '',
              ),
              h('button', { type: 'button', className: 'dl-wb-capsule-btn', disabled: searchHits.length === 0, onClick: () => stepHit(-1) }, '‹'),
              h('button', { type: 'button', className: 'dl-wb-capsule-btn', disabled: searchHits.length === 0, onClick: () => stepHit(1) }, '›'),
              h('button', { type: 'button', className: 'dl-wb-capsule-btn', onClick: () => setFindOpen(false) }, '×'),
            ),

            // Scrollable pages OR Reading Mode reflowed article
            readingMode
              ? h(
                'div',
                { style: { flex: 1, overflowY: 'auto', padding: '32px 28px' } },
                h(
                  'article',
                  {
                    style: {
                      maxWidth: '680px',
                      margin: '0 auto',
                      fontSize: '15.5px',
                      lineHeight: 1.78,
                      fontFamily: 'Georgia, "Songti SC", "PingFang SC", serif',
                      whiteSpace: 'pre-wrap',
                    },
                  },
                  readingMd === null ? '…' : readingMd,
                ),
              )
              : h(
                'div',
                {
                  ref: scrollRef,
                  style: { flex: 1, overflowY: 'auto', padding: '24px 24px 80px' },
                },
                h(
                  'div',
                  {
                    style: doublePage && viewportWidth >= 680
                      ? { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', maxWidth: 'fit-content', margin: '0 auto' }
                      : undefined,
                  },
                  pages.map(p => h(DarklinePageCard, {
                    key: `${activeDoc.filePath}-${p.page}`,
                    filePath: activeDoc.filePath,
                    docRev,
                    pageInfo: p,
                    displayWidth,
                    darkPages: paperTheme === 'dark',
                    searchHits: hitsByPage.get(p.page) || [],
                    activeHitIndex,
                    activeTool,
                    drawKind,
                    markupKind,
                    strokeColor,
                    textRuns: textRunsByPage[p.page],
                    signatureDataUrl,
                    stampPreset,
                    onCommitEdit: commitEdit,
                    L,
                    registerEl: registerPageEl,
                    onVisible: setCurrentPage,
                  })),
                ),
              ),

            // Floating Concentric Bottom Capsule Bar
            !ocrDrawer && h(
              'div',
              {
                style: {
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  bottom: '16px',
                  display: 'flex',
                  justifyContent: 'center',
                  pointerEvents: 'none',
                  zIndex: 25,
                },
              },
              h(
                'div',
                { className: 'dl-wb-capsule', style: { pointerEvents: 'auto' } },
                h('button', { type: 'button', className: 'dl-wb-capsule-btn', disabled: currentPage <= 1, onClick: () => jumpToPage(currentPage - 1) }, '‹'),
                h('span', { style: { padding: '0 6px', fontSize: '12px', fontVariantNumeric: 'tabular-nums' } }, `${currentPage} / ${docInfo.pageCount}`),
                h('button', { type: 'button', className: 'dl-wb-capsule-btn', disabled: currentPage >= docInfo.pageCount, onClick: () => jumpToPage(currentPage + 1) }, '›'),
                h('span', { style: { width: '1px', height: '16px', background: 'var(--dl-border)', margin: '0 4px' } }),
                h('button', { type: 'button', className: 'dl-wb-capsule-btn', onClick: () => setZoom(z => Math.max(0.6, +(z - 0.15).toFixed(2))) }, '−'),
                h('button', { type: 'button', className: 'dl-wb-capsule-btn', onClick: () => setZoom(1) }, `${Math.round(zoom * 100)}%`),
                h('button', { type: 'button', className: 'dl-wb-capsule-btn', onClick: () => setZoom(z => Math.min(2.2, +(z + 0.15).toFixed(2))) }, '+'),
                h('span', { style: { width: '1px', height: '16px', background: 'var(--dl-border)', margin: '0 4px' } }),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dl-wb-capsule-btn',
                    'data-active': paperTheme !== 'light' ? 'true' : 'false',
                    title: paperTheme === 'dark' ? L.themeDark : paperTheme === 'sepia' ? L.themeSepia : L.themeLight,
                    onClick: () => setPaperTheme(p => (p === 'light' ? 'sepia' : p === 'sepia' ? 'dark' : 'light')),
                  },
                  paperTheme === 'dark' ? '☾' : paperTheme === 'sepia' ? '◐' : '☀',
                ),
              ),
            ),

            // On-demand OCR drawer
            ocrDrawer && h(
              'div',
              {
                style: {
                  flexShrink: 0,
                  borderTop: '1px solid var(--dl-border)',
                  background: 'var(--dl-surface)',
                  padding: '12px 16px',
                },
              },
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' } },
                h('span', { style: { fontWeight: 600, fontSize: '12px' } }, `${L.ocrResult.replace('{page}', String(ocrDrawer.page))} (${ocrDrawer.engine})`),
                h(
                  'div',
                  { style: { display: 'flex', gap: '6px' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dl-wb-btn',
                      style: { height: '26px', fontSize: '11.5px', padding: '0 10px' },
                      onClick: () => {
                        void navigator.clipboard?.writeText(ocrDrawer.text || '');
                        setNotice({ kind: 'info', text: L.copied });
                      },
                    },
                    L.copy,
                  ),
                  h('button', { type: 'button', className: 'dl-wb-icon-btn', onClick: () => setOcrDrawer(null) }, '×'),
                ),
              ),
              h(
                'pre',
                {
                  style: {
                    margin: 0,
                    maxHeight: '140px',
                    overflowY: 'auto',
                    whiteSpace: 'pre-wrap',
                    fontFamily: 'inherit',
                    fontSize: '12px',
                    lineHeight: 1.5,
                    color: 'var(--dl-text-muted)',
                  },
                },
                ocrDrawer.text,
              ),
            ),
          ),
        ),

        // Signature Pad Modal inside standalone DSH workbench
        signModalOpen && h(
          'div',
          {
            style: { position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 55, padding: '20px' },
            onClick: () => setSignModalOpen(false),
          },
          h(
            'div',
            {
              style: { width: 'min(420px, 100%)', background: 'var(--dl-surface)', border: '1px solid var(--dl-border-strong)', borderRadius: '14px', padding: '16px', boxShadow: 'var(--dl-shadow)' },
              onClick: e => e.stopPropagation(),
            },
            h('div', { style: { fontSize: '14px', fontWeight: 600, marginBottom: '10px' } }, L.signTitle),
            h('canvas', {
              ref: signCanvasRef,
              width: 560,
              height: 180,
              style: { width: '100%', height: '140px', background: '#ffffff', borderRadius: '10px', cursor: 'crosshair', touchAction: 'none', display: 'block' },
              onPointerDown: e => {
                const c = signCanvasRef.current;
                const ctx2 = c?.getContext('2d');
                if (!c || !ctx2) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                signDrawingRef.current = true;
                const r = c.getBoundingClientRect();
                ctx2.strokeStyle = '#111827';
                ctx2.lineWidth = 4;
                ctx2.lineCap = 'round';
                ctx2.lineJoin = 'round';
                ctx2.beginPath();
                ctx2.moveTo(((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height);
              },
              onPointerMove: e => {
                if (!signDrawingRef.current) return;
                const c = signCanvasRef.current;
                const ctx2 = c?.getContext('2d');
                if (!c || !ctx2) return;
                const r = c.getBoundingClientRect();
                ctx2.lineTo(((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height);
                ctx2.stroke();
              },
              onPointerUp: () => { signDrawingRef.current = false; },
            }),
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', marginTop: '12px' } },
              h('button', { type: 'button', className: 'dl-wb-btn', onClick: () => { const c = signCanvasRef.current; c?.getContext('2d')?.clearRect(0, 0, c.width, c.height); } }, L.signClear),
              h(
                'div',
                { style: { display: 'flex', gap: '8px' } },
                h('button', { type: 'button', className: 'dl-wb-btn', onClick: () => setSignModalOpen(false) }, L.cancel),
                h('button', {
                  type: 'button',
                  className: 'dl-wb-btn dl-wb-btn-primary',
                  onClick: () => {
                    const c = signCanvasRef.current;
                    if (!c) return;
                    setSignatureDataUrl(c.toDataURL('image/png'));
                    setSignModalOpen(false);
                    setActiveTool('sign');
                  },
                }, L.signUse),
              ),
            ),
          ),
        ),

        notice && h(
          'div',
          {
            style: {
              position: 'absolute',
              left: '50%',
              bottom: '68px',
              transform: 'translateX(-50%)',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              padding: '8px 14px',
              borderRadius: '999px',
              background: 'var(--dl-surface)',
              border: `1px solid ${notice.kind === 'error' ? '#ef4444' : 'var(--dl-border-strong)'}`,
              boxShadow: 'var(--dl-shadow)',
              fontSize: '12px',
              maxWidth: 'calc(100% - 32px)',
              zIndex: 50,
            },
          },
          h('span', { style: { color: notice.kind === 'error' ? '#f87171' : 'var(--dl-text)' } }, notice.text),
          h('button', { type: 'button', className: 'dl-wb-icon-btn', style: { width: '22px', height: '22px' }, onClick: () => setNotice(null) }, '×'),
        ),
      );
    }

    function apply(ctx) {
      if (!ctx?.slots) return;
      const register = () => {
        const disposeMain = ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
        }, DarklinePdfWorkbench));
        const disposeSidebar = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 60,
          label: () => 'Darkline PDF',
        }, DarklinePdfIcon));
        return () => {
          if (typeof disposeSidebar === 'function') disposeSidebar();
          if (typeof disposeMain === 'function') disposeMain();
        };
      };
      if (typeof ctx.effect === 'function') {
        ctx.effect(register, 'dsh-darkline-pdf: slots');
      } else {
        register();
      }
    }

    exports.isPlugin = true;
    exports.name = 'dsh-darkline-pdf-ui';
    exports.inject = ['slots'];
    exports.apply = apply;
    return module.exports;
  },
});
