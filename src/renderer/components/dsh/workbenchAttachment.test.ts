import { expect, test } from 'vitest';

import { userAttachmentBlock } from '../../../shared/cowork/userAttachmentLines';
import { previewInteraction } from '../../../shared/dshEngine/workbench';
import type { CoworkMessage } from '../../types/cowork';
import { findSubmittedFile, workbenchFileLabels } from './workbenchAttachment';

const message: CoworkMessage = {
  id: 'local', type: 'user', timestamp: 1,
  content: 'Look at this\n\n输入文件: /project/weekly notes.txt\nInput Folder: /project/drafts',
};

test('the text rule consumes only the final attachment block and leaves genuine prose in place', () => {
  const content = '   参照例子\n输入文件: /not/attached\n完成\n\nInput Files: C:\\work\\doc.txt';
  const result = userAttachmentBlock(content);
  expect(result?.attachments).toEqual([{ path: 'C:\\work\\doc.txt', name: 'doc.txt', isDirectory: false }]);
  expect(content.slice(0, result?.start)).toBe('   参照例子\n输入文件: /not/attached\n完成');
  expect(userAttachmentBlock('输入文件: /a.txt')?.start).toBe(0);
  expect(userAttachmentBlock('输入文件: relative.txt')).toBeNull();
  expect(userAttachmentBlock('输入文件: /example\nmore text')).toBeNull();
  expect(userAttachmentBlock({})).toBeNull();
});

test('only exact file matches on local user messages can be revealed, without sharing the original paths', () => {
  const path = '/project/weekly notes.txt';
  expect(findSubmittedFile([message], path)).toEqual({ path, name: 'weekly notes.txt', isDirectory: false });
  expect(findSubmittedFile([message], '/project/drafts')?.isDirectory).toBe(true);
  expect(findSubmittedFile([message], '/other/weekly notes.txt')).toBeNull();
  expect(findSubmittedFile([message], '/project/weekly')).toBeNull();
  expect(findSubmittedFile([], path)).toBeNull();
  expect(findSubmittedFile([{ ...message, type: 'assistant' }], path)).toBeNull();
  expect(findSubmittedFile([{ ...message, metadata: { remoteCommandId: 'remote' } }], path)).toBeNull();
  expect(previewInteraction({ attachmentHint: path })).toBeNull();
  const labels = workbenchFileLabels([message]);
  expect(labels).toHaveLength(2);
  expect(labels[0].name).toBe('weekly notes.txt');
  expect(labels[1].isDirectory).toBe(true);
  expect(JSON.stringify(labels)).not.toContain('/project');
});
