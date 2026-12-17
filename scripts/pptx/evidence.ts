import { createHash } from 'node:crypto';

import { z } from 'zod';

import { MetricLanguage, metricTokens, validMetricKey } from '../../src/shared/pptCreation/metrics';
import { PageRole } from './narrative';
import type { Page, Plan } from './plan';
import { showGrouping } from './scenes';
import type { Origin } from './sources';

const key = z.string().refine(validMetricKey);
const plain = (max: number) => z.string().trim().min(1).max(max).refine(s => !/[\u0000-\u001f{}]/.test(s) && s.isWellFormed());
const hash = z.string().regex(/^[0-9a-f]{64}$/);
export const Claim = { Fact: 'fact', Inference: 'inference', Limit: 'limit', Question: 'question' } as const;
export const Usage = { Internal: 'internal', Public: 'public' } as const;
export const Unconfirmed = { Attendance: 'attendance', Price: 'price', Conversion: 'conversion' } as const;
export const exclusions = z.array(z.enum(Unconfirmed)).min(1).max(3);
export const AssetOrigin = { Supplied: 'supplied', Original: 'original', Licensed: 'licensed' } as const;
export const evidence = z.record(key, z.strictObject({
  document: key, title: plain(48), sha256: hash, line: z.int().positive(), end: z.int().positive().optional(),
  excerpt: plain(400), page: z.int().positive().optional(), topic: key.optional(), scope: plain(60).optional(),
}));
export const checklist = z.strictObject({
  document: key, visible: z.array(plain(72)).min(1).max(24), pending: z.array(plain(48)).max(12).optional(),
  asks: z.array(plain(48)).min(1).max(2).optional(),
});

export const brief = z.strictObject({
  audience: plain(120), decision: plain(240), minutes: z.int().min(1).max(240).optional(),
  required: z.array(key).max(60).optional(), distribution: z.enum(Usage).optional(),
  unconfirmed: exclusions.optional(),
});
export const claims = z.array(z.strictObject({
  id: key, kind: z.enum(Claim), text: plain(360), refs: z.array(key).max(8).default([]),
})).max(16);
export const rights = z.record(key, z.strictObject({
  origin: z.enum(AssetOrigin), author: plain(96), source: plain(160), distribution: z.enum(Usage),
  credit: plain(80).optional(), sha256: hash,
}));

const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export function verifyImageRights(plan: Pick<Plan, 'brief' | 'rights' | 'pages'>, images: ReadonlyMap<string, string>) {
  if (!plan.rights && !plan.brief?.distribution) return [];
  const permissions = plan.rights ?? {};
  if (Object.keys(permissions).length !== images.size) throw new Error('Provide a rights entry for exactly the supplied illustrations.');
  return [...images].map(([id, sha256]) => {
    const item = permissions[id];
    if (!item || item.sha256 !== sha256 || (plan.brief?.distribution === Usage.Public && item.distribution !== Usage.Public)) {
      throw new Error('Unconfirmed image version or distribution scope for ' + id);
    }
    // Credit must survive a layout change. The full license record stays out of the file.
    for (const page of plan.pages) {
      const used = ('image' in page && page.image?.asset === id) || ('alongside' in page && page.alongside?.asset === id);
      if (used && item.credit && !page.source?.includes(item.credit)) throw new Error('Missing required visible credit for ' + id);
    }
    return { id, sha256, origin: item.origin, distribution: item.distribution, creditRequired: Boolean(item.credit) };
  });
}

/** A number extracted from the middle of another amount or from a negative amount is not a quote. */
export function containsQuote(source: string, quote: string) {
  for (let i = source.indexOf(quote); i >= 0; i = source.indexOf(quote, i + 1)) {
    const left = source.slice(Math.max(0, i - 2), i);
    const right = source.slice(i + quote.length, i + quote.length + 2);
    if (/^\d/.test(quote) && /(?:[\d+−-]|\d[.,])$/.test(left)) continue;
    if (/\d$/.test(quote) && /^(?:\d|[.,]\d|[%％])/.test(right)) continue;
    return true;
  }
  return false;
}

