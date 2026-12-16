import type { ApprovalFinding,CommandRisk } from './ApprovalDanger';
import { approvalFinding } from './ApprovalDanger.ts';
import type { LocalConversation } from './Conversation';

const nativeHeaders:Record<string,string> = {
  "仅本次允许在以下目录运行所列完整命令。": "COMMAND",
  "仅本次允许放宽沙箱限制，在以下目录运行所列完整命令。": "COMMAND",
  "Allow the full command below to run once in this directory.": "COMMAND",
  "Allow the full command below to run once with relaxed sandbox restrictions in this directory.": "COMMAND",
  "仅本次允许创建或覆盖以下文件。": "WRITE",
  "仅本次允许放宽沙箱限制，创建或覆盖以下文件。": "WRITE",
  "Allow creating or overwriting the file below once.": "WRITE",
  "Allow creating or overwriting the file below once with relaxed sandbox restrictions.": "WRITE",
  "仅本次允许修改以下文件。": "EDIT",
  "仅本次允许放宽沙箱限制，修改以下文件。": "EDIT",
  "Allow editing the file below once.": "EDIT",
  "Allow editing the file below once with relaxed sandbox restrictions.": "EDIT",
  "仅本次允许应用以下文件补丁。": "PATCH",
  "仅本次允许放宽沙箱限制，应用以下文件补丁。": "PATCH",
  "Allow applying the file patch below once.": "PATCH",
  "Allow applying the file patch below once with relaxed sandbox restrictions.": "PATCH"
};

interface RiskText { reason:string; warning:string; title:string; text:string }
const commandText:Record<CommandRisk,RiskText> = {
  recursiveDelete:{reason:'递归删除文件',warning:'会永久删除目标目录及其中的全部文件，删除后无法从回收站找回。',
    title:'确认批量删除文件夹',text:'智能体准备递归删除整个文件夹及其中所有内容，请确认路径无误。'},
  gitForcePush:{reason:'Git 强制推送',warning:'会强制覆盖远程仓库的历史提交，可能导致他人或先前的提交丢失。',
    title:'确认强制推送代码',text:'智能体准备强制覆盖远程仓库的提交记录，可能会影响他人提交。'},
  gitResetHard:{reason:'Git 硬重置',warning:'会永久丢弃当前工作区里尚未提交的所有本地改动。',
    title:'确认强制重置代码变更',text:'智能体准备丢弃当前工作区中未提交的本地修改。'},
  diskOverwrite:{reason:'磁盘写入操作',warning:'底层块设备写入命令，目标路径有误时会直接破坏磁盘数据。',
    title:'确认执行磁盘底层写入',text:'智能体准备执行可能覆盖磁盘数据的底层命令。'},
  diskFormat:{reason:'磁盘格式化',warning:'会格式化目标磁盘分区并清空其中的全部数据。',
    title:'确认执行磁盘底层写入',text:'智能体准备执行可能覆盖磁盘数据的底层命令。'},
  privilegeEscalation:{reason:'管理员权限执行',warning:'将以管理员权限运行，可能修改系统文件、软件或配置。',
    title:'确认以管理员权限运行命令',text:'智能体请求使用管理员（sudo）权限执行以下系统命令。'},
  fileDelete:{reason:'文件删除操作',warning:'会直接从磁盘删除文件或目录，通常无法撤销。',
    title:'确认删除文件或目录',text:'智能体准备删除本地文件或目录，删除后可能无法直接找回。'},
  gitPush:{reason:'Git 推送',warning:'会将本地提交推送到远程仓库，其他协作者可见或可拉取。',
    title:'确认推送代码到远程仓库',text:'智能体准备将本地代码变更推送到远程仓库。'},
  processKill:{reason:'终止进程',warning:'会强制结束运行中的进程，相关程序未保存的数据可能丢失。',
    title:'确认终止正在运行的进程',text:'智能体准备终止系统中正在运行的进程。'},
  permissionChange:{reason:'修改文件权限',warning:'会修改文件或目录的权限与归属，可能扩大访问范围或使其可执行。',
    title:'确认修改文件访问权限',text:'智能体准备修改本地文件或目录的读写权限。'},
};

