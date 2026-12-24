// Start an isolated Electron profile before any normal desktop initialization or single-instance lock.
const checkingRemoteProfile = process.argv.includes('--lobster-remote-profile-check');
if (checkingRemoteProfile && (process.platform !== 'win32' || !process.send)) {
  require('electron').app.exit(1);
} else if (checkingRemoteProfile) {
  const { app, safeStorage } = require('electron');
  app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir'));
  app.disableHardwareAcceleration();
  const timeout = setTimeout(() => app.exit(1), 15000);
  process.once('disconnect', () => app.exit(1));

  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const validateDecryptedValue = (kind, value) => {
    if (kind === 'checkpoint') {
      if (!/^(0|[1-9][0-9]{0,15})$/.test(value)) throw new Error();
      return value;
    }
    const id = JSON.parse(value);
    if (typeof id.installationId !== 'string' || !uuid.test(id.installationId)
      || typeof id.databaseId !== 'string' || !uuid.test(id.databaseId)
      || typeof id.deviceKey !== 'string' || !/^[\w-]{43}$/.test(id.deviceKey)) throw new Error();
    if (kind === 'identity' && id.registrationScope !== undefined) throw new Error();
    if (kind === 'registration' && id.registrationScope !== id.installationId) throw new Error();
    if (kind === 'auto' && id.registrationScope !== undefined && id.registrationScope !== id.installationId) throw new Error();
    return JSON.stringify({
      installationId: id.installationId,
      databaseId: id.databaseId,
      deviceKey: id.deviceKey,
      registrationScope: id.registrationScope,
    });
  };

  process.once('message', async (message) => {
    try {
      await app.whenReady();
      if (!safeStorage.isEncryptionAvailable()) throw new Error();
      if (Array.isArray(message?.items)) {
        const items = message.items;
        if (!items.length || items.length > 256) throw new Error();
        const values = [];
        for (const item of items) {
          const kind = item?.kind;
          if (kind !== 'identity' && kind !== 'checkpoint' && kind !== 'registration') throw new Error();
          if (typeof item.ciphertext !== 'string') throw new Error();
          const bytes = Buffer.from(item.ciphertext, 'base64');
          if (!bytes.length || bytes.length > 65536) throw new Error();
          let decrypted;
          try { decrypted = safeStorage.decryptString(bytes); }
          catch { values.push(null); continue; }
          values.push(validateDecryptedValue(kind, decrypted));
        }
        process.send({ values }, () => app.exit(0));
        return;
      }
      const ciphertexts = message?.ciphertexts;
      if (!Array.isArray(ciphertexts) || !ciphertexts.length || ciphertexts.length > 256) throw new Error();
      const values = [];
      for (const [index, ciphertext] of ciphertexts.entries()) {
        const bytes = Buffer.from(ciphertext, 'base64');
        if (!bytes.length || bytes.length > 65536) throw new Error();
        let value;
        try { value = safeStorage.decryptString(bytes); }
        catch {
          if (index > 0) throw new Error();
          process.send({ match: false }, () => app.exit(0));
          return;
        }
        // The child only returns typed remote credentials and numeric checkpoints.
        const kind = index === 1 && /^(0|[1-9][0-9]{0,15})$/.test(value) ? 'checkpoint' : 'auto';
        values.push(validateDecryptedValue(kind, value));
      }
      process.send({ match: true, values }, () => app.exit(0));
    } catch { app.exit(1); }
    finally { clearTimeout(timeout); }
  });
} else {
  require('../dist-electron/main.js');
}
