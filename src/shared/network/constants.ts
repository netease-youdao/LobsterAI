export const NetworkIpcChannel = { StatusChange: 'network:status-change' } as const;
export type NetworkIpcChannel = typeof NetworkIpcChannel[keyof typeof NetworkIpcChannel];

export const NetworkStatus = { Online: 'online', Offline: 'offline' } as const;
export type NetworkStatus = typeof NetworkStatus[keyof typeof NetworkStatus];
