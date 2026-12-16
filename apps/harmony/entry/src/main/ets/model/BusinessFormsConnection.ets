import { serviceOrigin } from './ServiceEnvironment';
import { localPreview } from '../auth/LocalPreview';
import { InputConnection } from './RemoteInputFile';

const sample:InputConnection = {origin:'http://127.0.0.1:18748',owner:'sample-forms',headers:{}};

export function businessFormsConnection():InputConnection | undefined {
  if (localPreview && AppStorage.get<boolean>('businessFormsSample')) { return sample; }
  const conn = AppStorage.get<InputConnection>('businessConnection');
  if (conn && [serviceOrigin(false),serviceOrigin(true)].includes(conn.origin)) {
    return conn;
  }
  return undefined;
}
