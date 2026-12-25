export function workspaceTeamId(owner?:string):string {
  return owner?.match(/:enterprise:([1-9][0-9]*)$/)?.[1] || '';
}

export const teamProfilePath = '/api/user/profile';
export const personalProfilePath = '/api/user/profile-summary';

export function workspaceProfilePath(teamId:string):string {
  return teamId ? teamProfilePath : personalProfilePath;
}

export function teamQuotaFraction(remaining:number|string,limit:number|string):number {
  const total = Number(limit);
  const available = Number(remaining);
  if (!Number.isFinite(available) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(1,Math.max(0,available / total));
}

export function teamCredits(value:number|string):string {
  if (value === null || !String(value).trim() || !Number.isFinite(Number(value))) {
    throw new Error('Invalid member quota');
  }
  return Math.max(0,Number(value)).toLocaleString('en-US',{maximumFractionDigits:2});
}
