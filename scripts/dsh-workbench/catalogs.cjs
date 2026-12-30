const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const path = require('node:path');

const expertName = '本机 Word 文档精修师';

// These catalogs use separate Overmind and CDN endpoints, independent of
// LOBSTER_SERVER_BASE_URL. Serve deterministic inputs in the disposable
// Electron process, keeping manifest validation, IPC and rendering intact.
function prepareCatalogs(model) {
  const { createExpertCatalogFixture } = require('../../dist-electron/shared/agent/expertCatalogFixture.js');
  const catalog = createExpertCatalogFixture();
  Object.assign(catalog.experts[0], {
    name: expertName, nameEn: 'Local Word Editor',
    description: '检查 Word 文档和 PDF 的内容与格式', descriptionEn: 'Review Word and PDF documents',
    identity: expertName, identityEn: 'Local Word Editor',
    systemPrompt: '你是本机 Word 文档精修师，使用文档技能核对内容与格式。',
    systemPromptEn: 'Use document skills to review content and formatting.',
    skillIds: ['docx', 'pdf'],
  });
  const catalogUrl = 'https://shared.ydstatic.com/workbench-fixture/experts.json';
  const manifest = {
    schemaVersion: catalog.schemaVersion, version: catalog.version, catalogUrl,
    sha256: createHash('sha256').update(JSON.stringify(catalog)).digest('hex'),
  };
  const imageUrl = 'https://shared.ydstatic.com/workbench-fixture/example.png';
  const slide = { zh: '季度经营汇报', en: 'Quarterly report' };
  const image = { zh: '设计一个原创角色', en: 'Design a character' };
  const example = { schemaVersion: 1, version: 'fixture.1', enabled: true };
  const inputs = {
    'ppt-creation-examples': {
      ...example, expertPresetId: 'powerpoint-deck-builder', templates: [],
      examples: [{
        id: 'quarterly', title: slide, description: slide, prompt: slide, customPrompt: slide,
        modelName: 'Workbench Local', defaultMode: 'guided', defaultWorkflow: 'outline', slideCount: 10,
        previews: [{ url: imageUrl, slide: 1 }], requiresMaterial: false, materials: [],
      }],
    },
    'image-creation-examples': {
      ...example, expertPresetId: 'image-creation-partner',
      examples: [{ id: 'character', title: image, description: image, prompt: image, imageUrl, modelName: 'Workbench Local' }],
    },
    'expert-store': manifest,
    'kit-store': { kits: [] },
    'skill-store': { marketplace: [], localSkill: [], tags: [] },
    'mcp-marketplace': require('../../src/renderer/data/mcpRegistry.json'),
  };
  const hits = new Set();
  const routes = {};
  const serve = (name, value) => {
    const path = '/workbench-fixtures/' + name;
    model.routes.set('GET ' + path, () => {
      hits.add(name);
      return value;
    });
    return model.url + path;
  };
  routes[catalogUrl] = serve('experts.json', catalog);
  const base = 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/test/';
  for (const [name, value] of Object.entries({ ...inputs, update: {}, 'update-manual': {} })) {
    routes[base + name] = serve(name, { code: 0, data: { value } });
  }
  const attach = async app => {
    await app.context().route(imageUrl, route => route.fulfill({
      path: path.resolve(__dirname, '../../build/icons/png/256x256.png'), contentType: 'image/png',
    }));
    return verify;
  };
  function verify(panels) {
    const required = panels ? Object.keys(inputs) : ['expert-store'];
    for (const name of [...required, 'experts.json']) {
      assert(hits.has(name), 'Expected local catalog request for ' + name);
    }
    return [...hits].sort();
  }
  return { routes, attach };
}

module.exports = { expertName, prepareCatalogs };
