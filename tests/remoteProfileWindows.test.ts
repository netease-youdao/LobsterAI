import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { build } from 'esbuild';
import { expect, test } from 'vitest';

import { readLocalStateEncryptedKey, readOsCryptKeyRing } from '../src/main/remote/remoteOsCryptKeyBackup';

function exchange<T>(binary: string, args: string[], input: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
    let reply: T | undefined;
    const timer = setTimeout(() => child.kill(), 20000);
    child.once('message', (value: T) => { reply = value; });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      if (!code && reply !== undefined) resolve(reply);
      else reject(new Error('Isolated Electron profile exited without a reply'));
    });
    child.send(input, error => { if (error) child.kill(); });
  });
}

test.runIf(process.platform === 'win32')('Windows Electron recovers a synthetic identity from the key ring through the production parent probe', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lobster-native-probe-'));
  const source = path.join(root, 'original');
  const candidate = path.join(root, 'candidate');
  const other = path.join(root, 'other');
  const identityDir = path.join(root, 'identity');
  const producer = path.join(root, 'seed.cjs');
  const electron = createRequire(import.meta.url)('electron') as string;
  const identity = JSON.stringify({ installationId: randomUUID(), databaseId: randomUUID(), deviceKey: randomBytes(32).toString('base64url') });
  try {
    for (const folder of [source, candidate, other, identityDir]) await fs.mkdir(folder);
    await build({
      entryPoints: ['remoteProfileProbe', 'remoteOsCryptKeyBackupLifecycle', 'remoteOsCryptKeyBackupWorker']
        .map(name => path.resolve('src/main/remote', name + '.ts')),
      outdir: root, platform: 'node', format: 'cjs', bundle: true, external: ['electron'],
    });
    await fs.writeFile(producer, `const {app,safeStorage}=require('electron');
      const {backUpActiveOsCryptKey}=require('./remoteOsCryptKeyBackupLifecycle.js');
      app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir'));
      process.once('message', async ({identity,identityDir})=>{
        await app.whenReady();
        const bytes = safeStorage.encryptString(identity);
        backUpActiveOsCryptKey(identityDir, app.getPath('userData'));
        process.send(bytes.toString('base64'), () => app.quit());
      });`);
    const ciphertext = await exchange<string>(electron, [producer, '--user-data-dir=' + source], { identity, identityDir });
    // Verify the first launch without starting a second app to repair the backup.
    await expect.poll(() => {
      const key = readLocalStateEncryptedKey(source).encryptedKey;
      const ring = readOsCryptKeyRing(identityDir);
      return !!key && ring.length === 1 && ring[0] === key;
    }, { timeout: 5000 }).toBe(true);
    await fs.copyFile(path.join(source, 'Local State'), path.join(candidate, 'Local State'));
    const probe = (profile: string) => exchange<{ match: boolean; values?: string[] }>(electron,
      [process.cwd(), '--lobster-remote-profile-check', '--user-data-dir=' + profile], { ciphertexts: [ciphertext] });
    const match = await probe(candidate);
    expect(match.match).toBe(true);
    expect(JSON.parse(match.values![0])).toEqual(JSON.parse(identity));
    expect(await probe(other)).toEqual({ match: false });

    // A direct helper match misses failures in the parent's disposable profile
    // construction and its post-exit key check. Exercise both in real Electron.
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'native-probe-test', main: 'runner.cjs' }));
    await fs.writeFile(path.join(root, 'runner.cjs'), `
      if (process.argv.includes('--lobster-remote-profile-check')) {
        require(${JSON.stringify(path.resolve('resources/desktop-entry.cjs'))});
      } else {
        const { app } = require('electron');
        const { probeRemoteProfile, RemoteProfileProbeKind } = require('./remoteProfileProbe.js');
        app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir'));
        process.once('message', async ({ identityDir, ciphertext }) => {
          await app.whenReady();
          try {
            const values = await probeRemoteProfile(app.getPath('userData'), [Buffer.from(ciphertext, 'base64')],
              { identityDir, kinds: [RemoteProfileProbeKind.Identity] });
            process.send({ values }, () => app.quit());
          } catch { app.exit(1); }
        });
      }`);
    const result = await exchange<{ values: string[] }>(electron, [root, '--user-data-dir=' + other], { identityDir, ciphertext });
    expect(JSON.parse(result.values[0])).toEqual(JSON.parse(identity));
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }); }
}, 95000);
