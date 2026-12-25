// Run with NODE_PATH pointing to an installed playwright package directory.
// Uses the production JS and KaTeX assets; no server or account is needed.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const assets = path.join(root, 'LobsterAI/Resources/MarkdownAssets');
const source = fs.readFileSync(path.join(root, 'LobsterAI/Remote/RemoteMarkdownView.swift'), 'utf8');
const css = source.match(/<style>([\s\S]*?)<\/style>/)[1]
  .replaceAll('\\(tone.lightCSS)', '#252631').replaceAll('\\(tone.darkCSS)', '#eeeef3')
  .replaceAll('\\(bodyPointSize)', '17');
const highlightScript = fs.readFileSync(path.join(root, 'Pods/Down/Sources/Down/Resources/DownView.bundle/js/highlight.min.js'), 'utf8')
  .replace(/<\/script/gi, '<\\/script');
function documentHTML(body) {
  return `<!doctype html><html><head><style>${css}</style></head><body><main id="content">${body}</main><script>${highlightScript}</script></body></html>`;
}
(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    let revision = 0;
    async function mount(body, options = {}, fallback = false) {
      await page.goto('about:blank');
      await page.setContent(documentHTML(body));
      await page.evaluate(({ options, fallback }) => {
        window.messages = []; window.frames = new Map(); window.clock = 0; window.frameID = 0;
        window.webkit = { messageHandlers: { remoteMarkdownHeight: { postMessage: value => messages.push(value) } } };
        window.requestAnimationFrame = callback => { frames.set(++frameID, callback); return frameID; };
        window.cancelAnimationFrame = id => frames.delete(id);
        window.advance = count => {
          for (let i = 0; i < count; i++) {
            clock += 34;
            const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(clock));
          }
        };
        if (fallback) Intl.Segmenter = undefined;
        window.remoteMarkdownOptions = { generation: 'initial', animate: true, streaming: true, ...options };
      }, { options, fallback });
      await page.addStyleTag({ path: path.join(assets, 'katex.min.css') });
      await page.addScriptTag({ path: path.join(assets, 'katex.min.js') });
      await page.addScriptTag({ path: path.join(assets, 'remote-markdown.js') });
      await page.evaluate(() => window.remoteMarkdown.mount('initial'));
      await page.waitForFunction(() => messages.length > 0);
    }
    async function update(body, options = {}) {
      await page.evaluate(payload => window.remoteMarkdown.update(payload), {
        document: documentHTML(body), generation: `revision-${++revision}`,
        animate: true, streaming: true, ...options
      });
    }
    async function advance(frames) { await page.evaluate(n => window.advance(n), frames); }
    const js = '// 直接打印\ndijkstra(n, edges, 0, { directed: false, log: true });\nconst html = "<img src=x onerror=alert(1)>";';
    const escaped = js.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const codeBlock = `<pre><code class="language-js">${escaped}</code></pre>`;
    await mount(codeBlock, { animate: false, streaming: false });
    assert.equal(await page.locator('pre code').textContent(), js);
    assert.equal(await page.locator('pre img').count(), 0);
    assert(await page.locator('.hljs-keyword').count() > 0);
    assert.equal(await page.locator('.hljs-comment').first().textContent(), '// 直接打印');
    assert.equal(await page.locator('.hljs-keyword').first().evaluate(el => getComputedStyle(el).color), 'rgb(166, 38, 164)');
    await page.screenshot({ path: '/tmp/lobster-code-highlight-light.png', fullPage: true });
    await page.emulateMedia({ colorScheme: 'dark' });
    assert.equal(await page.locator('.hljs-keyword').first().evaluate(el => getComputedStyle(el).color), 'rgb(198, 120, 221)');
    await page.screenshot({ path: '/tmp/lobster-code-highlight-dark.png', fullPage: true });
    await page.emulateMedia({ colorScheme: 'light' });
    await update(codeBlock.replace('language-js', 'language-javascript'), { animate: false });
    assert.equal(await page.locator('pre code').textContent(), js);
    assert(await page.locator('.hljs-keyword').count() > 0);
    await update('<pre><code class="language-js">const value = "unfinished</code></pre>', { animate: false });
    assert(await page.locator('.hljs-keyword').count() > 0);
    await update('<pre><code class="language-unknown">raw &lt;code&gt;</code></pre><p><code>inline</code></p>', { animate: false });
    assert.equal(await page.locator('pre code').textContent(), 'raw <code>');
    assert.equal(await page.locator('code span').count(), 0);
    console.log('PASS: syntax colors, aliases, streaming, incomplete strings, escaped HTML and plaintext fallback');

    for (const [language, source] of Object.entries({
      swift: 'let name = "中文" // comment', python: 'def greet():\n    return "hello"',
      json: '{"value": 42, "ok": true}', html: '<script>alert("x")</script>',
      css: 'body { color: red; }', bash: 'echo "hello"', sql: 'SELECT * FROM users;'
    })) {
      const encoded = source.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      await update(`<pre><code class="language-${language}">${encoded}</code></pre>`, { animate: false });
      assert.equal(await page.locator('pre code').textContent(), source, language);
      assert(await page.locator('pre span').count() > 0, language);
      assert.equal(await page.locator('pre script').count(), 0);
    }
    const longSource = 'const long = "' + 'x'.repeat(100001) + '";';
    await update(`<pre><code class="language-js">${longSource}</code></pre>`, { animate: false });
    assert.equal(await page.locator('pre code').textContent(), longSource);
    assert.equal(await page.locator('pre span').count(), 0);
    await update(codeBlock + '<p>tail</p>', { animate: false });
    await page.evaluate(() => {
      window.retainedCode = document.querySelector('pre');
      const range = document.createRange();
      range.selectNodeContents(retainedCode.querySelector('.hljs-keyword'));
      getSelection().removeAllRanges(); getSelection().addRange(range);
    });
    await update(codeBlock + '<p>tail updated</p>', { animate: false });
    assert.equal(await page.evaluate(() => document.querySelector('pre') === retainedCode), true);
    assert.equal(await page.evaluate(() => getSelection().toString()), 'const');
    assert.deepEqual(
      await page.evaluate(() => Array.from(document.querySelectorAll('.code-actions button')).map(b => b.dataset.action)),
      ['copy']
    );
    assert.equal(await page.locator('pre').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await page.evaluate(() => { window.hljs.highlight = () => { throw new Error('test failure'); }; });
    await update(codeBlock + '<p><strong>still renders</strong></p>', { animate: false });
    assert.equal(await page.locator('pre code').textContent(), js);
    assert.equal(await page.locator('strong').textContent(), 'still renders');
    await page.evaluate(() => { window.hljs = undefined; });
    await update(codeBlock + '<p>missing library</p>', { animate: false });
    assert.equal(await page.locator('pre code').textContent(), js);
    assert.equal(await page.locator('pre span').count(), 0);
    console.log('PASS: common languages preserve source, oversized code fallback, selection/scroll reuse, missing/throwing highlighter');

    const text = '中文输出👨‍👩‍👧‍👦👍🏽e\u0301🇨🇳。'.repeat(12);
    await mount(`<p id="prose">${text}</p>`);
    assert.equal(await page.locator('#prose').textContent(), '');
    const validPrefixes = new Set(['']);
    let prefix = '';
    for (const part of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
      prefix += part.segment; validPrefixes.add(prefix);
    }
    for (let i = 0; i < 30; i++) {
      await advance(1);
      assert(validPrefixes.has(await page.locator('#prose').textContent()), 'only complete graphemes are revealed');
    }
    assert.equal(await page.locator('#prose').textContent(), text);
    console.log('PASS: Chinese, combining accents, flags, skin tones and family emoji');

    const lead = '逐步展示的正文。'.repeat(15);
    const structure = `<p id="prose"><strong>${lead}</strong></p><p><a href="https://example.com">完整链接</a></p>` +
      '<pre><code>const html = "&lt;div&gt;";\nconsole.log(html);</code></pre>' +
      '<table><thead><tr><th>项目</th><th>结果</th></tr></thead><tbody><tr><td>测试</td><td>通过</td></tr></tbody></table>' +
      '<span class="math-source math-display" data-display="true">\\frac{a}{b}</span>' +
      '<details><summary>细节</summary><p>保留展开状态</p></details>';
    await mount(structure);
    await advance(5);
    assert((await page.locator('#prose').textContent()).length < lead.length);
    assert.equal(await page.locator('pre').isVisible(), false);
    assert.equal(await page.locator('a').getAttribute('href'), 'https://example.com');
    assert.equal(await page.locator('table th').count(), 2);
    assert.equal(await page.locator('.katex').count(), 1);
    await advance(30);
    assert.equal(await page.locator('pre').isVisible(), true);
    assert.equal(await page.locator('pre').textContent(), 'const html = "<div>";\nconsole.log(html);');
    assert.equal(await page.locator('table').isVisible(), true);
    await page.locator('summary').click();
    await update(structure + '<p id="tail">后续新增文字</p>');
    assert.equal(await page.locator('details').getAttribute('open'), '');
    assert.equal(await page.locator('#prose').textContent(), lead);
    await advance(30);
    assert.equal(await page.locator('#tail').textContent(), '后续新增文字');
    await page.screenshot({ path: '/tmp/lobster-markdown-stream.png', fullPage: true });
    console.log('PASS: intact links, code, tables, KaTeX, bold and retained disclosure state');

    const proseTable = '<table><thead><tr><th>类型</th><th>通俗解释</th><th>具体例子与影响</th><th>建议</th></tr></thead>' +
      '<tbody><tr><td>解释</td><td>你要一句话它给你一篇小作文</td><td>你只让它改一句邮件措辞它却先讲三段沟通原则</td><td>直接限制回复的格式和长度</td></tr></tbody></table>';
    const simpleTable = '<table><thead><tr><th>项目</th><th>说明</th></tr></thead>' +
      '<tbody><tr><td>示例</td><td>这里是可以在短表里正常换行的一段说明</td></tr></tbody></table>';
    await mount(proseTable + simpleTable, { animate: false });
    await page.evaluate(() => {
      const [wide, simple] = document.querySelectorAll('.table-scroll');
      const cells = Array.from(wide.querySelectorAll('td'));
      const readable = cells.slice(1).every(cell => {
        const style = getComputedStyle(cell);
        return cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) >= 10 * parseFloat(style.fontSize);
      });
      if (!readable || cells[0].clientWidth >= cells[1].clientWidth) throw Error('Unexpected prose or label width');
      if (document.documentElement.scrollWidth > innerWidth || simple.scrollWidth > simple.clientWidth) throw Error('Unexpected overflow');
      wide.scrollLeft = 50;
    });
    await update(proseTable + simpleTable + '<p>后续回复</p>', { animate: false });
    assert.equal(await page.locator('.table-scroll').first().evaluate(el => el.scrollLeft), 50);
    console.log('PASS: wide prose columns scroll locally and retain position while two-column tables fit');

    const formulaCell = '<td><span class="math-source math-inline">\\frac{a}{b}+x^2</span></td>';
    await mount('<table><thead><tr><th>编号</th><th>公式一</th><th>公式二</th></tr></thead>' +
      '<tbody><tr><td>A</td>' + formulaCell.repeat(2) + '</tr></tbody></table>', { animate: false });
    assert.equal(await page.locator('td .katex-mathml').count(), 2);
    assert.equal(await page.locator('th.prose-column').count(), 0);
    assert(await page.locator('.table-scroll').evaluate(el => el.scrollWidth <= el.clientWidth));
    console.log('PASS: short formulas fit without counting their hidden MathML and TeX twice');

    await mount('<p id="prose">开始</p>');
    let expected = '开始';
    for (let i = 0; i < 20; i++) {
      expected += '新的文本'.repeat(3);
      await update(`<p id="prose">${expected}</p>`);
      await advance(3);
    }
    assert((await page.locator('#prose').textContent()).length > 2, 'continuous updates must make progress');
    await update(`<p id="prose">${expected}最终完成</p>`, { streaming: false });
    await advance(12);
    assert.equal(await page.locator('#prose').textContent(), expected + '最终完成');
    assert.equal(await page.locator('#content').getAttribute('aria-busy'), 'false');
    assert.equal(await page.evaluate(() => messages.at(-1).settled), true);
    await update('<p id="prose">权威修正</p>', { animate: false, streaming: false });
    assert.equal(await page.locator('#prose').textContent(), '权威修正');
    console.log('PASS: rapid appends, bounded final drain and authoritative replacement');

    for (const options of [{ animate: false, streaming: false }, { reduceMotion: true }]) {
      await mount(`<p id="prose">${text}</p>`, options);
      assert.equal(await page.locator('#prose').textContent(), text);
      assert.equal(await page.evaluate(() => frames.size), 0);
    }
    await mount(`<p id="prose">${text}</p>`, {}, true);
    await advance(1);
    assert.equal(await page.locator('#prose').textContent(), text);
    console.log('PASS: history, reduced motion and safe older-WebKit fallback');

    await mount('<p id="prose">可以选择的原有正文</p><p><a href="https://example.com">链接</a></p>' +
      '<details><summary>保留焦点</summary>内容</details>', { animate: false });
    await page.evaluate(() => {
      window.stableLink = document.querySelector('a');
      document.querySelector('summary').focus();
    });
    await update('<p id="prose">可以选择的原有正文</p><p><a href="https://example.com">链接</a></p>' +
      '<details><summary>保留焦点</summary>内容</details><p>追加尾部</p>');
    assert(await page.evaluate(() => stableLink === document.querySelector('a')));
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'SUMMARY');
    await advance(30);
    await page.evaluate(() => {
      const node = document.querySelector('#prose').firstChild;
      getSelection().setBaseAndExtent(node, 6, node, 2);
    });
    const selected = await page.evaluate(() => getSelection().toString());
    await update('<p id="prose">可以选择的原有正文' + '新字'.repeat(30) + '</p>');
    for (let i = 0; i < 30; i++) {
      await advance(1);
      assert.equal(await page.evaluate(() => getSelection().toString()), selected);
    }
    console.log('PASS: stable links, disclosure keyboard focus and selection during tail updates');

    await mount('<pre><code>' + 'long code '.repeat(100) + '</code></pre><p>尾部</p>', { animate: false });
    assert.equal(await page.locator('pre').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await update('<pre><code>' + 'long code '.repeat(100) + '</code></pre><p>尾部更新</p>');
    assert.equal(await page.locator('pre').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await advance(30);
    await update('<p>替换成短内容</p>', { animate: false, streaming: false });
    assert(await page.evaluate(() => messages.at(-1).height < 60));
    const count = await page.evaluate(() => messages.length);
    await advance(30);
    assert.equal(await page.evaluate(() => messages.length), count);
    console.log('PASS: default word wrap, shrinking height and no idle measurement loop');

    await page.setViewportSize({ width: 812, height: 375 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await mount(structure, { animate: false, streaming: false });
    await page.evaluate(() => document.body.style.fontSize = '32px');
    await page.screenshot({ path: '/tmp/lobster-markdown-stream-dark-large.png', fullPage: true });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    console.log('PASS: landscape, dark mode and enlarged text have no page overflow');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
