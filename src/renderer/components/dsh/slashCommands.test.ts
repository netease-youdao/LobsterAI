import { describe, expect, test } from 'vitest';

import { PRODUCT_COMMANDS, workbenchCommandName } from '../../../shared/dshEngine/workbenchCommands';
import { filterSlashCommands, isPluginLine, normalizeSlashPrefix, slashQuery } from './slashCommands';

describe('workbench slash input', () => {
  test('changes only an edited leading Chinese separator', () => {
    expect(normalizeSlashPrefix('、input 后文', 1)).toBe('/input 后文');
    expect(normalizeSlashPrefix('甲、乙', 2)).toBe('甲、乙');
    expect(normalizeSlashPrefix('、input', 0)).toBe('、input');
  });

  test('only completes a leading name and keeps paths, inline slashes and ordinary text intact', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/game-st')).toBe('game-st');
    expect(slashQuery('/game-studio ')).toBeNull();
    expect(isPluginLine('/game-studio status {"project":"my game"}')).toBe(true);
    expect(workbenchCommandName('/x-2_3\nrecipe')).toBe('x-2_3');
    for (const input of ['/usr/bin/bash', '/Users/example', '//network', 'https://example.com', '设计 /game-studio', 'a/b']) {
      expect(slashQuery(input)).toBeNull();
      expect(isPluginLine(input)).toBe(false);
    }
    for (const name of PRODUCT_COMMANDS) {
      expect(isPluginLine('/' + name)).toBe(false);
      expect(isPluginLine('/' + name + ' test')).toBe(false);
    }
  });

  test('matches newly installed plugin names and keeps product commands discoverable', () => {
    const commands = ['compact', 'run-game', 'game-studio'].map(name => ({ name, description: name }));
    const names = (query: string) => filterSlashCommands(commands, query, key => key).map(item => item.name);
    expect(names('game')).toEqual(['game-studio', 'run-game']);
    expect(names('')).toEqual(['run-game', 'game-studio', 'compact', ...PRODUCT_COMMANDS]);
    expect(names('zzz')).toEqual([]);
  });
});
