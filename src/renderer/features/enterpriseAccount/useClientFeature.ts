import { useSelector } from 'react-redux';

import type { ClientFeature } from '../../../shared/enterpriseAccount/clientFeatures';
import type { RootState } from '../../store';

export { ClientFeature } from '../../../shared/enterpriseAccount/clientFeatures';

// Hide links to managed pages without suppressing the tools used in a conversation.
export function useClientFeature(feature: ClientFeature): boolean {
  return useSelector((state: RootState) => !state.auth.isLoggedIn
    || !state.enterpriseAccount.context?.clientFeaturePolicy?.hiddenKeys.includes(feature));
}