export interface ApprovalDetails {
  title:string; text:string; generatedTitle?:boolean; generatedText?:boolean; field?:string; target?:string;
  workspace?:string; label?:string; preview?:string; diff?:boolean; warning?:string; destructive?:boolean;
  note?:string; reason?:string; verbatimWarning?:boolean; finding?:ApprovalFinding; sandboxNote?:boolean
}
function stripOnce(text:string):string {
  return text.trim().replace(/(?:仅允许本次执行。|仅允许本次访问。|仅本次有效。|Approval applies once\.)$/,'').trim();
}

function pendingNote(kind:string,target:string,body:string,run:string,session:LocalConversation):string|undefined {
  const done = new Set<string>();
  for (const tool of session.tools ?? []) {
    if (['succeeded','failed','cancelled'].includes(tool.status ?? '')) done.add(tool.toolCallId);
  }
  for (const message of session.messages) {
    for (const block of message.blocks ?? []) {
      if (block.type === 'tool_output' && block.toolCallId) done.add(block.toolCallId);
    }
  }
  for (let i=session.messages.length-1; i>=0; i--) {
    const message = session.messages[i];
    if (message.type === 'reference' || (message.runId && message.runId !== run)) continue;
    const blocks = message.blocks ?? [];
    for (let j=blocks.length-1; j>=0; j--) {
      const block = blocks[j];
      if (block.type !== 'tool_input' || !block.text || (block.toolCallId && done.has(block.toolCallId))) continue;
      let data:Record<string,string>;
      try { data = JSON.parse(block.text) as Record<string,string>; } catch { continue; }
      if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
      const value = (keys:string[]):string => {
        for (const key of keys) {
          if (typeof data[key] === 'string' && data[key].trim()) return data[key].trim();
        }
        return '';
      };
      const file = target.split(',')[0].split('/').pop() || '';
      const match = kind === 'COMMAND' ? value(['command','cmd','script']).replace(/\r\n/g,'\n') === body.trim() :
        kind === 'PATCH' ? !!file && value(['input']).includes(file) :
          value(['file_path','filePath','path','target_path']) === target;
      const note = match ? value(['justification','description']) : '';
      if (note) return note;
    }
  }
  return undefined;
}

