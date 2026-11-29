import type { AssistantTurnItem } from '@/components/cowork/messageDisplayUtils';
import { isBashLikeToolName, normalizeToolName } from '@/components/cowork/messageDisplayUtils';
import { getArtifactIdentityKeys } from '@/services/artifactParser';
import { type Artifact, ArtifactTypeValue } from '@/types/artifact';

export interface TurnFileArtifactsPartition {
  primaryFiles: Artifact[];
  processFiles: Artifact[];
}

const WRITE_LIKE_TOOL_NAMES = new Set([
  'write',
  'writefile',
  'edit',
  'editfile',
  'multiedit',
  'createfile',
]);

const HTML_ENTRY_FILENAMES = new Set(['index.html', 'index.htm']);

const FINISHED_DOCUMENT_EXTENSIONS = new Set([
  'pptx',
  'ppt',
  'pdf',
  'docx',
  'doc',
  'xlsx',
  'xls',
  'csv',
  'tsv',
]);

/**
 * Naming patterns typical of intermediate working logs, notes, outlines, and
 * scratch files created while producing a real deliverable.
 */
const PROCESS_FILE_STEM_PATTERNS: readonly RegExp[] = [
  /(?:^|[-_\s.])(?:readme|changelog|todo|notes?|memo|plan|outline|draft|scratch|progress|wip|tmp|temp|intermediate|storyboard|prompts?|worklog|devlog|debug|logs?)(?:$|[-_\s.\d])/i,
  /(?:项目记录|工作记录|执行记录|任务记录|开发记录|修改记录|操作记录|过程记录|草稿|大纲|提纲|备忘|日志|暂存|中间稿|初稿)/,
];

function normalizePathText(value: string): string {
  return value.trim().replace(/\\/g, '/').toLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getFileBaseName(artifact: Artifact): string {
  const explicit = artifact.fileName?.trim();
  if (explicit) return explicit;
  const path = artifact.filePath?.trim();
  if (path) {
    const normalized = path.replace(/\\/g, '/');
    const lastSlash = normalized.lastIndexOf('/');
    const base = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
    if (base) return base;
  }
  return artifact.title.trim();
}

function getFileStemAndExtension(fileName: string): { stem: string; extension: string } {
  const dotIndex = fileName.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) {
    return { stem: fileName, extension: '' };
  }
  return {
    stem: fileName.slice(0, dotIndex),
    extension: fileName.slice(dotIndex + 1).toLowerCase(),
  };
}

function isProcessNamedFile(artifact: Artifact): boolean {
  const baseName = getFileBaseName(artifact);
  if (!baseName) return false;
  const { stem } = getFileStemAndExtension(baseName);
  return PROCESS_FILE_STEM_PATTERNS.some(pattern => pattern.test(stem));
}

function isRichFinishedDeliverable(artifact: Artifact): boolean {
  if (
    artifact.type === ArtifactTypeValue.LocalService
    || artifact.type === ArtifactTypeValue.Html
  ) {
    return true;
  }
  if (artifact.type === ArtifactTypeValue.Document) {
    const { extension } = getFileStemAndExtension(getFileBaseName(artifact));
    return !extension || FINISHED_DOCUMENT_EXTENSIONS.has(extension);
  }
  return false;
}

function isAuxiliaryFileType(artifact: Artifact): boolean {
  return (
    artifact.type === ArtifactTypeValue.Markdown
    || artifact.type === ArtifactTypeValue.Text
    || artifact.type === ArtifactTypeValue.Code
  );
}

function collectInputStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 6 || value == null) return;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectInputStrings(item, out, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const entryValue of Object.values(value as Record<string, unknown>)) {
      collectInputStrings(entryValue, out, depth + 1);
    }
  }
}

interface ArtifactMatchSpec {
  exactTokens: string[];
  fileNamePattern: RegExp | null;
}

function buildArtifactMatchSpec(artifact: Artifact): ArtifactMatchSpec {
  const exactTokens: string[] = [];
  const normalizedPath = artifact.filePath ? normalizePathText(artifact.filePath) : '';
  if (normalizedPath) exactTokens.push(normalizedPath);

  const fileName = getFileBaseName(artifact).toLowerCase();
  const hasUsableFileName = fileName.length >= 4 && fileName.includes('.');
  const fileNamePattern = hasUsableFileName
    ? new RegExp(`(?:^|[^a-z0-9_-])${escapeRegExp(fileName)}(?:$|[^a-z0-9_-])`)
    : null;
  return { exactTokens, fileNamePattern };
}

function textReferencesArtifact(normalizedText: string, spec: ArtifactMatchSpec): boolean {
  if (!normalizedText) return false;
  for (const token of spec.exactTokens) {
    if (normalizedText.includes(token)) return true;
  }
  if (spec.fileNamePattern && spec.fileNamePattern.test(normalizedText)) {
    return true;
  }
  return false;
}

