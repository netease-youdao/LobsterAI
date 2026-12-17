import { isPptStyleFile } from '../../shared/pptCreation/authoring';
import { PptWorkflow } from '../../shared/pptCreation/constants';
import type { TemplateSnapshot } from '../../shared/pptCreation/library';
import { MaterialRole, type MaterialUse } from '../../shared/pptCreation/materials';

export const TemplateSelection = { Upload: 'uploaded', Library: 'saved:', Entry: 'my-templates' } as const;

export function resolveTemplate(selection: string | undefined, snapshot: TemplateSnapshot | undefined, workflow: PptWorkflow, files: MaterialUse[], fallback: string) {
  const explicit = files.some(f => f.role === MaterialRole.Template || f.role === MaterialRole.Original ||
    f.role === MaterialRole.Cover || f.role === MaterialRole.Current || isPptStyleFile(f.name));
  if (workflow === PptWorkflow.Strict) return '';
  if (selection !== undefined) return selection;
  if (explicit) return '';
  return snapshot?.pinned ? TemplateSelection.Library + snapshot.pinned : fallback;
}

export function oneTimeUpload(files: MaterialUse[]) {
  const sources = files.filter(f => /\.pptx$/i.test(f.name) && (!f.role || f.role === MaterialRole.Auto || f.role === MaterialRole.Template));
  if (sources.length !== 1) return;
  return files.map(f => f === sources[0] ? { ...f, role: MaterialRole.Template } : f);
}
