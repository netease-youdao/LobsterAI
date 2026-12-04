import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { compactCheckpointSource, toolPairingBalancedAfter } from '@deepseek-ai/dsh-compaction';
import { createUserMessage } from '@deepseek-ai/dsh-llm';

import { convertLegacyMessage, legacyProvider, packLegacyCheckpoint, sameLegacyMessage } from './legacy-context-messages.mjs';
import { readLegacyContext } from './legacy-openclaw-context.mjs';

// Only the desktop pre-seeder writes an empty system placeholder and model messages
// with this provider. Close the span at the last complete synthetic turn; real DSH
// turns have request headers, streamed attempts, and their own system/context events.
function seedSurface(session) {
  const head = session.eventAt(2);
  if (session.inheritedEventCount || head?.type !== 'system/message' || head.data.message.content.length
    || session.eventAt(3)?.type !== 'user/message' || session.surface.nodes[1] !== 3) return [];
  const nodes = [];
  let completed = 0;
  let legacyAssistant = false;
  for (const event of session.log) {
    switch (event.type) {
      case 'system/message':
        if (event.seq !== 2) return finish();
        break;
      case 'assistant/message':
        if (event.data.message.source?.provider !== legacyProvider) return finish();
        legacyAssistant = true;
        nodes.push(event.seq);
        break;
      case 'user/message':
      case 'tool/result':
        if (event.surfaceOp !== 'append') return finish();
        nodes.push(event.seq);
        break;
      case 'turn/end':
        if (event.data.reason?.kind !== 'completed') return finish();
        completed = nodes.length;
        break;
      case 'turn/start':
      case 'step/start':
      case 'step/end':
      case 'tool/call':
      case 'session/title':
        break;
      default:
        return finish();
    }
  }
  return finish();

  function finish() {
    // The offline seeder allocated a bare UUID. Native DSH sessions use session-<uuid>.
    if (!completed || (!legacyAssistant && !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(session.id))) return [];
    const seed = nodes.slice(0, completed);
    const surface = session.surface.nodes;
    const first = surface.indexOf(seed[0]);
    // A completed native checkpoint already owns the replaced prefix. In
    // particular, a failed or cancelled attempt does not replace any node.
    return first >= 0 && seed.every((seq, i) => surface[first + i] === seq) ? seed : [];
  }
}

/** Install a proven OpenClaw boundary once, before auto-compaction sees the imported history. */
export async function restoreLegacyContext(ctx, session) {
  if (!process.env.DSH_HOME || ctx.agents.turnBoundaryOf(session).openTurnStartSeq !== null) return;
  const seed = seedSurface(session);
  if (!seed.length) return;
  const context = await readLegacyContext(path.dirname(process.env.DSH_HOME), session.id);
  if (!context) return;
  const messages = [];
  for (const message of context.messages) messages.push(await convertLegacyMessage(message, ctx.attachments));
  // Reading JSONL and importing images may yield. Do not replace a surface
  // that another owner already compacted, or write into a newly opened turn.
  if (session.surface.nodes[1] !== seed[0] || ctx.agents.turnBoundaryOf(session).openTurnStartSeq !== null) return;
  let cut = seed.length;
  let kept = messages.length;
  while (cut && kept && sameLegacyMessage(messages[kept - 1], session.deriveEventMessage(session.eventAt(seed[cut - 1])))) {
    cut--;
    kept--;
  }
  // Leave a native slot for the old summary even when every imported row was retained.
  if (!cut) {
    cut++;
    kept++;
  }
  // If the cut bisects a tool exchange, carry that whole exchange together.
  while (cut < seed.length && !toolPairingBalancedAfter(session, seed[cut - 1])) {
    cut++;
    kept++;
  }
  if (!toolPairingBalancedAfter(session, seed[cut - 1])) return;
  const shadowed = seed.slice(0, cut);
  const start = shadowed[0];
  const end = shadowed.at(-1);
  const { content: summary, provenance } = packLegacyCheckpoint(context.summary, messages.slice(0, kept));
  const compactionId = randomUUID();
  const lifecycle = { compactionId, turn: null };
  const opening = session.log.length;
  const selection = new Set(shadowed);
  const shadowedTokenCount = ctx.tokenMeter.measure(session).nodes.reduce(
    (sum, node) => sum + (selection.has(node.seq) ? node.heuristicTokens : 0), 0,
  );
  // A single native batch preserves every existing event number, native tail,
  // session binding and fork reference, including turns added since upgrading.
  session.append([
    ['compaction/start', lifecycle],
    ['compaction/summary', { compactionId, summary, shadowedRange: { start, end }, shadowedSeqs: shadowed,
      shadowedTokenCount, provider: legacyProvider, model: legacyProvider }],
    ['user/message', createUserMessage({ content: summary, source: { ...compactCheckpointSource(compactionId), ...provenance } }), {
      surfaceOp: { op: 'replace', startSeq: start, endSeq: end }, sourceEventSeqs: [opening, opening + 1, ...shadowed],
    }],
    ['compaction/end', lifecycle],
  ]);
  await ctx.sessions.flush(session);
  ctx.logger.info('Restored OpenClaw context boundary for %s (%d imported nodes covered, %d retained messages).',
    session.id, shadowed.length, context.messages.length);
}
