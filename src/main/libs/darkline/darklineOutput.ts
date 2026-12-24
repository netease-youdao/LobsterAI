import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdtemp, rm, unlink } from 'node:fs/promises';
import path from 'node:path';

// Darkline overwrites its destination, including expanded split paths. Publish
// completed files exclusively, even if another application creates a file mid-run.
async function publish(source: string, directory: string): Promise<string> {
  const { name, ext } = path.parse(source);
  for (let index = 1; index <= 1000; index++) {
    const suffix = index === 1 ? '' : ` (${index})`;
    const target = path.join(directory, name + suffix + ext);
    try {
      try {
        await link(source, target);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EXDEV') throw error;
        await copyFile(source, target, constants.COPYFILE_EXCL);
      }
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error('Too many duplicate output names');
}

export async function stageDarklineWrite(
  outputPath: string,
  run: (cwd: string, name: string) => Promise<unknown>,
  signal?: AbortSignal,
) {
  const directory = path.dirname(outputPath);
  const staging = await mkdtemp(path.join(directory, '.darkline-'));
  const published: string[] = [];
  try {
    const name = '.' + path.sep + path.basename(outputPath);
    // JSON export writes the file without a stdout report. Validate that file below too.
    const data = (await run(staging, name) ?? { output: name }) as {
      outputs?: Array<{ path: string }>;
      output?: string;
    };
    const outputs = data.outputs ?? (data.output ? [{ path: data.output }] : []);
    if (!outputs.length) throw new Error('Missing Darkline output');
    for (const item of outputs) {
      signal?.throwIfAborted();
      const source = path.resolve(staging, item.path);
      if (path.dirname(source) !== staging || !(await lstat(source)).isFile()) {
        throw new Error('Unexpected Darkline output');
      }
      item.path = await publish(source, directory);
      published.push(item.path);
    }
    signal?.throwIfAborted();
    if (data.output) data.output = published[0];
    return { data, outputPath: published[0] };
  } catch (error) {
    for (const file of published) {
      await unlink(file).catch(() => console.warn('[Darkline] Failed to roll back output'));
    }
    throw error;
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 })
      .catch(() => console.warn('[Darkline] Failed to clean staging directory'));
  }
}
