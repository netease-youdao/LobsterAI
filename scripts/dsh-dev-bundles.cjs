'use strict';

const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { zstdCompressSync } = require('node:zlib');

// Recursive readdir can descend into a junction before we filter its entries.
function* bundleFiles(dir) {
  for (const file of fs.readdirSync(dir, { withFileTypes: true })) {
    const name = path.join(dir, file.name);
    if (file.isDirectory()) yield* bundleFiles(name);
    else if (file.isFile() && !/\.(test|spec)\./.test(file.name)) yield name;
  }
}

// Snapshot only the two checkout bundles, never profile or linked files.
async function buildDevBundles(bundlesDir, runtimeDir) {
  if (!fs.lstatSync(bundlesDir, { throwIfNoEntry: false })?.isDirectory()) return;
  const entries = [];
  for (const bundle of ['lobsterai-host', 'lobsterai-channels']) {
    const dir = path.join(bundlesDir, bundle);
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    const files = [...bundleFiles(dir)];
    for (let i = 0; i < files.length; i += 32) {
      const batch = await Promise.allSettled(files.slice(i, i + 32).map(async name => {
        const stat = await fs.promises.lstat(name);
        if (!stat.isFile()) return;
        const bytes = await fs.promises.readFile(name);
        return [path.relative(bundlesDir, name), stat.mtimeMs, bytes.length, bytes];
      }));
      for (const item of batch) if (item.status === 'fulfilled' && item.value) entries.push(item.value);
    }
  }
  if (!entries.length) return;
  const index = entries.map(([name, mtime, size]) => [name, mtime, size]);
  const data = zstdCompressSync(Buffer.concat([
    Buffer.from(JSON.stringify(index) + '\n'), ...entries.map(entry => entry[3]),
  ]));
  const target = path.join(runtimeDir, 'lib', 'lobsterai-bundles.zst');
  const tmp = target + '.' + randomUUID();
  try {
    fs.writeFileSync(tmp, Buffer.concat([createHash('sha256').update(data).digest(), data]), { flag: 'wx' });
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

module.exports = { buildDevBundles };
if (require.main === module) void buildDevBundles(process.argv[2], process.argv[3]);
