import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { expect, test, vi } from 'vitest';

import { AttachmentIntakeSource } from '../shared/attachments/constants';
import { DialogIpc } from '../shared/dialog/constants';

const FilePickerChannel = {
  Single: 'dialog:selectFile',
  Multiple: 'dialog:selectFiles',
} as const;

function sourceFile(file: string) {
  return ts.createSourceFile(file, readFileSync(path.resolve(__dirname, file), 'utf8'),
    ts.ScriptTarget.ESNext, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

function execute(code: string, context: Record<string, unknown>) {
  const compiled = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  return runInNewContext(compiled.outputText, context);
}

// Execute the actual registrations, without importing main.ts and starting the app.
function registerPicker(channel: string, context: Record<string, unknown>) {
  const source = sourceFile('./main.ts');
  const calls: ts.CallExpression[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'ipcMain.handle') {
      const argument = node.arguments[0];
      const literal = ts.isStringLiteral(argument) ? argument.text : null;
      const constant = argument.getText(source);
      if (literal === channel || constant === (channel === FilePickerChannel.Single
        ? 'DialogIpc.SelectFile' : 'DialogIpc.SelectFiles')) calls.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect(calls).toHaveLength(1);
  let handler: (event: unknown, options?: unknown) => Promise<unknown>;
  execute(calls[0].getText(source), {
    ...context,
    DialogIpc,
    ipcMain: { handle: (name: string, registered: typeof handler) => {
      expect(name).toBe(channel);
      handler = registered;
    } },
  });
  return (event: unknown, options?: unknown) => handler(event, options);
}

for (const channel of Object.values(FilePickerChannel)) {
  for (const hasOwner of [true, false]) {
    const label = `${channel} ${hasOwner ? 'with' : 'without'} owner window`;
    for (const cwd of ['/workspace/project', 'D:\\workspace\\项目']) {
      test(`${label} forwards the workspace default ${cwd}`, async () => {
        const owner = { id: 1 };
        const selected = ['/workspace/project/input.txt'];
        const dialog = { showOpenDialog: vi.fn(async (..._args: unknown[]) => ({ canceled: false, filePaths: selected })) };
        const picker = registerPicker(channel, {
          BrowserWindow: { fromWebContents: () => hasOwner ? owner : null }, dialog,
        });
        const filters = [{ name: 'Text', extensions: ['txt'] }];
        const result = await picker({ sender: {} }, { title: 'Select file', filters, defaultPath: cwd });
        const options = dialog.showOpenDialog.mock.calls[0][hasOwner ? 1 : 0] as {
          properties: string[]; defaultPath?: string;
        };
        expect(options).toMatchObject({ title: 'Select file', filters, defaultPath: cwd });
        expect(options.properties).toEqual(channel === FilePickerChannel.Single
          ? ['openFile'] : ['openFile', 'multiSelections']);
        expect(dialog.showOpenDialog.mock.calls[0]).toHaveLength(hasOwner ? 2 : 1);
        if (hasOwner) expect(dialog.showOpenDialog.mock.calls[0][0]).toBe(owner);
        expect(result).toEqual(channel === FilePickerChannel.Single
          ? { success: true, path: selected[0] } : { success: true, paths: selected });
      });
    }

    test(`${label} retains optional-path and cancellation behavior`, async () => {
      const dialog = { showOpenDialog: vi.fn(async (..._args: unknown[]) => ({ canceled: true, filePaths: [] })) };
      const picker = registerPicker(channel, {
        BrowserWindow: { fromWebContents: () => hasOwner ? { id: 1 } : null }, dialog,
      });
      expect(await picker({ sender: {} })).toEqual(channel === FilePickerChannel.Single
        ? { success: true, path: null } : { success: true, paths: [] });
      const options = dialog.showOpenDialog.mock.calls[0][hasOwner ? 1 : 0] as { defaultPath?: string };
      expect(options.defaultPath).toBeUndefined();
    });
  }
}

function rendererPicker(file: string, callbackName: string, context: Record<string, unknown>) {
  const source = sourceFile(file);
  const callbacks: ts.Expression[] = [];
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === callbackName
      && node.initializer && ts.isCallExpression(node.initializer)
      && node.initializer.expression.getText(source) === 'useCallback') {
      callbacks.push(node.initializer.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect(callbacks).toHaveLength(1);
  // Only the hook's actual callback is needed to verify the IPC payload.
  return execute(`(${callbacks[0].getText(source)})`, context) as () => Promise<void>;
}

for (const component of ['CoworkPromptInput', 'SideChatPanelContent']) {
  const file = component === 'CoworkPromptInput'
    ? '../renderer/components/cowork/CoworkPromptInput.tsx'
    : '../renderer/components/artifacts/SideChatPanelContent.tsx';
  for (const cwd of ['/workspace/project', 'D:\\workspace\\项目', undefined]) {
    test(`${component} sends its workspace ${String(cwd)} to the native picker`, async () => {
      const selectFiles = vi.fn(async (_options: { defaultPath?: string }) => ({ success: true, paths: [] }));
      const setIsAddingFile = vi.fn();
      const logError = vi.fn();
      const callback = rendererPicker(file, component === 'CoworkPromptInput' ? 'handleAddFile' : 'handleSelectFiles', {
        isAddingFile: false, isRunning: false, disabled: false, voiceInputLocksEditing: false,
        sideChat: {}, parentSession: { id: 'session', cwd }, workingDirectory: cwd,
        sessionId: 'session', setIsAddingFile, setShowAddMenu: vi.fn(), reportPromptControl: vi.fn(),
        AttachmentIntakeSource, i18nService: { t: () => 'Select file' },
        window: { electron: { dialog: { selectFiles } } }, console: { error: logError },
      });
      await callback();
      expect(selectFiles).toHaveBeenCalledOnce();
      expect(selectFiles.mock.calls[0][0].defaultPath).toBe(cwd);
      expect(setIsAddingFile.mock.calls).toEqual([[true], [false]]);
      expect(logError).not.toHaveBeenCalled();
    });
  }
}
