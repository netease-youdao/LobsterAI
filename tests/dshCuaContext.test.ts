import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, test } from 'vitest';

const helpers = pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/cua-context-helpers.mjs')).href;
const skill = 'skill';
const codeTool = 'cua_run_code';
const readCode = 'inspect(await win.getScreenshot())';
const guide = [
  '<skill_content name="computer-use">',
  'Resources for this skill are managed by provider "dsh-cua".',
  '# CUA API reference and platform rules',
  'Use the least disruptive operation.',
  'Setup and discovery:',
  '- cua.getApp(selector: string) -> App — may launch an app.',
  '- app.launch() -> ActionResult — only for a new instance.',
  '## Accessibility tree',
  'Read the current tree first.',
  '- getAccessibilityTree() -> tree',
  '## Screenshots',
  '- getScreenshot() -> Image',
  '## Simulated mouse',
  '- click(position) -> ActionResult',
  '## Simulated keyboard',
  '- pressKey(key: string) -> ActionResult',
  '- paste(text) -> ActionResult — inspect before retrying.',
  '## Platform rules',
  'Keep input limits.',
  '# Acting on the user’s computer',
  'Keep every rule verbatim.',
  '</skill_content>',
].join('\n');

const text = (value: string) => ({ type: 'text', text: value });
const image = (id: string) => ({ type: 'image', attachment: { id, width: 400, height: 400 } });
function pair(id: string, name: string, content: unknown[], code = readCode, isError = false) {
  const args = name === skill ? { name: 'computer-use' } : { code };
  return [
    { role: 'assistant', content: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }] },
    { role: 'tool', source: { kind: 'tool', callId: id }, toolCallId: id, content, isError },
  ];
}

describe('official Computer Use model context', () => {
  test('retains platform and permission rules and makes the original method entries available on demand', async () => {
    const { splitCuaGuide } = await import(helpers);
    const result = splitCuaGuide(guide);
    expect(result.brief).toContain('cua.reference');
    expect(result.brief).toContain('may launch an app.');
    expect(result.brief).toContain('only for a new instance.');
    expect(result.brief).toContain('inspect before retrying.');
    expect(result.brief).toContain('Read the current tree first.');
    expect(result.brief.endsWith(guide.slice(guide.indexOf('## Platform rules')))).toBe(true);
    expect(result.brief).not.toContain('pressKey(key: string)');
    expect(result.references.keyboard).toContain('pressKey(key: string)');
    expect(splitCuaGuide(result.brief)).toBeUndefined();
    for (const heading of ['## Platform rules', '## Simulated mouse', '# Acting on the user’s computer']) {
      expect(splitCuaGuide(guide.replace(heading, ''))).toBeUndefined();
    }
  });

  test('deduplicates only in the live request, preserving tool IDs and the source history', async () => {
    const { projectCuaContext } = await import(helpers);
    const input = Object.freeze([...pair('a', skill, [text(guide)]), ...pair('b', skill, [text(guide)])]);
    const output = projectCuaContext(input);
    expect(output).toHaveLength(4);
    expect(output[1].content[0].text).toContain('Keep every rule verbatim.');
    expect(output[3].content[0].text).toContain('already present');
    expect(output[3].toolCallId).toBe('b');
    expect(input[3].content).toEqual([text(guide)]);
    expect(projectCuaContext(output)).toBe(output);
    const fresh = projectCuaContext(input.slice(2));
    expect(fresh[1].content[0].text).toContain('Keep every rule verbatim.');
  });

  test('leaves foreign providers, unrelated calls, unmatched results, changed formats and errors intact', async () => {
    const { projectCuaContext } = await import(helpers);
    for (const input of [
      pair('a', skill, [text(guide.replace('dsh-cua', 'other'))]),
      pair('b', skill, [text(guide)], readCode, true),
      pair('c', 'other', [text(guide)]),
      pair('d', skill, [text(guide)]).slice(1),
      pair('e', skill, [text(guide.replace('## Screenshots', '## Images'))]),
    ]) expect(projectCuaContext(input)).toBe(input);
  });

  test('collapses only identical consecutive direct observations', async () => {
    const { projectCuaContext } = await import(helpers);
    const first = pair('a', codeTool, [image('x')]);
    const second = pair('b', codeTool, [image('x')]);
    const output = projectCuaContext([...first, ...second]);
    expect(output[1]).toBe(first[1]);
    expect(output[3].content[0].text).toContain('identical');
    const long = [text('tree'.repeat(500))];
    const tree = 'inspect(await win.getAccessibilityTree())';
    expect(projectCuaContext([...pair('c', codeTool, long, tree), ...pair('d', codeTool, long, tree)])[3]
      .content[0].text).toContain('identical');
    const write = 'await win.click([1,2]); inspect(await win.getScreenshot())';
    for (const input of [
      [...first, ...pair('b', codeTool, [image('y')])],
      [...first, ...pair('b', codeTool, [image('x')], readCode, true)],
      [...first, { role: 'user', content: [text('again')] }, ...second],
      [...first, ...pair('c', 'other', [image('x')]), ...second],
      [...pair('c', codeTool, long, write), ...pair('d', codeTool, long, write)],
      [...pair('c', codeTool, [text('ok')]), ...pair('d', codeTool, [text('ok')])],
    ]) expect(projectCuaContext(input)).toBe(input);
  });
});
