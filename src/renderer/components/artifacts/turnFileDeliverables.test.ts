import { describe, expect, test } from 'vitest';

import type { AssistantTurnItem } from '@/components/cowork/messageDisplayUtils';
import { type Artifact, ArtifactTypeValue } from '@/types/artifact';
import type { CoworkMessage } from '@/types/cowork';

import { partitionTurnFileArtifactsForDisplay } from './turnFileDeliverables';

const makeArtifact = (overrides: Partial<Artifact>): Artifact => ({
  id: 'artifact-1',
  messageId: 'tool-1',
  sessionId: 'session-1',
  type: ArtifactTypeValue.Html,
  title: 'index.html',
  fileName: 'index.html',
  filePath: '/workspace/ppt/index.html',
  content: '',
  createdAt: 1,
  ...overrides,
});

const makeToolGroupItem = (
  id: string,
  toolName: string,
  toolInput: Record<string, unknown>,
): AssistantTurnItem => {
  const toolUse: CoworkMessage = {
    id,
    type: 'tool_use',
    content: '',
    timestamp: 1,
    metadata: { toolName, toolInput },
  };
  return {
    type: 'tool_group',
    group: { type: 'tool_group', toolUse },
  };
};

describe('partitionTurnFileArtifactsForDisplay', () => {
  test('surfaces index.html as primary and folds project log and sibling slides.html into process files', () => {
    const indexHtml = makeArtifact({
      id: 'html-index',
      messageId: 'tool-3',
      type: ArtifactTypeValue.Html,
      title: 'index.html',
      fileName: 'index.html',
      filePath: '/workspace/ppt/index.html',
    });
    const projectLog = makeArtifact({
      id: 'md-log',
      messageId: 'tool-1',
      type: ArtifactTypeValue.Markdown,
      title: '项目记录.md',
      fileName: '项目记录.md',
      filePath: '/workspace/ppt/项目记录.md',
    });
    const slidesHtml = makeArtifact({
      id: 'html-slides',
      messageId: 'tool-2',
      type: ArtifactTypeValue.Html,
      title: 'slides.html',
      fileName: 'slides.html',
      filePath: '/workspace/ppt/slides.html',
    });

    const result = partitionTurnFileArtifactsForDisplay({
      fileArtifacts: [indexHtml, projectLog, slidesHtml],
      rawArtifacts: [indexHtml, projectLog, slidesHtml],
      turnItems: [],
      trailingReplyMessageIds: ['reply-final'],
    });

    expect(result.primaryFiles.map(a => a.id)).toEqual(['html-index']);
    expect(result.processFiles.map(a => a.id)).toEqual(['md-log', 'html-slides']);
  });

  test('still folds process log when reply casually mentions both index.html and 项目记录.md', () => {
    const indexHtml = makeArtifact({
      id: 'html-index',
      messageId: 'tool-3',
      type: ArtifactTypeValue.Html,
      title: 'index.html',
      fileName: 'index.html',
      filePath: '/workspace/ppt/index.html',
    });
    const projectLog = makeArtifact({
      id: 'md-log',
      messageId: 'tool-1',
      type: ArtifactTypeValue.Markdown,
      title: '项目记录.md',
      fileName: '项目记录.md',
      filePath: '/workspace/ppt/项目记录.md',
    });
    const slidesHtml = makeArtifact({
      id: 'html-slides',
      messageId: 'tool-2',
      type: ArtifactTypeValue.Html,
      title: 'slides.html',
      fileName: 'slides.html',
      filePath: '/workspace/ppt/slides.html',
    });
    const replyIndexRef = makeArtifact({
      id: 'reply-html-index',
      messageId: 'reply-final',
      type: ArtifactTypeValue.Html,
      title: 'index.html',
      fileName: 'index.html',
      filePath: '/workspace/ppt/index.html',
    });
    const replyLogRef = makeArtifact({
      id: 'reply-md-log',
      messageId: 'reply-final',
      type: ArtifactTypeValue.Markdown,
      title: '项目记录.md',
      fileName: '项目记录.md',
      filePath: '/workspace/ppt/项目记录.md',
    });

    const result = partitionTurnFileArtifactsForDisplay({
      fileArtifacts: [indexHtml, projectLog, slidesHtml],
      rawArtifacts: [indexHtml, projectLog, slidesHtml, replyIndexRef, replyLogRef],
      turnItems: [],
      trailingReplyMessageIds: ['reply-final'],
    });

    expect(result.primaryFiles.map(a => a.id)).toEqual(['html-index']);
    expect(result.processFiles.map(a => a.id)).toEqual(['md-log', 'html-slides']);
  });

  test('keeps only explicitly linked deliverables primary when trailing reply links a strict subset', () => {
    const draft = makeArtifact({
      id: 'draft-doc',
      messageId: 'tool-1',
      type: ArtifactTypeValue.Document,
      title: 'v1.docx',
      fileName: 'v1.docx',
      filePath: '/workspace/v1.docx',
    });
    const finalDoc = makeArtifact({
      id: 'final-doc',
      messageId: 'tool-2',
      type: ArtifactTypeValue.Document,
      title: 'final.docx',
      fileName: 'final.docx',
      filePath: '/workspace/final.docx',
    });
    const replyRef = makeArtifact({
      id: 'final-doc-ref',
      messageId: 'reply-final',
      type: ArtifactTypeValue.Document,
      title: 'final.docx',
      fileName: 'final.docx',
      filePath: '/workspace/final.docx',
    });

    const result = partitionTurnFileArtifactsForDisplay({
      fileArtifacts: [finalDoc, draft],
      rawArtifacts: [draft, finalDoc, replyRef],
      turnItems: [],
      trailingReplyMessageIds: ['reply-final'],
    });

    expect(result.primaryFiles.map(a => a.id)).toEqual(['final-doc']);
    expect(result.processFiles.map(a => a.id)).toEqual(['draft-doc']);
  });

  test('demotes upstream scripts and data consumed by a build step that produces a finished deck', () => {
    const script = makeArtifact({
      id: 'script-py',
      messageId: 'tool-1',
      type: ArtifactTypeValue.Code,
      title: 'build_deck.py',
      fileName: 'build_deck.py',
      filePath: '/workspace/build_deck.py',
    });
    const deck = makeArtifact({
      id: 'deck-pptx',
      messageId: 'tool-2',
      type: ArtifactTypeValue.Document,
      title: 'q4-review.pptx',
      fileName: 'q4-review.pptx',
      filePath: '/workspace/q4-review.pptx',
    });

    const result = partitionTurnFileArtifactsForDisplay({
      fileArtifacts: [deck, script],
      rawArtifacts: [script, deck],
      turnItems: [
        makeToolGroupItem('tool-1', 'write_file', { path: '/workspace/build_deck.py' }),
        makeToolGroupItem('tool-2', 'bash', { command: 'python build_deck.py -o /workspace/q4-review.pptx' }),
      ],
      trailingReplyMessageIds: [],
    });

    expect(result.primaryFiles.map(a => a.id)).toEqual(['deck-pptx']);
    expect(result.processFiles.map(a => a.id)).toEqual(['script-py']);
  });

  test('keeps multiple genuine finished deliverables primary together', () => {
    const report = makeArtifact({
      id: 'report-pdf',
      type: ArtifactTypeValue.Document,
      title: '季度报告.pdf',
      fileName: '季度报告.pdf',
      filePath: '/workspace/季度报告.pdf',
    });
    const sheet = makeArtifact({
      id: 'metrics-xlsx',
      type: ArtifactTypeValue.Document,
      title: '核心指标.xlsx',
      fileName: '核心指标.xlsx',
      filePath: '/workspace/核心指标.xlsx',
    });

    const result = partitionTurnFileArtifactsForDisplay({
      fileArtifacts: [report, sheet],
      rawArtifacts: [report, sheet],
      turnItems: [],
      trailingReplyMessageIds: [],
    });

    expect(result.primaryFiles.map(a => a.id)).toEqual(['report-pdf', 'metrics-xlsx']);
    expect(result.processFiles).toEqual([]);
  });

  test('never folds away a lone markdown deliverable', () => {
    const note = makeArtifact({
      id: 'only-md',
      type: ArtifactTypeValue.Markdown,
      title: '项目记录.md',
      fileName: '项目记录.md',
      filePath: '/workspace/项目记录.md',
    });

    const result = partitionTurnFileArtifactsForDisplay({
      fileArtifacts: [note],
      rawArtifacts: [note],
      turnItems: [],
      trailingReplyMessageIds: [],
    });

    expect(result.primaryFiles.map(a => a.id)).toEqual(['only-md']);
    expect(result.processFiles).toEqual([]);
  });

  test('separates working outline from final markdown article in a markdown-only turn', () => {
    const outline = makeArtifact({
      id: 'outline-md',
      type: ArtifactTypeValue.Markdown,
      title: '文章大纲.md',
      fileName: '文章大纲.md',
      filePath: '/workspace/文章大纲.md',
    });
    const article = makeArtifact({
      id: 'article-md',
      type: ArtifactTypeValue.Markdown,
      title: '深度评测.md',
      fileName: '深度评测.md',
      filePath: '/workspace/深度评测.md',
    });

    const result = partitionTurnFileArtifactsForDisplay({
      fileArtifacts: [article, outline],
      rawArtifacts: [outline, article],
      turnItems: [],
      trailingReplyMessageIds: [],
    });

    expect(result.primaryFiles.map(a => a.id)).toEqual(['article-md']);
    expect(result.processFiles.map(a => a.id)).toEqual(['outline-md']);
  });
});
