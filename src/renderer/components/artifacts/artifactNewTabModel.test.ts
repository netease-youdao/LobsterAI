import {
  LibraryArtifactType,
  LibraryAvailability,
  LibraryCategory,
  LibraryItemKind,
  LibraryOrigin,
} from '@shared/library/constants';
import type { LocalArtifactItem } from '@shared/library/types';
import { describe, expect, test } from 'vitest';

import { type Artifact, ArtifactTypeValue } from '@/types/artifact';

import {
  ArtifactNewTabCardId,
  classifyOmniBarInput,
  dedupeLibraryItemsAgainstSession,
  extractSessionLocalServicePorts,
  filterSessionArtifactsForOmniBar,
  getWorkspaceDisplayName,
  guideArtifactIndex,
  NEW_TAB_PRIMARY_CARDS,
  OmniBarInputKind,
  resolveNewTabTools,
} from './artifactNewTabModel';

const makeArtifact = (id: string, fileName: string, filePath?: string): Artifact => ({
  id,
  messageId: 'm1',
  sessionId: 's1',
  type: ArtifactTypeValue.Document,
  title: fileName,
  fileName,
  filePath,
  content: '',
  createdAt: 1,
});

test('indexes historical files without copying bodies, preserving search identity and local ports', () => {
  const data = 'data:image/png;base64,' + 'a'.repeat(200000);
  const image = { ...makeArtifact('1', '图.png'), type: ArtifactTypeValue.Image, content: data };
  const files = [
    image, { ...image, id: 'later' }, { ...makeArtifact('3', '笔记.md', '/work/note.md'), content: data },
    { ...makeArtifact('4', 'dev'), type: ArtifactTypeValue.LocalService, content: 'http://localhost:4401' },
  ];
  const index = guideArtifactIndex(files);
  expect(JSON.stringify(index).length).toBeLessThan(1024);
  for (const query of ['', '图', 'note']) {
    const ids = (items: Artifact[]) => filterSessionArtifactsForOmniBar(items, query).map(item => item.id);
    expect(ids(index)).toEqual(ids(files));
  }
  expect(extractSessionLocalServicePorts(index)).toEqual([4401]);
  expect(files[0].content).toBe(data);
});

const makeLibraryItem = (
  itemId: string,
  title: string,
  filePath: string,
  availability: LocalArtifactItem['availability'] = LibraryAvailability.Available,
): LocalArtifactItem => ({
  itemKind: LibraryItemKind.LocalArtifact,
  itemId,
  title,
  category: LibraryCategory.Document,
  sortTime: 1,
  createdAt: 1,
  isFavorite: false,
  latestSession: {
    sessionId: 's1',
    title: 'Session',
    agentId: 'main',
    createdAt: 1,
    updatedAt: 1,
    lastRelatedAt: 1,
  },
  filePath,
  artifactType: LibraryArtifactType.Document,
  extension: '.docx',
  availability,
  origin: LibraryOrigin.Conversation,
  relatedSessionCount: 1,
});

describe('classifyOmniBarInput', () => {
  test('treats empty or whitespace input as Empty', () => {
    expect(classifyOmniBarInput('   ')).toEqual({
      kind: OmniBarInputKind.Empty,
      query: '',
      normalizedUrl: null,
    });
  });

  test('recognizes explicit schemes, localhost, and bare web domains as URLs', () => {
    expect(classifyOmniBarInput('https://example.com/docs')).toMatchObject({
      kind: OmniBarInputKind.Url,
      normalizedUrl: 'https://example.com/docs',
    });
    expect(classifyOmniBarInput('localhost:5175/app')).toMatchObject({
      kind: OmniBarInputKind.Url,
      normalizedUrl: 'http://localhost:5175/app',
    });
    expect(classifyOmniBarInput('github.com/deepseek-ai')).toMatchObject({
      kind: OmniBarInputKind.Url,
      normalizedUrl: 'https://github.com/deepseek-ai',
    });
  });

  test('treats common file names with extensions as file Search instead of URLs', () => {
    expect(classifyOmniBarInput('report.docx', 'zh').kind).toBe(OmniBarInputKind.Search);
    expect(classifyOmniBarInput('README.md', 'en').kind).toBe(OmniBarInputKind.Search);
    expect(classifyOmniBarInput('App.tsx', 'en').kind).toBe(OmniBarInputKind.Search);
    expect(classifyOmniBarInput('产品介绍', 'zh').kind).toBe(OmniBarInputKind.Search);
  });
});

