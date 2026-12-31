import type { DesktopStopTarget } from '../cowork/desktopStop';
import type { ClientFeaturePolicy } from './clientFeatures';
import type {
  EnterpriseMemberRole,
  EnterpriseQuotaReason,
  EnterpriseQuotaRequestType,
} from './constants';
import type { McpPolicy, TeamMcpInstall } from './mcpPolicy';
import type { SkillPolicy, TeamInstall } from './skillPolicy';

export interface EnterpriseAccountPermissions {
  manageEnterprise: boolean;
  adjustMemberQuota: boolean;
  rechargeEnterprise: boolean;
}

export interface EnterpriseMemberQuota {
  limit: number;
  used: number;
  reserved?: number;
  remaining: number;
  refreshCycle?: 'natural_month' | 'natural_week';
  periodStart?: string;
  periodEndExclusive?: string;
}

export interface EnterpriseCreditPool {
  total: number;
  used: number;
  remaining: number;
}

export interface EnterpriseAccountContext {
  clientFeaturePolicy?: ClientFeaturePolicy;
  mcpPolicy?: McpPolicy;
  mcpInstalls?: TeamMcpInstall[];
  skillPolicy?: SkillPolicy;
  teamInstalls?: TeamInstall[];
  accountMode: 'enterprise';
  enterpriseId: number;
  memberId: number;
  enterpriseName: string;
  role: EnterpriseMemberRole;
  permissions: EnterpriseAccountPermissions;
  memberQuota: EnterpriseMemberQuota;
  enterprisePool: EnterpriseCreditPool;
  quotaStatus: {
    available: boolean;
    reason: EnterpriseQuotaReason | null;
    errorCode: number | null;
  };
}

export interface EnterpriseQuotaErrorDetails {
  code: number;
  reason: EnterpriseQuotaReason;
}

export interface EnterpriseAccountContextResult {
  success: boolean;
  context: EnterpriseAccountContext | null;
  error?: string;
}

export interface AccountSwitchSession {
  sessionId: string;
  target: DesktopStopTarget;
}

export type AccountSwitchRequest = { browser: true } | { browser: false; enterpriseId: number | null };

export type AccountSwitchTicket =
  | { success: true; code: string }
  | { success: false; unavailable?: boolean };

export interface EnterpriseAccountIdentity {
  memberName?: string;
  enterpriseId: number;
  enterpriseName: string;
  role: EnterpriseMemberRole;
}

export interface EnterpriseAccountIdentitiesResult {
  success: boolean;
  identities: EnterpriseAccountIdentity[];
  error?: string;
}

export interface EnterpriseQuotaRequestResult {
  success: boolean;
  requestId?: number;
  requestType?: EnterpriseQuotaRequestType;
  status?: 'pending';
  created?: boolean;
  error?: string;
}
