const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const tar = require('tar');
const { until } = require('./desktop.cjs');
const { button, dropFile, waitMounted } = require('./sessions.cjs');

const name = 'dsh-workbench-fixture';
const command = 'check-file';
const title = 'WB 插件升级测试';

// Two self-contained local packages exercise the real DSH manager and command
// registry without relying on a public registry, a user account or a model.
function fixture(profile, model, version) {
  const folder = path.join(profile.dir, name + '-' + version);
  fs.mkdirSync(folder);
  const manifest = {
    name, version, type: 'module', main: './index.js',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    keywords: ['dsh-plugin'],
  };
  fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(folder, 'cordis.patch.yml'), '- insert:\n    - id: ' + name + '\n      name: ' + name + '\n');
  fs.writeFileSync(path.join(folder, 'index.js'), `
    export const name = '${name}';
    export const inject = ['commands'];
    export function apply(ctx) {
      ctx.commands.register({
        name: '${command}', description: 'Check local file receipts ${version}',
        input: { attachments: true, hint: 'caption' },
        handler({ rawInput, attachments }) {
          const files = attachments.map(item => item.type).join(',');
          return { kind: 'success', text: 'WB-${version}-' + rawInput.trim() + '-' + (files || 'empty') };
        },
      });
    }
  `);
  const archive = folder + '.tgz';
  tar.create({ cwd: folder, file: archive, sync: true, gzip: true, prefix: 'package', portable: true },
    ['index.js', 'package.json', 'cordis.patch.yml']);
  const body = fs.readFileSync(archive);
  const resource = '/' + name + '/-/' + name + '-' + version + '.tgz';
  model.resources.set(resource, body);
  manifest.dist = { tarball: model.url + resource, integrity: 'sha512-' + createHash('sha512').update(body).digest('base64') };
  const catalog = model.resources.get('/' + name) || { name, versions: {} };
  catalog['dist-tags'] = { latest: version };
  catalog.versions[version] = manifest;
  model.resources.set('/' + name, catalog);
  model.resources.set('/' + name + '/' + version, manifest);
  return name + '@' + version;
}

async function verifyLifecycle({ desktop, profile, model, step, capture }) {
  const { page, input, rows, send, native } = desktop;
  const option = () => page.getByRole('option', { name: /^\/check-file\b/ });
  const manage = async (operation, data) => {
    const info = await page.evaluate(async ({ name, operation, data }) => {
      const api = window.electron.dshHost;
      const result = operation === 'setPluginEnabled' ? await api.setPluginEnabled(name, data) : await api[operation](data);
      const plugin = (await api.listPlugins()).plugins.find(p => p.name === name);
      return { ok: result.ok, error: result.error?.slice(0, 300), version: plugin?.version, enabled: plugin?.enabled };
    }, { name, operation, data });
    assert(info.ok, JSON.stringify(info));
    return info;
  };
  const pick = async (version, replace = false) => {
    await input().fill('/check-fi');
    await option().waitFor();
    assert.equal(await option().count(), 1);
    assert.match(await option().innerText(), new RegExp(version));
    if (replace) {
      // Select the newly inserted command at the first paint. A deferred
      // caret update used to collapse this selection before paste.
      await option().evaluate(element => {
        element.addEventListener('click', () => requestAnimationFrame(() => {
          const input = document.activeElement;
          if (input instanceof HTMLTextAreaElement) input.select();
        }), { once: true });
      });
    }
    await option().click();
    if (replace) {
      const selection = await input().evaluate(async element => {
        await new Promise(resolve => requestAnimationFrame(resolve));
        return element.value.slice(element.selectionStart, element.selectionEnd);
      });
      assert.equal(selection, '/check-file ');
    }
  };
  await step('A2 · 本地安装带附件指令的插件', async () => {
    // CoworkPromptInput only attaches the command picker in a dev renderer.
    // A production preview can still install the plugin and list it over IPC.
    await until(async () => await input().getAttribute('aria-autocomplete') === 'list',
      'plugin command input (start the renderer with npm run dev, vite preview disables commands)', 10_000);
    const spec = fixture(profile, model, '1.0.0');
    const info = await manage('installPlugin', { spec, registry: model.url });
    assert.equal(info.version, '1.0.0');
    return info;
  });
  await step('A2 · 首页使用指令，结果只保留在输入区', async () => {
    await pick('1.0.0');
    await send('/check-file home');
    await page.getByText('WB-1.0.0-home-empty', { exact: true }).waitFor();
    assert.equal(rows('select count(*) n from cowork_sessions')[0].n, 0);
    assert.equal(model.calls.length, 0);
  });
  await step('A2 / A3 · 带附件指令使用当前会话的文件回执', async () => {
    await send(title);
    await waitMounted(desktop, title);
    await until(() => rows("select status from cowork_sessions where title like 'WB%'")[0]?.status === 'completed', 'completed');
    await pick('1.0.0');
    const file = path.join(profile.cwd, 'file-input.txt');
    fs.writeFileSync(file, 'a local file');
    await dropFile(page, input(), file);
    await button(page, '移除').waitFor();
    await send('/check-file caption');
    await native().getByText(/WB-1.0.0-caption-file/).first().waitFor();
    assert.equal(await button(page, '移除').count(), 0);
    assert.equal(await input().inputValue(), '');
    assert.equal(model.calls.length, 1);
    await capture(native(), 'command-file');
  });
  await step('A2 · 本地更新、停用、复用和卸载', async () => {
    fixture(profile, model, '1.1.0');
    const info = await manage('updatePlugin', { name, version: '1.1.0', registry: model.url });
    assert.equal(info.version, '1.1.0');
    await pick('1.1.0', true);
    await page.keyboard.insertText('/check-file again');
    assert.equal(await input().inputValue(), '/check-file again');
    await input().press('Enter');
    await native().getByText(/WB-1.1.0-again-empty/).first().waitFor();
    assert.equal((await manage('setPluginEnabled', false)).enabled, false);
    await input().fill('/check-fi');
    await page.getByRole('listbox').first().waitFor();
    await option().waitFor({ state: 'hidden' });
    await input().fill('');
    assert((await manage('setPluginEnabled', true)).enabled);
    await pick('1.1.0');
    await manage('removePlugin', name);
    await send('/check-file stale');
    await page.getByRole('status').filter({ hasText: /指令|命令/ }).first().waitFor();
    assert.equal(await input().inputValue(), '/check-file stale');
    assert.equal(model.calls.length, 1);
    return { old: '1.0.0', next: info.version };
  });
}

module.exports = { verifyLifecycle };
