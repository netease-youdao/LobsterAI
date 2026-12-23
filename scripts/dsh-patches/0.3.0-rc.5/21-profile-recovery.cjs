'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The base Host shares sessions and credentials with the normal Host. Skip the
// *home* overlay as well as the profile overlay on boot and HMR. A different
// DSH_HOME would also switch the user's stores. Ordinary CLI profiles are unchanged.
const homeLayer = '...loadOptionalPatches(binName, join(context.home, "cordis.patch.yml")) ?? [],';
const isBase = 'process.env.LOBSTERAI_DSH_BRIDGE_URL && /^lobsterai-base-[0-9a-f]{16}$/.test(context.name)';
const baseLayer = [
  '...' + isBase,
  '\t\t\t? [] : loadOptionalPatches(binName, join(context.home, "cordis.patch.yml")) ?? [],',
].join('\n');

// The desktop selects a session model on every turn. Its app default is
// stored separately. Leave agent.model.select, explicit settings saves and
// standalone DSH alone, and skip the implicit global YAML edit in the Host.
const saveSelection = 'this.ctx.agentDefaultModel.saveSelection(selected).catch((error) => {';

// DSH's config editor and plugin manager already serialize writers. Flush
// only the small, application-owned config files before the existing rename.
const tempWrite = 'await writeFile(temp, content, {\n\t\t\tmode: options.mode,';
const configWrite = [
  'const lobsterHome = process.env.DSH_HOME;',
  '\t\tconst lobsterProfile = lobsterHome && join(lobsterHome, "profiles", "lobsterai");',
  '\t\tawait writeFile(temp, content, {',
  '\t\t\tflush: !!lobsterProfile && (filename === join(lobsterProfile, "package.json")',
  '\t\t\t\t|| filename === join(lobsterProfile, "cordis.patch.yml") || filename === join(lobsterHome, "cordis.patch.yml")),',
  '\t\t\tmode: options.mode,',
].join('\n');
const writeManifest = 'writeFileSync(join(dir, "package.json"), JSON.stringify(manifest, void 0, 2) + "\\n");';
const saveManifest = [
  'if (process.env.DSH_HOME && dir === join(process.env.DSH_HOME, "profiles", "lobsterai")) {',
  '\t\tconst file = join(dir, "package.json");',
  '\t\tconst tmp = file + "." + randomUUID();',
  '\t\ttry {',
  '\t\t\twriteFileSync(tmp, JSON.stringify(manifest, void 0, 2) + "\\n", { flag: "wx", mode: 384, flush: true });',
  '\t\t\trenameSync(tmp, file);',
  '\t\t} finally { rmSync(tmp, { force: true }); }',
  '\t\treturn;',
  '\t}',
  '\t' + writeManifest,
].join('\n');

module.exports = {
  description: 'isolate the base Host from home overrides and flush profile changes before replacement',
  apply(root) {
    const edits = {
      'dsh-app-boot': [[homeLayer, baseLayer], [writeManifest, saveManifest]],
      'dsh-api-session-controller': [[saveSelection, 'if (!process.env.LOBSTERAI_DSH_BRIDGE_URL) ' + saveSelection]],
      // Settings forms read the home layer separately from the boot path.
      'dsh-config-editor': [[
        'const home = loadOptionalPatches("dsh", this.homePatchPath) ?? [];',
        'const home = ' + isBase + ' ? [] : loadOptionalPatches("dsh", this.homePatchPath) ?? [];',
      ]],
      'dsh-atomic-write': [
        ['import { dirname } from "node:path";', 'import { dirname, join } from "node:path";'],
        [tempWrite, configWrite],
      ],
    };
    for (const [pkg, pairs] of Object.entries(edits)) {
      const file = path.join(root, 'node_modules', '@deepseek-ai', pkg, 'lib', 'index.js');
      let source = fs.readFileSync(file, 'utf8');
      for (const [before, after] of pairs) {
        if (source.includes(after)) continue;
        if (source.split(before).length !== 2) throw new Error('Unexpected profile recovery anchor in ' + pkg);
        source = source.replace(before, () => after);
      }
      fs.writeFileSync(file, source);
    }
  },
};
