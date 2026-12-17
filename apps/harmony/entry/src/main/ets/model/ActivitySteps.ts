interface ProcessAction { action?:string }

export function transientStep(toolName?:string, inputSummary?:string):boolean {
  const name = (toolName || '').toLowerCase().replace(/[\s_]/g,'');
  if (['progresscard','updateplan','todowrite'].includes(name)) return true;
  if (name !== 'process') return false;
  try {
    const input = JSON.parse(inputSummary || '') as ProcessAction;
    return ['poll','log','list'].includes(input.action?.trim().toLowerCase() || '');
  } catch { return false; }
}

export interface ActivityStep {
  name:string;
  path?:string;
  failed?:boolean;
  incomplete?:boolean;
}

export const editTools = ['write','writefile','edit','editfile','multiedit','applypatch'];

export function stepSummary(steps:ActivityStep[]):string {
  let commands = 0, reads = 0, edits = 0, failed = 0, others = 0;
  let incomplete = false;
  const modified = new Set<string>();
  for (const step of steps) {
    const name = step.name.toLowerCase().replace(/[\s_]/g,'');
    if (['exec','bash','shell'].includes(name)) commands++;
    else if (['read','readfile'].includes(name)) reads++;
    else if (!editTools.includes(name)) others++;
    else if (step.failed) failed++;
    else if (step.incomplete) incomplete = true;
    else if (step.path?.trim()) modified.add(step.path.trim().replace(/\\/g,'/').toLowerCase());
    else edits++;
  }
  const labels:string[] = [];
  if (commands) labels.push('运行了 '+commands+' 个命令');
  if (reads) labels.push('读取了 '+reads+' 个文件');
  if (edits) labels.push('进行了 '+edits+' 次编辑');
  if (modified.size) labels.push('已修改 '+modified.size+' 个文件');
  if (failed) labels.push('有 '+failed+' 次修改失败');
  if (incomplete) labels.push('有文件修改未完成');
  if (others) labels.push('调用了 '+others+' 次工具');
  return labels.join('、');
}
