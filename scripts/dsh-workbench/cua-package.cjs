'use strict';

const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const { CUA_MANIFEST, CUA_RESOURCE, CuaTarget, cuaTrialPatch, verifyCuaTransport } =
  require('../../src/main/libs/dsh/cuaExperiment.ts');

// Only an explicitly supplied build input can add the Desktop preview transport.
// Put its hashes in the application archive, separate from the native files.
function configureCuaPackage(config, directory = process.env.LOBSTERAI_DSH_CUA_TRANSPORT) {
  if (!directory) return;
  const source = fs.realpathSync(directory);
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
  const version = require('../../package.json').dsh.version;
  const files = verifyCuaTransport(source, manifest, manifest.target, version);
  config.extraMetadata = {
    ...config.extraMetadata,
    [CUA_MANIFEST]: {
      target: manifest.target, version,
      files: Object.fromEntries(files.map(file => [file, manifest.files[file]])),
    },
  };
  config.extraResources.push({ from: source, to: CUA_RESOURCE + '/native', filter: files });
  if (manifest.target !== CuaTarget.Windows) {
    // Re-signing these pre-signed inputs would change the hashes in app.asar.
    // Validate the Developer ID signatures during afterPack before preserving them.
    const mac = config.mac ??= {};
    const existing = mac.signIgnore ?? [];
    mac.signIgnore = [existing].flat().concat(files.filter(file => file.endsWith('.node'))
      .map(file => '/Contents/Resources/' + CUA_RESOURCE + '/native/' + file.replace('.', '\\.') + '$'));
  }
}

function preparePackagedCua(resources, target) {
  const archive = path.join(resources, 'app.asar');
  const pkg = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  const manifest = pkg[CUA_MANIFEST];
  if (!manifest) return;
  const directory = path.join(resources, CUA_RESOURCE);
  const files = verifyCuaTransport(path.join(directory, 'native'), manifest, target, pkg.dsh?.version);
  const backend = target === CuaTarget.Windows ? 'dsh-cua-windows' : 'dsh-cua-macos';
  const modulePath = path.join('dsh-runtime', 'node_modules', '@deepseek-ai', backend, 'package.json');
  const helper = JSON.parse(asar.extractFile(archive, modulePath).toString());
  if (helper.version !== manifest.version) throw new Error('[DshCua] Capture backend version mismatch');
  const host = path.join('dsh-bundles', 'lobsterai-host');
  cuaTrialPatch(asar.extractFile(archive, path.join(host, 'cordis.patch.yml')).toString('utf8'));
  if (!asar.extractFile(archive, path.join(host, 'plugins', 'cua-transport.mjs')).length) {
    throw new Error('[DshCua] Incomplete Host bundle');
  }
  return files.filter(file => file.endsWith('.node'))
    .map(file => path.join(directory, 'native', file));
}

function verifyMacCuaSignatures(addons) {
  if (!addons?.length) return;
  require('node:child_process').execFileSync('/usr/bin/codesign', [
    '--verify', '--strict', '-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
    ...addons,
  ]);
}

module.exports = { configureCuaPackage, preparePackagedCua, verifyMacCuaSignatures };
