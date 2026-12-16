import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext, createContext } from "node:vm";
import test from "node:test";

const context = createContext({
  document: { querySelector: () => ({ addEventListener() {} }) },
});
context.Prism = runInNewContext(readFileSync(new URL("../entry/src/main/resources/rawfile/chat/prism-reader.min.js", import.meta.url), "utf8") + ";Prism");
context.window = context;
for (const script of ["markdown-it.min.js", "katex.min.js", "code-tokens.js", "markdown-extensions.js", "reply.js"]) {
  const path = new URL(
    "../entry/src/main/resources/rawfile/chat/" + script,
    import.meta.url,
  );
  runInNewContext(readFileSync(path, "utf8"), context);
}
function render(source) {
  context.source = source;
  return runInNewContext(
    "md.render(source, { lines: source.split('\\n') })",
    context,
  );
}

test("assistant Markdown handles an unfinished fence and keeps formula-like code literal", () => {
  const html = render("## 标题\n\n**粗体**和 $x^2$\n\n```text\n$x$");
  for (const part of [
    "<h2>标题</h2>",
    "<strong>粗体</strong>",
    'class="katex"',
    '<pre><code class="syntax">$x$',
  ]) {
    assert.ok(html.includes(part), part);
  }
});
test("table actions preserve the source including inline formatting", () => {
  const html = render("| A | B |\n|---|---|\n| **左** | 右 |");
  assert.match(html, /data-markdown="\| A \| B \|/);
  assert.match(html, /复制表格/);
  assert.match(html, /<strong>左<\/strong>/);
});
test("only supported disclosures turn into HTML, and fenced tags stay literal", () => {
  const html = render(
    "<details open><summary>更多</summary>\n\n- A\n\n</details>\n\n<script>test</script>",
  );
  assert.match(html, /<details open><summary>更多<\/summary>/);
  assert.match(html, /<li>A<\/li>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(
    render("```html\n<details><summary>A</summary>\n</details>\n```"),
    /<details>/,
  );
});

test("only unique standalone local file links are hidden alongside prose", () => {
  const link = "[报告](sandbox:/dir/A+B.pdf)", file = "a+b.PDF";
  function trim(source, files = [file]) {
    return runInNewContext("trimDeliverableLinks(" + JSON.stringify(source) + "," + JSON.stringify(files) + ")",context);
  }
  assert.equal(trim("完成\n\n" + link), "完成");
  assert.equal(trim("完成\nMEDIA:file:///dir/a%2Bb.PDF"), "完成");
  for (const source of [link,link+"\n"+link,"完成\n    "+link,"完成\n~~~md\n"+link+"\n~~~",
    "完成\n请查看 "+link,"完成\n"+link+" 和 "+link,"完成\n[网页](https://example.org/A+B.pdf)"]) assert.equal(trim(source),source);
  assert.equal(trim("完成\n"+link,[file,file]),"完成\n"+link);
});

test("table CSV matches Android whitespace, quoting and row separators", () => {
  context.csvTable = {rows: [[" 名称 ", "备注"], ['A,B', '换行\n 与"引号"'], ["", "末行"]]
    .map(row => ({cells: row.map(textContent => ({textContent}))}))};
  assert.equal(runInNewContext("tableCsv(csvTable)", context),
    '名称,备注\r\n"A,B","换行 与""引号"""\r\n,末行');
});

test("inline copy waits for clipboard success and restarts feedback on repeated copies", async () => {
  let click, clipboardSuccess = false;
  const timers = new Map();
  let timerId = 0;
  const web = createContext({
    document: {querySelector: () => ({addEventListener: (_, listener) => { click = listener; }})},
    bridge: {copyText: (text, request) => { assert.equal(text, "example"); web.replyCopyResult(request, clipboardSuccess); }},
    setTimeout(callback, delay) { assert.equal(delay, 1800); timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  });
  web.window = web;
  for (const script of ["markdown-it.min.js", "markdown-extensions.js", "reply.js"]) {
    runInNewContext(readFileSync(new URL("../entry/src/main/resources/rawfile/chat/" + script, import.meta.url), "utf8"), web);
  }
  const button = { dataset:{action:"copy"}, isConnected:true, title:"复制代码", label:"复制代码",
    closest:() => ({querySelector:() => ({textContent:"example"})}),
    setAttribute(_, value) { this.label = value; } };
  const event = {target:{closest:selector => selector === "button" ? button : null}};
  await click(event);
  assert.equal(button.label, "复制代码");
  assert.equal(timers.size, 0);
  clipboardSuccess = true;
  await click(event);
  await click(event);
  assert.equal(button.label, "已复制");
  assert.equal(timers.size, 1);
  timers.get(timerId)();
  assert.equal(button.label, "复制代码");
});


test("fenced code highlights known languages while preserving literal code and escaping markup", () => {
  const code = 'def answer():\n  return "<img>"';
  const html = render("~~~py\n" + code + "\n~~~");
  const body = html.match(/<pre><code class="syntax">([\s\S]*?)<\/code>/)[1];
  assert.equal(body,
    '<span class="keyword">def</span> <span class="function">answer</span>():\n' +
    '  <span class="keyword">return</span> <span class="string">&quot;&lt;img&gt;&quot;</span>\n');
  for (const [label, source] of [["unknown", "return 1"], ["py", "x".repeat(20001)]]) {
    assert.ok(render("~~~" + label + "\n" + source + "\n~~~").includes('<code class="syntax">' + source + "\n</code>"));
  }
});

test("English Markdown controls preserve author text and explicit disclosure titles", () => {
  runInNewContext('labels = {"代码":"Code","表格":"Table","详细内容":"Details","复制代码":"Copy code","下载表格":"Download table"}', context);
  try {
    const html = render("~~~\n表格\n~~~\n\n| A | B |\n|---|---|\n| a | b |\n\n<details>\nbody\n</details>\n\n<details><summary>详细内容</summary>\ncontent\n</details>");
    for (const text of [">Code</span>", ">Table</span>", 'aria-label="Copy code"', 'title="Download table"', '>表格\n</code>', '<summary>Details</summary>', '<summary>详细内容</summary>']) {
      assert.ok(html.includes(text), text);
    }
  } finally { runInNewContext("labels = {}", context); }
});

test("table reader copies rectangular Markdown with escaped pipes and normalized whitespace", () => {
  context.readerRows = {rows:[["A", "B"],["one | two"],["三\n 四","5","6"]].map(row=>({cells:row.map(textContent=>({textContent}))}))};
  assert.equal(runInNewContext("tableMarkdown(readerRows)",context),
    "| A | B |  |\n| --- | --- | --- |\n| one \\| two |  |  |\n| 三 四 | 5 | 6 |");
  assert.equal(runInNewContext("tableMarkdown({rows:[]})",context),"");
});

test("copied Markdown preserves backslashes next to pipes and at cell boundaries", () => {
  const cells = ["C:\\docs\\", "left\\|right", "a\\\\b"];
  context.readerRows = {rows: [cells, cells].map(row => ({cells: row.map(textContent => ({textContent}))}))};
  const markdown = runInNewContext("tableMarkdown(readerRows)", context);
  const row = "| C:\\\\docs\\\\ | left\\\\\\|right | a\\\\\\\\b |";
  assert.equal(markdown, row + "\n| --- | --- | --- |\n" + row);
  const html = render(markdown);
  for (const value of cells) assert.ok(html.includes("<td>" + value + "</td>"), value);
});

test("the reader shares inline copy and download handlers without routing to other messages", () => {
  const calls=[];
  const body = context.document.body;
  let expanded = false;
  context.document.body = {classList:{contains:name=>expanded && name==="expanded-table"}};
  const root = runInNewContext("root",context);
  root.querySelector = selector => ({click:()=>calls.push(selector)});
  try {
    context.readerTableAction(true);
    assert.deepEqual(calls,[]);
    expanded=true;
    context.readerTableAction(false);
    context.readerTableAction(true);
    assert.deepEqual(calls,['section.table button[data-action="copyTable"]','section.table button[data-action="download"]']);
  } finally {
    context.document.body=body;
    delete root.querySelector;
  }
});
