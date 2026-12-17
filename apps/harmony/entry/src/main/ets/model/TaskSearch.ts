export interface SearchableTask { id: string; title: string; agentName?: string; updatedAt?: string }

// Kotlin's ignoreCase comparison folds one character at a time and preserves source offsets.
function searchFold(value:string):string {
  return Array.from(value).map(character => {
    const upper = character.toUpperCase();
    const single = upper.length === character.length ? upper : character;
    if (single === 'İ') return 'i';
    const lower = single.toLowerCase();
    return lower.length === character.length ? lower : character;
  }).join('');
}

interface DatedTask { id:string; updatedAt?:string; cloud?:boolean }
function newestFirst(a:DatedTask,b:DatedTask):number {
  const left = Date.parse(a.updatedAt || ''), right = Date.parse(b.updatedAt || '');
  if (Number.isFinite(left) && Number.isFinite(right)) {
    if (left !== right) return right-left;
    // Date.parse keeps milliseconds. Android's Instant also compares the remaining six digits.
    const nanos = (date:string):number => Number((/\.(\d{1,9})(?:Z|[+-]\d{2}:\d{2})$/i.exec(date)?.[1] || '').padEnd(9,'0'));
    const delta = nanos(b.updatedAt || '')-nanos(a.updatedAt || '');
    if (delta) return delta;
  } else if (Number.isFinite(left) !== Number.isFinite(right)) return Number.isFinite(left) ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  return Number(!!a.cloud)-Number(!!b.cloud);
}

export function mergeSearchResults<T extends SearchableTask>(desktop:T[],cloud:T[],query:string):T[] {
  const tokens = searchFold(query.trim()).split(/\s+/).filter(Boolean);
  const unique = new Map<string,T>();
  for (const item of cloud) {
    const key = 'cloud/'+item.id;
    const title = searchFold(item.title);
    if (!unique.has(key) && tokens.every(t => title.includes(t))) unique.set(key,item);
  }
  for (const item of desktop) {
    const key = 'desktop/'+item.id;
    if (!unique.has(key)) unique.set(key,item);
  }
  return Array.from(unique.values()).sort(newestFirst);
}

export function searchTasks<T extends SearchableTask>(tasks: T[], query: string): T[] {
  const compareText = (left:string,right:string):number => left < right ? -1 : left > right ? 1 : 0;
  const recent = tasks.slice().sort((a,b) => compareText(b.updatedAt ?? '',a.updatedAt ?? '') || compareText(a.id,b.id));
  const tokens = searchFold(query.trim()).split(/\s+/).filter((x:string) => !!x);
  const titles = tokens.length ? recent.filter(task => tokens.every(t => searchFold(task.title).includes(t))).slice(0,100) : recent.slice(0,100);
  const agents = tokens.length ? recent.slice(0,100).filter(task => tokens.every(t =>
    searchFold(task.title).includes(t) || searchFold(task.agentName ?? '').includes(t))) : [];
  const selected = new Map<string,T>();
  for (const item of titles.concat(agents)) {
    if (!selected.has(item.id)) selected.set(item.id,item);
  }
  // Android applies its unified timeline ordering after selecting the two bounded result sets.
  return Array.from(selected.values()).sort(newestFirst);
}

export interface TitlePart { text: string; match: boolean }
export function highlightTitle(title: string, query: string): TitlePart[] {
  const words = searchFold(query.trim()).split(/\s+/).filter((word: string) => !!word);
  const lower = searchFold(title);
  const marked = new Set<number>();
  for (const word of words) {
    let pos = lower.indexOf(word);
    while (pos !== -1) {
      for (let i = pos; i < pos + word.length; i++) { marked.add(i); }
      pos = lower.indexOf(word,pos + word.length);
    }
  }
  const parts: TitlePart[] = [];
  let start = 0;
  for (let end = 1; end <= title.length; end++) {
    if (end === title.length || marked.has(end) !== marked.has(start)) {
      parts.push({text:title.slice(start,end),match:marked.has(start)});
      start = end;
    }
  }
  return parts;
}

export function searchSubtitle(device?:string,agentId?:string,agentName?:string,mainLabel:string = '主 Agent'):string {
  const raw = device?.trim() || '';
  const host = raw.length > 6 && raw.toLowerCase().endsWith('.local') ? raw.slice(0,-6).trim() || raw : raw;
  const id = agentId?.trim() || 'main';
  const name = agentName?.trim() || '';
  const main = ['','main','lobster','lobsterai','lobster ai','主 agent','主agent','主助手','main agent','primary agent','default agent'];
  const agent = agentName == null ? '' : id === 'main' && main.includes(name.toLowerCase()) ? mainLabel : name || id;
  return [host,agent].filter(value => !!value).join(' · ');
}

export function blockingSearchError(desktop:boolean,cloud:boolean,desktopFailed:boolean,cloudFailed:boolean):string {
  if ((!desktop || !desktopFailed) && (!cloud || !cloudFailed)) return '';
  if ((desktop && !desktopFailed) || (cloud && !cloudFailed)) return '';
  return desktop && desktopFailed ? '本地任务读取失败，请重试' : '任务同步失败';
}
