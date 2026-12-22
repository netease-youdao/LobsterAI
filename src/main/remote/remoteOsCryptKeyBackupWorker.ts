import { dismissWin32AppStartingCursor } from '../libs/win32AppStartingGuard';
import { ensureOsCryptKeyRing } from './remoteOsCryptKeyBackup';

dismissWin32AppStartingCursor();

// On fast exits Chromium can publish Local State only after all Electron
// quit callbacks have returned. Never create a profile or identity directory.
const [identityDir, userData] = process.argv.slice(2);
if (identityDir && userData) {
  const deadline = Date.now() + 3000;
  const attempt = () => {
    if (ensureOsCryptKeyRing(identityDir, userData)) return;
    if (Date.now() < deadline) setTimeout(attempt, 100);
  };
  attempt();
}
