import { ArtifactSurfaceAction, type ArtifactSurfaceProps, type SurfaceScope } from '@shared/dshEngine/artifactSurface';

const guest = window.artifactSurfaceGuest!;

// Only actions with a busy indicator or an actual result need a round trip.
// Input, selection and viewport changes stay one-way.
const awaitResult = new Set([
  'onAnalytics', 'onImageEdit', 'onRenameSideChat', 'onRespondPermission', 'onPlugin', 'onCreateBlankDocument',
  'onOpenWorkspaceChanges', 'onOpenLocalFilePath', 'onOpenLocalFilePicker', 'onOpenWorkspaceFile',
]);

export function bindSurface<T>(token: string, scope: SurfaceScope, model?: ArtifactSurfaceProps): T {
  const props = { ...model?.values };
  for (const callback of model?.callbacks ?? []) {
    props[callback] = (...args: unknown[]) => {
      const event = { token, action: ArtifactSurfaceAction.Call, scope, callback, args };
      if (awaitResult.has(callback)) return guest.call(event);
      guest.action(event);
    };
  }
  return props as T;
}
