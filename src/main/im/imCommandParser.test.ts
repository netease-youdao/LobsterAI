import { describe, expect, test } from 'vitest';

import { DshPermissionPreset } from '../../shared/dshEngine/hostConstants';
import { ImSlashCommand } from '../../shared/im/commands';
import {
  isModelResetArg,
  isReadOnlyImSlashCommand,
  parseImSlashCommand,
  parsePermissionPresetArg,
} from './imCommandParser';

describe('imCommandParser', () => {
  test.each([
    ['/stop', ImSlashCommand.Stop, ''],
    ['/STOP', ImSlashCommand.Stop, ''],
    ['/cancel', ImSlashCommand.Stop, ''],
    ['/abort', ImSlashCommand.Stop, ''],
    ['/停止', ImSlashCommand.Stop, ''],
    ['/中止', ImSlashCommand.Stop, ''],
    ['/取消', ImSlashCommand.Stop, ''],
    ['/new', ImSlashCommand.New, ''],
    ['/clear', ImSlashCommand.New, ''],
    ['/reset', ImSlashCommand.New, ''],
    ['/新建', ImSlashCommand.New, ''],
    ['/新会话', ImSlashCommand.New, ''],
    ['/清空', ImSlashCommand.New, ''],
    ['/重置', ImSlashCommand.New, ''],
    ['/new 帮我写个脚本', ImSlashCommand.New, '帮我写个脚本'],
    ['/model', ImSlashCommand.Model, ''],
    ['/models', ImSlashCommand.Model, ''],
    ['/模型 1', ImSlashCommand.Model, '1'],
    ['/status', ImSlashCommand.Status, ''],
    ['/状态', ImSlashCommand.Status, ''],
    ['/help', ImSlashCommand.Help, ''],
    ['/commands', ImSlashCommand.Help, ''],
    ['/帮助', ImSlashCommand.Help, ''],
    ['/指令', ImSlashCommand.Help, ''],
    ['/命令', ImSlashCommand.Help, ''],
    ['/compact', ImSlashCommand.Compact, ''],
    ['/压缩', ImSlashCommand.Compact, ''],
    ['/permission', ImSlashCommand.Permission, ''],
    ['/perm 只读', ImSlashCommand.Permission, '只读'],
    ['/mode read-only', ImSlashCommand.Permission, 'read-only'],
    ['/权限 工作区', ImSlashCommand.Permission, '工作区'],
  ])('parses %s -> %s (args=%j)', (text, expectedCommand, expectedArgs) => {
    const parsed = parseImSlashCommand({ text });
    expect(parsed).not.toBeNull();
    expect(parsed?.command).toBe(expectedCommand);
    expect(parsed?.args).toBe(expectedArgs);
  });

  test('leaves DSH-native and unknown slash messages unintercepted', () => {
    expect(parseImSlashCommand({ text: '/goal' })).toBeNull();
    expect(parseImSlashCommand({ text: '/goal finish release' })).toBeNull();
    expect(parseImSlashCommand({ text: '/skill-creator' })).toBeNull();
    expect(parseImSlashCommand({ text: '/unknown' })).toBeNull();
    expect(parseImSlashCommand({ text: '/Users/alice/notes.md' })).toBeNull();
    expect(parseImSlashCommand({ text: 'hello /stop' })).toBeNull();
    expect(parseImSlashCommand({ text: '/stopnow' })).toBeNull();
  });

  test('supports Telegram /cmd@botname targeting', () => {
    const matched = parseImSlashCommand({
      text: '/status@LobsterBot',
      botUsername: 'lobsterbot',
    });
    expect(matched).toMatchObject({
      command: ImSlashCommand.Status,
      targetBot: 'LobsterBot',
    });

    const otherBot = parseImSlashCommand({
      text: '/status@OtherBot',
      botUsername: 'lobsterbot',
    });
    expect(otherBot).toBeNull();
  });

  test('respects explicit commandText and strips fallback quote prefixes', () => {
    // Explicit commandText prevents a quoted `/stop` from triggering /stop.
    expect(parseImSlashCommand({
      text: '[引用: /stop]\n这不是指令',
      commandText: '这不是指令',
    })).toBeNull();
    expect(parseImSlashCommand({
      text: '[引用: /stop]',
      commandText: '',
    })).toBeNull();
    expect(parseImSlashCommand({
      text: '[引用: 刚才的任务太慢]\n/stop',
      commandText: '/stop',
    })?.command).toBe(ImSlashCommand.Stop);

    // Fallback when commandText is omitted still strips leading quote wrapper.
    expect(parseImSlashCommand({
      text: '[引用: 旧消息]\n/model 2',
    })).toMatchObject({
      command: ImSlashCommand.Model,
      args: '2',
    });
  });

  test('ignores unaddressed group messages and handles attachments safely', () => {
    expect(parseImSlashCommand({
      text: '/stop',
      chatType: 'group',
      addressed: false,
    })).toBeNull();
    expect(parseImSlashCommand({
      text: '/stop',
      chatType: 'group',
      addressed: true,
    })?.command).toBe(ImSlashCommand.Stop);

    // Bare control commands with attachments are not intercepted.
    expect(parseImSlashCommand({ text: '/stop', hasAttachments: true })).toBeNull();
    expect(parseImSlashCommand({ text: '/new', hasAttachments: true })).toBeNull();
    // `/new <prompt>` with attachment IS intercepted so the attachment carries into the fresh session.
    expect(parseImSlashCommand({
      text: '/new 帮我看看这张图',
      hasAttachments: true,
    })).toMatchObject({
      command: ImSlashCommand.New,
      args: '帮我看看这张图',
    });
  });

  test('classifies read-only commands, model reset args, and permission presets', () => {
    expect(isReadOnlyImSlashCommand(parseImSlashCommand({ text: '/help' })!)).toBe(true);
    expect(isReadOnlyImSlashCommand(parseImSlashCommand({ text: '/status' })!)).toBe(true);
    expect(isReadOnlyImSlashCommand(parseImSlashCommand({ text: '/model' })!)).toBe(true);
    expect(isReadOnlyImSlashCommand(parseImSlashCommand({ text: '/model 1' })!)).toBe(false);
    expect(isReadOnlyImSlashCommand(parseImSlashCommand({ text: '/permission' })!)).toBe(true);
    expect(isReadOnlyImSlashCommand(parseImSlashCommand({ text: '/permission 只读' })!)).toBe(false);
    expect(isReadOnlyImSlashCommand(parseImSlashCommand({ text: '/stop' })!)).toBe(false);
    expect(isReadOnlyImSlashCommand(parseImSlashCommand({ text: '/new' })!)).toBe(false);
    expect(isReadOnlyImSlashCommand(parseImSlashCommand({ text: '/compact' })!)).toBe(false);

    expect(isModelResetArg('default')).toBe(true);
    expect(isModelResetArg('默认')).toBe(true);
    expect(isModelResetArg('reset')).toBe(true);
    expect(isModelResetArg('deepseek')).toBe(false);

    expect(parsePermissionPresetArg('read-only')).toBe(DshPermissionPreset.ReadOnly);
    expect(parsePermissionPresetArg('只读')).toBe(DshPermissionPreset.ReadOnly);
    expect(parsePermissionPresetArg('workspace-write')).toBe(DshPermissionPreset.WorkspaceWrite);
    expect(parsePermissionPresetArg('工作区')).toBe(DshPermissionPreset.WorkspaceWrite);
    expect(parsePermissionPresetArg('danger-full-access')).toBe(DshPermissionPreset.FullAccess);
    expect(parsePermissionPresetArg('完全访问')).toBe(DshPermissionPreset.FullAccess);
    expect(parsePermissionPresetArg('unknown-mode')).toBeNull();
  });
});
