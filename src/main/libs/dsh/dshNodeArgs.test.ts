import { describe, expect, test, vi } from 'vitest';

import { resolveDshNodeExecArgv } from './dshNodeArgs';

const defaultArgs = ['--expose-internals', '--max-old-space-size=2048'];

describe('DSH child process flags', () => {
  test('only caps V8 optimization on a translated x64 Mac', () => {
    expect(resolveDshNodeExecArgv('darwin', 'x64', () => '1\n')).toEqual([...defaultArgs, '--max-opt=1']);
    expect(resolveDshNodeExecArgv('darwin', 'x64', () => '0\n')).toEqual(defaultArgs);
    expect(resolveDshNodeExecArgv('darwin', 'x64', () => '')).toEqual(defaultArgs);
  });

  test('a failed translation probe leaves the normal startup path available', () => {
    const unavailable = () => { throw new Error('sysctl unavailable'); };
    expect(resolveDshNodeExecArgv('darwin', 'x64', unavailable)).toEqual(defaultArgs);
  });

  test('does not run sysctl on Apple Silicon native, Windows or Linux', () => {
    const probe = vi.fn(() => '1');
    expect(resolveDshNodeExecArgv('darwin', 'arm64', probe)).toEqual(defaultArgs);
    expect(resolveDshNodeExecArgv('win32', 'x64', probe)).toEqual(defaultArgs);
    expect(resolveDshNodeExecArgv('linux', 'x64', probe)).toEqual(defaultArgs);
    expect(probe).not.toHaveBeenCalled();
  });
});
