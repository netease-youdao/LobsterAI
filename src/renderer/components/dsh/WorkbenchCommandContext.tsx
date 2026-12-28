import { createContext, type ReactNode, useContext, useState } from 'react';

import type { PreviewQuestion, WorkbenchTab } from '../../../shared/dshEngine/workbench';

export interface CommandAccess {
  openEditor?: () => void;
  followSubmission?: () => void;
  chineseSlash?: boolean;
  question?: PreviewQuestion | null;
  sessionId?: string;
  viewId?: string;
  tabs?: WorkbenchTab[];
}

// Scoped to the visible Cowork view. Detached windows, other editors and
// non-workbench sessions keep their existing keyboard and submit behavior.
export const CommandAccessContext = createContext<CommandAccess | null>(null);
export const SetCommandAccessContext = createContext<(value: CommandAccess | null) => void>(() => {});

export function useMountedWorkbench(sessionId: string) {
  const access = useContext(CommandAccessContext);
  return access?.viewId && access.sessionId === sessionId ? access : null;
}

export function WorkbenchCommandProvider({ children }: { children: ReactNode }) {
  const [access, setAccess] = useState<CommandAccess | null>(null);
  return (
    <SetCommandAccessContext.Provider value={setAccess}>
      <CommandAccessContext.Provider value={access}>{children}</CommandAccessContext.Provider>
    </SetCommandAccessContext.Provider>
  );
}
