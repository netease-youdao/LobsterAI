export interface CloudModelChoice { modelRef?:string; version?:string; displayName:string; presetId?:string; reason?:string; costMultiplier?:number }
interface Options { models?:CloudModelChoice[]; unavailablePresets?:CloudModelChoice[] }
interface Detail { id:string; version:string; nextRunOptions?:Options }

export function followModelRows(raw:string,id:string,version:string):CloudModelChoice[] {
  const detail = JSON.parse(raw) as Detail;
  if (detail.id!==id || detail.version!==version) throw new Error('任务状态已变化，请刷新后重试');
  return cloudModelRows(detail.nextRunOptions);
}

export function cloudModelRows(options?:Options):CloudModelChoice[] {
  const models = options?.models || [];
  if (!Array.isArray(models) || models.some(m => !m?.modelRef || !m.version || !m.displayName)) throw new Error('云端模型列表无效');
  const presets = new Set(models.map(m => m.presetId || ''));
  const rows:CloudModelChoice[] = [];
  for (const item of options?.unavailablePresets || []) {
    if (!item?.presetId || !item.displayName || presets.has(item.presetId)) continue;
    presets.add(item.presetId);
    rows.push({presetId:item.presetId,displayName:item.displayName,reason:item.reason});
  }
  return rows.concat(models).sort((a,b) => presetRank(a)-presetRank(b));
}

function presetRank(m:CloudModelChoice):number { return m.presetId==='balanced' ? 0 : m.presetId==='ultimate' ? 1 : 2; }

export function selectedFollowModel(rows:CloudModelChoice[],explicit:CloudModelChoice|undefined,previous:string):CloudModelChoice|undefined {
  if (explicit) return rows.find(m => !!m.modelRef && m.modelRef===explicit.modelRef && m.version===explicit.version);
  return rows.find(m => !!m.modelRef && m.modelRef===previous);
}

export interface CloudPickerItem {
  choice: CloudModelChoice;
  heading: string;
  selected: boolean;
  divider: boolean;
}

export function followPickerItems(rows: CloudModelChoice[], selected?: CloudModelChoice, query:string = ''): CloudPickerItem[] {
  const groupCurrent = !rows.some(row => !!row.presetId);
  const current = selected ? rows.find(row => !!row.modelRef && row.modelRef === selected.modelRef && row.version === selected.version) : undefined;
  const terms = query.trim().toLowerCase().split(/\s+/).filter(term => !!term);
  if (terms.length) rows = rows.filter(row => terms.every(term => row.displayName.toLowerCase().includes(term) ||
    (row.modelRef || '').toLowerCase().includes(term)));
  const pin = groupCurrent && !!current && !terms.length;
  const ordered = pin && current ? [current, ...rows.filter(row => row !== current)] : rows;
  return ordered.map((choice, index) => ({
    choice,
    selected: choice === current,
    heading: terms.length ? (index===0 ? '搜索结果' : '') : index === 0 ? (pin ? '当前使用' : '全部模型') : index === 1 && pin ? '更多' : '',
    divider: !!choice.modelRef && index < ordered.length - 1 && !(pin && index === 0)
  }));
}
