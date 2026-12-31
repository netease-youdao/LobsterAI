'use strict';

const path = require('path');
const { signAsync } = require('@electron/osx-sign');

const RUST_SIDECAR_ENTITLEMENTS = path.join(
  __dirname,
  '..',
  'build',
  'entitlements.rust-sidecar.mac.plist',
);

/**
 * Custom macOS signing wrapper around `@electron/osx-sign` so native Rust
 * sidecars under `Contents/Resources/rust-sidecars/` receive minimal empty
 * entitlements (Hardened Runtime without JIT, unsigned executable memory,
 * DYLD env vars, or disabled library validation) instead of inheriting V8
 * entitlements from `build/entitlements.mac.plist`.
 */
module.exports = async function signMacApp(options) {
  const baseOptionsForFile = options.optionsForFile;
  return signAsync({
    ...options,
    optionsForFile: (filePath) => {
      const base = typeof baseOptionsForFile === 'function' ? baseOptionsForFile(filePath) : {};
      if (
        typeof filePath === 'string'
        && filePath.replace(/\\/g, '/').includes('/Contents/Resources/rust-sidecars/')
      ) {
        return {
          ...base,
          entitlements: RUST_SIDECAR_ENTITLEMENTS,
        };
      }
      return base;
    },
  });
};
