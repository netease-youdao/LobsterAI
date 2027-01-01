import fs from 'node:fs';

type RssReader = (pid: number) => number | null;

function windowsReader(): RssReader {
  const koffi: typeof import('koffi') = require('koffi');
  const kernel = koffi.load('kernel32.dll');
  const openProcess = kernel.func('void * __stdcall OpenProcess(uint32_t, int, uint32_t)');
  const closeHandle = kernel.func('int __stdcall CloseHandle(void *)');
  // PROCESS_MEMORY_COUNTERS uses pointer-sized counters after its two DWORDs.
  const counters = koffi.struct({
    cb: 'uint32_t',
    pageFaultCount: 'uint32_t',
    peakWorkingSetSize: 'size_t',
    workingSetSize: 'size_t',
    quotaAndPagefileCounters: koffi.array('size_t', 6),
  });
  const readMemory = kernel.func('__stdcall', 'K32GetProcessMemoryInfo', 'int', [
    'void *', koffi.out(koffi.pointer(counters)), 'uint32_t',
  ]);
  const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  return pid => {
    const handle = openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (!handle) return null;
    try {
      const result: { workingSetSize?: number } = {};
      return readMemory(handle, result, koffi.sizeof(counters)) ? result.workingSetSize ?? null : null;
    } finally {
      closeHandle(handle);
    }
  };
}

function macReader(): RssReader {
  const koffi: typeof import('koffi') = require('koffi');
  const libproc = koffi.load('/usr/lib/libproc.dylib');
  const pidInfo = libproc.func('int proc_pidinfo(int, int, uint64_t, void *, int)');
  const PROC_PIDTASKINFO = 4;
  // Darwin's proc_taskinfo starts with uint64_t virtual_size, resident_size.
  const task = Buffer.alloc(96);
  return pid => pidInfo(pid, PROC_PIDTASKINFO, 0, task, task.length) === task.length
    ? Number(task.readBigUInt64LE(8))
    : null;
}

function linuxRss(pid: number): number | null {
  const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
  const rss = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status);
  return rss ? Number(rss[1]) * 1024 : null;
}

let reader: RssReader | null | undefined;

/** Query one registered PID on demand, without spawning a process or enumerating the desktop. */
export function readAuxiliaryProcessRss(pid: number): number | null {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return null;
  if (reader === undefined) {
    reader = null;
    if (process.platform === 'win32') reader = windowsReader();
    if (process.platform === 'darwin') reader = macReader();
    if (process.platform === 'linux') reader = linuxRss;
  }
  return reader?.(pid) ?? null;
}
