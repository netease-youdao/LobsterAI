export interface ManualCompactionRequest {
  requestId: string;
  startedAt: number;
}

export interface ContextMaintenanceEvent {
  sessionId: string;
  active: boolean;
  manualRequest?: ManualCompactionRequest;
}
