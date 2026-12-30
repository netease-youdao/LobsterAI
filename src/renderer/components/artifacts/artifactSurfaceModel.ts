import { type ArtifactPreviewTab, ArtifactSpecialTab } from '@shared/artifactPreview/tabs';
import type { ArtifactSurfaceProps, ArtifactSurfaceTab } from '@shared/dshEngine/artifactSurface';
import { TrustedRightSidebarKind } from '@shared/dshEngine/rightSidebarSlots';
import { shallowEqual } from 'react-redux';

export const tabKinds = {
  [ArtifactSpecialTab.NewTab]: TrustedRightSidebarKind.Guide,
  [ArtifactSpecialTab.Browser]: TrustedRightSidebarKind.Browser,
  [ArtifactSpecialTab.AgentBrowser]: TrustedRightSidebarKind.AgentBrowser,
  [ArtifactSpecialTab.FileList]: TrustedRightSidebarKind.Files,
  [ArtifactSpecialTab.SideChat]: TrustedRightSidebarKind.SideChat,
  [ArtifactSpecialTab.Subagents]: TrustedRightSidebarKind.Subagents,
  [ArtifactSpecialTab.Terminal]: TrustedRightSidebarKind.Terminal,
  [ArtifactSpecialTab.UserAttachment]: TrustedRightSidebarKind.Attachment,
} satisfies Record<ArtifactSpecialTab, TrustedRightSidebarKind>;

export function resolveSurfaceKind(special: ArtifactSpecialTab, preview?: ArtifactPreviewTab, filePath?: string) {
  if (!preview) return tabKinds[special];
  if (filePath?.toLowerCase().endsWith('.docx')) return TrustedRightSidebarKind.Word;
  if (filePath && /\.(?:pptx?|xlsx?)$/i.test(filePath)) return TrustedRightSidebarKind.Office;
  return TrustedRightSidebarKind.Artifact;
}

export type SurfaceCallback = (...args: unknown[]) => unknown;

// Only bind the plain props explicitly supplied by the desktop controller. Do
// not look up methods on a component, store or preload object by a remote key.
export function surfaceProps(input: object, handlers: Map<string, SurfaceCallback>): ArtifactSurfaceProps {
  const values: Record<string, unknown> = {};
  handlers.clear();
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (typeof value !== 'function') values[key] = value;
    else if (/^on[A-Z]/.test(key) || key === 'create') handlers.set(key, value as SurfaceCallback);
  }
  return { values, callbacks: [...handlers.keys()] };
}

function sameProps(a?: ArtifactSurfaceProps, b?: ArtifactSurfaceProps): boolean {
  if (!a || !b) return a === b;
  return shallowEqual(a.callbacks, b.callbacks)
    && Object.keys(a.values).length === Object.keys(b.values).length
    && Object.entries(a.values).every(([key, value]) => shallowEqual(value, b.values[key]));
}

// Streaming re-renders the controller frequently. Immutable inputs and a
// shallow comparison avoid serializing document bodies on every token.
export function sameSurfaceTab(a: ArtifactSurfaceTab | undefined, b: ArtifactSurfaceTab): boolean {
  return !!a && a.fileKey === b.fileKey && a.appearance === b.appearance
    && a.kind === b.kind && a.id === b.id && a.title === b.title && a.special === b.special
    && shallowEqual(a.preview, b.preview) && sameProps(a.body, b.body)
    && sameProps(a.content, b.content) && sameProps(a.launcher, b.launcher);
}