describe('NewTab card layout selection', () => {
  test('keeps the four launchers in the same order across home, sessions and pin choices', () => {
    expect(NEW_TAB_PRIMARY_CARDS).toEqual([
      ArtifactNewTabCardId.NewDocument, ArtifactNewTabCardId.NewPresentation,
      ArtifactNewTabCardId.Files, ArtifactNewTabCardId.Browser,
    ]);
    const home = resolveNewTabTools([], false, false);
    expect(home.pinned).toEqual([]);
    expect(home.overflow).toEqual([
      ArtifactNewTabCardId.NewSpreadsheet, ArtifactNewTabCardId.NewMarkdown, ArtifactNewTabCardId.OpenLocalFile,
    ]);
    const task = resolveNewTabTools([...NEW_TAB_PRIMARY_CARDS, ArtifactNewTabCardId.NewMarkdown], true, true);
    expect(task.pinned).toEqual([ArtifactNewTabCardId.NewMarkdown]);
    expect(task.overflow).toEqual([
      ArtifactNewTabCardId.NewSpreadsheet, ArtifactNewTabCardId.SideChat, ArtifactNewTabCardId.Subagents,
      ArtifactNewTabCardId.OpenLocalFile,
    ]);
  });

  test('keeps unavailable session tools out of both lists without discarding their pins', () => {
    const pins = [ArtifactNewTabCardId.SideChat, ArtifactNewTabCardId.Subagents, 'missing'];
    const home = resolveNewTabTools(pins, false, false);
    expect(home).toEqual(resolveNewTabTools([], false, false));
    expect(resolveNewTabTools(pins, false, true).pinned).toEqual([ArtifactNewTabCardId.Subagents]);
    expect(resolveNewTabTools(pins, true, true).pinned).toEqual(pins.slice(0, 2));
  });

  test('adds shortcuts in the order picked and removes each shortcut from More', () => {
    const pins = [
      ArtifactNewTabCardId.OpenLocalFile, ArtifactNewTabCardId.NewMarkdown, ArtifactNewTabCardId.NewSpreadsheet,
    ];
    expect(resolveNewTabTools(pins, false, false)).toEqual({ pinned: pins, overflow: [] });
  });
});

describe('Omni-Bar file filtering and deduplication', () => {
  test('ranks prefix matches before substring matches', () => {
    const artifacts = [
      makeArtifact('a1', 'Q3_Report.docx', '/work/Q3_Report.docx'),
      makeArtifact('a2', 'report_summary.md', '/work/report_summary.md'),
    ];
    const results = filterSessionArtifactsForOmniBar(artifacts, 'report');
    expect(results.map(item => item.id)).toEqual(['a2', 'a1']);
  });

  test('deduplicates available library items against session files', () => {
    const session = [makeArtifact('a1', 'intro.docx', '/work/intro.docx')];
    const library = [
      makeLibraryItem('l1', 'intro.docx', '/work/intro.docx'),
      makeLibraryItem('l2', 'missing.docx', '/work/missing.docx', LibraryAvailability.Missing),
      makeLibraryItem('l3', 'budget.xlsx', '/work/budget.xlsx'),
    ];
    const filtered = dedupeLibraryItemsAgainstSession(library, session);
    expect(filtered.map(item => item.itemId)).toEqual(['l3']);
  });

  test('formats workspace folder display names across platforms', () => {
    expect(getWorkspaceDisplayName('/Users/alice/Documents/LobsterAI/')).toBe('LobsterAI');
    expect(getWorkspaceDisplayName('C:\\Users\\alice\\Projects\\demo\\')).toBe('demo');
    expect(getWorkspaceDisplayName('')).toBe('');
  });

  test('extracts only valid local-service ports belonging to the current session', () => {
    const artifacts: Artifact[] = [
      makeArtifact('doc-1', 'intro.docx', '/work/intro.docx'),
      {
        id: 'svc-1',
        messageId: 'm1',
        sessionId: 's1',
        type: ArtifactTypeValue.LocalService,
        title: 'Preview App',
        content: 'http://localhost:3000',
        url: 'http://localhost:3000/dashboard',
        createdAt: 1,
      },
      {
        id: 'svc-2',
        messageId: 'm2',
        sessionId: 's1',
        type: ArtifactTypeValue.LocalService,
        title: 'Invalid',
        content: 'not-a-url',
        createdAt: 2,
      },
    ];
    expect(extractSessionLocalServicePorts(artifacts)).toEqual([3000]);
    expect(extractSessionLocalServicePorts([makeArtifact('doc-1', 'a.md')])).toEqual([]);
  });
});
