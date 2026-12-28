import { PdfReadingTheme } from '@shared/pdf/constants';
import React from 'react';

import { i18nService } from '@/services/i18n';

const t = (key: string) => i18nService.t(key);

interface PdfReadingModeViewProps {
  markdown: string | null;
  loading: boolean;
  fontSizePx: number;
  serif: boolean;
  readingTheme: PdfReadingTheme;
  onChangeFontSize: (px: number) => void;
  onToggleSerif: () => void;
  onExit: () => void;
}

export const PdfReadingModeView: React.FC<PdfReadingModeViewProps> = ({
  markdown,
  loading,
  fontSizePx,
  serif,
  readingTheme,
  onChangeFontSize,
  onToggleSerif,
  onExit,
}) => {
  const surfaceStyle = readingTheme === PdfReadingTheme.Dark
    ? 'bg-[#16171a] text-[#e5e5ea]'
    : readingTheme === PdfReadingTheme.Sepia
      ? 'bg-[#f4eee0] text-[#2f2920]'
      : 'bg-[#fafafa] text-[#1c1c1e] dark:bg-[#18181b] dark:text-[#ececef]';

  const blocks = (markdown ?? '').split(/\n{2,}/).filter(b => b.trim().length > 0);

  return (
    <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${surfaceStyle}`}>
      {/* Quiet Aa typography bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4 py-1.5 text-xs">
        <span className="font-medium opacity-75">{t('pdfReadingMode')}</span>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-full border border-border/70 px-1.5 py-0.5">
            <button
              type="button"
              onClick={() => onChangeFontSize(Math.max(13, fontSizePx - 1))}
              className="rounded-full px-1.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/10"
            >
              A−
            </button>
            <span className="min-w-[32px] text-center text-[11px] tabular-nums opacity-75">{fontSizePx}</span>
            <button
              type="button"
              onClick={() => onChangeFontSize(Math.min(24, fontSizePx + 1))}
              className="rounded-full px-1.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/10"
            >
              A+
            </button>
          </div>
          <button
            type="button"
            onClick={onToggleSerif}
            className="rounded-full border border-border/70 px-2.5 py-0.5 text-[11px] hover:bg-black/5 dark:hover:bg-white/10"
          >
            {serif ? t('pdfReadingFontSerif') : t('pdfReadingFontSans')}
          </button>
          <button
            type="button"
            onClick={onExit}
            className="dl-btn-primary rounded-full px-2.5 py-0.5 text-[11px] font-medium"
          >
            {t('pdfReadingModeExit')}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-8">
        {loading ? (
          <div className="py-20 text-center text-sm opacity-60">{t('pdfReadingModeLoading')}</div>
        ) : (
          <article
            className="mx-auto max-w-[680px] space-y-4 leading-relaxed"
            style={{
              fontSize: `${fontSizePx}px`,
              fontFamily: serif
                ? 'Georgia, "Songti SC", "Noto Serif SC", serif'
                : '-apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif',
            }}
          >
            {blocks.map((block, idx) => {
              const trimmed = block.trim();
              if (trimmed.startsWith('# ')) {
                return <h1 key={idx} className="pt-2 text-[1.45em] font-bold leading-snug">{trimmed.slice(2)}</h1>;
              }
              if (trimmed.startsWith('## ')) {
                return <h2 key={idx} className="pt-2 text-[1.22em] font-semibold leading-snug">{trimmed.slice(3)}</h2>;
              }
              if (trimmed.startsWith('### ')) {
                return <h3 key={idx} className="pt-1 text-[1.08em] font-semibold">{trimmed.slice(4)}</h3>;
              }
              return (
                <p key={idx} className="whitespace-pre-wrap">
                  {trimmed}
                </p>
              );
            })}
          </article>
        )}
      </div>
    </div>
  );
};
