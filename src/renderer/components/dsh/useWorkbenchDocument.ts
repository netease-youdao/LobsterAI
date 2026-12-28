import { useEffect } from 'react';

import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

export function useWorkbenchDocument(
  viewId: string | undefined,
  open: (path: string) => Promise<boolean>,
  notify: (message: string) => void,
) {
  useEffect(() => {
    if (!viewId) return;
    return dshHostService.workbench.onPreviewInteraction(async (id, value) => {
      if (id !== viewId || !('documentPath' in value)) return;
      if (!value.documentPath || !await open(value.documentPath).catch(() => false)) {
        notify(i18nService.t('openFileFailed'));
      }
    });
  }, [viewId, open, notify]);
}
