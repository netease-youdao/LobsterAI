import { expect, test, vi } from 'vitest';

import { CoworkSubmissionReceiptState as State, desktopRequestId } from '../../../shared/cowork/constants';
import type { CoworkMessage } from '../../coworkStore';
import { readSubmissionReceipt } from './submissionReceipt';

const id = '710503fe-80a0-416f-9e64-fa03a932a831';
const message: CoworkMessage = { id, type: 'user', timestamp: 12, content: 'follow-up', metadata: { requestId: desktopRequestId(id) } };
const access = () => ({ canRead: () => true, epoch: () => '1', preparing: () => false,
  getMessage: (): CoworkMessage | null => message, sanitize: (row: CoworkMessage) => row,
  nativeAccepted: vi.fn(async (): Promise<boolean | undefined> => true) });

test('an unresolved reservation or native start cannot be retried as a missing submission', async () => {
  const fixture = { ...access(), getMessage: () => null };
  expect(await readSubmissionReceipt(fixture, 's', id)).toEqual({ state: State.Missing });
  expect(await readSubmissionReceipt({ ...fixture, preparing: () => true }, 's', id)).toEqual({ state: State.Pending });
  expect(fixture.nativeAccepted).not.toHaveBeenCalled();
});

test('SQLite and native admission are independent, and evidence belongs to the account that issued the read', async () => {
  const fixture = access();
  expect(await readSubmissionReceipt(fixture, 's', id)).toEqual({ state: State.Accepted, message });
  expect(fixture.nativeAccepted).toHaveBeenCalledWith('s', desktopRequestId(id));
  fixture.nativeAccepted.mockResolvedValueOnce(false);
  expect(await readSubmissionReceipt(fixture, 's', id)).toEqual({ state: State.Stored, message });
  fixture.nativeAccepted.mockRejectedValueOnce(new Error('Disconnected'));
  expect(await readSubmissionReceipt(fixture, 's', id)).toEqual({ state: State.Stored, message });
  let epoch = 0;
  fixture.nativeAccepted.mockImplementationOnce(async () => { epoch++; return true; });
  expect(await readSubmissionReceipt({ ...fixture, epoch: () => String(epoch) }, 's', id)).toEqual({ state: State.Unknown });
});
