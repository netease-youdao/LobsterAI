import { t } from '../i18n';

/** Issued only by session preparation, before the new request can be submitted. */
export class ScheduledConversationBusy extends Error {
  constructor(readonly sessionId: string) {
    super(t('scheduledConversationBusy'));
  }
}
