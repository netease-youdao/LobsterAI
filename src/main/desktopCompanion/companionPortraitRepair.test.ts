import Database from 'better-sqlite3';
import { expect, test } from 'vitest';

import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import { CompanionResultMessageType as MessageType } from '../../shared/desktopCompanion/results';
import { SkinToolAction, SkinToolName } from '../../shared/skin/constants';
import { previousCompanionSource } from './companionPortraitRepair';

test('recovers only an existing animated portrait with a successful matching save from the same conversation', () => {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE desktop_companion_portraits(id TEXT PRIMARY KEY, name TEXT); CREATE TABLE cowork_messages(session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER)');
    const id = CompanionPortrait.AnimatedIdPrefix + 'b'.repeat(64);
    const sheets = { intro: 'intro.png', travel: 'travel.png', reactions: 'reactions.png' };
    db.prepare('INSERT INTO desktop_companion_portraits VALUES (?,?)').run(id, 'Cloud');
    const add = db.prepare('INSERT INTO cowork_messages VALUES (?,?,?,?,1)');
    const call = JSON.stringify({ toolUseId: 'one', toolInput: { action: SkinToolAction.SaveCompanionPortrait, actionSheets: sheets } });
    const result = JSON.stringify({ toolUseId: 'one', toolResultDetails: { portraitId: id } });
    add.run('a', MessageType.ToolUse, SkinToolName.Manage, call);
    add.run('b', MessageType.ToolResult, '', result);
    add.run('a', MessageType.ToolResult, '', JSON.stringify({ ...JSON.parse(result), isError: true }));
    expect(() => previousCompanionSource(db, 'a')).toThrow();
    expect(() => previousCompanionSource(db, 'b')).toThrow();
    add.run('a', MessageType.ToolResult, '', result);
    expect(previousCompanionSource(db, 'a', 'Cloud')).toEqual({ id, name: 'Cloud', actionSheets: sheets });
    expect(() => previousCompanionSource(db, 'a', 'other')).toThrow();
    db.prepare('DELETE FROM desktop_companion_portraits WHERE id=?').run(id);
    expect(() => previousCompanionSource(db, 'a')).toThrow();
  } finally {
    db.close();
  }
});
