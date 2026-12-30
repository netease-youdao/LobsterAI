import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { workbenchDocumentFormat } from '../../../shared/dshEngine/workbenchDocuments';

// The page can render arbitrary titles. Resolve both paths before checking
// containment, including on macOS where /var and /private/var can coexist.
export async function previewDocument(cwd: string, file: string): Promise<string | null> {
  if (!file || file.length > 4096 || !path.isAbsolute(cwd) || file.includes('\0')
    || /^(?:[a-z]+:\/{2}|[\\/]{2})/i.test(file) || file.split(/[\\/]/).includes('..')) return null;
  const format = workbenchDocumentFormat(file);
  if (!format) return null;
  try {
    const [root, target] = await Promise.all([realpath(cwd), realpath(path.resolve(cwd, file))]);
    const relative = path.relative(root, target);
    if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)
      || workbenchDocumentFormat(target) !== format || !(await stat(target)).isFile()) return null;
    return target;
  } catch {
    return null;
  }
}
