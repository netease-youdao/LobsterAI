import type { DesktopPreloadApi } from './preload';

// Only the registered desktop surface gets these capabilities. DSH and the
// embedded browser use separate sandboxed preloads. In particular, the surface
// cannot send generic IPC, change credentials, manage plugins or run tasks.
export function artifactSurfacePreload(api: DesktopPreloadApi) {
  const { attach, detach, input, rendered, onFrame, shells } = api.terminal;
  const { selectDirectory, selectFile, selectFiles, readTextFile, readFileAsDataUrl, saveFileCopy } = api.dialog;
  return {
    platform: api.platform,
    artifact: api.artifact,
    pdf: api.pdf,
    dialog: { selectDirectory, selectFile, selectFiles, readTextFile, readFileAsDataUrl, saveFileCopy },
    library: { listLocal: api.library.listLocal },
    cowork: {
      getSubTaskHistory: api.cowork.getSubTaskHistory,
      listSubagentSessions: api.cowork.listSubagentSessions,
    },
    terminal: { attach, detach, input, rendered, onFrame, shells },
    workspaceReview: api.workspaceReview,
    clipboard: api.clipboard,
    shell: api.shell,
    log: { fromRenderer: api.log.fromRenderer },
    attachments: api.attachments,
    htmlShare: api.htmlShare,
    shareDeployment: api.shareDeployment,
    sites: api.sites,
    asr: api.asr,
  };
}
