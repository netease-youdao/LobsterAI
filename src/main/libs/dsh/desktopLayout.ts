export const DshLayout = { Query: 'dsh-layout', Desktop: 'desktop' } as const;

// DSH's authentication redirect drops the query. Restore the layout before
// client plugins can mistake a pane beside the LobsterAI sidebar for a phone.
export function restoreDshDesktopLayout(): void {
  try {
    const url = new URL(window.location.href);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.searchParams.has('token')
      || url.searchParams.get(DshLayout.Query) === DshLayout.Desktop) return;
    url.searchParams.set(DshLayout.Query, DshLayout.Desktop);
    window.history.replaceState(window.history.state, '', url.href);
  } catch {
    // A synthetic document or a navigation in progress can reject replaceState.
  }
}
