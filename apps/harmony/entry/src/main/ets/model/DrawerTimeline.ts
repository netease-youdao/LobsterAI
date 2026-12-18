export const drawerPageSize = 25;
export interface DatedTask { id: string; updatedAt?: string; runStatus?: string; cloud?:boolean }
export interface DrawerSection<T> { label: string; items: T[] }
export interface DrawerPage<T> { sections: DrawerSection<T>[]; more: boolean }

const labels = ['今天','昨天','2–7 天前','更早'];
export const executingStatuses = ['starting','queued','running','cancelling','reconciling'];
export const attentionStatuses = ['waiting_user','waiting_approval','waiting_local','waiting_input'];

export interface DrawerSources { cloud:boolean; desktop:boolean }

function oldestTime(rows:DatedTask[]):number {
  let oldest = NaN;
  for (const row of rows) {
    const time = Date.parse(row.updatedAt || '');
    if (Number.isFinite(time) && (!Number.isFinite(oldest) || time < oldest)) oldest = time;
  }
  return oldest;
}

export function chronologicalDrawerRows<T extends DatedTask>(cloud:T[],desktop:T[],cloudMore:boolean,desktopMore:boolean):T[] {
  const cloudTail = cloudMore ? oldestTime(cloud) : NaN;
  const desktopTail = desktopMore ? oldestTime(desktop) : NaN;
  return desktop.concat(cloud).filter(row => {
    const otherTail = row.cloud ? desktopTail : cloudTail;
    if (!Number.isFinite(otherTail)) return true;
    const time = Date.parse(row.updatedAt || '');
    if (Number.isFinite(time)) return time >= otherTail;
    const status = row.runStatus || '';
    return executingStatuses.includes(status) || attentionStatuses.includes(status);
  });
}

export function nextDrawerPages(cloudMore:boolean,cloudRows:DatedTask[],desktopMore:boolean,desktopRows:DatedTask[]):DrawerSources {
  if (cloudMore && desktopMore) {
    const cloud = oldestTime(cloudRows), desktop = oldestTime(desktopRows);
    if (Math.abs(cloud-desktop)>86400000) return {cloud:cloud>desktop,desktop:desktop>cloud};
  }
  return {cloud:cloudMore,desktop:desktopMore};
}

function localDay(time: Date): number {
  return Date.UTC(time.getFullYear(),time.getMonth(),time.getDate()) / 86400000;
}

export function drawerPage<T extends DatedTask>(tasks: T[], limit: number, now: Date, key:(row:T)=>string = (row:T) => row.id): DrawerPage<T> {
  const today = localDay(now);
  const sections = labels.map((label: string): DrawerSection<T> => ({label:label,items:[]}));
  const ids = new Set<string>();
  const ordered = tasks.map((task: T) => ({task:task,time:Date.parse(task.updatedAt ?? '')}));
  ordered.sort((a,b) => {
    const byTime = (Number.isFinite(b.time) ? b.time : -Infinity) - (Number.isFinite(a.time) ? a.time : -Infinity);
    if (byTime) return byTime;
    if (a.task.id !== b.task.id) return a.task.id < b.task.id ? 1 : -1;
    return Number(!!a.task.cloud) - Number(!!b.task.cloud);
  });
  for (const row of ordered) {
    if (ids.has(key(row.task))) { continue; }
    if (ids.size >= limit) { return {sections:sections.filter(s => s.items.length > 0),more:true}; }
    ids.add(key(row.task));
    const days = Number.isFinite(row.time) ? today - localDay(new Date(row.time)) :
      (executingStatuses.includes(row.task.runStatus ?? '') || attentionStatuses.includes(row.task.runStatus ?? '')) ? 0 : Infinity;
    sections[days <= 0 ? 0 : days === 1 ? 1 : days <= 7 ? 2 : 3].items.push(row.task);
  }
  return {sections:sections.filter(s => s.items.length > 0),more:false};
}

export function sessionTimeLabel(value?: string, now: Date = new Date()): string {
  const date = new Date(value ?? '');
  if (!Number.isFinite(date.getTime())) { return '时间未知'; }
  const two = (n: number): string => String(n).padStart(2,'0');
  const year = date.getFullYear() === now.getFullYear() ? '' : date.getFullYear() + '/';
  return year + two(date.getMonth()+1) + '/' + two(date.getDate()) + ' ' + two(date.getHours()) + ':' + two(date.getMinutes());
}
