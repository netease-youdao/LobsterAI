import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { COWORK_TEMP_ATTACHMENTS_DIR_NAME, COWORK_TEMP_DIR_NAME } from '../../shared/cowork/constants';
import { ensureCoworkTempGitignore } from '../libs/coworkTempJanitor';

export async function saveInboundFile(cwd: string, name: string, dataBase64: string): Promise<string> {
  const tempRoot = path.join(cwd, COWORK_TEMP_DIR_NAME);
  const dir = path.join(tempRoot, COWORK_TEMP_ATTACHMENTS_DIR_NAME, 'im', randomUUID());
  let basename = path.win32.basename(name).replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').replace(/[. ]+$/u, '') || 'attachment';
  if (Buffer.byteLength(basename, 'utf8') > 240) {
    const ext = path.extname(basename);
    const suffix = Buffer.byteLength(ext, 'utf8') <= 32 ? ext : '';
    const stem = path.basename(basename, suffix);
    const bytes = Buffer.from(stem).subarray(0, 240 - Buffer.byteLength(suffix));
    basename = bytes.toString('utf8').replace(/\uFFFD$/u, '').trimEnd() + suffix;
  }
  const safeName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(basename) ? '_' + basename : basename;
  await mkdir(dir, { recursive: true });
  ensureCoworkTempGitignore(tempRoot);
  const target = path.join(dir, safeName);
  await writeFile(target, Buffer.from(dataBase64, 'base64'), { flag: 'wx' });
  return target;
}