interface TurnToolStep {
  stepIndex: number;
  normalizedInputText: string;
}

function extractTransformToolSteps(turnItems: readonly AssistantTurnItem[]): TurnToolStep[] {
  const steps: TurnToolStep[] = [];
  for (let index = 0; index < turnItems.length; index += 1) {
    const item = turnItems[index];
    if (item.type !== 'tool_group') continue;
    const rawToolName = typeof item.group.toolUse.metadata?.toolName === 'string'
      ? item.group.toolUse.metadata.toolName
      : '';
    const normalizedToolName = normalizeToolName(rawToolName);
    const isTransformTool = isBashLikeToolName(rawToolName)
      || WRITE_LIKE_TOOL_NAMES.has(normalizedToolName);
    if (!isTransformTool) continue;

    const toolInput = item.group.toolUse.metadata?.toolInput as Record<string, unknown> | undefined;
    const strings: string[] = [];
    collectInputStrings(toolInput, strings);
    steps.push({
      stepIndex: index,
      normalizedInputText: normalizePathText(strings.join('\n')),
    });
  }
  return steps;
}

function buildEarliestArtifactStepMap(
  rawArtifacts: readonly Artifact[],
  turnItems: readonly AssistantTurnItem[],
): Map<string, number> {
  const stepByMessageId = new Map<string, number>();
  for (let index = 0; index < turnItems.length; index += 1) {
    const item = turnItems[index];
    if (item.type === 'tool_group') {
      stepByMessageId.set(item.group.toolUse.id, index);
      if (item.group.toolResult) {
        stepByMessageId.set(item.group.toolResult.id, index);
      }
    } else {
      stepByMessageId.set(item.message.id, index);
    }
  }

  const earliestByKey = new Map<string, number>();
  for (const artifact of rawArtifacts) {
    const step = stepByMessageId.get(artifact.messageId);
    if (step === undefined) continue;
    for (const key of getArtifactIdentityKeys(artifact)) {
      const existing = earliestByKey.get(key);
      if (existing === undefined || step < existing) {
        earliestByKey.set(key, step);
      }
    }
  }
  return earliestByKey;
}

function getTrailingReplyReferencedKeys(
  rawArtifacts: readonly Artifact[],
  trailingReplyMessageIds: readonly string[],
): Set<string> {
  const keys = new Set<string>();
  if (trailingReplyMessageIds.length === 0) return keys;
  const replyIdSet = new Set(trailingReplyMessageIds);
  for (const artifact of rawArtifacts) {
    if (!replyIdSet.has(artifact.messageId)) continue;
    for (const key of getArtifactIdentityKeys(artifact)) {
      keys.add(key);
    }
  }
  return keys;
}

function isArtifactReferencedByKeys(artifact: Artifact, keySet: ReadonlySet<string>): boolean {
  return getArtifactIdentityKeys(artifact).some(key => keySet.has(key));
}

function applyDemotion(
  currentPrimary: Artifact[],
  demotedIds: Set<string>,
  predicate: (artifact: Artifact) => boolean,
): Artifact[] {
  const toDemote = currentPrimary.filter(predicate);
  if (toDemote.length === 0 || toDemote.length >= currentPrimary.length) {
    return currentPrimary;
  }
  for (const artifact of toDemote) {
    demotedIds.add(artifact.id);
  }
  return currentPrimary.filter(artifact => !demotedIds.has(artifact.id));
}

/**
 * Separates a turn's file artifacts into final user-facing deliverables vs.
 * intermediate process/working files (working logs, notes, build scripts,
 * consumed upstream inputs, auxiliary HTML fragments) so ordinary users see
 * the finished deliverable cleanly without hunting through process noise.
 *
 * Never folds away the only file artifact in a turn.
 */
