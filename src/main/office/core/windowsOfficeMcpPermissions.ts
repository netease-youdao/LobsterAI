import fs from 'node:fs';

// Win32 securitybaseapi.h, aclapi.h and winnt.h. GetCurrentProcessToken()
// is a pseudo-handle, not an exported function or a handle to close.
const CURRENT_PROCESS_TOKEN = -4;
const TOKEN_USER = 1;
const ACL_REVISION = 2;
const FILE_ALL_ACCESS = 0x1f01ff;
const INHERIT_OBJECTS_AND_CONTAINERS = 0x03;
const SE_FILE_OBJECT = 1;
const PROTECTED_DACL = 0x80000004; // PROTECTED_DACL_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION

/** Secure the dedicated generated directory before creating any credential files. */
export function restrictWindowsOfficeMcpFiles(directory: string, files: string[]): void {
  if (!fs.lstatSync(directory).isDirectory()) throw new Error('Invalid Office MCP directory');
  const existing = files.filter(file => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Invalid Office MCP file');
    return true;
  });

  const koffi: typeof import('koffi') = require('koffi');
  const security = koffi.load('advapi32.dll');
  const tokenInfo = security.func('int __stdcall GetTokenInformation(intptr_t, int, void *, uint32_t, uint32_t *)');
  const initAcl = security.func('int __stdcall InitializeAcl(void *, uint32_t, uint32_t)');
  const allow = security.func('int __stdcall AddAccessAllowedAceEx(void *, uint32_t, uint32_t, uint32_t, void *)');
  const setSecurity = security.func(
    'uint32_t __stdcall SetNamedSecurityInfoW(const char16_t *, int, uint32_t, void *, void *, void *, void *)',
  );

  // TOKEN_USER starts with a pointer to the SID in the same buffer. A SID
  // is at most SECURITY_MAX_SID_SIZE (68 bytes), so both buffers have room.
  const user = Buffer.alloc(128);
  const acl = Buffer.alloc(128);
  if (!tokenInfo(CURRENT_PROCESS_TOKEN, TOKEN_USER, user, user.length, Buffer.alloc(4))) {
    throw new Error('Cannot identify the Office MCP user');
  }
  // A raw pointer alone would not keep the TOKEN_USER buffer alive across calls.
  const sidAddress: bigint = koffi.decode(user, 'void *');
  const sid = user.subarray(Number(sidAddress - koffi.address(user)));
  const protect = (target: string, inheritance: number) => {
    if (!initAcl(acl, acl.length, ACL_REVISION) ||
        !allow(acl, ACL_REVISION, inheritance, FILE_ALL_ACCESS, sid)) {
      throw new Error('Cannot build the Office MCP access list');
    }
    const result = setSecurity(target, SE_FILE_OBJECT, PROTECTED_DACL, null, null, acl, null);
    if (result !== 0) throw new Error(`Cannot protect Office MCP files (Win32 ${result})`);
  };
  protect(directory, INHERIT_OBJECTS_AND_CONTAINERS);
  // Explicit entries on files left by earlier versions survive parent ACL changes.
  for (const file of existing) protect(file, 0);
}
