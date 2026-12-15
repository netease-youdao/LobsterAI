import path from 'path';
import { describe, expect, it } from 'vitest';

import { desktopOutputTargets } from './desktopDeliveryEvidence';

describe('select only literal destinations for live desktop observation', () => {
  const cwd = path.resolve('project');
  const desktop = path.resolve('Desktop');
  const roots = [cwd, desktop];
  const sha = 'd'.repeat(64);
  const command = 'node "/tools/SKILLs/pptx/dist/presentation.cjs" deliver "draft.pptx" ';
  it('recognizes an exact digest inside a compound command and retains the user path', () => {
    const file = path.join(desktop, '季度 报告.pptx');
    expect(desktopOutputTargets('cd "' + cwd + '" && ' + command + '"' + file + '" --sha256 "' + sha + '" && echo done',
      cwd, roots)).toEqual([{ file, expected: sha }]);
  });
  it('tracks a fresh delivery without inferring a version from its printed text', () => {
    expect(desktopOutputTargets('& ' + command + '"final.pptx" --fresh --preview "tmp"', cwd, roots))
      .toEqual([{ file: path.join(cwd, 'final.pptx') }]);
  });
  it.each(['python3 render.py --output "out/a b.png"', 'node render.js --output="out/a b.png"',
    'python render.py -o "out/a b.png"', 'ffmpeg -i input.mp4 "out/a b.png"'])('tracks the output of %s', value => {
    expect(desktopOutputTargets(value, cwd, roots)).toEqual([{ file: path.join(cwd, 'out/a b.png') }]);
  });
  it.each(['cat draft.pptx', 'echo "out/doc.docx"', 'python tool.py --output ../private.docx',
    'python tool.py -o .hidden/result.txt', 'node a.js --out "$DIR/summary.txt"', 'python tool.py --out file.exe',
    command + 'out.pptx --sha256 unknown', 'node presentation.cjs deliver d.pptx out.pptx --fresh',
    'python a.py --output "' + path.join(cwd + '-other', 'a.pdf') + '"'])('ignores ambiguous targets %s', value => {
    expect(desktopOutputTargets(value, cwd, roots)).toEqual([]);
  });
});
