import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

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

test.runIf(process.platform === 'win32')('Windows Electron recovers a synthetic identity with the original Local State only', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lobster-native-probe-'));
  const source = path.join(root, 'original');
  const candidate = path.join(root, 'candidate');
  const other = path.join(root, 'other');
  const producer = path.join(root, 'seed.cjs');
  const electron = createRequire(import.meta.url)('electron') as string;
  const identity = JSON.stringify({ installationId: randomUUID(), databaseId: randomUUID(), deviceKey: randomBytes(32).toString('base64url') });
  try {
    for (const folder of [source, candidate, other]) await fs.mkdir(folder);
    await fs.writeFile(producer, `const {app,safeStorage}=require('electron');
      app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir'));
      process.once('message', async ({identity})=>{
        await app.whenReady();
        const bytes = safeStorage.encryptString(identity);
        process.send(bytes.toString('base64'), () => app.quit());
      });`);
    const ciphertext = await exchange<string>(electron, [producer, '--user-data-dir=' + source], { identity });
    await fs.copyFile(path.join(source, 'Local State'), path.join(candidate, 'Local State'));
    const probe = (profile: string) => exchange<{ match: boolean; values?: string[] }>(electron,
      [process.cwd(), '--lobster-remote-profile-check', '--user-data-dir=' + profile], { ciphertexts: [ciphertext] });
    const match = await probe(candidate);
    expect(match.match).toBe(true);
    expect(JSON.parse(match.values![0])).toEqual(JSON.parse(identity));
    expect(await probe(other)).toEqual({ match: false });
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }); }
}, 70000);