export function partitionTurnFileArtifactsForDisplay(params: {
  fileArtifacts: readonly Artifact[];
  rawArtifacts: readonly Artifact[];
  turnItems: readonly AssistantTurnItem[];
  trailingReplyMessageIds: readonly string[];
}): TurnFileArtifactsPartition {
  const { fileArtifacts, rawArtifacts, turnItems, trailingReplyMessageIds } = params;

  if (fileArtifacts.length <= 1) {
    return {
      primaryFiles: [...fileArtifacts],
      processFiles: [],
    };
  }

  const trailingReplyKeys = getTrailingReplyReferencedKeys(rawArtifacts, trailingReplyMessageIds);
  const demotedIds = new Set<string>();
  let primary = [...fileArtifacts];

  // Layer 1: Direct tool-step lineage consumption (upstream input fed into a later step
  // that produces another surviving file).
  const toolSteps = extractTransformToolSteps(turnItems);
  if (toolSteps.length > 0 && primary.length > 1) {
    const earliestByKey = buildEarliestArtifactStepMap(rawArtifacts, turnItems);
    const fallbackStep = turnItems.length;
    const specs = new Map<string, ArtifactMatchSpec>();
    const createdStep = new Map<string, number>();

    for (const artifact of primary) {
      const spec = buildArtifactMatchSpec(artifact);
      specs.set(artifact.id, spec);
      let step = fallbackStep;
      for (const key of getArtifactIdentityKeys(artifact)) {
        const known = earliestByKey.get(key);
        if (known !== undefined && known < step) step = known;
      }
      createdStep.set(artifact.id, step);
    }

    const consumedIds = new Set<string>();
    for (const toolStep of toolSteps) {
      const referencedEarlier = primary.filter(artifact => {
        const created = createdStep.get(artifact.id) ?? fallbackStep;
        if (created >= toolStep.stepIndex) return false;
        const spec = specs.get(artifact.id);
        return spec ? textReferencesArtifact(toolStep.normalizedInputText, spec) : false;
      });
      if (referencedEarlier.length === 0) continue;

      const hasDownstreamOutput = primary.some(other => {
        const otherCreated = createdStep.get(other.id) ?? fallbackStep;
        return otherCreated >= toolStep.stepIndex
          && !referencedEarlier.some(ref => ref.id === other.id);
      });
      if (hasDownstreamOutput) {
        for (const consumed of referencedEarlier) {
          consumedIds.add(consumed.id);
        }
      }
    }

    primary = applyDemotion(primary, demotedIds, artifact => consumedIds.has(artifact.id));
  }

  // Layer 2: When the trailing assistant reply explicitly references a strict subset of
  // remaining files, treat those as the intended final deliverables.
  if (primary.length > 1 && trailingReplyKeys.size > 0) {
    const referencedCount = primary.filter(
      artifact => isArtifactReferencedByKeys(artifact, trailingReplyKeys),
    ).length;
    if (referencedCount > 0 && referencedCount < primary.length) {
      primary = applyDemotion(
        primary,
        demotedIds,
        artifact => !isArtifactReferencedByKeys(artifact, trailingReplyKeys),
      );
    }
  }

  // Layer 3: Consolidate multiple HTML files when an index.html entry page exists —
  // sibling HTML fragments/drafts (e.g. slides.html) fold into process files unless
  // explicitly linked in the trailing reply.
  if (primary.length > 1) {
    const htmlCandidates = primary.filter(artifact => artifact.type === ArtifactTypeValue.Html);
    const hasHtmlEntry = htmlCandidates.some(
      artifact => HTML_ENTRY_FILENAMES.has(getFileBaseName(artifact).toLowerCase()),
    );
    if (htmlCandidates.length > 1 && hasHtmlEntry) {
      primary = applyDemotion(
        primary,
        demotedIds,
        artifact => (
          artifact.type === ArtifactTypeValue.Html
          && !HTML_ENTRY_FILENAMES.has(getFileBaseName(artifact).toLowerCase())
          && !isArtifactReferencedByKeys(artifact, trailingReplyKeys)
        ),
      );
    }
  }

  // Layer 4a: Demote obvious working logs / notes / outlines / drafts whenever another
  // non-process deliverable survives. When a finished rich deliverable (HTML / Office /
  // PDF / LocalService) is present, demote explicit process logs even if the closing
  // summary casually mentioned their filename (e.g. "notes saved in 项目记录.md").
  if (primary.length > 1) {
    const hasNonProcessRichDeliverable = primary.some(
      artifact => isRichFinishedDeliverable(artifact) && !isProcessNamedFile(artifact),
    );
    primary = applyDemotion(
      primary,
      demotedIds,
      artifact => (
        isProcessNamedFile(artifact)
        && (hasNonProcessRichDeliverable || !isArtifactReferencedByKeys(artifact, trailingReplyKeys))
      ),
    );
  }

  // Layer 4b: When a turn delivers finished outputs (HTML page, LocalService, Office/PDF),
  // demote unlinked auxiliary Markdown/Text/Code files (working notes, build scripts, raw data).
  if (primary.length > 1 && primary.some(isRichFinishedDeliverable)) {
    primary = applyDemotion(
      primary,
      demotedIds,
      artifact => (
        isAuxiliaryFileType(artifact)
        && !isArtifactReferencedByKeys(artifact, trailingReplyKeys)
      ),
    );
  }

  const processFiles = fileArtifacts.filter(artifact => demotedIds.has(artifact.id));
  return {
    primaryFiles: primary,
    processFiles,
  };
}
