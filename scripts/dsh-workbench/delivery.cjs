const assert = require('node:assert/strict');
const artifactUI = require('./artifact-ui.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const JSZip = require('jszip');
const { until } = require('./desktop.cjs');
const { button, currentTask, session, waitMounted } = require('./sessions.cjs');
const { readPart } = require('./office.cjs');
const { waitForArtifact } = require('./panels.cjs');
const { expertName } = require('./catalogs.cjs');

// This isolated stdio connector is limited to a single test document and
// receives its per-run access grant via the actual desktop MCP configuration.
async function connectNotes(profile, page, file, grant) {
  const adapter = path.join(profile.dir, 'knowledge.cjs');
  fs.writeFileSync(adapter, `
    const fs = require('node:fs');
    const input = require('node:readline').createInterface({ input: process.stdin });
    input.on('line', line => {
      const { method, id, params } = JSON.parse(line);
      if (id == null) return;
      let result = {};
      if (method === 'initialize') {
        result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'local-kb', version: '1' } };
      } else if (method === 'tools/list') {
        result = { tools: [{ name: 'search_notes', description: 'Search local handbook', annotations: { readOnlyHint: true },
          inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }] };
      } else if (method === 'tools/call') {
        const ok = process.env.WB_KB_SCOPE === fs.readFileSync(process.argv[3], 'utf8');
        const text = ok ? fs.readFileSync(process.argv[2], 'utf8').split('\\n').find(line => line.includes(params.arguments.query)) : 'WB-KB 已撤销';
        result = { content: [{ type: 'text', text: text || 'No matches' }], isError: !ok };
      }
      console.log(JSON.stringify({ id, jsonrpc: '2.0', result }));
    });
  `);
  const result = await page.evaluate(async config => {
    const registry = window.electron.mcp;
    const created = await registry.create(config);
    const service = created.servers?.find(item => item.name === config.name);
    if (service && !service.enabled) await registry.setEnabled({ id: service.id, enabled: true });
    return { ok: created.success, error: created.error, id: service?.id };
  }, { name: 'workbench-notes', description: '本机资料检索', command: process.execPath, args: [adapter, file, grant],
    enabled: true, transportType: 'stdio', env: { WB_KB_SCOPE: fs.readFileSync(grant, 'utf8') } });
  assert(result.id && result.ok, JSON.stringify(result));
  await until(() => page.evaluate(id => window.electron.mcp.toolsReady(id), result.id), 'local MCP ready');
}

async function verifyDelivery({ desktop, model, step, profile, capture }) {
  const { page, send, rows, native } = desktop;
  const home = () => button(page.getByRole('complementary'), '新建任务').first().click();
  const record = path.join(profile.cwd, 'handbook.md');
  const grant = path.join(profile.dir, 'grant');
  const query = { tool: 'mcp__workbench-notes__search_notes', args: { query: 'WB-KB' } };
  async function run(title, tools, text, message = title) {
    const start = model.calls.length;
    // DSH may append a time reminder after the first user message.
    for (const tool of tools) model.reply('', tool);
    model.reply('', { text });
    await send(message);
    await until(() => model.calls.length >= start + tools.length + 1
      && currentTask(desktop, title)?.status === 'completed', message);
    await waitMounted(desktop, title);
    const calls = model.calls.slice(start);
    assert.equal(calls.length, tools.length + 1);
    for (const [index, tool] of tools.entries()) {
      assert(calls[index].tools.some(entry => entry.name === tool.tool), tool.tool);
    }
    return calls;
  }

  await step('A3 · 连接本机知识库、检索、引用原文和撤销访问', async () => {
    fs.writeFileSync(record, 'WB-KB 答案 42\n另一条记录 103');
    fs.writeFileSync(grant, require('node:crypto').randomUUID());
    await connectNotes(profile, page, record, grant);
    const title = 'WB 核对知识库';
    const calls = await run(title, [query], '记录为 42，见[资料第 1 行](' + record + ')');
    const output = JSON.stringify(calls[1].messages.at(-1));
    assert(output.includes('WB-KB 答案 42') && !output.includes('另一条记录'), output.slice(0, 350));
    await native().getByText(/资料第 1 行/).first().waitFor();
    await capture(native(), 'knowledge');
    fs.writeFileSync(grant, 'revoked');
    const denied = await run(title, [query], '需要重新授权', 'WB 再查一次');
    assert.match(JSON.stringify(denied[1].messages.at(-1)), /已撤销/);
    return { queries: 2, authorized: 1, denied: 1 };
  });
  await step('A1 / A5 · 首页选择 PPT 技能、实际执行制稿并交付', async () => {
    await home();
    await page.getByText('制作幻灯片', { exact: true }).first().click();
    await page.getByText(/季度经营汇报/).first().waitFor();
    const title = 'WB 生成季度经营汇报';
    const name = '季度经营汇报.pptx';
    const file = path.join(profile.cwd, 'Office files', name);
    fs.mkdirSync(path.dirname(file));
    // Models often escape spaces but leave the filename in the original script.
    const href = pathToFileURL(file).href.replace(encodeURIComponent(name), name);
    const localPath = file.replaceAll('\\', '/').replaceAll(' ', '%20');
    const seal = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 90;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#124166';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 40px sans-serif';
      ctx.fillText('FY26 / Q2', 55, 60);
      return canvas.toDataURL('image/png');
    });
    fs.writeFileSync(path.join(profile.cwd, 'slides.cjs'), `
      const Deck = require(${JSON.stringify(require.resolve('pptxgenjs'))});
      const deck = new Deck();
      deck.layout = 'LAYOUT_WIDE';
      for (let n = 1; n <= 12; n++) {
        const slide = deck.addSlide();
        slide.background = { color: 'F5F8FC' };
        slide.addText('季度经营汇报 ' + n, { x: 0.7, y: 0.5, w: 10, h: 0.8, fontSize: 30, fontFace: 'PingFang SC', color: '142848' });
        slide.addImage({ data: ${JSON.stringify(seal)}, altText: '报告期', x: 10.6, y: 0.6, w: 2, h: 0.5625 });
        slide.addTable([['季度', '交付数'], ['一季度', '42'], ['二季度', '56']], { x: 0.7, y: 2, w: 6, h: 3, fontSize: 20 });
        slide.addChart(deck.ChartType.bar, [{ name: '交付数', labels: ['Q1', 'Q2'], values: [42, 56] }], { x: 7, y: 2, w: 5, h: 3 });
        slide.addNotes('核对工作表中的数据和页码 ' + n);
      }
      deck.writeFile({ fileName: ${JSON.stringify(file)} }).then(() => console.log('WB-DECK-OK'));
    `);
    const calls = await run(title, [
      { tool: 'skill', args: { name: 'pptx' } },
      {
        tool: process.platform === 'win32' ? 'pwsh' : 'bash',
        args: { command: 'node slides.cjs', description: '生成本地季度经营汇报' },
      },
    ], '已生成 [' + name + '](' + href + ')，可[查看原稿](' + localPath + ')。');
    const [skill, generation] = calls.slice(1).map(call => JSON.stringify(call.messages.at(-1)));
    assert(skill.includes('pptx') && !skill.includes('unknown or no longer available') && skill.length > 500, skill.slice(0, 270));
    assert(generation.includes('WB-DECK-OK'), generation.slice(0, 390));
    assert(readPart(file, 'ppt/slides/slide12.xml').includes('季度经营汇报 12'));
    assert(readPart(file, 'ppt/charts/chart1.xml').includes('56'));
    assert(readPart(file, 'ppt/notesSlides/notesSlide1.xml').includes('核对工作表'));
    const beforeSave = await JSZip.loadAsync(fs.readFileSync(file));
    const assets = Object.keys(beforeSave.files).filter(part => !beforeSave.files[part].dir
      && /^ppt\/(?:media|embeddings|charts|notesSlides)\//.test(part));
    assert(assets.some(part => part.startsWith('ppt/media/')));
    assert(assets.some(part => part.startsWith('ppt/embeddings/')));
    assert.deepEqual(JSON.parse(rows('select active_skill_ids from cowork_sessions where id=?', currentTask(desktop, title).id)[0].active_skill_ids), ['pptx']);
    const link = native().locator('[data-chat-flow] a[href^="file:"]').filter({ hasText: name });
    const fileButton = native().locator('[data-chat-flow] button[title]').filter({ hasText: '查看原稿' });
    const card = () => native().locator('[data-turn-tail] button[data-lob-document="pptx"]');
    await link.waitFor();
    await card().waitFor();
    assert.equal(await card().count(), 1);
    assert((await card().innerText()).includes(name));
    await capture(native(), 'slides');
    const simulateClick = target => target.evaluate(async el => {
      // Neither the product editor nor DSH's fallback panel may open. The
      // latter can start resizing the conversation one frame after the click.
      let reachedLink = false;
      const observe = () => { reachedLink = true; };
      el.addEventListener('click', observe, true);
      el.click();
      el.removeEventListener('click', observe, true);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return { reachedLink, openedPane: !!document.querySelector('[data-sidebar-right-panel][data-sidebar-right-open]') };
    });
    const synthetic = await simulateClick(link);
    assert.deepEqual(synthetic, { reachedLink: false, openedPane: false });
    assert.deepEqual(await simulateClick(fileButton), synthetic);
    assert.deepEqual(await simulateClick(card()), synthetic);
    for (const guest of page.context().pages()) {
      assert.equal(await guest.getByRole('listbox', { name: '幻灯片列表' }).isVisible(), false);
    }
    await link.click();
    const editor = await artifactUI.surface(page, '[data-artifact-tab-body]');
    const list = editor.getByRole('listbox', { name: '幻灯片列表' });
    await list.waitFor({ timeout: 20_000 });
    await waitForArtifact(page, native(), list);
    await card().waitFor();
    const previewWidth = await editor.evaluate(() => innerWidth);
    await capture(native(), 'slides-preview');
    const heading = editor.getByText('季度经营汇报 1', { exact: true }).last();
    const box = await heading.boundingBox();
    await editor.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await editor.keyboard.press('ControlOrMeta+a');
    const updated = '季度经营汇报 · 复核版';
    await editor.keyboard.insertText(updated);
    await editor.keyboard.press('Escape');
    await editor.getByText(updated, { exact: true }).last().waitFor();
    await editor.keyboard.press('ControlOrMeta+s');
    await until(() => readPart(file, 'ppt/slides/slide1.xml').includes(updated), 'save generated slides');
    assert(readPart(file, 'ppt/charts/chart1.xml').includes('56'));
    assert(readPart(file, 'ppt/notesSlides/notesSlide1.xml').includes('核对工作表'));
    assert(readPart(file, 'ppt/slides/slide1.xml').includes('PingFang SC'));
    assert(readPart(file, 'ppt/slides/slide1.xml').includes('一季度'));
    assert(readPart(file, 'ppt/slides/slide12.xml').includes('季度经营汇报 12'));
    const afterSave = await JSZip.loadAsync(fs.readFileSync(file));
    for (const part of assets) {
      const expected = await beforeSave.file(part).async('nodebuffer');
      const actual = await afterSave.file(part).async('nodebuffer');
      assert(actual.equals(expected), 'Unexpected change in ' + part);
    }
    for (let slide = 1; slide <= 12; slide++) {
      const slideXml = await afterSave.file('ppt/slides/slide' + slide + '.xml').async('string');
      assert(slideXml.includes('报告期') && slideXml.includes('一季度') && slideXml.includes('PingFang SC'));
      assert(slideXml.includes(slide === 1 ? updated : '季度经营汇报 ' + slide));
    }
    await artifactUI.closeTab(artifactUI.title(native(), name).first());
    await list.waitFor({ state: 'hidden' });
    await waitMounted(desktop, title);
    await fileButton.press('Enter');
    await list.waitFor();
    await editor.getByText(updated, { exact: true }).last().waitFor();
    await waitForArtifact(page, native(), list);
    const restoredWidth = await editor.evaluate(() => innerWidth);
    assert.equal(restoredWidth, previewWidth, 'Slide panel width changed after reopening');
    await capture(native(), 'slides-saved');
    await artifactUI.closeTab(artifactUI.title(native(), name).first());
    await list.waitFor({ state: 'hidden' });
    await home();
    await session(page, title).click();
    await waitMounted(desktop, title);
    assert.equal(await list.isVisible(), false);
    await card().click();
    await list.waitFor({ timeout: 20_000 });
    await waitForArtifact(page, native(), list);
    await editor.getByText(updated, { exact: true }).last().waitFor();
    assert.equal(await card().count(), 1);
    await capture(native(), 'slides-history');
    await artifactUI.collapse(page, native());
    return { slides: 12, preservedParts: assets.length, previewWidth, restoredWidth, size: fs.statSync(file).size,
      synthetic, keyboardReopen: true, historyCard: true };
  });
  await step('A3 · 安装本地套件并在当前会话调用技能', async () => {
    const zip = new JSZip();
    const skill = 'wb-notes';
    zip.file(skill + '/SKILL.md', '---\nname: wb-notes\ndescription: Local test report\n---\n\nWB-SKILL-77');
    model.resources.set('/kit.zip', await zip.generateAsync({ type: 'nodebuffer' }));
    const kit = await page.evaluate(config => window.electron.kits.install(config), {
      kitId: 'wb-notes-kit', version: '1.0.0', bundleUrl: model.url + '/kit.zip', skillListIds: [skill],
    });
    assert(kit.success, kit.error);
    assert.deepEqual(kit.skillIds, [skill]);
    await home();
    const calls = await run('WB 使用套件', [{ tool: 'skill', args: { name: skill } }], '本地报告完成');
    const output = JSON.stringify(calls.at(-1).messages.at(-1));
    assert(output.includes('WB-SKILL-77'), output.slice(0, 290));
    await capture(native(), 'kit-skill');
    const removed = await page.evaluate(() => window.electron.kits.uninstall('wb-notes-kit'));
    assert(removed.success, removed.error);
    await home();
    const retry = await run('WB 卸载套件后', [{ tool: 'skill', args: { name: skill } }], '技能已卸载');
    const error = JSON.stringify(retry[1].messages.at(-1));
    assert(!error.includes('WB-SKILL-77') && /unknown|unavailable|not found/i.test(error), error.slice(0, 250));
  });
  await step('A3 · 召唤文档专家、核对专属技能和会话归属', async () => {
    await page.getByText('专家广场', { exact: true }).first().click();
    await page.getByText(expertName, { exact: true }).first().click();
    await page.getByText('召唤', { exact: true }).last().click();
    await page.getByText(/已限定 2 个专属技能/).first().waitFor();
    const title = 'WB 专家实测';
    const calls = await run(title, [{ tool: 'skill', args: { name: 'docx' } }], '已读入文档精修技能');
    const expert = currentTask(desktop, title);
    assert.notEqual(expert.agent_id, 'main');
    assert(JSON.stringify(calls[0].messages).includes(expertName));
    const docx = JSON.stringify(calls[1].messages.at(-1));
    assert(docx.includes('docx') && docx.length > 500, docx.slice(0, 220));
    const skills = JSON.parse(rows('select active_skill_ids from cowork_sessions where id=?', expert.id)[0].active_skill_ids);
    assert.deepEqual(skills.sort(), ['docx', 'pdf']);
    await native().getByText('已读入文档精修技能', { exact: true }).first().waitFor();
    await capture(native(), 'expert');
  });
}

module.exports = { verifyDelivery };
