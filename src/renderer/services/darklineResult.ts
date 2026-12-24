import { DarklineOperation } from '@shared/darkline/constants';

import { type Artifact, ArtifactTypeValue } from '@/types/artifact';

interface SearchHit {
  page: number;
  before?: string;
  text: string;
  after?: string;
}

// The preview renders Markdown. Keep PDF fragments on one line and literal.
function literal(text = ''): string {
  return text.replace(/\s+/g, ' ').replace(/[\\`*_{}[\]()<>~#|!$]/g, '\\$&');
}

function formatDarklineSearch(data: unknown, t: (key: string) => string): string {
  const result = data as { hits?: SearchHit[]; query?: string; hit_count?: number } | null;
  if (!Array.isArray(result?.hits)) throw new Error(t('darklineOperationFailed'));
  const count = result.hit_count ?? result.hits.length;
  const title = t('darklineMatches').replace('{count}', String(count));
  const lines = [`# ${title}`, literal(result.query)];
  let currentPage: number | undefined;
  for (const hit of result.hits) {
    if (currentPage !== hit.page) {
      currentPage = hit.page;
      lines.push('## ' + t('darklineMatchPage').replace('{page}', String(currentPage)));
    }
    lines.push(`- ${literal(hit.before)}**${literal(hit.text)}**${literal(hit.after)}`);
  }
  return lines.join('\n\n');
}

const suffixes = {
  [DarklineOperation.Ocr]: 'darklineOcrResultSuffix',
  [DarklineOperation.Text]: 'darklineTextResultSuffix',
  [DarklineOperation.Search]: 'darklineSearchResultSuffix',
  [DarklineOperation.Diff]: 'darklineDiffResultSuffix',
};

export type DarklineResultOperation = keyof typeof suffixes;
type Translate = (key: string) => string;

function formatPages(data: unknown, operation: DarklineResultOperation, t: Translate): string {
  const pages = Array.isArray(data) ? data : [data];
  const empty = t(operation === DarklineOperation.Ocr ? 'darklineEmptyOcr' : 'darklineEmptyText');
  return pages.map((page, index) => {
    const heading = t('darklineMatchPage').replace('{page}', String(page?.page ?? index + 1));
    const text: string = typeof page?.text === 'string' ? page.text.trim() : '';
    const content = text ? text.split(/\r?\n/).map(line => literal(line)).join('  \n') : empty;
    return `## ${heading}\n\n${content}`;
  }).join('\n\n') || empty;
}

export function createDarklineResult(
  source: Pick<Artifact, 'messageId' | 'sessionId' | 'title' | 'fileName'>,
  operation: DarklineResultOperation,
  data: unknown,
  t: Translate,
): Artifact {
  const title = t(suffixes[operation]);
  let content: string;
  if (operation === DarklineOperation.Search) {
    content = formatDarklineSearch(data, t);
  } else if (operation === DarklineOperation.Diff) {
    content = '~~~json\n' + JSON.stringify(data, null, 2) + '\n~~~';
  } else {
    content = formatPages(data, operation, t);
  }
  const suffix = operation === DarklineOperation.Ocr ? 'ocr' : title.toLowerCase().replace(/\s+/g, '-');
  return {
    id: crypto.randomUUID(),
    messageId: source.messageId,
    sessionId: source.sessionId,
    type: ArtifactTypeValue.Markdown,
    title: `${title} · ${source.title}`,
    fileName: `${source.fileName || source.title}.${suffix}.md`,
    content,
    source: 'tool',
    createdAt: Date.now(),
  };
}
