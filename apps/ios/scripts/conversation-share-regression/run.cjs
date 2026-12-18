const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const root = path.resolve(__dirname, '../..');
const assets = path.join(root, 'LobsterAI/Resources/MarkdownAssets');
const source = fs.readFileSync(path.join(root,'LobsterAI/Remote/ConversationShareDocument.swift'),'utf8');
const css = source.match(/<style>([\s\S]*?)<\/style>/)[1];
(async()=>{
  const server = http.createServer((req,res)=>{
    const file = path.join(assets,decodeURIComponent(req.url));
    if (!file.startsWith(assets+path.sep) || !fs.existsSync(file)) {res.writeHead(404);res.end();return;}
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  try {
    const page = await browser.newPage({viewport:{width:540,height:600}});
    async function mount(body,{delayImages=false,missingFonts=false}={}) {
      await page.goto(base+'/katex.min.css');
      await page.unroute('**/fonts/**');
      await page.route('**/fonts/**',async route=>{
        await new Promise(r=>setTimeout(r,600));
        if(missingFonts) await route.abort(); else await route.continue();
      });
      await page.setContent(`<html><head><link rel="stylesheet" href="${base}/katex.min.css"><style>${css}</style></head><body><main id="capture"><div data-share-block="a">${body}</div></main></body></html>`);
      await page.evaluate(delayImages=>{
        window.shareConfiguration={jobID:'test',blocks:['a']};
        if(delayImages){const original=HTMLImageElement.prototype.decode; HTMLImageElement.prototype.decode=async function(){await new Promise(r=>setTimeout(r,900));return original.call(this);};}
      },delayImages);
      await page.addScriptTag({path:path.join(assets,'katex.min.js')});
      await page.addScriptTag({path:path.join(assets,'math-layout.js')});
      await page.addScriptTag({path:path.join(assets,'conversation-share.js')});
    }
    const formula='<span class="math-source math-display" data-display="true">\\frac{1}{2}+\\sum_{i=1}^{n} i</span>';
    await mount(formula+'<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=">',{delayImages:true});
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(()=>conversationShare.state().ready),false);
    await page.waitForFunction(()=>conversationShare.state().ready);
    assert.equal(await page.locator('.katex').count(),1);
    console.log('PASS: waits for delayed fonts and decoded images');
    await mount(formula,{missingFonts:true});
    await page.waitForFunction(()=>conversationShare.state().ready);
    assert.equal(await page.locator('[data-math-state=fallback]').count(),1);
    assert.equal(await page.locator('.katex-error').count(),0);
    console.log('PASS: failed fonts silently preserve formula source');
    const wideFormula = 'S_{12}=\\sum_{j=1}^{12}(2j+1)=2\\sum_{j=1}^{12}j+12=2\\cdot78+12=156+12=\\boxed{168}';
    await mount(`<span class="math-source math-display" data-display="true">${wideFormula}</span>`);
    await page.waitForFunction(()=>conversationShare.state().ready || conversationShare.state().error);
    assert.equal(await page.evaluate(()=>conversationShare.state().error),null);
    assert.equal(await page.locator('[data-math-state=fallback]').count(),0);
    assert.equal(await page.locator('.katex annotation').textContent(),wideFormula);
    assert.equal(await page.locator('.katex-html').evaluate(el=>{
      const tops=[...el.children].map(child=>child.getBoundingClientRect().top);
      return Math.max(...tops)-Math.min(...tops)>20;
    }),true);
    assert.equal(await page.locator('.math-source').evaluate(el=>el.scrollWidth<=el.clientWidth+2),true);
    console.log('PASS: long equation wraps across rows while preserving rendered math and source');
    await mount(`<span class="math-source math-display" data-display="true">\\text{${'M'.repeat(28)}}</span>`);
    await page.waitForFunction(()=>conversationShare.state().ready || conversationShare.state().error);
    assert.equal(await page.evaluate(()=>conversationShare.state().error),null);
    assert.equal(await page.locator('[data-math-state=rendered]').count(),1);
    assert.equal(await page.locator('.math-source').evaluate(el=>parseFloat(el.style.fontSize)>0 && parseFloat(el.style.fontSize)<18),true);
    assert.equal(await page.locator('.math-source').evaluate(el=>el.scrollWidth<=el.clientWidth+2),true);
    console.log('PASS: moderately wide display formula scales to fit and stays rendered');
    const matrix = '\\begin{bmatrix}'+Array.from({length:24},(_,i)=>`x_{${i}}`).join('&')+'\\end{bmatrix}';
    await mount(`<span class="math-source math-display" data-display="true">${matrix}</span>`);
    await page.waitForFunction(()=>conversationShare.state().ready || conversationShare.state().error);
    assert.equal(await page.evaluate(()=>conversationShare.state().error),null);
    assert.equal(await page.locator('[data-math-state=rendered]').count(),1);
    assert.equal(await page.locator('.katex annotation').textContent(),matrix);
    assert.equal(await page.locator('.math-source').evaluate(el=>el.scrollWidth<=el.clientWidth+2 && parseFloat(el.style.fontSize)<18*0.8),true);
    console.log('PASS: indivisible wide matrix scales as a unit without falling back to source');
    await mount(`<details><summary>Inline formula</summary><p><span class="math-source math-inline">${wideFormula}</span></p></details>`);
    await page.waitForFunction(()=>conversationShare.state().ready || conversationShare.state().error);
    assert.equal(await page.evaluate(()=>conversationShare.state().error),null);
    assert.equal(await page.locator('[data-math-state=rendered]').count(),1);
    assert.equal(await page.locator('.katex annotation').textContent(),wideFormula);
    assert.equal(await page.locator('.math-source').evaluate(el=>el.scrollWidth<=el.clientWidth+2),true);
    console.log('PASS: long inline math also wraps inside a narrower details container');
    await mount('<div style="width:700px">Unrecoverable overflow</div>');
    await page.waitForFunction(()=>conversationShare.state().error);
    assert.equal(await page.evaluate(()=>conversationShare.state().error),'layout');
    console.log('PASS: unhandled content overflow still prevents a clipped export');
    const long = Array.from({length:350},(_,i)=>`<p>Paragraph ${i}: 完整正文，不遗漏任何一段。</p>`).join('');
    await mount(long+'<span class="math-source math-inline">\\invalidCommand{x}</span><p>END-MARKER</p>');
    await page.waitForFunction(()=>conversationShare.state().ready);
    const before = await page.evaluate(()=>conversationShare.state());
    assert(before.height>10000);
    for(let y=0;y<before.height;y+=600){const current=await page.evaluate(y=>conversationShare.position(y),y);assert.equal(current.height,before.height);}
    assert.equal(await page.locator('[data-share-block]').textContent().then(t=>t.endsWith('END-MARKER')),true);
    await page.evaluate(()=>document.querySelector('[data-share-block]').append('late change'));
    await page.waitForTimeout(50);
    assert.equal(await page.evaluate(()=>conversationShare.state().ready),false);
    console.log('PASS: long content, invalid formula, layout invalidation');
  } finally { await browser.close(); server.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
