import { afterEach, describe, expect, test, vi } from 'vitest';

import { ShareDeploymentCandidateSource } from '../../shared/shareDeployment/constants';
import { type Artifact, ArtifactTypeValue, isConversationPreview } from '../types/artifact';
import type { CoworkMessage } from '../types/cowork';
import {
  collectSessionArtifacts,
  EAGER_TEXT_ARTIFACT_MAX_BYTES,
  loadDetectedFileArtifact,
  loadDetectedFileArtifactsBatch,
} from './artifactDetection';

const CWD = '/Users/admin/project012';

const assistantMessage = (id: string, content: string): CoworkMessage => ({
  id,
  type: 'assistant',
  content,
  timestamp: Date.now(),
} as CoworkMessage);

const editToolUse = (id: string, filePath: string, toolName = 'Edit'): CoworkMessage => ({
  id,
  type: 'tool_use',
  content: '',
  timestamp: Date.now(),
  metadata: {
    toolName,
    toolUseId: `tu-${id}`,
    toolInput: { file_path: filePath, old_string: 'a', new_string: 'b' },
  },
} as CoworkMessage);

const toolResult = (toolUseMsg: CoworkMessage, isError = false): CoworkMessage => ({
  id: `result-${toolUseMsg.id}`,
  type: 'tool_result',
  content: isError ? 'failed' : 'OK',
  timestamp: Date.now(),
  metadata: { toolUseId: toolUseMsg.metadata?.toolUseId, ...(isError ? { isError: true } : {}) },
} as CoworkMessage);

describe('collectSessionArtifacts', () => {
  test('edit-only turn without any link in the reply still yields an artifact', () => {
    const toolUse = editToolUse('tool1', `${CWD}/随便写一个 Markdown.md`);
    const messages = [
      toolUse,
      toolResult(toolUse),
      assistantMessage('a1', '改好了。'),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].type).toBe('markdown');
    expect(detected[0].messageId).toBe('tool1');
    expect(detected[0].filePath).toBe(`${CWD}/随便写一个 Markdown.md`);
  });

  test('plain-path markdown link in the reply yields an artifact', () => {
    const messages = [
      assistantMessage('a1', `全部检查通过：[使用Agent.html](${CWD}/使用Agent.html)`),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].type).toBe('html');
    expect(detected[0].messageId).toBe('a1');
    expect(detected[0].filePath).toBe(`${CWD}/使用Agent.html`);
  });

  test('relative markdown link is resolved against the session cwd', () => {
    const messages = [
      assistantMessage('a1', '产出：[报告](./output/report.html)'),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].filePath).toBe(`${CWD}/output/report.html`);
  });

  test('resolves filename links against the session cwd without collecting unlinked filenames', () => {
    const messages = [assistantMessage('a1', '产物：[评审](review.pptx)。草稿 draft.pptx。')];
    const detected = collectSessionArtifacts(messages, 'sess1', 'D:\\workspace');
    expect(detected.map(artifact => artifact.filePath)).toEqual(['D:\\workspace/review.pptx']);
  });

  test('linked files under .cowork-temp are suppressed', () => {
    const messages = [
      assistantMessage('a1', `[草稿](${CWD}/.cowork-temp/draft.md)`),
    ];

    expect(collectSessionArtifacts(messages, 'sess1', CWD)).toHaveLength(0);
  });

  test('write/edit tool artifacts under .cowork-temp are suppressed', () => {
    const toolUse = editToolUse('tool1', `${CWD}/.cowork-temp/rebuild.md`, 'Write');
    const messages = [toolUse, toolResult(toolUse)];

    expect(collectSessionArtifacts(messages, 'sess1', CWD)).toHaveLength(0);
  });

  test('bare paths in prose are kept only inside the session cwd', () => {
    const messages = [
      assistantMessage('a1', [
        `已生成 ${CWD}/dist/index.html`,
        '参考了 /etc/config/other/sample.md',
      ].join('\n')),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].filePath).toBe(`${CWD}/dist/index.html`);
  });

  test('linked files outside the cwd (e.g. Desktop) are kept', () => {
    const messages = [
      assistantMessage('a1', '[便笺.md](/Users/admin/Desktop/便笺.md)'),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    expect(detected).toHaveLength(1);
    expect(detected[0].filePath).toBe('/Users/admin/Desktop/便笺.md');
  });

  test('collects localhost service urls alongside file artifacts', () => {
    const messages = [
      assistantMessage('a1', `服务已启动 http://localhost:5173 页面 [首页](${CWD}/index.html)`),
    ];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    const types = detected.map(artifact => artifact.type).sort();
    expect(types).toEqual(['html', 'local-service']);
  });

  test('preserves project context for detected local services', () => {
    const messages = [
      {
        id: 'tool1',
        type: 'tool_use',
        content: '',
        timestamp: Date.now(),
        metadata: {
          toolName: 'Bash',
          toolInput: { command: `cd ${CWD}/app && npm run dev` },
        },
      },
      assistantMessage('a1', '服务已启动：http://localhost:5173'),
    ] as CoworkMessage[];

    const detected = collectSessionArtifacts(messages, 'sess1', CWD);
    const localService = detected.find(artifact => artifact.type === 'local-service');
    expect(localService?.localService?.projectDirectory).toBe(`${CWD}/app`);
    expect(localService?.localService?.projectCandidates?.[0].source).toBe(
      ShareDeploymentCandidateSource.ToolCdCommand,
    );
  });

  test('failed edit tool calls yield no artifacts', () => {
    const toolUse = editToolUse('tool1', `${CWD}/report.md`);
    const messages = [toolUse, toolResult(toolUse, true)];

    expect(collectSessionArtifacts(messages, 'sess1', CWD)).toHaveLength(0);
  });
});

