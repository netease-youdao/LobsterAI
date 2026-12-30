import { createContext, type Dispatch, type ReactNode, type SetStateAction, useContext, useState } from 'react';

import type { ArtifactSurfaceAppearance } from '../../../shared/dshEngine/artifactSurface';
import type { RightSidebarLayoutState } from '../../../shared/dshEngine/rightSidebarSlots';
import type { PreviewQuestion, WorkbenchTab } from '../../../shared/dshEngine/workbench';

export interface CommandAccess {
  openEditor?: () => void;
  followSubmission?: () => void;
  chineseSlash?: boolean;
  question?: PreviewQuestion | null;
  sessionId?: string;
  viewId?: string;
  /** A plugin dialog can offer a draft without becoming the transcript owner. */
  draftViewId?: string;
  tabs?: WorkbenchTab[];
  /** The selected history is awaiting its native transcript, including cold starts. */
  switching?: boolean;
  appearance?: ArtifactSurfaceAppearance;
  rightSidebarLayout?: RightSidebarLayoutState;
  toggleRightSidebar?: () => void;
  openWordInRightSidebar?: (filePath: string) => Promise<boolean>;
  openFileInRightSidebar?: (filePath: string) => Promise<boolean>;
  openFilesInRightSidebar?: () => Promise<boolean>;
  openAgentBrowserInRightSidebar?: () => Promise<boolean>;
}

// Scoped to the visible Cowork view. Detached windows, other editors and
// non-workbench sessions keep their existing keyboard and submit behavior.
export const CommandAccessContext = createContext<CommandAccess | null>(null);
export const SetCommandAccessContext = createContext<Dispatch<SetStateAction<CommandAccess | null>>>(() => {});

export function useMountedWorkbench(sessionId: string) {
  const access = useContext(CommandAccessContext);
  return access?.viewId && access.sessionId === sessionId ? access : null;
}

export function useWorkbenchSwitching(sessionId: string): boolean {
  const access = useContext(CommandAccessContext);
  return Boolean(access?.switching && access.sessionId === sessionId);
}

export function WorkbenchCommandProvider({ children }: { children: ReactNode }) {
  const [access, setAccess] = useState<CommandAccess | null>(null);
  return (
    <SetCommandAccessContext.Provider value={setAccess}>
      <CommandAccessContext.Provider value={access}>{children}</CommandAccessContext.Provider>
    </SetCommandAccessContext.Provider>
  );
}