function bodyOf(page: Page) {
  const content: string[] = [];
  if ('body' in page && page.body) content.push(page.body);
  if ('caption' in page && page.caption) content.push(page.caption);
  if ('alongside' in page && page.alongside?.caption) content.push(page.alongside.caption);
  if ('focus' in page && page.focus) content.push(page.focus);
  if ('items' in page) for (const item of page.items) {
    if (item.body) content.push(item.body);
    if (item.grouping) content.push(showGrouping(item.grouping));
  }
  if ('nodes' in page) content.push(...page.nodes.map(node => node.title));
  if ('rows' in page) for (const row of page.rows.slice(1)) content.push(...row);
  return content;
}

const cn = '[零一二两三四五六七八九十百千万亿]+';
const n = '(?:[0-9][0-9.,]*[万亿k]?|' + cn + '|hundreds?of|thousands?of|millions?of)';
const commitmentSignals = {
  [Unconfirmed.Attendance]: new RegExp(n + '(?:余|多|名|位)?(?:人|访客|读者|观众|到场|客流|attendees?|visitors?|people|guests?)'
    + '|(?:到场人数|客流|参与人数|人次|attendance).{0,8}(?:[0-9]|[百千万亿])|(?:承诺|保证|保底|确保|guarantee).{0,6}(?:到场|客流|attendance)'),
  [Unconfirmed.Price]: new RegExp(n + '(?:元|美元|人民币|美金|dollars?|rmb|usd)|(?:[¥$€£]|rmb|usd|报价|定价|赞助费|price).{0,6}[0-9]|免费提供|freeofcharge'),
  [Unconfirmed.Conversion]: new RegExp('(?:转化|conversion).{0,18}(?:' + n + '%?|百分之)|' + n + '%.{0,8}(?:转化|conversion)|(?:保证|确保|保底|guarantee).{0,5}(?:转化|conversion)'),
};

/** Screen explicit, unsupported promises. This is a conservative text check, never a substitute for reviewing sources. */
export function checkCommitments(raw: string, blocked: z.infer<typeof exclusions>) {
  const text = raw.normalize('NFKC').replace(/[\s\u200b-\u200d]/gu, '').toLowerCase();
  for (const key of blocked) if (commitmentSignals[key].test(text)) throw new Error('Remove unverified ' + key + ' claims or confirm the source first.');
}

function normalizeClaim(s: string) {
  return s.normalize('NFKC').replace(/[\s\u200b-\u200d]/g, '').toLowerCase();
}

/** Verify the author's selected source phrases in substantive slide text, not in notes or footers. */
function checkPhrases(list: z.infer<typeof checklist>, lines: string[], pages: Page[], format: (s: string) => string) {
  const copy = pages.map(p => {
    const values = [...bodyOf(p), ...('items' in p ? p.items.map(item => item.title) : [])];
    if ('connections' in p) for (const link of p.connections ?? []) if (link.when) values.push(link.when);
    return values.map(format);
  });
  const pending = new Set(list.pending);
  const asks = new Set(list.asks);
  if (list.asks) {
    const closing = pages.at(-1)!;
    if (new Set(list.asks.map(normalizeClaim)).size !== list.asks.length || pages.length < 2 || closing.role !== PageRole.Request || !('items' in closing)
      || closing.items.length !== asks.size + 2 || closing.items.slice(0, -2).some((item, i) =>
        ![item.title, item.body ?? ''].some(s => containsQuote(format(s), list.asks![i])))) {
      throw new Error('Match each distinct ask to a decision item in order on the closing request slide.');
    }
    const spoken = format(pages[0].notes ?? '');
    const unresolved = new Set(list.pending?.map(normalizeClaim));
    for (const text of asks) {
      if (unresolved.has(normalizeClaim(text))) throw new Error('Keep each decision distinct from unresolved items.');
      if (!containsQuote(spoken, text)) throw new Error('Mention each distinct ask in the opening notes: ' + text);
    }
  }
  const phrases = new Set([...list.visible, ...pending, ...asks]);
  return [...phrases].map(text => {
    const line = lines.findIndex(value => containsQuote(value, text));
    if (line === -1) throw new Error('Missing exact source phrase: ' + text);
    const slides = copy.flatMap((values, i) => values.some(value => containsQuote(value, text)) ? [i + 1] : []);
    if (!slides.length) throw new Error('Include the required phrase in visible content: ' + text);
    if (pending.has(text)) {
      const open = pages.some(p => {
        if (p.role !== PageRole.Request || !('items' in p)) return false;
        const last = p.items.at(-1)!;
        return containsQuote(format(last.body ?? ''), text)
          && !/(?:已落实|已确定|已敲定|已确认|已承诺|^confirmed$)/i.test(format(last.title).replace(/\s/g, ''));
      });
      if (!open) throw new Error('Keep the unresolved item in the pending section of the request: ' + text);
      for (const [i, p] of pages.entries()) {
        for (const value of [...copy[i], format(p.title), format(p.notes ?? ''), format(p.kicker ?? ''), format(p.source ?? '')]) {
          for (const sentence of value.split(/[。！？、，；,;\n]/)) {
            const token = normalizeClaim(text);
            const normalized = normalizeClaim(sentence);
            if (!token || !normalized.includes(token)) continue;
            const claim = normalized.split(token).join('\uE000');
            if (/\uE000(?:已经?|现已|均已|确定为|定为|为\d|达到\d|共计?\d|:\d|\d|isconfirmed|wasconfirmed)|(?:已确定|已落实|已确认|确保|保证|confirmed)\uE000/.test(claim)) {
              throw new Error('An unresolved item is stated as settled on slide ' + (i + 1) + ': ' + text);
            }
          }
        }
      }
    }
    return { text, line: line + 1, slides, pending: pending.has(text), ...(asks.has(text) && { openingNotes: true }) };
  });
}

