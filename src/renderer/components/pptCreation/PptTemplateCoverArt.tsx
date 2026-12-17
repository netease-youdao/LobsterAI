import React, { useId } from 'react';

import {
  resolveTemplateCoverStyle,
  TemplateCoverLayout,
  TemplateCoverSize,
  type TemplateCoverTone,
} from './templateCoverModel';

const TONE_ACCENT_CLASS: Record<TemplateCoverTone, string> = {
  coral: 'text-[#E05A47] dark:text-[#FA7B69]',
  cobalt: 'text-[#3B6EE8] dark:text-[#6C9BFF]',
  teal: 'text-[#1B9A88] dark:text-[#44C7B3]',
  amber: 'text-[#D47F24] dark:text-[#F4B158]',
  violet: 'text-[#7A5AF8] dark:text-[#A98BFA]',
};

const SHEET_W = 106;
const SHEET_H = 58;
const SHEET_X = 27;

interface PptTemplateCoverArtProps {
  seed?: string;
  pages?: number;
  size?: TemplateCoverSize;
  className?: string;
}

function CardSlideContent({ layout, mediaClipId }: { layout: TemplateCoverLayout; mediaClipId: string }) {
  if (layout === TemplateCoverLayout.Metrics) {
    return (
      <>
        <rect x={10} y={10.5} width={3} height={10.5} rx={1.5} fill="currentColor" />
        <rect x={16} y={10.8} width={34} height={3.8} rx={1.4} className="fill-slate-800/85 dark:fill-white/90" />
        <rect x={16} y={17} width={22} height={2} rx={1} className="fill-slate-500/40 dark:fill-white/30" />
        <rect x={80} y={11.8} width={16} height={4.4} rx={2.2} fill="currentColor" fillOpacity={0.14} />
        <rect x={84} y={13.2} width={8} height={1.6} rx={0.8} fill="currentColor" fillOpacity={0.75} />
        <line x1={10} y1={26} x2={96} y2={26} strokeWidth={0.6} className="stroke-slate-900/[0.07] dark:stroke-white/[0.08]" />
        <rect x={10} y={31} width={34} height={18} rx={2.8} className="fill-slate-900/[0.035] dark:fill-white/[0.055]" />
        <rect x={15} y={35.8} width={17} height={4.6} rx={1.4} fill="currentColor" />
        <rect x={15} y={42.8} width={22} height={2} rx={1} className="fill-slate-500/35 dark:fill-white/28" />
        <line x1={52} y1={49} x2={96} y2={49} strokeWidth={0.6} className="stroke-slate-900/[0.09] dark:stroke-white/[0.12]" />
        <rect x={54} y={41.2} width={7.5} height={7.4} rx={1.5} fill="currentColor" fillOpacity={0.22} />
        <rect x={65.2} y={36.6} width={7.5} height={12} rx={1.5} fill="currentColor" fillOpacity={0.38} />
        <rect x={76.4} y={33.4} width={7.5} height={15.2} rx={1.5} fill="currentColor" fillOpacity={0.58} />
        <rect x={87.6} y={29.6} width={7.5} height={19} rx={1.5} fill="currentColor" fillOpacity={0.94} />
      </>
    );
  }

  if (layout === TemplateCoverLayout.Split) {
    return (
      <>
        <rect x={0} y={0} width={32} height={SHEET_H} fill="currentColor" fillOpacity={0.22} className="opacity-[0.62] dark:opacity-100" />
        <circle cx={16} cy={24.5} r={11} fill="none" stroke="currentColor" strokeOpacity={0.24} strokeWidth={0.7} />
        <circle cx={16} cy={24.5} r={6.4} fill="currentColor" fillOpacity={0.88} />
        <rect x={10} y={44} width={12} height={2} rx={1} fill="currentColor" fillOpacity={0.42} />
        <line x1={32} y1={0} x2={32} y2={SHEET_H} stroke="currentColor" strokeOpacity={0.18} strokeWidth={0.6} />
        <rect x={42} y={13} width={14} height={2.6} rx={1.3} fill="currentColor" />
        <rect x={42} y={20.2} width={48} height={4.2} rx={1.4} className="fill-slate-800/85 dark:fill-white/90" />
        <rect x={42} y={26.8} width={34} height={4.2} rx={1.4} className="fill-slate-800/85 dark:fill-white/90" />
        <rect x={42} y={35.2} width={42} height={2} rx={1} className="fill-slate-500/38 dark:fill-white/30" />
        <rect x={42} y={39.4} width={29} height={2} rx={1} className="fill-slate-500/28 dark:fill-white/20" />
        <rect x={42} y={45.6} width={18} height={3.2} rx={1.6} fill="currentColor" fillOpacity={0.2} />
      </>
    );
  }

  return (
    <>
      <rect x={10} y={13} width={14} height={2.6} rx={1.3} fill="currentColor" />
      <rect x={10} y={20.2} width={36} height={4.2} rx={1.4} className="fill-slate-800/85 dark:fill-white/90" />
      <rect x={10} y={26.8} width={25} height={4.2} rx={1.4} className="fill-slate-800/85 dark:fill-white/90" />
      <rect x={10} y={35} width={31} height={2} rx={1} className="fill-slate-500/40 dark:fill-white/30" />
      <circle cx={11.5} cy={46} r={1.5} fill="currentColor" fillOpacity={0.78} />
      <rect x={15.5} y={45.1} width={19} height={1.8} rx={0.9} className="fill-slate-400/38 dark:fill-white/20" />
      <g clipPath={`url(#${mediaClipId})`}>
        <rect x={56} y={9} width={41} height={40} rx={3.5} fill="currentColor" fillOpacity={0.12} />
        <circle cx={84} cy={20.5} r={5.4} fill="currentColor" fillOpacity={0.86} />
        <path
          d="M56 39.5 C64 31.5 73 31.5 80.5 36.5 C86.5 40.5 92 38.5 97 34.5 V49 H56 Z"
          fill="currentColor"
          fillOpacity={0.28}
        />
        <path
          d="M56 44.2 C66 38.6 78 40.2 97 45.2 V49 H56 Z"
          fill="currentColor"
          fillOpacity={0.48}
        />
      </g>
      <rect
        x={56.3}
        y={9.3}
        width={40.4}
        height={39.4}
        rx={3.2}
        fill="none"
        stroke="currentColor"
        strokeOpacity={0.2}
        strokeWidth={0.6}
      />
    </>
  );
}

