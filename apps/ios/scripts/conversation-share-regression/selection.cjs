// Measure the production share Markdown selection anchor across content types.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const assets = path.join(root, 'LobsterAI/Resources/MarkdownAssets');
const source = fs.readFileSync(path.join(root, 'LobsterAI/Remote/RemoteMarkdownView.swift'), 'utf8');
const css = source.match(/<style>([\s\S]*?)<\/style>/)[1]
  .replaceAll('\\(tone.lightCSS)', '#30323a').replaceAll('\\(tone.darkCSS)', '#eee')
  .replaceAll('\\(bodyPointSize)', '17');
(async () => {
  const browser = await chromium.launch({headless:true, ...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {})});
  try {
    const page = await browser.newPage({viewport:{width:354,height:600}});
    const scenarios = [
      ['paragraph', '<p id="anchor">首行文字需要对齐。</p>' + '<p>长回复继续。</p>'.repeat(300), '#anchor', true],
      ['heading', '<h1 id="anchor">首行标题</h1><p>正文。</p>', '#anchor', true],
      ['list', '<ul><li id="anchor">列表首行</li><li>第二行</li></ul>', '#anchor', true],
      ['disclosure', '<details><summary id="anchor">另一种读法</summary><p id="disclosed">完整的补充说明</p></details>', '#anchor', true],
      ['formula', '<span class="math-source math-display" data-display="true">\\frac{1}{2}+\\sum_{i=1}^{n} i</span><p>解释。</p>', '.katex-html', false],
      ['inline-formula', '<p><span class="math-source math-inline" data-display="false">x^2</span> 是平方。</p>', '.katex-html', false],
      ['wide-formula', '<span class="math-source math-display" data-display="true">S_{12}=\\sum_{j=1}^{12}(2j+1)=2\\sum_{j=1}^{12}j+12=2\\cdot78+12=156+12=\\boxed{168}</span><p>ANSWER-END</p>', '.katex-html', false],
    ];
    for (const [name, body, anchor, text] of scenarios) {
      await page.goto('about:blank');
      await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body class="share"><main id="content">${body}</main></body></html>`);
      await page.addStyleTag({path:path.join(assets,'katex.min.css')});
      await page.evaluate(() => {
        window.messages=[];
        window.webkit={messageHandlers:{remoteMarkdownHeight:{postMessage: v=>messages.push(v)}}};
        window.remoteMarkdownOptions={animate:false,streaming:false};
      });
      await page.addScriptTag({path:path.join(assets,'katex.min.js')});
      await page.addScriptTag({path:path.join(assets,'math-layout.js')});
      await page.addScriptTag({path:path.join(assets,'remote-markdown.js')});
      await page.evaluate(()=>remoteMarkdown.mount('test'));
      await page.waitForFunction(()=>messages.length>0);
      const values=await page.evaluate(({anchor,text})=>{
        const el=document.querySelector(anchor), root=document.querySelector('#content');
        let rect=el.getBoundingClientRect();
        if(text){const range=document.createRange();range.selectNodeContents(el);rect=range.getClientRects()[0];}
        return {expected:rect.top+rect.height/2-root.getBoundingClientRect().top, actual:messages.at(-1).firstLineCenter};
      },{anchor,text});
      assert(Math.abs(values.expected-values.actual)<1,`${name}: ${JSON.stringify(values)}`);
      console.log(`PASS: ${name} selection mark matches first rendered content`);
      if (name === 'disclosure') {
        assert.equal(await page.locator('details').evaluate(el=>el.open),true);
        assert.equal(await page.locator('#disclosed').isVisible(),true);
        assert.equal(await page.evaluate(()=>messages.at(-1).height>=document.querySelector('#disclosed').getBoundingClientRect().bottom),true);
        console.log('PASS: selection expands supplemental content and reports its full height');
      }
      if (name === 'wide-formula') {
        for (const width of [240, 620, 354]) {
          await page.setViewportSize({width,height:600});
          await page.waitForFunction(()=>{
            const el=document.querySelector('.math-source'), r=el.getBoundingClientRect();
            return r.width>0 && el.scrollWidth<=el.clientWidth+2 && r.right<=window.innerWidth+1;
          });
          assert.equal(await page.locator('.katex').count(),1);
          assert.equal(await page.locator('#content').textContent().then(t=>t.endsWith('ANSWER-END')),true);
        }
        console.log('PASS: share selection math stays complete after narrowing and widening');
      }
    }
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
