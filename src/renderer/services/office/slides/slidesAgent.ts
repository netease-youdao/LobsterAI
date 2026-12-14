// The agent can edit in the background before the lazy file editor mounts.
// Load its layout rules before measuring the transaction's offscreen slides.
import '../../../components/artifacts/renderers/office/slides/slidesEditor.css';

import { OfficeFileError } from '../../../../shared/office/core/officeFile';
import { SLIDES_EDITOR } from '../../../../shared/office/editors';
import { SlidesAgentTool } from '../../../../shared/office/slides/slidesAgent';
import { agentFailure, agentReply, agentSaveOutcome, createOfficeAgentHandler } from '../core/officeAgentRunner';
import {
  type EditedShapes,
  editedSlideList,
  pickEditedShapes,
  type SlidesEditResult,
  type SlidesSummary,
} from './slidesAgentOperations';
import { SlidesEditError } from './slidesDeck';
import { acquireSlidesEditor, type SlidesEditorSession } from './slidesEditorSession';
import { applyReviewedBatch } from './slidesReviewedBatch';

const LOCKING_APPS = 'PowerPoint or WPS';

const OPEN_FAILURE: Record<string, string> = {
  [OfficeFileError.InvalidFile]: 'The file is not a valid .pptx presentation.',
  [OfficeFileError.TooLarge]: 'The presentation exceeds the editor limits (80 MB file, 400 MB expanded).',
  [OfficeFileError.Unsupported]: 'The editor cannot open this presentation (encrypted, Strict Open XML, ZIP64 or damaged).',
  [OfficeFileError.Forbidden]: 'The PowerPoint editor refused this request.',
  [OfficeFileError.InUse]: `The presentation is open in another program (such as ${LOCKING_APPS}) that locks it. Ask the user to close it there, then try again.`,
  [OfficeFileError.Io]: 'The file could not be read. Check that it exists and is accessible.',
};

export const handleSlidesAgentRequest = createOfficeAgentHandler<SlidesEditorSession>({
  editor: SLIDES_EDITOR,
  tools: { read: SlidesAgentTool.Read, edit: SlidesAgentTool.Edit },
  noun: 'presentation',
  desktopApps: 'PowerPoint/WPS/Keynote',
  lockingApps: LOCKING_APPS,
  openFailures: OPEN_FAILURE,
  acquire: acquireSlidesEditor,
  isRefusal: (error): error is SlidesEditError => error instanceof SlidesEditError,
  revision: session => session.document.currentRevision,

  read: (session, args) => {
    const state = session.document.getSnapshot();
    const slides = session.agentRead(args);
    return {
      path: session.document.file.filePath,
      revision: session.document.currentRevision,
      ...slides,
      ...(state.readOnlyReasons.length ? { readOnly: state.readOnlyReasons } : {}),
    };
  },

  edit: async (session, args, revision) => {
    let result: ReturnType<SlidesEditorSession['applyAgentEdits']>;
    try {
      result = applyReviewedBatch(session, args, revision);
    } catch (error) {
      if (error instanceof SlidesEditError) return agentFailure(`${error.message} Nothing was changed.`);
      throw error;
    }
    await session.document.flush();
    // Echo the changed shapes' text so the agent can confirm the edit without
    // another ppt_read round trip.
    const edited = editedShapeText(session, result.changed);
    return agentReply({
      ...result,
      ...(edited.shapes.length ? { shapes: edited.shapes } : {}),
      ...(edited.truncated ? { shapesTruncated: true } : {}),
      revision: session.document.currentRevision,
      ...agentSaveOutcome(session.document, LOCKING_APPS),
    });
  },
});

/** Text of the shapes an edit changed, read back from the live presentation. */
function editedShapeText(session: SlidesEditorSession, changed: SlidesEditResult['changed']): EditedShapes {
  const slides = editedSlideList(changed);
  if (!slides) return { shapes: [] };
  return pickEditedShapes(session.agentRead({ slides, preserveLayout: false }) as Partial<SlidesSummary>, changed);
}
