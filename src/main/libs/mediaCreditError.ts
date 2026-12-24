import { MediaErrorCode } from '../../shared/media/constants';
import { getLanguage, t } from '../i18n';

function isCreditAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function mediaCreditErrorMessage(body: {
  code: number;
  data?: Record<string, unknown> | null;
}): string | undefined {
  if (body.code !== MediaErrorCode.InsufficientCredits) return undefined;

  // Older servers return no breakdown. A cached balance may already be out of date.
  const { requiredCredits, availableCredits, shortfallCredits } = body.data ?? {};
  if (!isCreditAmount(requiredCredits) || !isCreditAmount(availableCredits) || !isCreditAmount(shortfallCredits)
    || requiredCredits <= availableCredits || shortfallCredits === 0) {
    return t('mediaInsufficientCredits');
  }

  const format = new Intl.NumberFormat(getLanguage(), { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  return t('mediaInsufficientCreditsDetails', {
    required: format.format(requiredCredits),
    available: format.format(availableCredits),
    shortfall: format.format(shortfallCredits),
  });
}
