import LoadingIcon from '../icons/LoadingIcon';

// Animate the HTML box so Chromium can composite the rotation. Rotating the
// SVG itself invalidates its style every frame, even while the model is idle.
export function SidebarRunningIcon() {
  return (
    <span className="inline-flex h-3 w-3 shrink-0 animate-spin text-secondary" aria-hidden="true">
      <LoadingIcon className="h-full w-full" />
    </span>
  );
}
