import { afterEach, describe, expect, test } from 'vitest';

import { getLanguage, lookupTranslation, setLanguage, t } from './i18n';

describe('main i18n lookupTranslation', () => {
  const initialLanguage = getLanguage();

  afterEach(() => {
    setLanguage(initialLanguage);
  });

  test('returns translated copy for known keys in the active language', () => {
    setLanguage('zh');
    expect(lookupTranslation('coworkErrorOAuthInvalid')).toBe(t('coworkErrorOAuthInvalid'));

    setLanguage('en');
    expect(lookupTranslation('coworkErrorOAuthInvalid')).toBe(t('coworkErrorOAuthInvalid'));
    expect(lookupTranslation('coworkErrorOAuthInvalid')).toContain('OAuth');
  });

  test('returns undefined for missing or prototype keys instead of echoing the raw key', () => {
    expect(lookupTranslation('nonExistentTranslationKey')).toBeUndefined();
    expect(lookupTranslation('toString')).toBeUndefined();
    expect(lookupTranslation('constructor')).toBeUndefined();
    expect(t('nonExistentTranslationKey')).toBe('nonExistentTranslationKey');
  });
});
