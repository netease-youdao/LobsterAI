export interface ReadViewVersion {
  readSeq:string; readerGeneration:string; activeSnapshotVersion:string; controlCheckpointVersion:string;
}
export function readViewVersion(view:ReadViewVersion):string {
  const fields = [view.readSeq,view.readerGeneration,view.activeSnapshotVersion,view.controlCheckpointVersion];
  if (fields.some(s => typeof s !== 'string' || !/^\d+$/.test(s))) throw new Error('会话读取视图版本无效');
  return JSON.stringify(fields);
}