/**
 * Theme-adaptive miniature slide deck illustration used when a personal PPTX template's cover is
 * loading, has no visible slide content, or appears in compact thumbnails and fallback states.
 */
const PptTemplateCoverArt: React.FC<PptTemplateCoverArtProps> = ({
  seed,
  pages,
  size = TemplateCoverSize.Card,
  className = '',
}) => {
  const uid = useId().replace(/:/g, '');
  const { tone, layout } = resolveTemplateCoverStyle(seed);
  const accentClass = TONE_ACCENT_CLASS[tone];

  if (size === TemplateCoverSize.Pill) {
    const glowId = `ppt-pill-glow-${uid}`;
    return (
      <svg
        viewBox="0 0 32 20"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
        data-ppt-cover-art={TemplateCoverSize.Pill}
        data-ppt-cover-tone={tone}
        className={`block h-full w-full ${accentClass}${className ? ` ${className}` : ''}`}
      >
        <defs>
          <radialGradient id={glowId} cx="88%" cy="18%" r="85%">
            <stop offset="0%" stopColor="currentColor" stopOpacity={0.28} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
          </radialGradient>
        </defs>
        <rect
          width={32}
          height={20}
          className="fill-white dark:fill-[color-mix(in_srgb,var(--lobster-surface-raised)_90%,white)]"
        />
        <rect width={32} height={20} fill={`url(#${glowId})`} />
        <rect x={4} y={5} width={6} height={2} rx={1} fill="currentColor" />
        <rect x={4} y={9} width={11} height={2.2} rx={0.9} className="fill-slate-800/80 dark:fill-white/88" />
        <rect x={4} y={13} width={8} height={1.6} rx={0.8} className="fill-slate-500/35 dark:fill-white/30" />
        <rect x={19} y={4.5} width={9} height={11} rx={2} fill="currentColor" fillOpacity={0.2} />
        <circle cx={24.2} cy={8.4} r={1.8} fill="currentColor" fillOpacity={0.9} />
      </svg>
    );
  }

  if (size === TemplateCoverSize.Compact) {
    const glowId = `ppt-cmp-glow-${uid}`;
    return (
      <svg
        viewBox="0 0 64 36"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
        data-ppt-cover-art={TemplateCoverSize.Compact}
        data-ppt-cover-tone={tone}
        className={`block h-full w-full ${accentClass}${className ? ` ${className}` : ''}`}
      >
        <defs>
          <radialGradient id={glowId} cx="86%" cy="18%" r="78%">
            <stop offset="0%" stopColor="currentColor" stopOpacity={0.24} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
          </radialGradient>
        </defs>
        <rect
          width={64}
          height={36}
          className="fill-white dark:fill-[color-mix(in_srgb,var(--lobster-surface-raised)_90%,white)]"
        />
        <rect width={64} height={36} fill={`url(#${glowId})`} />
        {layout === TemplateCoverLayout.Split ? (
          <>
            <rect x={0} y={0} width={19} height={36} fill="currentColor" fillOpacity={0.16} />
            <circle cx={9.5} cy={18} r={4.2} fill="currentColor" fillOpacity={0.9} />
            <rect x={25} y={9.5} width={10} height={2.2} rx={1.1} fill="currentColor" />
            <rect x={25} y={15} width={29} height={3.2} rx={1.2} className="fill-slate-800/80 dark:fill-white/88" />
            <rect x={25} y={20.5} width={20} height={3.2} rx={1.2} className="fill-slate-800/80 dark:fill-white/88" />
            <rect x={25} y={26.5} width={24} height={1.8} rx={0.9} className="fill-slate-500/35 dark:fill-white/28" />
          </>
        ) : layout === TemplateCoverLayout.Metrics ? (
          <>
            <rect x={6.5} y={6.5} width={2.4} height={7} rx={1.2} fill="currentColor" />
            <rect x={11.5} y={7} width={22} height={2.8} rx={1.1} className="fill-slate-800/80 dark:fill-white/88" />
            <rect x={11.5} y={11.5} width={14} height={1.6} rx={0.8} className="fill-slate-500/35 dark:fill-white/28" />
            <rect x={6.5} y={19.5} width={20} height={10} rx={2} className="fill-slate-900/[0.04] dark:fill-white/[0.06]" />
            <rect x={10} y={23} width={11} height={3} rx={1} fill="currentColor" />
            <rect x={31.5} y={24} width={4.8} height={5.5} rx={1.1} fill="currentColor" fillOpacity={0.28} />
            <rect x={38.5} y={21} width={4.8} height={8.5} rx={1.1} fill="currentColor" fillOpacity={0.48} />
            <rect x={45.5} y={18.5} width={4.8} height={11} rx={1.1} fill="currentColor" fillOpacity={0.7} />
            <rect x={52.5} y={15.5} width={4.8} height={14} rx={1.1} fill="currentColor" />
          </>
        ) : (
          <>
            <rect x={6.5} y={8} width={10} height={2.2} rx={1.1} fill="currentColor" />
            <rect x={6.5} y={13.5} width={22} height={3.2} rx={1.2} className="fill-slate-800/80 dark:fill-white/88" />
            <rect x={6.5} y={19} width={15} height={3.2} rx={1.2} className="fill-slate-800/80 dark:fill-white/88" />
            <rect x={6.5} y={25.2} width={19} height={1.8} rx={0.9} className="fill-slate-500/35 dark:fill-white/28" />
            <clipPath id={`ppt-cmp-media-${uid}`}>
              <rect x={35} y={6.5} width={22.5} height={23} rx={2.5} />
            </clipPath>
            <g clipPath={`url(#ppt-cmp-media-${uid})`}>
              <rect x={35} y={6.5} width={22.5} height={23} rx={2.5} fill="currentColor" fillOpacity={0.14} />
              <circle cx={49.8} cy={13.5} r={3.2} fill="currentColor" fillOpacity={0.88} />
              <path d="M35 24 C40 20 46 20 51 23 C54 24.8 56 24 57.5 22.8 V29.5 H35 Z" fill="currentColor" fillOpacity={0.36} />
            </g>
          </>
        )}
      </svg>
    );
  }

  const isDeck = (pages ?? 0) > 1;
  const sheetY = isDeck ? 18.5 : 16;
  const glowTopId = `ppt-glow-t-${uid}`;
  const glowBottomId = `ppt-glow-b-${uid}`;
  const sheenId = `ppt-sheen-${uid}`;
  const sheetClipId = `ppt-sheet-${uid}`;
  const mediaClipId = `ppt-media-${uid}`;

  return (
    <svg
      viewBox="0 0 160 90"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      data-ppt-cover-art={TemplateCoverSize.Card}
      data-ppt-cover-tone={tone}
      data-ppt-cover-layout={layout}
      className={`block h-full w-full ${accentClass}${className ? ` ${className}` : ''}`}
    >
      <defs>
        <radialGradient id={glowTopId} cx="84%" cy="18%" r="68%">
          <stop offset="0%" stopColor="currentColor" stopOpacity={0.2} />
          <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
        </radialGradient>
        <radialGradient id={glowBottomId} cx="14%" cy="92%" r="54%">
          <stop offset="0%" stopColor="currentColor" stopOpacity={0.11} />
          <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
        </radialGradient>
        <linearGradient id={sheenId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={0.09} />
          <stop offset="55%" stopColor="#FFFFFF" stopOpacity={0} />
        </linearGradient>
        <clipPath id={sheetClipId}>
          <rect x={0} y={0} width={SHEET_W} height={SHEET_H} rx={5.2} />
        </clipPath>
        <clipPath id={mediaClipId}>
          <rect x={56} y={9} width={41} height={40} rx={3.5} />
        </clipPath>
      </defs>

      {/* Quiet theme-adaptive matboard stage with soft ambient accent light */}
      <rect
        width={160}
        height={90}
        className="fill-[color-mix(in_srgb,var(--lobster-surface-raised)_96%,var(--lobster-foreground))] dark:fill-[color-mix(in_srgb,var(--lobster-surface)_86%,var(--lobster-background))]"
      />
      <rect width={160} height={90} fill={`url(#${glowTopId})`} className="opacity-65 dark:opacity-100" />
      <rect width={160} height={90} fill={`url(#${glowBottomId})`} className="opacity-65 dark:opacity-100" />
      <rect width={160} height={90} fill={`url(#${sheenId})`} />

      {/* Subtle recessed slide sheet behind the hero card for multi-slide decks */}
      {isDeck && (
        <rect
          x={38}
          y={13}
          width={84}
          height={48}
          rx={4.4}
          strokeWidth={0.7}
          className="fill-white/75 stroke-slate-900/[0.08] dark:fill-[color-mix(in_srgb,var(--lobster-surface-raised)_94%,white)] dark:stroke-white/[0.11]"
        />
      )}

      {/* Elevated floating 16:9 slide miniature */}
      <g
        transform={`translate(${SHEET_X} ${sheetY})`}
        className="drop-shadow-[0_4px_10px_rgba(15,23,42,0.10)] dark:drop-shadow-[0_6px_14px_rgba(0,0,0,0.48)]"
      >
        <g clipPath={`url(#${sheetClipId})`}>
          <rect
            width={SHEET_W}
            height={SHEET_H}
            className="fill-white dark:fill-[color-mix(in_srgb,var(--lobster-surface-raised)_90%,white)]"
          />
          <rect width={SHEET_W} height={SHEET_H} fill={`url(#${sheenId})`} />
          <CardSlideContent layout={layout} mediaClipId={mediaClipId} />
        </g>
        <rect
          x={0.375}
          y={0.375}
          width={SHEET_W - 0.75}
          height={SHEET_H - 0.75}
          rx={4.85}
          fill="none"
          strokeWidth={0.75}
          className="stroke-slate-900/[0.09] dark:stroke-white/[0.16]"
        />
        <line
          x1={5.5}
          y1={0.75}
          x2={SHEET_W - 5.5}
          y2={0.75}
          strokeWidth={0.6}
          className="stroke-white/80 dark:stroke-white/[0.24]"
        />
      </g>
    </svg>
  );
};

export default PptTemplateCoverArt;
