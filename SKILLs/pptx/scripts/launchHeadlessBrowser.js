const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

async function cachedMacShells() {
  // executablePath() accounts for custom and per-install Playwright caches.
  let dir = path.dirname(chromium.executablePath());
  while (!/^chromium-\d+$/.test(path.basename(dir))) {
    const parent = path.dirname(dir);
    if (dir === parent) return [];
    dir = parent;
  }

  const cache = path.dirname(dir);
  const entries = await fs.readdir(cache, { withFileTypes: true });
  const revisions = entries.filter(entry =>
    entry.isDirectory() && /^chromium_headless_shell-\d+$/.test(entry.name)
  ).map(entry => entry.name).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  return revisions.flatMap(revision => [
    path.join(cache, revision, `chrome-headless-shell-mac-${arch}`, 'chrome-headless-shell'),
    path.join(cache, revision, 'chrome-mac', 'headless_shell'),
  ]);
}

async function launchHeadlessBrowser(options = {}) {
  const headless = { ...options, headless: true };
  if (process.platform !== 'darwin') return chromium.launch(headless);

  try {
    return await chromium.launch(headless);
  } catch (pinnedError) {
    // A different Playwright install may already have a usable shell.
    // Cache discovery is best-effort. Even an unreadable or malformed cache
    // must leave the existing system Chrome fallback available.
    const shells = await cachedMacShells().catch(() => []);
    for (const executablePath of shells) {
      try {
        await fs.access(executablePath, fs.constants.X_OK);
        return await chromium.launch({ ...headless, executablePath });
      } catch {
        // Skip missing binaries and revisions that cannot launch on this Mac.
      }
    }
    try {
      return await chromium.launch({ ...headless, channel: 'chrome' });
    } catch (chromeError) {
      throw new Error(`Headless Chromium failed: ${pinnedError.message}\nSystem Chrome failed: ${chromeError.message}`);
    }
  }
}

module.exports = launchHeadlessBrowser;
