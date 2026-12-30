import { expect, test } from 'vitest';

import { webUiDiagnostic, WebUiPhase, WebUiSource, WebUiSurface } from './webUiDiagnostics';

test('distinguishes hidden discovery from requested panels and never accepts a URL, path, title or session as a target', () => {
  expect(webUiDiagnostic(WebUiSurface.Background, WebUiSource.Catalog, WebUiPhase.Request))
    .toBe('surface=background source=plugin-discovery phase=request');
  const log = (id: string) => webUiDiagnostic(WebUiSurface.Panel, WebUiSource.Game, WebUiPhase.Tab, id);
  expect(log('@zseven-w/dsh-game-studio/shelf')).toBe('surface=panel source=game phase=tab target=@zseven-w/dsh-game-studio/shelf');
  for (const bad of ['http://127.0.0.1/?token=SECRET', 'session-1234', 'x\nsource=game', '/private/work', '../docs', 'A user title']) {
    expect(log(bad)).not.toContain('target=');
  }
});
