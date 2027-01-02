import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, toNamespacedPath } from 'node:path';

const require = createRequire(import.meta.url);
let api;

function bindings() {
  const koffi = require('koffi');
  const security = koffi.load('advapi32.dll');
  const kernel = koffi.load('kernel32.dll');
  const attributes = koffi.struct({ length: 'uint32_t', descriptor: 'void *', inherit: 'int' });
  return {
    koffi,
    size: koffi.sizeof(attributes),
    tokenInfo: security.func('int __stdcall GetTokenInformation(intptr_t, int, void *, uint32_t, uint32_t *)'),
    sidString: security.func('int __stdcall ConvertSidToStringSidW(void *, _Out_ void **)'),
    descriptor: security.func('int __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(const char16_t *, uint32_t, _Out_ void **, void *)'),
    mkdir: kernel.func('__stdcall', 'CreateDirectoryW', 'int', ['str16', koffi.pointer(attributes)]),
    free: kernel.func('void * __stdcall LocalFree(void *)'),
    lastError: kernel.func('uint32_t __stdcall GetLastError()'),
  };
}

// An inherited Modify ACL lets us create files but cannot set the Low label
// (WRITE_OWNER). Supply a protected DACL at creation, never edit an existing
// directory. DSH still applies its own capability SID, deny ACE and label.
export function createPrivateDirectory(directory) {
  const win = api ??= bindings();
  const check = (ok, operation) => {
    if (!ok) throw new Error(`${operation} failed for Windows sandbox directory (Win32 ${win.lastError()})`);
  };
  // GetCurrentProcessToken pseudo-handle, TokenUser. The SID lives inside
  // TOKEN_USER and is at most 68 bytes. Keep the buffer alive via subarray.
  const user = Buffer.alloc(128);
  check(win.tokenInfo(-4, 1, user, user.length, Buffer.alloc(4)), 'GetTokenInformation');
  const offset = Number(win.koffi.decode(user, 'void *') - win.koffi.address(user));
  const sid = [null];
  const descriptor = [null];
  check(win.sidString(user.subarray(offset), sid), 'ConvertSidToStringSidW');
  try {
    const sddl = `D:P(A;OICI;FA;;;${win.koffi.decode.string16(sid[0])})`;
    check(win.descriptor(sddl, 1, descriptor, null), 'ConvertStringSecurityDescriptorToSecurityDescriptorW');
    try {
      check(win.mkdir(toNamespacedPath(directory), {
        length: win.size, descriptor: descriptor[0], inherit: 0,
      }), 'CreateDirectoryW');
    } finally {
      win.free(descriptor[0]);
    }
  } finally {
    win.free(sid[0]);
  }
}

export function createPrivateTemp(root) {
  const directory = join(root, 'dsh-' + randomUUID());
  createPrivateDirectory(directory);
  return directory;
}
