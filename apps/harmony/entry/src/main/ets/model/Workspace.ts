export function workspaceTeamId(owner?:string):string {
  return owner?.match(/:enterprise:([1-9][0-9]*)$/)?.[1] || '';
}
