window.installReplyExtensions = function(md, label = text => text) {
  const esc = value => md.utils.escapeHtml(value);
// CommonMark sees punctuation inside 字**“词”**字. Only relax the delimiter
// rules for complete pairs, so partial replies cannot consume later emphasis.
md.inline.ruler.before("emphasis", "quoted_strong", (state, silent) => {
  const {src, pos} = state;
  if (silent || !src.startsWith("**", pos) || src[pos + 2] === "*") return false;
  if (!state.quotedStrongPositions) {
    state.quotedStrongPositions = new Set();
    // In **“猫”**粗体** the middle delimiter already opens a complete word.
    const quoted = /(?<![\\*])\*\*(“[^*\r\n]*”|‘[^*\r\n]*’|「[^*\r\n]*」|『[^*\r\n]*』)\*\*(?!\*|[^\s*]+\*\*(?=\s|$))/g;
    for (const match of src.matchAll(quoted)) {
      state.quotedStrongPositions.add(match.index);
      state.quotedStrongPositions.add(match.index + match[0].length - 2);
    }
  }
  if (!state.quotedStrongPositions.has(pos)) return false;
  const {can_open, can_close} = state.scanDelims(pos, true);
  for (let i = 0; i < 2; i++) {
    state.push("text", "", 0).content = "*";
    state.delimiters.push({
      marker: 0x2a, length: 2, token: state.tokens.length - 1, end: -1,
      open: can_open || /[“‘「『]/.test(src[pos + 2]),
      close: can_close || /[”’」』]/.test(src[pos - 1]),
    });
  }
  state.pos += 2;
  return true;
});
// A dollar starting the next price ($10 per seat, $12 monthly) cannot close math.
md.inline.ruler.before("escape", "math", (state, silent) => {
  const s = state.src.slice(state.pos);
  const match =
    /^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)|\$(?!\s)([^$\n]+?)(?<![\s\\])\$(?!\d))/.exec(
      s,
    );
  if (!match) return false;
  if (!silent) {
    const t = state.push("math", "", 0);
    t.content = match[1] || match[2] || match[3] || match[4];
    t.block = !!(match[1] || match[2]);
  }
  state.pos += match[0].length;
  return true;
});
md.renderer.rules.math = (tokens, i) =>
  window.katex.renderToString(tokens[i].content, {
    displayMode: tokens[i].block,
    throwOnError: false,
    trust: false,
    output: "html",
  });
// Accept the Android disclosure syntax without enabling arbitrary HTML.
md.block.ruler.before(
  "html_block",
  "disclosure",
  (state, start, end, silent) => {
    const line = (n) =>
      state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]);
    const opening = /^<details(?:\s+(open))?\s*>\s*(.*)$/i.exec(line(start));
    if (!opening || state.level >= 16) return false;
    let body = start + 1;
    const summary = opening[2] || (body < end ? line(body) : "");
    const title = /^<summary>(.*?)<\/summary>\s*$/i.exec(summary);
    if (!title && opening[2]) return false;
    if (title && !opening[2]) body++;
    let depth = 1,
      close = body,
      fence = "";
    for (; close < end; close++) {
      const current = line(close).trim();
      const marker = /^(`{3,}|~{3,})/.exec(current);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length)
          fence = "";
        continue;
      }
      if (fence) continue;
      if (/^<details(?:\s|>)/i.test(current)) depth++;
      if (/^<\/details>$/i.test(current) && --depth === 0) break;
    }
    if (close >= end) return false;
    if (silent) return true;
    const token = state.push("disclosure_open", "details", 1);
    token.content = title ? title[1] : label("详细内容");
    token.markup = opening[1] || "";
    state.md.block.tokenize(state, body, close);
    state.push("disclosure_close", "details", -1);
    state.line = close + 1;
    return true;
  },
);
md.renderer.rules.disclosure_open = (tokens, i) =>
  "<details" +
  (tokens[i].markup ? " open" : "") +
  "><summary>" +
  esc(tokens[i].content) +
  "</summary>";
md.renderer.rules.disclosure_close = () => "</details>";
};
