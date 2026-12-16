import { useTestServiceOrigin } from '../model/ServiceEnvironment';
import { AccountService } from './AccountService';

export let accountService: AccountService = {
  unavailableMessage: '开源版本暂不提供账号登录能力。'
};

export function useAccountService(service: AccountService): void {
  useTestServiceOrigin(service.testServiceOrigin);
  accountService = service;
}
