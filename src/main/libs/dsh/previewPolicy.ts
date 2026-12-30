import type { OnBeforeRequestListenerDetails } from 'electron';

import { CardRoute, validCardOperation } from './previewCard';
import { isSidebarRoute, sidebarRequestAllowed } from './previewSidebar';

// The native composer uses unary HTTP requests. Its event subscriptions use
// the host's existing mux. Keep both transports confined to this host.
export const PreviewRpc = {
  Directory: 'workspaceFiles/list', ReadBytes: 'workspaceFiles/readBytes',
  List: 'session/list', Projections: 'session/projections', Page: 'session/page',
  Events: 'session/events', Attachment: 'session/attachment', State: 'session/state',
  Mark: 'sessionStatus/mark', References: 'sessionReferenceResolver/candidates',
  Create: 'session/create', Fork: 'session/fork', Rename: 'session/rename',
  Prompt: 'session/prompt', Model: 'session/selectModel',
  Cancel: 'session/cancel', Command: 'commands/execute', Permission: 'permissionPresets/set',
  Upload: 'session/uploadFileBinary', File: 'fileUploads/upload', Answer: 'userQuestions/answer',
  Hold: 'userQuestions/holdTimeout', EventResult: '$events/result',
  Viewport: 'frameForwarding/viewport', DismissCast: 'appCast/dismiss', RetryCast: 'appCast/retry',
  SessionApps: 'cuaAccess/sessionApps', SessionAppIcon: 'cuaAccess/sessionAppIcon',
} as const;
export type PreviewRpc = typeof PreviewRpc[keyof typeof PreviewRpc];

const DESKTOP_FILES_OPEN = 'desktopFiles/open';
const DESKTOP_FILES_REVEAL = 'reveal';

const METHODS = new Set<string>([
  ...Object.values(PreviewRpc),
  'settings/describe', 'dynamicCordisRunner/inventory', 'models/catalog', 'credentials/describe',
  'web/listProviders', 'remoteConnection/status', 'permissionPresets/catalog', 'agentPresets/list', 'agentPresets/composed',
  'commands/list', 'skills/list', 'pluginManager/listBundles', 'pluginManager/listPlugins',
  'deviceHub/reportBrowserDetails', 'deviceHub/reportRecognition', 'dynamicCordisRunner/syncInspectManifest',
  'workspaceFiles/read', 'workspaceFiles/search', 'workspaceFiles/stat',
  'fileReferences/list', 'goals/get', 'desktopFiles/canOpen', DESKTOP_FILES_OPEN,
  'pluginInventory/list', 'cuaAccess/systemStatus', 'cuaAccess/applications', 'cuaAccess/applicationIcons',
  'cuaAccess/previewAvailable', 'cuaAccess/animationsAvailable', 'cuaAccess/systemInputConfiguration',
]);
const DRAFT_FIELDS = new Set(['sessionId', 'workspaceId', 'agentPreset']);
const FORK_FIELDS = new Set(['sessionId', 'atSeq', 'allowMigration']);
const RENAME_FIELDS = new Set(['sessionId', 'title']);
const CONTEXT_WATCH_FIELDS = new Set(['sessionId', 'detail', 'recent']);
// These installed clients use their own authenticated HTTP routes instead of
// Typert. Keep the list separate from model, credentials and admin APIs.
const PLUGIN_CONTENT = /^\/api\/(?:dsh-context\/(?:attachment|commands|delta|detail|facts|fleet|heads|history|overview|recom|skills|snapshot|version)|dsh-pdf\/(?:page|thumbnail)|pixverse\/(?:card-template|card-voices|client|showcase|state))$/;

