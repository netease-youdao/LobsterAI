import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import type { PreviewActions } from './previewTransport';

const Sidebar = {
  Settings: '/sidebar/api/settings.get',
  Phase: '/sidebar/api/session.phase',
  Cwd: '/sidebar/api/session.cwd',
  Tree: '/sidebar/api/fs.tree',
  Trees: '/sidebar/api/fs.trees',
  Read: '/sidebar/api/fs.read',
  Page: '/sidebar/api/fs.readPage',
} as const;
const methods = new Set<string>(Object.values(Sidebar));
const POST = 'POST';
const EDITOR_BUNDLE = '/sidebar/bundle/editor.js';
const maxBytes = 32_768;
const denied = () => new Response(null, { status: 403 });
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function isSidebarRoute(url: URL) {
  // Classify aliases as protected even when a router decodes or folds slashes.
  // Actual requests below still have to match a canonical route exactly.
  try {
    return /^\/+sidebar(?:\/|$)/i.test(decodeURIComponent(url.pathname).replaceAll('\\', '/'));
  } catch {
    return true;
  }
}

export function sidebarRequestAllowed(url: URL, method: string, data?: Uint8Array) {
  if (url.pathname === EDITOR_BUNDLE && !url.search && !url.hash) return method === 'GET' || method === 'HEAD';
  return method === POST && methods.has(url.pathname) && !url.search && !url.hash
    && !!data?.length && data.length <= maxBytes;
}

// Better Sidebar also accepts home, arbitrary absolute paths and worktree
// overrides. Rebuild file requests from the live local task instead. A link
// inside a task must not grant access to another workspace.
async function localTarget(cwd: string, root: string, value: unknown, directory: boolean) {
  if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\0')
    || value.startsWith('~') || value.split(/[\\/]/).includes('..')) return;
  const target = path.resolve(cwd, value);
  const relative = path.relative(cwd, target);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) return;
  const resolved = await realpath(target);
  if (path.relative(root, resolved) !== relative) return;
  const info = await stat(resolved);
  if (directory ? info.isDirectory() : info.isFile()) return target;
}

// The plugin checks externalDisable while it is booting. Keep the display
// flags, but never pass through custom CSS, unsafe HTML switches or arbitrary
// nested settings owned by other extensions.
async function displayPreferences(response: Response) {
  if (!response.ok) return denied();
  const body: unknown = await response.json();
  if (!record(body) || body.ok !== true || !record(body.value)) return denied();
  const raw = body.value.value;
  const value: Record<string, unknown> = {};
  if (record(raw)) {
    if (typeof raw.editorExplorer === 'boolean') value.editorExplorer = raw.editorExplorer;
    for (const key of ['tabsEnabled', 'viewersEnabled']) {
      const map = raw[key];
      if (record(map)) value[key] = Object.fromEntries(Object.entries(map).filter(([, flag]) => typeof flag === 'boolean'));
    }
  }
  return Response.json({ ok: true, value: { externalDisable: body.value.externalDisable === true, value } });
}

export async function sidebarResponse(
  request: Request,
  forward: (replacement: Request) => Promise<Response>,
  mounted: () => PreviewActions | undefined,
  confirmed: () => string | undefined,
  filesAvailable: () => boolean,
) {
  try {
    const actions = mounted();
    const url = new URL(request.url);
    const route = url.pathname;
    if (route === EDITOR_BUNDLE) {
      const id = confirmed();
      return id && actions?.current() && actions.canOpen(id) && filesAvailable()
        && sidebarRequestAllowed(url, request.method) ? forward(request) : denied();
    }
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (!sidebarRequestAllowed(url, request.method, bytes)) return denied();
    const payload: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!record(payload)) return denied();
    const send = (body: object) => {
      const headers = new Headers(request.headers);
      headers.delete('content-length');
      headers.set('content-type', 'application/json');
      return forward(new Request(request.url, { method: POST, headers, body: JSON.stringify(body), signal: request.signal }));
    };
    // The plugin reads its own global display preferences before a task mounts.
    if (route === Sidebar.Settings) {
      return Object.keys(payload).length === 0 ? await displayPreferences(await send({})) : denied();
    }
    const id = payload.sessionId;
    if (typeof id !== 'string' || !id || !actions) return denied();
    const active = () => actions === mounted() && confirmed() === id && actions.current() && actions.canOpen(id);
    if (!active()) return denied();
    if (route === Sidebar.Phase) {
      if (Object.keys(payload).length !== 1) return denied();
      const result = await send({ sessionId: id });
      return active() ? result : denied();
    }
    const cwd = actions.sidebarDirectory?.(id);
    if (!filesAvailable() || !cwd || !path.isAbsolute(cwd) || (payload.cwd !== undefined && payload.cwd !== cwd)) return denied();
    const scope = { sessionId: id, cwd };
    const current = () => active() && filesAvailable() && actions.sidebarDirectory?.(id) === cwd;
    const tree = route === Sidebar.Tree || route === Sidebar.Trees;
    const allowed = new Set(['sessionId', 'cwd']);
    if (route !== Sidebar.Cwd) allowed.add(route === Sidebar.Trees ? 'paths' : 'path');
    if (tree) allowed.add('exclude');
    if (route === Sidebar.Page) allowed.add('offset');
    if (Object.keys(payload).some(key => !allowed.has(key))) return denied();
    if (route === Sidebar.Cwd) {
      return Response.json({ ok: true, value: { ...scope, root: path.basename(cwd) || cwd, parent: null } });
    }
    const paths = route === Sidebar.Trees ? payload.paths : [route === Sidebar.Tree && payload.path === undefined ? cwd : payload.path];
    if (!Array.isArray(paths) || !paths.length || paths.length > 64) return denied();
    const { exclude, offset } = payload;
    if (exclude !== undefined && (!Array.isArray(exclude) || exclude.length > 128
      || exclude.some(pattern => typeof pattern !== 'string' || pattern.length > 256))) return denied();
    if (offset !== undefined && (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)) return denied();
    const root = await realpath(cwd);
    const resolved = await Promise.all(paths.map(item => localTarget(cwd, root, item, tree)));
    if (!resolved.every(Boolean) || !current()) return denied();
    const result = await send({ ...scope, ...(route === Sidebar.Trees ? { paths: resolved } : { path: resolved[0] }), exclude, offset });
    if (!current() || await realpath(cwd) !== root) return denied();
    const verified = await Promise.all(paths.map(item => localTarget(cwd, root, item, tree)));
    return current() && verified.every((target, index) => target === resolved[index]) ? result : denied();
  } catch {
    return denied();
  }
}
