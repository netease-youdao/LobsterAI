"use strict";
const md = window.markdownit({ html: false, linkify: false });
const esc = md.utils.escapeHtml;
const icons = {
  collapse:
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6l6 -6"/></svg>',
  wrap: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4,6h16M4,18h5M4,12h13a3,3 0,0 1,0 6h-4m3,-3l-3,3l3,3"/></svg>',
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667l0 -8.666"/><path d="M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1"/></svg>',
  copyTable:
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667l0 -8.666"/><path d="M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1"/></svg>',
  expandTable:
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h4v4"/><path d="M14 10l6 -6"/><path d="M8 20H4v-4"/><path d="M4 20l6 -6"/></svg>',
  download:
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 11l5 5l5 -5"/><path d="M12 4l0 12"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5l10 -10"/></svg>',
};
icons.expandCode = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14,4h6v6 M10,20H4v-6"/></svg>';
let labels = {};
const uiText = key => labels[key] || key;
const button = (action, label) =>
  '<button data-action="' +
  action +
  '" aria-label="' +
  esc(uiText(label)) +
  '" title="' +
  esc(uiText(label)) +
  '"' + (action === "wrap" ? ' aria-pressed="false"' : action === "collapse" ? ' aria-expanded="true"' : "") + '>' +
  icons[action] +
  "</button>";