export function approvalDetails(title:string,summary:string,run:string = '',session?:LocalConversation):ApprovalDetails {
  const source = summary.replace(/\r\n?/g,'\n').trim();
  const end = source.indexOf('\n');
  const first = end<0 ? source : source.slice(0,end);
  const rest = end<0 ? '' : source.slice(end+1);
  const sep = rest.indexOf('\n\n');
  const target = (sep<0 ? rest : rest.slice(0,sep)).trim();
  const body = sep<0 ? '' : rest.slice(sep+2).replace(/^\n+|\n+$/g,'');
  const kind = Object.prototype.hasOwnProperty.call(nativeHeaders,first.trim()) ? nativeHeaders[first.trim()] : undefined;
  const fallback:ApprovalDetails = {title:title.trim() || '需要确认',text:source};
  if (!title.trim()) fallback.generatedTitle = true;
  if (kind && (kind==='COMMAND' ? !!body.trim() : !!target)) {
    const relaxed = /放宽沙箱限制|relaxed sandbox restrictions/.test(first);
    const deletion = kind==='PATCH' && body.split('\n').some(s=>s.startsWith('*** Delete File:'));
    const finding = kind==='COMMAND' ? approvalFinding(body) : undefined;
    const hint = finding ? commandText[finding.risk] : undefined;
    const titles:Record<string,string> = {COMMAND:'确认运行系统命令',PATCH:'确认应用文件补丁',WRITE:'确认写入文件',EDIT:'确认修改文件'};
    const labels:Record<string,string> = {COMMAND:'要运行的命令',PATCH:'补丁内容',WRITE:'写入内容',EDIT:'变更内容'};
    const texts:Record<string,string> = {
      COMMAND:'智能体准备在你的电脑上执行以下终端命令。',PATCH:'智能体准备对以下文件应用补丁，请确认目标路径和变更内容。',
      WRITE:'智能体准备创建或覆盖以下文件，请确认目标路径和内容。',EDIT:'智能体准备修改以下文件，请确认目标路径和变更内容。'
    };
    const destructive = deletion || !!finding && ['recursiveDelete','gitForcePush','gitResetHard','diskOverwrite','diskFormat'].includes(finding.risk);
    return {
      generatedTitle:true,generatedText:true,
      note:session && run ? pendingNote(kind,target,body,run,session) : undefined,
      title:finding?.embedded ? '确认运行脚本（含%@）' : hint ? hint.title : relaxed ? '确认访问工作区外的位置' : titles[kind],
      text:finding?.embedded ? '智能体准备运行一段复合命令或脚本，其中包含「%@」操作，请核对下方标出的触发位置后再确认。' :
        hint ? hint.text : relaxed && kind==='COMMAND' ? '智能体请求访问当前工作目录之外的路径或放宽沙箱限制。' : texts[kind],
      sandboxNote:relaxed && (!!finding || kind!=='COMMAND'),
      field:kind==='COMMAND' ? '执行目录' : '目标文件',target,label:labels[kind],preview:body,
      diff:kind==='PATCH' || kind==='EDIT',destructive,finding,
      reason:hint?.reason || (deletion ? commandText.fileDelete.reason : relaxed ? '放宽沙箱限制' : undefined),
      warning:hint?.warning || (deletion ? commandText.fileDelete.warning : !relaxed ? undefined :
        kind==='COMMAND' ? '本次命令将放宽沙箱限制运行，可访问工作区外的位置，请仔细核对完整命令后再确认。' :
          '本次操作将放宽沙箱限制，允许修改工作区外的位置，请仔细核对目标文件路径后再确认。')
    };
  }
  if (first.endsWith('将发生以下变更（− 删除，+ 新增）：') || /^Changes to .+ \(− removed, \+ added\):$/.test(first)) {
    const preview = rest.replace(/(?:仅允许本次修改。|Allow this change only\.)$/,'').trim();
    if (preview) { return {...fallback,generatedText:true,text:'智能体准备修改以下助手设置（− 删除，+ 新增）。',field:'修改项',
      target:first.replace(/^Changes to /,'').replace(/(?:将发生以下变更（− 删除，\+ 新增）：| \(− removed, \+ added\):)$/,''),label:'变更内容',preview,diff:true}; }
  }
  const folder = /^(?:工作区：|Workspace: )(.+)\n(?:删除目标：|Delete: )(.+)\n([\s\S]*)$/.exec(source);
  if (folder) {
    const warning = stripOnce(folder[3]);
    const destructive = /包含目录及其全部子项|Includes folders and their contents/.test(warning);
    const hint = destructive ? commandText.recursiveDelete : commandText.fileDelete;
    return {...fallback,destructive,generatedText:true,text:hint.text,field:'删除目标',workspace:folder[1],target:folder[2],
      reason:hint.reason,warning:warning || hint.warning,verbatimWarning:!!warning};
  }
  const file = /^永久删除桌面文件 (.+?)，(不移入废纸篓[\s\S]*)$/.exec(source) ||
    /^Permanently delete the desktop file (.+?)\. (This bypasses Trash[\s\S]*)$/.exec(source);
  if (file) return {...fallback,generatedText:true,text:'智能体准备永久删除以下桌面文件，请确认路径无误。',field:'目标文件',
    target:file[1],reason:commandText.fileDelete.reason,warning:stripOnce(file[2]),verbatimWarning:true};
  const trash = /^(?:仅本次允许 Bash 在工作区外操作，)?将 (.+?) 移入废纸篓。([\s\S]*)$/.exec(source) ||
    /^(?:Allow Bash to operate outside the workspace once and move |Move )(.+?) to Trash(?: once)?\.([\s\S]*)$/.exec(source);
  if (trash) {
    const relaxed = /^(仅本次允许 Bash|Allow Bash)/.test(source);
    const warning = stripOnce(trash[2]);
    return {...fallback,generatedText:true,text:relaxed ? '智能体请求在工作区外操作，将以下文件移入废纸篓。' : '智能体准备将以下文件移入废纸篓。',
      field:'目标文件',target:trash[1],reason:relaxed ? '放宽沙箱限制' : '移入废纸篓',
      warning:warning || '废纸篓中的同名文件可能被覆盖。',verbatimWarning:!!warning};
  }
  const host = /^(?:Codex 请求本次访问 |Codex requests access to )(.+)[。.]$/.exec(first);
  if (host) return {...fallback,text:stripOnce(rest) || first,field:'目标主机',target:host[1]};
  const cwd = /^显示工作区「(.+)」的当前目录。$/.exec(source) || /^Show the current directory for workspace “(.+)”\.$/.exec(source);
  if (cwd) return {...fallback,field:'工作区',target:cwd[1]};
  return fallback;
}

export function shownPreview(source:string,expanded:boolean):string {
  return expanded ? source : source.split('\n').slice(0,6).join('\n').slice(0,360);
}
