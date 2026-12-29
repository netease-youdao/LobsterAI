import { resolveTranscriptView } from '@shared/dshEngine/transcriptView';
import { useSyncExternalStore } from 'react';

import { configService, ConfigServiceEvent } from '@/services/config';

function subscribe(notify: () => void) {
  window.addEventListener(ConfigServiceEvent.Updated, notify);
  return () => window.removeEventListener(ConfigServiceEvent.Updated, notify);
}

const getView = () => resolveTranscriptView(configService.getConfig().transcriptView);

export function useTranscriptView() {
  return useSyncExternalStore(subscribe, getView, getView);
}