const validateLink = md.validateLink;
md.validateLink = value => /^file:/i.test(value) || validateLink(value);
function linkType(raw, names) {
  if (!raw || raw.startsWith("#")) return "blocked";
  const path = raw.replace(/\\/g, "/");
  const scheme = path.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
  if (scheme === "http" || scheme === "https") {
    const host = path.match(/^https?:\/\/(?:[^/?#@]*@)?(\[[^\]]+\]|[^:/?#@]+)/i)?.[1]?.toLowerCase();
    if (!host) return "blocked";
    return ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].includes(host) ||
      host.endsWith(".localhost") || host.endsWith(".local") ? "computer" : "external";
  }
  if (scheme === "mailto" || scheme === "tel") return "external";
  if (scheme && !["file", "localfile", "sandbox"].includes(scheme) && !/^[a-z]:\//i.test(path)) return "blocked";
  let local = path.split(/[?#]/)[0];
  try { local = decodeURIComponent(local); } catch (_) {}
  const base = local.split("/").pop().toLowerCase();
  return base && names?.filter(n => n.split("/").pop().toLowerCase() === base).length === 1 ? "ready" : "file";
}
md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
  const token = tokens[i];
  const target = token.attrGet("href");
  const type = linkType(target, env.fileNames);
  if (type === "blocked") {
    for (let j=i+1; j<tokens.length; j++) {
      if (tokens[j].type === "link_close") { tokens[j].tag = "span"; break; }
    }
    return "<span>";
  }
  token.attrSet("data-destination", target);
  token.attrSet("href", "#");
  if (type === "external") return renderer.renderToken(tokens, i, options);
  token.attrSet("class", "attachment " + type);
  const icon = type === "computer"
    ? '<rect x="1" y="2" width="14" height="10" rx="1.5"/><path d="M8 12v3M5 15h6"/>'
    : '<path d="M3 1h6l4 4v10H3zM9 1v4h4"/>';
  return renderer.renderToken(tokens, i, options) +
    '<svg aria-hidden="true" viewBox="0 0 16 16" stroke="currentColor" fill="none" stroke-width="1.4" stroke-linejoin="round">'+icon+'</svg>';
};
md.renderer.rules.image = (tokens, i) => esc(tokens[i].content);
md.renderer.rules.fence = (tokens, i, options, env) => {
  const t = tokens[i];
  const tokensToColor = codeTokens(t.content, t.info);
  const code = tokensToColor ? tokensToColor.map(({text, style}) =>
    style ? '<span class="' + style + '">' + esc(text) + '</span>' : esc(text)).join("") : esc(t.content);
  return (
    '<section class="code" data-markdown="' +
    esc(env.lines.slice(...t.map).join("\n")) +
    '"><header><span>' +
    esc(t.info.trim().split(/\s+/,1)[0] || uiText("代码")) +
    '</span><div class="code-actions">' +
    button("collapse", "收起代码") +
    button("wrap", "自动换行") +
    button("expandCode", "全屏阅读") +
    button("copy", "复制代码") +
    '</div></header><pre><code class="syntax">' +
    code +
    "</code></pre></section>"
  );
};
md.renderer.rules.table_open = (tokens, i, options, env) =>
  '<section class="table" data-markdown="' +
  esc(env.lines.slice(...tokens[i].map).join("\n")) +
  '"><header><span>' + esc(uiText("表格")) + '</span>' +
  button("copyTable", "复制表格") +
  button("download", "下载表格") +
  button("expandTable", "全屏阅读") +
  "</header><div><table>";
md.renderer.rules.table_close = () => "</table></div></section>";
window.installReplyExtensions(md, uiText);
// Conversation disclosures also accept inline and nested tags. Leave the shared
// renderer used for exported images untouched, and never enable arbitrary HTML.
md.block.ruler.disable("disclosure");
const renderMarkdown = md.render.bind(md);
function disclosureTitle(raw) {
  const inline = md.parseInline(raw, {})[0].children;
  return inline.map(t => {
    if (t.type === "text" || t.type === "code_inline" || t.type === "math") return t.content;
    return t.type === "softbreak" || t.type === "hardbreak" ? " " : "";
  }).join("").trim();
}
function disclosureTags(source) {
  const lines = source.split("\n");
  for (const t of md.parse(source, {})) {
    if ((t.type === "fence" || t.type === "code_block") && t.map) {
      for (let n=t.map[0]; n<t.map[1]; n++) lines[n] = " ".repeat(lines[n].length);
    }
  }
  const masked = lines.join("\n");
  const tags = [];
  const regex = /<!--[\s\S]*?(?:-->|$)|(?<!\x60)(\x60+)(?!\x60)[\s\S]*?(?<!\x60)\1(?!\x60)|(?<!\\)<(\/?)(details|summary)(?=[\s/>])((?:[^<>"']|"[^"]*"|'[^']*')*)>/gi;
  for (const match of masked.matchAll(regex)) {
    if (!match[3]) continue;
    if (tags.length >= 2048) return [];
    const attrs = match[4].replace(/=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/g, "=");
    tags.push({start:match.index, end:match.index+match[0].length, name:match[2]+match[3].toLowerCase(),
      open:/\sopen(?=[\s=/]|$)/i.test(attrs)});
  }
  return tags;
}
md.render = (raw, env = {}) => {
  const source = raw.replace(/\r\n?/g, "\n");
  const prose = text => renderMarkdown(text, {fileNames:env.fileNames,lines:text.split("\n")});
  if (!/<details[\s/>]/i.test(source)) return prose(source);
  const tags = disclosureTags(source);
  function section(from, until, start, end, depth) {
    if (depth >= 16) return prose(source.slice(from,until));
    let output = "", cursor = from;
    for (let i=start; i<end; i++) {
      const tag = tags[i];
      if (tag.name !== "details") continue;
      let level = 1, j = i+1;
      for (; j<end; j++) {
        if (tags[j].name === "details") level++;
        if (tags[j].name === "/details" && --level === 0) break;
      }
      if (j === end) break;
      const summary = tags[i+1], summaryEnd = tags[i+2];
      const hasTitle = j > i+2 && summary.name === "summary" && summaryEnd.name === "/summary" &&
        !source.slice(tag.end,summary.start).trim();
      const title = hasTitle ? disclosureTitle(source.slice(summary.end,summaryEnd.start)) : "";
      output += prose(source.slice(cursor,tag.start)) + (tag.open ? "<details open>" : "<details>") +
        "<summary>" + esc(title || uiText("详细内容")) + "</summary>" +
        section(hasTitle ? summaryEnd.end : tag.end,tags[j].start,hasTitle ? i+3 : i+1,j,depth+1) + "</details>";
      cursor = tags[j].end;
      i = j;
    }
    return output + prose(source.slice(cursor,until));
  }
  return section(0,source.length,0,tags.length,0);
};
const root = document.querySelector("main");
function trimDeliverableLinks(source, names) {
  if (!names?.length || !source.includes("\n")) return source;
  const counts = new Map();
  for (const name of names) {
    const base = name.split("/").pop().toLowerCase();
    counts.set(base, (counts.get(base) || 0) + 1);
  }
  let fence = "", prose = false, removed = false;
  const keep = source.split(/\r\n|\n|\r/).filter(line => {
    const trimmed = line.trim(), marker = trimmed.match(/^(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[0];
      else if (marker[0][0] === fence[0] && marker[0].length >= fence.length && marker[0] === trimmed) fence = "";
      return true;
    }
    if (fence || /^( {4}|\t)/.test(line)) return true;
    let path = "";
    if (trimmed.startsWith("MEDIA:")) path = trimmed.slice(6).trim();
    else if (/^[\[<]/.test(trimmed)) {
      const tokens = md.parse(trimmed, {});
      const inline = tokens[1]?.children;
      if (tokens.length === 3 && tokens[0].type === "paragraph_open" && inline?.[0]?.type === "link_open" &&
          inline.findIndex(t => t.type === "link_close") === inline.length - 1) path = inline[0].attrGet("href") || "";
    }
    path = path.replace(/\\/g, "/");
    const scheme = path.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
    if (path && (!scheme || ["file","localfile","sandbox"].includes(scheme) || /^[a-z]:\//i.test(path))) {
      let base = path.split(/[?#]/)[0];
      try { base = decodeURIComponent(base); } catch (_) {}
      base = base.split("/").pop().toLowerCase();
      if (base.trim() && counts.get(base) === 1) { removed = true; return false; }
    }
    if (trimmed) prose = true;
    return true;
  });
  return removed && prose ? keep.join("\n").trimEnd() : source;
}
// Distribute whole pixels as Android RemoteMarkdownTables.widths does. A
// readable minimum wins over fitting the viewport when the sheet is wide.
function tableWidths(preferred, available, minimum) {
  const min = minimum.map(Math.ceil);
  const natural = preferred.map((n,i) => Math.max(n,min[i]));
  const sum = a => a.reduce((total,n) => total+n,0);
  const low = sum(min), high = sum(natural);
  const widths = low >= available ? min : high <= available
    ? natural.map(n => n+(available-high)/natural.length)
    : natural.map((n,i) => min[i]+(n-min[i])*(available-low)/(high-low));
  const pixels = widths.map(Math.floor);
  const indices = pixels.map((_,i) => i).sort((a,b) => (widths[b]-pixels[b])-(widths[a]-pixels[a]));
  for (const i of indices.slice(0,Math.max(0,available-sum(pixels)))) pixels[i]++;
  return pixels;
}
const measured = new WeakMap();
function tableEdges() {
  this.classList.toggle("more-left", this.scrollLeft > 0.5);
  this.classList.toggle("more-right", this.scrollWidth-this.clientWidth-this.scrollLeft > 0.5);
}
// Report only horizontal scrollers, in units of the Web component's width.
// Native gesture arbitration needs the initial hit before ArkWeb processes a drag.
let lastRegions = "";
function reportScrollRegions() {
  if (!window.bridge?.setScrollRegions || document.body.classList.contains("expanded-table")) return;
  const width = document.documentElement.clientWidth;
  if (!width) return;
  const regions = [];
  for (const el of root.querySelectorAll(".table > div, pre, .katex-display, .table .katex")) {
    if (el.scrollWidth <= el.clientWidth + 1) continue;
    const r = el.getBoundingClientRect();
    regions.push([r.left/width, r.top/width, r.right/width, r.bottom/width]);
  }
  const data = JSON.stringify(regions);
  if (lastRegions !== data) {
    window.bridge.setScrollRegions(data);
    lastRegions = data;
  }
}
function layoutTables() {
  for (const table of root.querySelectorAll(".table table")) {
    const available = table.parentElement.clientWidth;
    if (!available || measured.get(table) === available) continue;
    const columns = table.rows[0]?.cells.length;
    if (!columns) continue;
    const inlineColumns = columns >= 3 && !document.body.classList.contains("expanded-table");
    if (!measured.has(table)) table.parentElement.addEventListener("scroll",tableEdges,{passive:true});
    if (columns * table.rows.length > 500) {
      // Keep native layout for large tables. Estimate full-width glyphs without measuring every cell.
      if (inlineColumns && !measured.has(table)) {
        const headers = table.rows[0].cells;
        for (let column = 0; column < columns; column++) {
          for (let row = 1; row < table.rows.length; row++) {
            const text = table.rows[row].cells[column].textContent.trim().slice(0,20);
            if (text.replace(/[^\x00-\xff]/g, "xx").length >= 20) {
              headers[column].style.minWidth = "12.25em";
              break;
            }
          }
        }
      }
      tableEdges.call(table.parentElement);
      measured.set(table,available);
      continue;
    }
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) continue;
    const style = getComputedStyle(table.rows[0].cells[0]);
    // Table cells are border-box. Reserve both padding edges and the grid line
    // before rounding widths, otherwise short headers and dates wrap by one glyph.
    const em = parseFloat(style.fontSize);
    const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) +
      (parseFloat(style.borderInlineEndWidth) || 0) + 1;
    const rows = Array.from(table.rows, r => Array.from(r.cells, c => c.textContent.trim()));
    const wide = columns >= 5 && rows.slice(1).some(row => row[0].length >= 10);
    const minimum = rows[0].map((_,i) => wide ? em*(i ? 5.5 : 6.5)+pad : em*(i ? 4.8 : 3.8));
    const preferred = minimum.slice();
    const width = word => ctx.measureText(word.slice(0,64)).width+pad;
    rows.forEach((row,r) => {
      ctx.font = (r ? "400 " : "600 ") + style.fontSize + " " + style.fontFamily;
      row.forEach((value,c) => {
        const ideal = width(value);
        preferred[c] = Math.max(preferred[c],Math.min(ideal,18*em));
        if (r === 0) minimum[c] = Math.max(minimum[c],Math.min(ideal,5.2*em));
        else if (inlineColumns && ideal >= 10*em+pad) {
          // Match Android: reserve ten full-width glyphs plus padding and rounding.
          minimum[c] = Math.max(minimum[c],10.25*em+pad);
        }
        if (c === 0 && value.length >= 10) minimum[c] = Math.max(minimum[c],6.5*em);
        if (value.length <= 24 && /^(?:约\s*)?[-+¥￥$€£]?\d[\d,.]*(?:\s*(?:元|万元|亿元|%|℃|°C|[A-Za-z]+))?$/.test(value))
          minimum[c] = Math.max(minimum[c],Math.min(ideal,10*em));
        for (const [word] of value.slice(0,512).matchAll(/[A-Za-z0-9]+(?:[,./:%°_-][A-Za-z0-9]+)*/g))
          minimum[c] = Math.max(minimum[c],Math.min(width(word),7*em));
      });
    });
    const widths = tableWidths(preferred,available,minimum);
    table.style.tableLayout = "fixed";
    table.style.width = widths.reduce((a,b) => a+b,0)+"px";
    widths.forEach((width,c) => table.rows[0].cells[c].style.width = width+"px");
    tableEdges.call(table.parentElement);
    measured.set(table,available);
  }
  reportScrollRegions();
}
if (typeof ResizeObserver !== "undefined") {
  new ResizeObserver(layoutTables).observe(root);
  root.addEventListener("toggle",layoutTables,true);
}
function retainControls(node,old) {
  const controls = el => [el,...el.querySelectorAll("details,.code")];
  const previous = controls(old);
  controls(node).forEach((current,i) => {
    const prior = previous[i];
    if (!prior) return;
    if (current.matches("details") && prior.matches("details") &&
        current.querySelector("summary").textContent === prior.querySelector("summary").textContent)
      current.open = prior.open;
    if (current.matches(".code") && prior.matches(".code")) {
      const pre = current.querySelector("pre"), before = prior.querySelector("pre");
      pre.hidden = before.hidden;
      pre.className = before.className;
      setCollapseLabel(current.querySelector('[data-action="collapse"]'), pre.hidden);
      current.querySelector('[data-action="wrap"]').setAttribute("aria-pressed", String(pre.classList.contains("wrap")));
    }
  });
}
window.showReply = function (source, expanded, fileNames, language, strings) {
  labels = strings || {};
  document.documentElement.lang = language || "zh-Hans";
  source = trimDeliverableLinks(source, fileNames);
  document.body.classList.toggle("expanded-table", !!expanded);
  const template = document.createElement("template");
  template.innerHTML = md.render(source, {fileNames});
  // A table inside a quote or list can carry its Markdown container into the reader.
  const selected = expanded && template.content.querySelector("section.table");
  const next = selected ? [selected] : Array.from(template.content.children);
  const scrollPositions = [];
  next.forEach((node, i) => {
    const old = root.children[i];
    if (!old) {
      root.append(node);
      return;
    }
    if (old.dataset.source === node.outerHTML) return;
    const original = node.outerHTML;
    if (node.matches("details,.code") || node.querySelector("details,.code")) retainControls(node,old);
    // Streaming appends rows and code lines. Restore the reader's horizontal
    // position after the replacement has its final column widths.
    const selector = ".table > div,.code > pre";
    const prior = old.querySelectorAll(selector);
    node.querySelectorAll(selector).forEach((el,j) => {
      const previous = prior[j];
      if (previous?.scrollLeft && previous.tagName === el.tagName &&
          (el.tagName === "PRE" || previous.querySelector("thead")?.textContent === el.querySelector("thead")?.textContent))
        scrollPositions.push([el,previous.scrollLeft]);
    });
    old.replaceWith(node);
    node.dataset.source = original;
  });
  while (root.children.length > next.length) root.lastElementChild.remove();
  for (const node of root.children)
    if (!node.dataset.source) node.dataset.source = node.outerHTML;
  layoutTables();
  for (const [element,offset] of scrollPositions) element.scrollLeft = offset;
};
// Keep the selected revision even if a streaming reply replaces the original DOM.
let exportTable;
window.tablePng = function () {
  if (!exportTable) return "";
  const host = document.createElement("div");
  Object.assign(host.style, {position:"fixed", left:"-100000px", top:"0", width:exportTable.style.width});
  host.className = "table";
  host.append(exportTable);
  document.body.append(host);
  try {
    const bounds = exportTable.getBoundingClientRect();
    const scale = Math.min(devicePixelRatio, 4096 / Math.max(bounds.width, bounds.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(bounds.width * scale));
    canvas.height = Math.max(1, Math.ceil(bounds.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    ctx.fillStyle = matchMedia("(prefers-color-scheme: dark)").matches ? "#13161e" : "#fff";
    ctx.fillRect(0, 0, bounds.width, bounds.height);
    for (const cell of exportTable.querySelectorAll("th,td")) {
      const box = cell.getBoundingClientRect(), style = getComputedStyle(cell);
      const x = box.left - bounds.left, y = box.top - bounds.top;
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(x, y, box.width, box.height);
      ctx.strokeStyle = style.getPropertyValue("--grid").trim();
      ctx.strokeRect(x, y, box.width, box.height);
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const font = getComputedStyle(node.parentElement);
        ctx.font = font.fontStyle + " " + font.fontWeight + " " + font.fontSize + " " + font.fontFamily;
        ctx.fillStyle = font.color;
        ctx.textBaseline = "middle";
        const range = document.createRange();
        const lines = new Map();
        let offset = 0;
        for (const char of node.data) {
          range.setStart(node, offset);
          offset += char.length;
          range.setEnd(node, offset);
          const rect = range.getBoundingClientRect();
          if (!rect.width) continue;
          const line = lines.get(rect.top) || {left:rect.left, middle:rect.top + rect.height / 2, text:""};
          line.text += char;
          lines.set(rect.top, line);
        }
        for (const line of lines.values()) ctx.fillText(line.text, line.left - bounds.left, line.middle - bounds.top);
      }
    }
    return canvas.toDataURL("image/png").split(",")[1];
  } finally { host.remove(); }
};
function tableCsv(table) {
  return Array.from(table.rows, row => Array.from(row.cells, cell => {
    const value = cell.textContent.replace(/\s+/g, " ").trim();
    return /[",]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value;
  }).join(",")).join("\r\n");
}
function tableMarkdown(table) {
  const rows = Array.from(table.rows, (row) =>
    Array.from(row.cells, (c) =>
      c.textContent.trim().replace(/\s+/g, " ").replace(/[\\|]/g, "\\$&"),
    ),
  );
  if (!rows.length) return "";
  const columns = rows.reduce((count,row) => Math.max(count,row.length),0);
  for (const row of rows) while (row.length < columns) row.push("");
  rows.splice(1,0,Array(columns).fill("---"));
  return rows.map((row) => "| " + row.join(" | ") + " |").join("\n");
}

const copyTimers = new WeakMap();
const pendingCopies = new Map();
let copyRequest = 0;
window.replyCopyResult = (request, success) => {
  const b = pendingCopies.get(request);
  pendingCopies.delete(request);
  if (!success || !b?.isConnected) return;
  clearTimeout(copyTimers.get(b));
  b.innerHTML = icons.check;
  b.setAttribute("aria-label", uiText("已复制"));
  copyTimers.set(b, setTimeout(() => {
    b.innerHTML = icons[b.dataset.action];
    b.setAttribute("aria-label", b.title);
    copyTimers.delete(b);
  }, 1800));
};
function setCollapseLabel(button, hidden) {
  button.setAttribute("aria-expanded", String(!hidden));
  button.title = uiText(hidden ? "展开代码" : "收起代码");
  button.setAttribute("aria-label", button.title);
}
// The native reader toolbar shares the same copy and export paths as the inline table.
window.readerTableAction = function (download) {
  if (!document.body.classList.contains("expanded-table")) return;
  const action = download ? "download" : "copyTable";
  root.querySelector('section.table button[data-action="' + action + '"]')?.click();
};
root.addEventListener("click", async (e) => {
  const link = e.target.closest("a");
  if (link) {
    e.preventDefault();
    const raw = link.dataset.destination || "";
    if (raw && !raw.startsWith("#")) bridge.openLink(raw);
    return;
  }
  if (e.target.closest("summary")) window.bridge?.selectionFeedback?.();
  const b = e.target.closest("button");
  if (!b) return;
  const section = b.closest("section"),
    pre = section.querySelector("pre");
  switch (b.dataset.action) {
    case "wrap":
      b.setAttribute("aria-pressed", String(pre.classList.toggle("wrap")));
      window.bridge?.selectionFeedback?.();
      reportScrollRegions();
      break;
    case "collapse":
      pre.hidden = !pre.hidden;
      setCollapseLabel(b, pre.hidden);
      window.bridge?.selectionFeedback?.();
      reportScrollRegions();
      break;
    case "expandCode":
      bridge.openCode(pre.textContent,section.querySelector("header span").textContent);
      break;
    case "expandTable":
      bridge.openReader(section.dataset.markdown);
      break;
    case "download": {
      const table = section.querySelector("table");
      exportTable = table.cloneNode(true);
      exportTable.style.width = table.getBoundingClientRect().width + "px";
      bridge.openExport(tableCsv(table));
      break;
    }
    default: {
      const value = pre
        ? pre.textContent
        : tableMarkdown(section.querySelector("table"));
      const request = ++copyRequest;
      pendingCopies.set(request, b);
      bridge.copyText(value, request);
      break;
    }
  }
});
