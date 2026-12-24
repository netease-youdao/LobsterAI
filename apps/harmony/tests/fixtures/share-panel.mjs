import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../entry/src/main/ets/model/SharePanel.ets', import.meta.url), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '');

export function sharePanel(systemShare) {
  return runInNewContext(stripTypeScriptTypes(source) + '\n({observeSharePanel, showSharePanel})', {systemShare});
}
