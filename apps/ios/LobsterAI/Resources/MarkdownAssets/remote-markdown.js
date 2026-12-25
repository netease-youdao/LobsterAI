/* Presentation-only streaming. Markdown is parsed in full by Down; this layer
 * reveals DOM text nodes, never sliced Markdown or HTML. */
(function () {
  'use strict';
  var content, generation, units = [], containers = [], total = 0, visible = 0;
  var frame = 0, lastTick = 0, rate = 0, ready = false, options = {};
  var lastMeasurement = '', lastHeightNotify = 0, hasNotifiedVisibleHeight = false;
  var shareMathLayouts = new WeakMap();
  var blocks = [], originalText = new WeakMap(), originalDisplay = new WeakMap();
  var enteredNodes = new WeakSet();
  var segmenter = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  var atomicSelector = '.code-block,pre,code,a,table,.table-container,.table-scroll,.math-source,details,img,hr,.md-artifact-chip,.md-local-path-chip,.md-local-service-chip,.md-internal-pill,.md-local-path-ref';
  var blockEnterSelector = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,details,hr,.code-block,.table-container,.math-display';

  // Selection marks follow the first visible line (or formula/image), not an
  // estimated body line-height. Only the share selection UI needs this metric.
  function firstContentCenter(node, origin) {
    if (node.nodeType === Node.TEXT_NODE) {
      var start = node.textContent.search(/\S/);
      if (start < 0) return null;
      var range = document.createRange();
      range.setStart(node, start); range.setEnd(node, node.textContent.length);
      var line = Array.from(range.getClientRects()).find(function (rect) { return rect.width > 0 && rect.height > 0; });
      return line ? line.top + line.height / 2 - origin : null;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.hidden) return null;
    var style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return null;
    if (node.matches('.math-source:not(.math-fallback),img,hr')) {
      var rect = (node.querySelector('.katex-html') || node).getBoundingClientRect();
      if (rect.height > 0) return rect.top + rect.height / 2 - origin;
    }
    for (var i = 0; i < node.childNodes.length; i++) {
      var center = firstContentCenter(node.childNodes[i], origin);
      if (center !== null) return center;
    }
    return null;
  }

  function notifyHeight(now, force) {
    if (!ready || !content) return;
    var settled = visible >= total;
    if (!force && !settled && now && hasNotifiedVisibleHeight && lastHeightNotify && now - lastHeightNotify < 32) {
      return;
    }
    if (document.body.classList.contains('share')) {
      // Selection is a read-only preview of the full export, which expands disclosures.
      content.querySelectorAll('details').forEach(function (el) { if (!el.open) el.open = true; });
      content.querySelectorAll('.math-source').forEach(function (el) {
        if (!el.getClientRects().length) return;
        var key = generation + ':' + el.parentElement.clientWidth + ':' + getComputedStyle(el.parentElement).fontSize;
        if (shareMathLayouts.get(el) === key) return;
        window.fitConversationMath(el);
        shareMathLayouts.set(el, key);
      });
    }
    var bounds = content.getBoundingClientRect();
    var height = Math.max(1, Math.ceil(Math.max(content.scrollHeight, bounds.height)));
    var firstLineCenter = document.body.classList.contains('share') ? firstContentCenter(content, bounds.top) : null;
    var measurement = generation + ':' + height + ':' + bounds.width + ':' + settled + ':' + firstLineCenter;
    if (measurement === lastMeasurement) return;
    lastMeasurement = measurement;
    if (now) lastHeightNotify = now;
    if (visible > 0 || settled) hasNotifiedVisibleHeight = true;
    if (window.remoteCodeReader || window.remoteTableReader) return;
    window.webkit.messageHandlers.remoteMarkdownHeight.postMessage({
      generation: generation, height: height, settled: settled, firstLineCenter: firstLineCenter,
      viewportHeight: window.innerHeight, bodyHeight: document.body.scrollHeight,
      documentHeight: document.documentElement.scrollHeight, contentWidth: bounds.width
    });
  }

  // Match LobsterIcon: Tabler paths, 2-unit rounded strokes and 1.05 optical scale.
  // Copy/check/expand mirror tabler-copy/check/composer-expand assets.
  // Collapse mirrors tabler-chevron-down vertically; wrap uses the same stroke grid.
  // Only these trusted paths become HTML; source and language labels use textContent.
  var icons = {
    collapse: '<path d="M6 15l6 -6l6 6"/>',
    wrap: '<path d="M4 6h16M4 18h5M4 12h13a3 3 0 0 1 0 6h-4m3 -3l-3 3l3 3"/>',
    close: '<path d="M4 14h6v6 M20 10h-6V4"/>',
    expand: '<path d="M14 4h6v6 M10 20H4v-6"/>',
    tableExpand: '<path d="M16 4h4v4" /><path d="M14 10l6 -6" /><path d="M8 20H4v-4" /><path d="M4 20l6 -6" />',
    copy: '<path d="M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667l0 -8.666" /><path d="M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1" />',
    download: '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2" /><path d="M7 11l5 5l5 -5" /><path d="M12 4l0 12" />',
    check: '<path d="M5 12l5 5l10 -10" />'
  };
  function icon(name, size, strokeWidth) {
    var s = size || 20;
    var sw = strokeWidth || 2;
    var style = size ? '' : ' style="transform:scale(1.05)"';
    return '<svg aria-hidden="true" width="' + s + '" height="' + s + '"' + style + ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + sw + '" stroke-linecap="round" stroke-linejoin="round">' + icons[name] + '</svg>';
  }
  function codeIcon(name) {
    return icon(name, 15, name === 'check' ? 1.9 : 1.75);
  }
  function tableIcon(name) {
    return icon(name, 16, 1.8);
  }
  function label(key) {
    var defaults = { collapse: '收起代码', unfold: '展开代码', wrap: '自动换行',
      expand: '全屏阅读', close: '关闭', copy: '复制代码', copied: '已复制', code: '代码',
      table: '表格', copyTable: '复制表格', downloadTable: '下载表格' };
    return (window.remoteCodeLabels || defaults)[key] || defaults[key];
  }
  function refreshCode(block) {
    var folded = block.dataset.collapsed === 'true', wrapped = block.dataset.wrap === 'true';
    var pre = block.querySelector('pre');
    if (pre) pre.hidden = folded;
    var collapse = block.querySelector('[data-action="collapse"]');
    if (collapse) {
      collapse.setAttribute('aria-expanded', String(!folded));
      collapse.setAttribute('aria-label', label(folded ? 'unfold' : 'collapse'));
      collapse.style.transform = folded ? 'rotate(180deg)' : '';
    }
    var wrap = block.querySelector('[data-action="wrap"]');
    if (wrap) wrap.setAttribute('aria-pressed', String(wrapped));
  }
  function decorateCode(root) {
    root.querySelectorAll('pre > code').forEach(function (code) {
      var pre = code.parentNode;
      var match = code.className.match(/(?:^|\s)language-([^\s]+)/i);
      var block = document.createElement('section');
      block.className = 'code-block';
      // Default to automatic word wrap so long lines and hashes stay readable without horizontal scrolling.
      block.dataset.wrap = 'true';
      block.dataset.collapsed = 'false';
      var header = document.createElement('div'); header.className = 'code-toolbar';
      var language = document.createElement('span'); language.className = 'code-language';
      language.textContent = match ? match[1] : label('code');
      header.appendChild(language);
      var actions = document.createElement('div'); actions.className = 'code-actions';
      (window.remoteCodeReader ? ['wrap', 'copy', 'close'] : ['copy']).forEach(function (action) {
        var button = document.createElement('button');
        button.type = 'button'; button.dataset.action = action;
        button.setAttribute('aria-label', label(action)); button.title = label(action);
        button.innerHTML = codeIcon(action);
        actions.appendChild(button);
      });
      header.appendChild(actions);
      var status = document.createElement('span');
      status.className = 'code-status'; status.setAttribute('role', 'status');
      pre.parentNode.insertBefore(block, pre);
      block.appendChild(header); block.appendChild(pre); block.appendChild(status);
      if (window.remoteCodeReader) {
        document.documentElement.classList.add('code-reader');
        var body = document.createElement('div'); body.className = 'reader-body';
        block.insertBefore(body, pre); body.appendChild(pre);
        var gutter = document.createElement('div'); gutter.className = 'reader-gutter';
        gutter.setAttribute('aria-hidden', 'true'); pre.appendChild(gutter);
        var measure = function () { measureLineNumbers(code, pre, gutter); };
        if (window.ResizeObserver) new ResizeObserver(measure).observe(code);
        requestAnimationFrame(measure);
        block.measureLines = measure;
      }
      refreshCode(block);
    });
  }
  function measureLineNumbers(code, pre, gutter) {
    // Measure the unchanged highlighted source. Numbers never enter text selection/copy.
    var source = code.textContent, starts = [0];
    for (var i = 0; i < source.length - 1; i++) if (source[i] === '\n') starts.push(i + 1);
    var walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT), node = walker.nextNode(), offset = 0;
    var preTop = pre.getBoundingClientRect().top, fragment = document.createDocumentFragment();
    var style = getComputedStyle(code); gutter.style.fontSize = style.fontSize;
    starts.forEach(function (start, index) {
      while (node && offset + node.length <= start) { offset += node.length; node = walker.nextNode(); }
      var top = code.getBoundingClientRect().top, height = parseFloat(style.lineHeight);
      if (node) {
        var range = document.createRange();
        range.setStart(node, start - offset);
        range.setEnd(node, Math.min(start - offset + 1, node.length));
        var rect = range.getBoundingClientRect();
        if (rect.height) { top = rect.top; height = rect.height; }
      }
      var number = document.createElement('span');
      number.textContent = String(index + 1);
      number.style.top = (top - preTop) + 'px';
      number.style.lineHeight = height + 'px';
      fragment.appendChild(number);
    });
    gutter.replaceChildren(fragment);
  }

  // Streaming snapshots can be detached. Measure in em units without forcing DOM layout.
  var tableMeasure;
  function markProseColumns(table) {
    var header = table.rows[0];
    if (!header || header.cells.length < 3) return;
    if (!tableMeasure) {
      tableMeasure = document.createElement('canvas').getContext('2d');
      if (!tableMeasure) return;
      tableMeasure.font = '16px -apple-system, BlinkMacSystemFont, sans-serif';
    }
    var pending = header.cells.length;
    for (var i = 1; i < table.rows.length && pending; i++) {
      var cells = table.rows[i].cells;
      for (var j = 0; j < cells.length; j++) {
        var heading = header.cells[j];
        if (!heading || heading.classList.contains('prose-column')) continue;
        var cell = cells[j];
        // KaTeX also embeds MathML and the TeX source for accessibility.
        // Measure only the displayed formula, preserving the live accessibility tree.
        if (cell.childElementCount && cell.querySelector('.katex-mathml')) {
          cell = cell.cloneNode(true);
          cell.querySelectorAll('.katex-mathml').forEach(function (node) { node.remove(); });
        }
        var text = cell.textContent.trim().slice(0, 64);
        if (tableMeasure.measureText(text).width >= 10 * 16) {
          heading.classList.add('prose-column');
          pending--;
        }
      }
    }
  }

  function extractTableRows(table) {
    return Array.from(table.querySelectorAll('tr')).map(function (row) {
      return Array.from(row.children).map(function (cell) {
        return (cell.textContent || '').replace(/\s+/g, ' ').trim();
      });
    }).filter(function (cells) { return cells.length > 0; });
  }

  function tableToMarkdown(table) {
    var rows = extractTableRows(table);
    if (!rows.length) return '';
    var colCount = rows.reduce(function (max, r) { return Math.max(max, r.length); }, 0);
    var escapeCell = function (v) { return String(v || '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|'); };
    var formatRow = function (r) {
      var padded = [];
      for (var i = 0; i < colCount; i++) padded.push(escapeCell(r[i] || ''));
      return '| ' + padded.join(' | ') + ' |';
    };
    var sep = '| ' + Array(colCount).fill('---').join(' | ') + ' |';
    var lines = [formatRow(rows[0]), sep];
    for (var i = 1; i < rows.length; i++) lines.push(formatRow(rows[i]));
    return lines.join('\n');
  }

  function tableToCSV(table) {
    var rows = extractTableRows(table);
    return rows.map(function (r) {
      return r.map(function (cell) {
        var text = String(cell || '');
        if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
        return text;
      }).join(',');
    }).join('\r\n');
  }

  function tableAction(event) {
    var button = event.target.closest('button[data-table-action]');
    if (!button) return;
    var container = button.closest('.table-container');
    var table = container && container.querySelector('table');
    if (!table) return;
    var action = button.dataset.tableAction;
    var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.remoteMarkdownTable;
    if (!handler) return;
    handler.postMessage({
      action: action,
      markdown: tableToMarkdown(table),
      csv: tableToCSV(table),
      html: table.outerHTML
    });
    if (action === 'copy') {
      button.innerHTML = tableIcon('check');
      button.setAttribute('aria-label', label('copied'));
      var status = container.querySelector('.code-status');
      if (status) status.textContent = label('copied');
      clearTimeout(button.copyTimer);
      button.copyTimer = setTimeout(function () {
        button.innerHTML = tableIcon('copy');
        button.setAttribute('aria-label', label('copyTable'));
        if (status) status.textContent = '';
      }, 1800);
    }
  }

  function linkChipAction(event) {
    var chip = event.target.closest('button.md-artifact-chip,button.md-local-path-chip,button.md-local-service-chip');
    if (!chip) return false;
    var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.remoteMarkdownLink;
    if (!handler) return true;
    if (chip.classList.contains('md-artifact-chip')) {
      handler.postMessage({
        action: 'artifact',
        artifactId: chip.dataset.artifactId || '',
        fileName: chip.dataset.fileName || ''
      });
    } else if (chip.classList.contains('md-local-service-chip')) {
      handler.postMessage({
        action: 'localService',
        url: chip.dataset.localUrl || ''
      });
    } else if (chip.classList.contains('md-local-path-chip')) {
      handler.postMessage({
        action: 'localPath',
        reason: chip.dataset.reason || 'unavailable',
        fileName: chip.dataset.fileName || ''
      });
    }
    return true;
  }

  function sanitizeAnchors(root) {
    root.querySelectorAll('a').forEach(function (anchor) {
      var raw = (anchor.getAttribute('href') || '').trim();
      var allowed = /^(?:https?:\/\/|mailto:|tel:)/i.test(raw);
      if (allowed) return;
      var span = document.createElement('span');
      span.className = 'md-local-path-ref';
      while (anchor.firstChild) span.appendChild(anchor.firstChild);
      anchor.parentNode.replaceChild(span, anchor);
    });
  }

  function codeAction(event) {
    if (linkChipAction(event)) {
      return;
    }
    if (event.target.closest('button[data-table-action]')) {
      tableAction(event);
      return;
    }
    var button = event.target.closest('button[data-action]');
    if (!button) return;
    var block = button.closest('.code-block'), action = button.dataset.action;
    if (action === 'collapse' || action === 'wrap') {
      var key = action === 'collapse' ? 'collapsed' : 'wrap';
      block.dataset[key] = String(block.dataset[key] !== 'true');
      refreshCode(block);
      if (block.measureLines) block.measureLines();
      notifyHeight(); return;
    }
    var handler = window.webkit && window.webkit.messageHandlers.remoteMarkdownCode;
    if (!handler) return;
    handler.postMessage({ action: action, code: block.querySelector('code').textContent,
      language: block.querySelector('.code-language').textContent });
    if (action === 'copy') {
      button.innerHTML = codeIcon('check');
      button.dataset.copied = 'true';
      button.setAttribute('aria-label', label('copied'));
      block.querySelector('.code-status').textContent = label('copied');
      clearTimeout(button.copyTimer);
      button.copyTimer = setTimeout(function () {
        button.innerHTML = codeIcon('copy');
        delete button.dataset.copied;
        button.setAttribute('aria-label', label('copy'));
        block.querySelector('.code-status').textContent = '';
      }, 1800);
    }
  }

  function decorate(root) {
    sanitizeAnchors(root);
    root.querySelectorAll('pre > code').forEach(function (code) {
      var match = code.className.match(/(?:^|\s)language-([^\s]+)/i);
      if (!match || !window.hljs) return;
      var language = match[1].toLowerCase();
      var aliases = { js: 'javascript', sh: 'bash', zsh: 'bash', yml: 'yaml',
        py: 'python', rb: 'ruby', objc: 'objectivec', 'objective-c': 'objectivec',
        'c++': 'cpp', c: 'cpp', 'c#': 'cs', html: 'xml' };
      language = aliases[language] || language;
      // Avoid auto-detecting plain text or doing unbounded work on each snapshot.
      if (!hljs.getLanguage(language) || code.textContent.length > 100000) return;
      try {
        // highlight() escapes the source; raw model output is never used as HTML.
        code.innerHTML = hljs.highlight(language, code.textContent, true).value;
      } catch (_) { /* Preserve readable code if highlighting is unavailable. */ }
    });
    decorateCode(root);
    root.querySelectorAll('.math-source').forEach(function (element) {
      try {
        katex.render(element.textContent, element, {
          displayMode: element.dataset.display === 'true', throwOnError: false,
          strict: 'ignore', trust: false, output: 'htmlAndMathml'
        });
      } catch (_) { /* Escaped source remains readable if KaTeX is unavailable. */ }
    });
    root.querySelectorAll('table').forEach(function (table) {
      if (!window.remoteTableReader) markProseColumns(table);
      var container = document.createElement('section');
      container.className = 'table-container';
      if (!window.remoteTableReader) {
        var header = document.createElement('div');
        header.className = 'table-toolbar';
        var title = document.createElement('span');
        title.className = 'table-title';
        title.textContent = label('table');
        header.appendChild(title);
        var actions = document.createElement('div');
        actions.className = 'table-actions';
        [
          { id: 'copy', icon: 'copy', label: label('copyTable') },
          { id: 'download', icon: 'download', label: label('downloadTable') },
          { id: 'expand', icon: 'tableExpand', label: label('expand') }
        ].forEach(function (item) {
          var button = document.createElement('button');
          button.type = 'button';
          button.dataset.tableAction = item.id;
          button.setAttribute('aria-label', item.label);
          button.title = item.label;
          button.innerHTML = tableIcon(item.icon);
          actions.appendChild(button);
        });
        header.appendChild(actions);
        container.appendChild(header);
      } else {
        document.documentElement.classList.add('table-reader');
      }
      var scrollWrap = document.createElement('div');
      scrollWrap.className = 'table-scroll-wrap';
      var wrapper = document.createElement('div');
      wrapper.className = 'table-scroll';
      var status = document.createElement('span');
      status.className = 'code-status';
      status.setAttribute('role', 'status');
      table.parentNode.insertBefore(container, table);
      scrollWrap.appendChild(wrapper);
      wrapper.appendChild(table);
      container.appendChild(scrollWrap);
      container.appendChild(status);
    });
  }

  function updateTableFades(root) {
    if (!root) return;
    root.querySelectorAll('.table-scroll-wrap').forEach(function (wrap) {
      var scroll = wrap.querySelector('.table-scroll');
      if (!scroll) return;
      var maxScroll = scroll.scrollWidth - scroll.clientWidth;
      var canScroll = maxScroll > 2;
      wrap.dataset.fadeLeft = String(canScroll && scroll.scrollLeft > 2);
      wrap.dataset.fadeRight = String(canScroll && scroll.scrollLeft < maxScroll - 2);
    });
  }

  var boundTableScrolls = new WeakSet();
  function bindTableScrollListeners(root) {
    if (!root) return;
    root.querySelectorAll('.table-scroll').forEach(function (scroll) {
      if (boundTableScrolls.has(scroll)) return;
      boundTableScrolls.add(scroll);
      scroll.addEventListener('scroll', function () {
        var wrap = scroll.closest('.table-scroll-wrap');
        if (!wrap) return;
        var maxScroll = scroll.scrollWidth - scroll.clientWidth;
        var canScroll = maxScroll > 2;
        wrap.dataset.fadeLeft = String(canScroll && scroll.scrollLeft > 2);
        wrap.dataset.fadeRight = String(canScroll && scroll.scrollLeft < maxScroll - 2);
      }, { passive: true });
    });
  }

  function prepare() {
    units = []; containers = []; total = 0;
    function visit(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (!originalText.has(node)) originalText.set(node, node.textContent);
        var text = originalText.get(node);
        // Parser indentation is not visible output and should not consume time.
        var parts = /^\s*$/.test(text) ? [] : segmenter
          ? Array.from(segmenter.segment(text), function (entry) { return entry.segment; })
          : [text]; // Older WebKit: reveal the whole node rather than split a grapheme.
        if (parts.length) {
          units.push({ node: node, parts: parts, start: total, end: total + parts.length });
          total += parts.length;
        }
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        var start = total;
        if (node.matches(atomicSelector)) {
          // Links, formulae, tables and code are valid, indivisible render units.
          units.push({ node: node, start: total, end: ++total });
        } else {
          Array.from(node.childNodes).forEach(visit);
        }
        if (!originalDisplay.has(node)) originalDisplay.set(node, node.style.display);
        containers.push({ node: node, start: start, end: total, display: originalDisplay.get(node) });
      }
    }
    Array.from(content.childNodes).forEach(visit);
  }

  function captureSelection() {
    var selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    var range = selection.getRangeAt(0);
    if (!content.contains(range.startContainer) || !content.contains(range.endContainer)) return null;
    var prefix = range.cloneRange();
    prefix.selectNodeContents(content); prefix.setEnd(range.startContainer, range.startOffset);
    var start = prefix.toString().length;
    return { start: start, end: start + range.toString().length, text: range.toString(),
      backwards: selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset };
  }

  function restoreSelection(saved) {
    if (!saved) return;
    var walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT), offset = 0, start, end, node;
    while ((node = walker.nextNode())) {
      var next = offset + node.textContent.length;
      // At a text boundary, start in the following nonempty node. Anchoring at
      // the previous toolbar label's end selects WebKit's visual block separators.
      if (!start && saved.start < next) start = { node: node, offset: saved.start - offset };
      if (saved.end <= next) { end = { node: node, offset: saved.end - offset }; break; }
      offset = next;
    }
    if (!start || !end) return;
    var range = document.createRange();
    range.setStart(start.node, start.offset); range.setEnd(end.node, end.offset);
    // Never select unrelated text after an authoritative correction.
    if (range.toString() !== saved.text) return;
    var selection = window.getSelection();
    var anchor = saved.backwards ? end : start, focus = saved.backwards ? start : end;
    selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
  }

  function markEntered(node) {
    if (!node || !node.matches || enteredNodes.has(node)) return;
    if (!node.matches(blockEnterSelector)) return;
    enteredNodes.add(node);
    node.classList.add('stream-enter');
    if (node.matches('.table-container')) {
      node.querySelectorAll('tbody tr').forEach(function (row, index) {
        if (enteredNodes.has(row)) return;
        enteredNodes.add(row);
        row.style.animationDelay = (Math.min(index, 8) * 35) + 'ms';
        row.classList.add('stream-enter');
      });
    }
  }

  function desiredRate(backlog, isStreaming) {
    if (backlog <= 0) return 0;
    // Keep real-time token streams at zero artificial lag while pacing large
    // bursts along a smooth sublinear curve instead of dumping a full screen.
    var base = isStreaming ? 78 : 96;
    var proportional = isStreaming ? backlog * 1.05 : backlog * 1.35;
    var softCap = isStreaming ? 240 : 280;
    var raw = base + proportional;
    return raw <= softCap ? raw : softCap + Math.sqrt((raw - softCap) * 42);
  }

  function paint(savedSelection, now) {
    savedSelection = savedSelection || captureSelection();
    var count = Math.floor(visible);
    var animateEnter = !!(options.animate && !options.reduceMotion && !document.hidden);
    containers.forEach(function (entry) {
      var shouldShow = count > entry.start || count >= total;
      var wasHidden = entry.node.style.display === 'none';
      entry.node.style.display = shouldShow ? entry.display : 'none';
      if (shouldShow && wasHidden && animateEnter) {
        markEntered(entry.node);
      }
    });
    units.forEach(function (entry) {
      if (!entry.parts) return;
      var length = Math.max(0, Math.min(entry.parts.length, count - entry.start));
      if (entry.length === length) return;
      entry.length = length;
      entry.node.textContent = entry.parts.slice(0, length).join('');
    });
    restoreSelection(savedSelection);
    notifyHeight(now, !now);
  }

  function tick(now) {
    frame = 0;
    var elapsed = lastTick ? Math.min(Math.max((now - lastTick) / 1000, 0.004), 0.064) : 0.016;
    lastTick = now;
    var targetRate = desiredRate(total - visible, !!options.streaming);
    if (rate <= 0) {
      rate = Math.min(targetRate, options.streaming ? 92 : 110);
    } else {
      var blend = 1 - Math.exp(-elapsed / 0.12);
      rate += (targetRate - rate) * blend;
    }
    visible = Math.min(total, visible + elapsed * rate);
    paint(null, now);
    if (visible < total) frame = requestAnimationFrame(tick);
  }

  function start(savedSelection) {
    cancelAnimationFrame(frame); frame = 0; lastTick = 0;
    if (!options.animate || options.reduceMotion || document.hidden) {
      visible = total;
      rate = 0;
    } else if (visible === 0) {
      rate = 0;
    }
    paint(savedSelection);
    if (ready && visible < total) frame = requestAnimationFrame(tick);
  }

  function update(next) {
    var previousVisible = visible;
    var savedSelection = captureSelection();
    // Retain reader interaction state across snapshots of the same message.
    var codeStates = Array.from(content.querySelectorAll('.code-block')).map(function (el) {
      return { collapsed: el.dataset.collapsed, wrap: el.dataset.wrap };
    });
    var disclosures = Array.from(content.querySelectorAll('details')).map(function (el) { return el.open; });
    var scrolls = Array.from(content.querySelectorAll('pre,.table-scroll')).map(function (el) { return el.scrollLeft; });
    var parsed = new DOMParser().parseFromString(next.document, 'text/html');
    var nextContent = parsed.getElementById('content');
    decorate(nextContent);
    var nextBlocks = Array.from(nextContent.childNodes).map(function (node, index) {
      var key = node.outerHTML || node.textContent;
      return blocks[index] && blocks[index].key === key ? blocks[index] : { key: key, node: node };
    });
    // Reuse unchanged blocks so links, disclosure focus and text selection survive
    // updates elsewhere in the answer. Only the changing tail needs replacement.
    nextBlocks.forEach(function (block, index) {
      if (content.childNodes[index] !== block.node) content.insertBefore(block.node, content.childNodes[index] || null);
    });
    while (content.childNodes.length > nextBlocks.length) content.removeChild(content.lastChild);
    blocks = nextBlocks;
    document.querySelector('style').textContent = parsed.querySelector('style').textContent;
    document.body.className = parsed.body.className;
    options = next; generation = next.generation;
    content.setAttribute('aria-busy', next.streaming ? 'true' : 'false');
    content.querySelectorAll('.code-block').forEach(function (el, index) {
      if (codeStates[index]) {
        el.dataset.collapsed = codeStates[index].collapsed; el.dataset.wrap = codeStates[index].wrap;
        refreshCode(el);
      }
    });
    prepare();
    content.querySelectorAll('details').forEach(function (el, index) {
      if (index < disclosures.length) el.open = disclosures[index];
    });
    visible = next.animate ? Math.min(previousVisible, total) : total;
    start(savedSelection);
    content.querySelectorAll('pre,.table-scroll').forEach(function (el, index) {
      if (index < scrolls.length) el.scrollLeft = scrolls[index];
    });
    bindTableScrollListeners(content);
    updateTableFades(content);
  }

  function mount(initialGeneration) {
    content = document.getElementById('content');
    options = window.remoteMarkdownOptions || {};
    generation = initialGeneration;
    content.setAttribute('aria-busy', options.streaming ? 'true' : 'false');
    content.addEventListener('click', codeAction);
    decorate(content);
    bindTableScrollListeners(content);
    blocks = Array.from(content.childNodes).map(function (node) { return { node: node, key: node.outerHTML || node.textContent }; });
    prepare(); start();
    updateTableFades(content);
    content.addEventListener('toggle', function () { requestAnimationFrame(notifyHeight); }, true);
    if (window.ResizeObserver) new ResizeObserver(function () {
      updateTableFades(content);
      notifyHeight();
    }).observe(content);
    var reveal = function () {
      if (ready) return;
      ready = true; start(); updateTableFades(content);
    };
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () {
      shareMathLayouts = new WeakMap(); reveal(); notifyHeight();
    }, reveal);
    else window.addEventListener('load', reveal);
    setTimeout(reveal, 1500);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { visible = total; start(); }
    });
  }
  window.remoteMarkdown = { mount: mount, update: update };
}());
