import type {CloudModelChoice} from './CloudModels';
import type {CloudFilePolicy} from './CloudUploads';
interface Availability {available?:boolean;reason?:string}
export interface CreationMode {imageGeneration?:Availability;inputPolicy?:CloudFilePolicy;executionMode:string;displayName?:string;defaultModelRef?:string;unavailablePresets?:CloudModelChoice[];models:CloudModelChoice[];availability?:Availability}
interface Directory {catalogVersion:string;defaultExecutionMode?:string;executionModes:CreationMode[]}
export interface CreationOptions {version:string;mode?:CreationMode;model?:CloudModelChoice}
export function cloudPermitted(value?:Availability):boolean {return value?.available===true || value?.reason==='STORAGE_NOT_READY';}
export function creationOptions(raw:string,previous?:CreationOptions):CreationOptions {
  const directory = JSON.parse(raw) as Directory;
  if (!directory.catalogVersion || !Array.isArray(directory.executionModes)) throw new Error('云端模型列表无效');
  const name = previous?.mode?.executionMode || (directory.defaultExecutionMode==='file_processing' ? 'file_processing' : 'standard');
  const mode = directory.executionModes.find(item => item.executionMode===name);
  const rows = mode?.models || [];
  if (!Array.isArray(rows) || rows.some(row => !row.modelRef || !row.version || !row.displayName)) throw new Error('云端模型列表无效');
  const model = previous?.mode?.models.length ? rows.find(row => row.modelRef===previous.model?.modelRef && row.version===previous.model?.version) :
    rows.find(row => row.modelRef===mode?.defaultModelRef) || (rows.some(row => !!row.presetId) || rows.length===1 ? rows[0] : undefined);
  return {version:directory.catalogVersion,mode,model};
}
