export const cliConnectorIds = ['connector-wecom', 'connector-feishu', 'connector-dingtalk', 'baidu-drive'] as const;
export type CliConnectorId = typeof cliConnectorIds[number];

export const CliConnectStage = {
  Preparing: 0,
  Downloading: 1,
  Installing: 2,
  Authorizing: 3,
  Finishing: 4,
} as const;
export type CliConnectStage = typeof CliConnectStage[keyof typeof CliConnectStage];

export interface CliConnectProgress {
  id: CliConnectorId;
  stage: CliConnectStage;
}

export function isCliConnectorId(id: unknown): id is CliConnectorId {
  return cliConnectorIds.some(supported => supported === id);
}