type RequestDetails = Pick<OnBeforeRequestListenerDetails, 'url' | 'method' | 'uploadData'>;
export function previewRequestAllowed(origin: string, request: RequestDetails, currentSession?: () => string | undefined): boolean {
  try {
    const url = new URL(request.url);
    if (url.username || url.password) return false;
    if (url.protocol === 'ws:') {
      return `http://${url.host}` === origin && url.pathname === '/api/remote.mux';
    }
    if (url.origin !== origin || url.protocol !== 'http:') return false;
    if (isSidebarRoute(url)) {
      const data = request.uploadData;
      return sidebarRequestAllowed(url, request.method, data?.length === 1 ? data[0].bytes : undefined);
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      return (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) || PLUGIN_CONTENT.test(url.pathname);
    }
    if (request.method !== 'POST' || !url.pathname.startsWith('/api/')) return false;
    const route = url.pathname.slice(5);
    // dsh-context refreshes the visible session's detail and recent-event caches.
    if (route === 'dsh-context/watch') {
      const bytes = request.uploadData?.length === 1 ? request.uploadData[0].bytes : undefined;
      const sessionId = currentSession?.();
      if (!sessionId || url.search || !bytes || bytes.length > 1024) return false;
      const watch = JSON.parse(bytes.toString('utf8'));
      return watch?.sessionId === sessionId && Object.keys(watch).every(key => CONTEXT_WATCH_FIELDS.has(key))
        && typeof watch.detail === 'boolean' && typeof watch.recent === 'boolean'
        && (watch.detail || watch.recent);
    }
    if (route === 'dsh-pdf/rpc' || (route.startsWith('dsh-context/') && PLUGIN_CONTENT.test(url.pathname))) return true;
    if (url.pathname === CardRoute) {
      const bytes = request.uploadData?.length === 1 ? request.uploadData[0].bytes : undefined;
      return !!bytes && bytes.length <= 65_536 && validCardOperation(JSON.parse(bytes.toString('utf8')));
    }
    if (!METHODS.has(route)) return false;
    if (route === PreviewRpc.Upload) return true;
    const body = request.uploadData;
    if (body?.length !== 1 || !body[0].bytes || body[0].bytes.length > 16 * 1024 * 1024) return false;
    const { method, type, payload } = JSON.parse(body[0].bytes.toString('utf8'));
    if (type !== 'client-request' || method !== route) return false;
    if (method === DESKTOP_FILES_OPEN) {
      const args = payload?.args;
      const target = args?.request;
      return !!args && typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length === 1
        && !!target && typeof target === 'object' && !Array.isArray(target) && Object.keys(target).length === 2
        && target.action === DESKTOP_FILES_REVEAL
        && typeof target.path === 'string' && target.path.trim().length > 0;
    }
    if (method === PreviewRpc.Fork) {
      const args = payload?.args;
      const req = args?.request;
      return !!args && typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length === 1
        && !!req && typeof req === 'object' && !Array.isArray(req)
        && Object.keys(req).every(key => FORK_FIELDS.has(key))
        && typeof req.sessionId === 'string' && req.sessionId.length > 0 && req.sessionId.length <= 256
        && (req.atSeq === undefined || (typeof req.atSeq === 'number' && Number.isSafeInteger(req.atSeq) && req.atSeq >= 0))
        && (req.allowMigration === undefined || typeof req.allowMigration === 'boolean');
    }
    if (method === PreviewRpc.Rename) {
      const args = payload?.args;
      const req = args?.request;
      return !!args && typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length === 1
        && !!req && typeof req === 'object' && !Array.isArray(req)
        && Object.keys(req).every(key => RENAME_FIELDS.has(key))
        && typeof req.sessionId === 'string' && req.sessionId.length > 0 && req.sessionId.length <= 256
        && typeof req.title === 'string' && req.title.trim().length > 0 && req.title.length <= 256;
    }
    if (method !== PreviewRpc.Create) return true;
    const draft = payload?.args?.request;
    return !!draft && Object.keys(payload.args).length === 1
      && (draft.sessionId === undefined || typeof draft.sessionId === 'string') && typeof draft.workspaceId === 'string'
      && Object.keys(draft).every(key => DRAFT_FIELDS.has(key) && typeof draft[key] === 'string');
  } catch {
    return false;
  }
}
