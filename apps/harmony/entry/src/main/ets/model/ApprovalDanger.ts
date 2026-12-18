// Display-only, matching Android RemoteApprovalDanger. Parse only the redacted
// command in a native confirmation. These hints never decide authorization.
const severity = ['recursiveDelete','gitForcePush','gitResetHard','diskOverwrite','diskFormat',
  'privilegeEscalation','fileDelete','gitPush','processKill','permissionChange'] as const;
export type CommandRisk = typeof severity[number];
export interface ApprovalFinding { risk:CommandRisk; snippet:string; line:number; embedded:boolean }

const wrappers = ['sudo','command','env','exec','nohup'];
const scripts = ['node','nodejs','bun','deno','python','python2','python3','pythonw'];
const shells = ['bash','sh','dash','zsh','ksh','pwsh','powershell'];
function basename(path:string):string { return path.slice(path.lastIndexOf('/')+1); }

function ownerOnly(args:string[]):boolean {
  const values = args.filter(a=>!a.startsWith('-'));
  if (values.length<2 || !/^0?600$/.test(values[0]) ||
      args.some(a=>a==='--recursive' || a.startsWith('--reference') || /^-.*R/.test(a))) return false;
  return values.slice(1).every(path=>!/[\\/]$/.test(path) &&
    !/^\/(etc|usr|system|bin|sbin|var|library|opt|boot|root|dev|proc|sys)(\/|$)/i.test(path));
}

function commandRisk(name:string,args:string[]):CommandRisk | undefined {
  switch (name) {
    case 'rm': case 'remove-item': case 'rmdir': case 'rd':
      return args.some(a=>/^(--recursive|-recurse|\/s|-[a-z]*r[a-z]*)$/i.test(a)) ? 'recursiveDelete' : 'fileDelete';
    case 'unlink': case 'del': case 'erase': return 'fileDelete';
    case 'git': {
      let i = 0;
      while (args[i]?.startsWith('-')) i+=['-c','-C','--git-dir','--work-tree','--namespace'].includes(args[i]) ? 2 : 1;
      const options = args.slice(i+1);
      if (args[i]==='push') return options.some(a=>['-f','--force','--force-if-includes'].includes(a) ||
        a.startsWith('--force-with-lease')) ? 'gitForcePush' : 'gitPush';
      if (args[i]==='reset' && options.includes('--hard')) return 'gitResetHard';
      if (args[i]==='clean') return 'fileDelete';
      break;
    }
    case 'dd':
      if (args.some(a=>/^(\/dev\/|(if|of|bs|ibs|obs|count|seek|skip|conv|status)=)/.test(a))) return 'diskOverwrite';
      break;
    case 'kill': case 'killall': case 'pkill': case 'taskkill': case 'stop-process': return 'processKill';
    case 'chown': case 'chgrp': return 'permissionChange';
    case 'chmod': return ownerOnly(args) ? undefined : 'permissionChange';
    case 'find':
      if (args.some((a,i)=>a==='-delete' || (a==='-exec' || a==='-execdir') &&
          ['rm','unlink','rmdir'].includes(basename(args[i+1] || '')))) return 'fileDelete';
      break;
    case 'osascript': if (args.some(a=>/\bdelete\b/.test(a))) return 'fileDelete'; break;
    default: if (name==='mkfs' || name.startsWith('mkfs.')) return 'diskFormat';
  }
  return undefined;
}

function scriptRisk(interpreter:string,source:string):CommandRisk | undefined {
  const code = source.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|#[^\n]*|\/\/[^\n]*/g,' ');
  if (interpreter.startsWith('python')) {
    if (/\bshutil\.rmtree\s*\(/.test(code)) return 'recursiveDelete';
    if (/(?:\bos\.(?:remove|unlink|rmdir)|\.unlink|\.rmdir)\s*\(/.test(code)) return 'fileDelete';
    if (/\b(?:os\.)?(?:chown|chmod)\s*\(/.test(code)) return 'permissionChange';
  } else {
    if (/\.(?:rm|rmdir)(?:Sync)?\s*\(/.test(code) && /\brecursive\s*:\s*true/.test(code)) return 'recursiveDelete';
    if (/\.(?:rm|rmdir|unlink)(?:Sync)?\s*\(/.test(code)) return 'fileDelete';
    if (/\.(?:chmod|chown)(?:Sync)?\s*\(/.test(code)) return 'permissionChange';
  }
  return undefined;
}

export function approvalFinding(command:string,firstLine:number=1,depth:number=0):ApprovalFinding | undefined {
  if (depth>12) return undefined;
  let strongest:ApprovalFinding | undefined;
  let segments = 0;
  let terminator = '';
  let interpreter = '';
  const record = (risk:CommandRisk|undefined,snippet:string,line:number,embedded:boolean):void => {
    if (risk && (!strongest || severity.indexOf(risk)<severity.indexOf(strongest.risk))) {
      strongest = {risk,snippet,line,embedded};
    }
  };
  const nested = (name:string,source:string,line:number):void => {
    if (scripts.includes(name)) record(scriptRisk(name,source),source.trim(),line,true);
    if (shells.includes(name)) {
      const found = approvalFinding(source,line,depth+1);
      if (found) record(found.risk,found.snippet,found.line,true);
    }
  };
  const lines = command.split('\n');
  for (let i=0;i<lines.length;i++) {
    const line = lines[i];
    const number = firstLine+i;
    if (terminator) {
      if (line.trim()===terminator) terminator = '';
      else nested(interpreter,line,number);
      continue;
    }
    let words:string[] = [];
    let start = 0;
    const segment = (end:number):void => {
      if (!words.length) return;
      segments++;
      const raw = line.slice(start,end).trim();
      const index = words.findIndex(w=>!wrappers.includes(basename(w)) && !w.startsWith('-') && !/^[a-zA-Z_]\w*=/.test(w));
      const name = index<0 ? '' : basename(words[index]).toLowerCase();
      const args = index<0 ? [] : words.slice(index+1);
      if (words.slice(0,index<0 ? words.length : index).some(w=>basename(w)==='sudo'))
        record('privilegeEscalation',raw,number,depth>0);
      words = [];
      const marker = /<<-?\s*['"]?(\w+)['"]?/.exec(raw);
      if (marker) { terminator = marker[1]; interpreter = name; }
      const flag = args.findIndex(a=>['-c','-e','--eval','-Command'].includes(a));
      if (flag>=0 && args[flag+1]) nested(name,args[flag+1],number);
      record(commandRisk(name,args),raw,number,depth>0);
    };
    const tokens = /'[^']*'|"(?:\\.|[^"\\])*"|\\.|[;&|]+|#[^\n]*|[^\s'"#;&|\\]+/g;
    let match:RegExpExecArray|null;
    while ((match=tokens.exec(line))!==null) {
      const word = match[0];
      if (word.startsWith('#')) { segment(match.index); break; }
      if (/^[;&|]/.test(word)) { segment(match.index); continue; }
      if (!words.length) start = match.index;
      if (!word.startsWith("'")) {
        const substitution = /\$\(([^()]*)\)/g;
        let part:RegExpExecArray|null;
        while ((part=substitution.exec(word))!==null) nested('sh',part[1],number);
      }
      words.push(word.replace(/^"(.*)"$/,'$1').replace(/^'(.*)'$/,'$1'));
    }
    segment(line.length);
  }
  if (strongest && segments>1) strongest.embedded = true;
  return strongest;
}