describe('loadDetectedFileArtifact', () => {
  const MTIME_MS = 1_761_700_000_123;

  const fileArtifact = (type: Artifact['type'], filePath: string): Artifact => ({
    id: `artifact-${type}`,
    messageId: 'm1',
    sessionId: 'sess1',
    type,
    title: filePath.split('/').pop() ?? filePath,
    content: '',
    filePath,
    source: 'file',
    createdAt: 1,
  });

  const stubDialog = (options: { exists: boolean; dataUrl?: string }) => {
    const dialog = {
      statFile: vi.fn(async () => (options.exists
        ? { success: true, isFile: true, mtimeMs: MTIME_MS }
        : { success: false, error: 'ENOENT' })),
      readFileAsDataUrl: vi.fn(async () => (options.exists && options.dataUrl
        ? { success: true, dataUrl: options.dataUrl }
        : { success: false, error: 'ENOENT' })),
    };
    vi.stubGlobal('window', { electron: { dialog } });
    return dialog;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('image files are only checked for existence, never read as a data URL', async () => {
    const dialog = stubDialog({ exists: true, dataUrl: 'data:image/png;base64,AAAA' });

    const loaded = await loadDetectedFileArtifact(fileArtifact(ArtifactTypeValue.Image, `${CWD}/out/cat.png`), CWD);

    expect(dialog.readFileAsDataUrl).not.toHaveBeenCalled();
    expect(dialog.statFile).toHaveBeenCalledWith(`${CWD}/out/cat.png`);
    expect(loaded).toMatchObject({ content: '', filePath: `${CWD}/out/cat.png`, contentVersion: MTIME_MS });
  });

  test('relative image paths resolve against the session cwd', async () => {
    const dialog = stubDialog({ exists: true });

    const loaded = await loadDetectedFileArtifact(fileArtifact(ArtifactTypeValue.Image, 'out/cat.png'), CWD);

    expect(dialog.statFile).toHaveBeenCalledWith(`${CWD}/out/cat.png`);
    expect(loaded?.filePath).toBe(`${CWD}/out/cat.png`);
  });

  test('missing image files yield no artifact', async () => {
    const dialog = stubDialog({ exists: false });

    expect(await loadDetectedFileArtifact(fileArtifact(ArtifactTypeValue.Image, `${CWD}/gone.png`), CWD)).toBeNull();
    expect(dialog.readFileAsDataUrl).not.toHaveBeenCalled();
  });

  test('text files are still read and decoded', async () => {
    const dialog = stubDialog({ exists: true, dataUrl: `data:text/markdown;base64,${btoa('# hi')}` });

    const loaded = await loadDetectedFileArtifact(fileArtifact(ArtifactTypeValue.Markdown, `${CWD}/notes.md`), CWD);

    expect(dialog.readFileAsDataUrl).toHaveBeenCalledWith(`${CWD}/notes.md`);
    expect(loaded?.content).toBe('# hi');
  });

  test('binary document files only stat existence and never read base64 into Redux', async () => {
    const dialog = stubDialog({ exists: true, dataUrl: 'data:application/pdf;base64,AAAA' });

    const loaded = await loadDetectedFileArtifact(fileArtifact(ArtifactTypeValue.Document, `${CWD}/report.pdf`), CWD);

    expect(dialog.statFile).toHaveBeenCalledWith(`${CWD}/report.pdf`);
    expect(dialog.readFileAsDataUrl).not.toHaveBeenCalled();
    expect(loaded).toMatchObject({ content: '', filePath: `${CWD}/report.pdf`, contentVersion: MTIME_MS });
  });

  test('large text artifacts defer reading content until previewed', async () => {
    const readTextFile = vi.fn(async () => ({ success: true, content: 'x' }));
    const readFileAsDataUrl = vi.fn(async () => ({ success: true, dataUrl: 'data:text/plain;base64,eA==' }));
    const statFile = vi.fn(async () => ({
      success: true,
      isFile: true,
      mtimeMs: MTIME_MS,
      size: EAGER_TEXT_ARTIFACT_MAX_BYTES + 1024,
    }));
    vi.stubGlobal('window', { electron: { dialog: { statFile, readTextFile, readFileAsDataUrl } } });

    const loaded = await loadDetectedFileArtifact(fileArtifact(ArtifactTypeValue.Text, `${CWD}/service.log`), CWD);

    expect(statFile).toHaveBeenCalledWith(`${CWD}/service.log`);
    expect(readTextFile).not.toHaveBeenCalled();
    expect(readFileAsDataUrl).not.toHaveBeenCalled();
    expect(loaded).toMatchObject({ content: '', filePath: `${CWD}/service.log`, contentVersion: MTIME_MS });
  });

  test('delimited files keep raw bytes only for small explicit previews', async () => {
    const content = 'data:text/csv;base64,gbkA';
    const dialog = stubDialog({ exists: true, dataUrl: content });
    const file = fileArtifact(ArtifactTypeValue.Document, CWD + '/ledger.csv');
    expect((await loadDetectedFileArtifact(file, CWD))?.content).toBe('');
    expect((await loadDetectedFileArtifact(file, CWD, { size: EAGER_TEXT_ARTIFACT_MAX_BYTES + 1 }))?.content).toBe('');
    expect(dialog.readFileAsDataUrl).not.toHaveBeenCalled();
    expect((await loadDetectedFileArtifact(file, CWD, { size: 3 }))?.content).toBe(content);
    expect(dialog.readFileAsDataUrl).toHaveBeenCalledTimes(1);
  });

  test('small text artifacts prefer readTextFile over readFileAsDataUrl', async () => {
    const readTextFile = vi.fn(async () => ({ success: true, content: '# small', truncated: false }));
    const readFileAsDataUrl = vi.fn(async () => ({ success: true, dataUrl: 'data:text/markdown;base64,Iw==' }));
    const statFile = vi.fn(async () => ({
      success: true,
      isFile: true,
      mtimeMs: MTIME_MS,
      size: 64,
    }));
    vi.stubGlobal('window', { electron: { dialog: { statFile, readTextFile, readFileAsDataUrl } } });

    const loaded = await loadDetectedFileArtifact(fileArtifact(ArtifactTypeValue.Markdown, `${CWD}/small.md`), CWD);

    expect(readTextFile).toHaveBeenCalledWith(`${CWD}/small.md`);
    expect(readFileAsDataUrl).not.toHaveBeenCalled();
    expect(loaded).toMatchObject({ content: '# small', filePath: `${CWD}/small.md`, contentVersion: MTIME_MS });
  });

  test('loadDetectedFileArtifactsBatch bounds concurrency and supports AbortSignal cancellation', async () => {
    let active = 0;
    let peakActive = 0;
    const statFile = vi.fn(async (filePath: string) => {
      active += 1;
      peakActive = Math.max(peakActive, active);
      await new Promise(resolve => setTimeout(resolve, 15));
      active -= 1;
      return { success: true, isFile: true, mtimeMs: MTIME_MS, filePath };
    });
    vi.stubGlobal('window', { electron: { dialog: { statFile } } });

    const artifacts = Array.from({ length: 8 }, (_, index) => ({
      ...fileArtifact(ArtifactTypeValue.Document, `${CWD}/doc-${index}.pdf`),
      id: `doc-${index}`,
    }));
    const settled: string[] = [];
    const results = await loadDetectedFileArtifactsBatch(artifacts, CWD, {
      concurrency: 2,
      onItemSettled: (_item, loaded) => {
        if (loaded) settled.push(loaded.id);
      },
    });
    expect(results).toHaveLength(8);
    expect(settled).toHaveLength(8);
    expect(peakActive).toBeLessThanOrEqual(2);

    const controller = new AbortController();
    controller.abort();
    const aborted = await loadDetectedFileArtifactsBatch(artifacts, CWD, { signal: controller.signal });
    expect(aborted).toEqual([]);
  });
});

describe('explicitly delivered source files', () => {
  test('shows declared source or unknown text and excludes ordinary links, helper scripts and examples', () => {
    const use = editToolUse('tool', CWD + '/helper.tsx');
    const result = toolResult(use);
    result.metadata = { ...result.metadata, isFinal: true };
    const content = [
      '[Code](build.gradle)', 'MEDIA: ' + CWD + '/.env', 'MEDIA: ' + CWD + '/README', 'MEDIA: ' + CWD + '/notes.custom',
      '```', 'MEDIA: ' + CWD + '/example.py', '```', 'MEDIA: ' + CWD + '/archive.zip',
    ].join('\n');
    const files = collectSessionArtifacts([use, result, assistantMessage('final', content)], 's', CWD);
    expect(files.filter(isConversationPreview).map(item => item.fileName).sort()).toEqual(['.env', 'README', 'build.gradle', 'notes.custom']);
    expect(collectSessionArtifacts([assistantMessage('plain', '[Browse](sample.py)')], 's', CWD).filter(isConversationPreview)).toEqual([]);
  });
  test('reads bounded display content and requires a positive UTF-8 result for a delivered source', async () => {
    const file = { ...collectSessionArtifacts([assistantMessage('end', 'MEDIA: ' + CWD + '/sample.random')], 's', CWD)[0] };
    const readTextFile = vi.fn().mockResolvedValueOnce({ success: true, content: 'text', validUtf8Text: true })
      .mockResolvedValueOnce({ success: true, content: 'text', validUtf8Text: false });
    vi.stubGlobal('window', { electron: { dialog: { readTextFile } } });
    try {
      expect(await loadDetectedFileArtifact(file, CWD)).toMatchObject({ content: 'text', explicitDelivery: true });
      expect(await loadDetectedFileArtifact(file, CWD)).toBeNull();
      expect(readTextFile).toHaveBeenCalledWith(CWD + '/sample.random', true);
    } finally { vi.unstubAllGlobals(); }
  });
});