/** Verify exact excerpts and visible coverage. This deliberately cannot certify the truth of a source or an inference. */
export function verifyCoverage(plan: Pick<Plan, 'title' | 'brief' | 'evidence' | 'pages' | 'language' | 'checklist'>, docs: ReadonlyMap<string, Uint8Array>,
  origins: Origin[], format: (s: string) => string) {
  const parsed = new Map<string, { sha256: string; lines: string[] }>();
  const labels = new Map<string, string>();
  const refs = new Map<string, { id: string; sha256: string; line: number; end: number; page?: number }>();
  const zh = plan.language === MetricLanguage.Chinese;
  const supplied = plan.evidence ?? {};
  const topics = new Map<string, Set<string>>();
  const document = (name: string, id: string) => {
    if (!parsed.has(name)) {
      const bytes = docs.get(name);
      if (!bytes || bytes.length > 2 * 1024 * 1024 || parsed.size >= 10) throw new Error('Supply the approved plain-text source for ' + id);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (text.includes('\0')) throw new Error('Expected plain text.');
      parsed.set(name, { sha256: hashOf(bytes), lines: text.split(/\r\n?|\n/) });
    }
    return parsed.get(name)!;
  };
  const list = plan.checklist;
  const original = list && document(list.document, list.document);
  const verified = list && original && {
    sha256: original.sha256, phrases: checkPhrases(list, original.lines, plan.pages, format),
  };
  for (const [id, item] of Object.entries(supplied)) {
    if (plan.brief?.unconfirmed) checkCommitments(item.title, plan.brief.unconfirmed);
    if (refs.size >= 120) throw new Error('Too many source excerpts.');
    const { sha256, lines } = document(item.document, id);
    const end = item.end ?? item.line;
    if (sha256 !== item.sha256 || end < item.line || end > lines.length || end - item.line > 80
      || !containsQuote(lines.slice(item.line - 1, end).join(' '), item.excerpt)) throw new Error('Source changed or excerpt missing for ' + id);
    const location = item.line + (end > item.line ? '–' + end : '');
    const page = item.page ? (zh ? '第' + item.page + '页 ' : 'p.' + item.page + ' ') : '';
    labels.set(id, item.title + ' ' + page + (zh ? '第' + location + '行' : 'L' + location));
    refs.set(id, { id, sha256, line: item.line, end, page: item.page });
    if (item.topic) {
      if (!item.scope) throw new Error('Define a scope for comparable evidence.');
      if (!topics.has(item.topic)) topics.set(item.topic, new Set());
      topics.get(item.topic)!.add(item.scope);
    }
  }
  if (parsed.size !== docs.size) throw new Error('An unused source was supplied.');
  for (const o of origins) {
    if (labels.has(o.input)) throw new Error('Use separate ids for evidence and data inputs.');
    labels.set(o.input, (o.sheet ? o.sheet + '!' : o.table + ' ') + o.cell);
  }
  const covered = new Set<string>(), used = new Set<string>(), explained = new Set<string>();
  const occurrences: { id: string; slide: number; kind: string; refs: string[] }[] = [];
  const blocked = plan.brief?.unconfirmed;
  if (blocked) checkCommitments(plan.title, blocked);
  plan.pages.forEach((page, i) => {
    if (blocked) {
      const copy = [page.title, page.kicker, page.source, page.notes, ...bodyOf(page)];
      if ('items' in page) copy.push(...page.items.map(item => item.title), ...(page.connections?.map(c => c.when) ?? []));
      if ('nodes' in page) copy.push(...page.connections.map(c => c.when));
      if ('image' in page) copy.push(page.image?.alt);
      if ('alongside' in page) copy.push(page.alongside?.alt);
      if ('rows' in page) {
        copy.push(...page.rows[0]);
        for (const row of page.rows.slice(1)) for (const [c, cell] of row.entries()) {
          copy.push(page.rows[0][c] + ' ' + cell, row[0] + ' ' + cell);
        }
      }
      if ('chart' in page) for (const series of page.chart.series) {
        for (const [j, value] of series.values.entries()) copy.push(series.name + ' ' + value, page.chart.labels[j] + ' ' + value);
      }
      for (const value of copy) if (value) checkCommitments(format(value), blocked);
    }
    if (!page.claims?.length) return;
    const patterns = page.agenda ? [] : bodyOf(page);
    const body = patterns.map(format);
    const foot = new Set<string>();
    for (const claim of page.claims) {
      if (!body.some(s => containsQuote(s, claim.text))) throw new Error('Missing visible body evidence for ' + claim.id + ' on slide ' + (i + 1));
      if (!claim.refs.length && (claim.kind === Claim.Fact || claim.kind === Claim.Inference)) throw new Error('Missing source for ' + claim.id);
      for (const ref of claim.refs) {
        const citation = labels.get(ref);
        if (!citation) throw new Error('Unknown citation: ' + ref);
        used.add(ref);
        foot.add(citation);
      }
      if (claim.kind === Claim.Fact && !claim.refs.some(ref => (supplied[ref] && containsQuote(supplied[ref].excerpt, claim.text))
        || (origins.some(o => o.input === ref && !o.missing) && format('{{' + ref + '}}') === claim.text
          && patterns.some((pattern, index) => containsQuote(body[index], claim.text) && metricTokens(pattern).some(token => token.key === ref))))) {
        throw new Error('Facts must be exact source excerpts or bound values. Label analysis separately.');
      }
      if (claim.kind === Claim.Limit) for (const [topic, scopes] of topics) {
        const cited = new Set(claim.refs.filter(ref => supplied[ref]?.topic === topic).map(ref => supplied[ref].scope));
        if ([...scopes].every(scope => cited.has(scope) && body.some(s => s.includes(scope)))) explained.add(topic);
      }
      covered.add(claim.id);
      occurrences.push({ id: claim.id, slide: i + 1, kind: claim.kind, refs: claim.refs });
    }
    if (foot.size) {
      const citation = [...foot].join(' · ');
      page.source = [page.source, citation].filter(Boolean).join('  /  ');
      page.notes = [page.notes, (zh ? '资料依据  ' : 'Sources  ') + citation].filter(Boolean).join('\n');
      if (page.source.length > 240 || page.notes.length > 4000) throw new Error('Source notes exceed the page budget.');
    }
  });
  for (const [topic, scopes] of topics) if (scopes.size > 1 && !explained.has(topic)) throw new Error('State differing scopes together before comparing ' + topic);
  for (const id of plan.brief?.required ?? []) if (!covered.has(id)) throw new Error('Unanswered requirement: ' + id);
  for (const id of refs.keys()) if (!used.has(id)) throw new Error('Unused evidence: ' + id);
  return { sources: [...refs.values()], occurrences, unconfirmed: plan.brief?.unconfirmed, ...(verified && { verified }) };
}
