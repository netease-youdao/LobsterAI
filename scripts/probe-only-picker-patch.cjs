'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Koffi keeps named prototypes for the lifetime of the host. Redeclaring the
// same name breaks every WM_CLOSE after the first, including the driver's
// 150 ms retries. Keep a lazy, anonymous prototype across calls, but leave
// each enumeration's callback and its try/finally unregister pair untouched.
const driver = 'async function closeThreadWindows(threadId) {';
const original = 'const protoEnumProc = koffi.proto("int __stdcall DshEnumThreadWndProc(void *hwnd, intptr lparam)");';
const declaration = 'let lobsterPickerEnumProc;\n' + driver;
const cached = 'const protoEnumProc = lobsterPickerEnumProc ??= koffi.proto("__stdcall", "int", ["void *", "intptr"]);';

module.exports = {
  description: 'reuse the Win32 picker callback type across repeated cancellations in one DSH host',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-host-directory-picker-native/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    const base = source.replace(declaration, driver).replace(cached, original);
    if (base.split(driver).length !== 2 || base.split(original).length !== 2 || base.includes('lobsterPickerEnumProc')) {
      throw new Error('Unexpected Win32 directory picker close binding');
    }
    const result = base.replace(driver, declaration).replace(original, cached);
    if (result !== source) fs.writeFileSync(file, result);
  },
};
