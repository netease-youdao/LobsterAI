import {
  ArrowsRightLeftIcon,
  ArrowUpTrayIcon,
  CheckIcon,
  DocumentTextIcon,
  EllipsisHorizontalIcon,
  LockClosedIcon,
  MapPinIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';

import type { PptCatalog } from '../../../shared/pptCreation/constants';
import { designMarks, Mark } from '../../../shared/pptCreation/designMarks';
import { TemplateAction, type TemplateRevision, TemplateScope } from '../../../shared/pptCreation/library';
import { Audience, type DesignPreset, designs, scenarioDefaultStyle, scenarios, VisualStyle, visualStyles } from '../../../shared/pptCreation/scenarios';
import { i18nService } from '../../services/i18n';
import { TemplateSelection } from '../../services/pptTemplateSelection';
import { PptPreviewImage } from './PptExampleGallery';
import { autoStoryline, scenarioStorylines } from './scenarioStorylines';
import { type TemplateLibrary, useRevisionFile } from './useTemplateLibrary';

const TemplatePreview = lazy(() => import('./TemplatePreview'));

export const StageTab = {
  Design: 'design',
  Template: 'template',
} as const;
export type StageTab = typeof StageTab[keyof typeof StageTab];

export const TemplateFilter = {
  All: 'all',
  Personal: 'personal',
  Team: 'team',
  Official: 'official',
} as const;
export type TemplateFilter = typeof TemplateFilter[keyof typeof TemplateFilter];

export interface TemplateChoice {
  role?: Audience;
  style?: VisualStyle;
}

const DEFAULT_THUMB_ROLE: Record<VisualStyle, Audience> = {
  [VisualStyle.Professional]: Audience.Engineering,
  [VisualStyle.Creative]: Audience.Conference,
  [VisualStyle.Minimal]: Audience.Product,
  [VisualStyle.Playful]: Audience.Teaching,
};

const LOCAL_CARD_PALETTES = [
  { bg: '#0F223D', accent: '#3B82F6', soft: '#1E3A5F' },
  { bg: '#132A2E', accent: '#10B981', soft: '#1F4046' },
  { bg: '#2A1B2E', accent: '#A855F7', soft: '#422B48' },
  { bg: '#2E2318', accent: '#F59E0B', soft: '#473625' },
] as const;

function paletteForName(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return LOCAL_CARD_PALETTES[hash % LOCAL_CARD_PALETTES.length];
}

function renderDesignShapes(d: DesignPreset) {
  return designMarks(d).map(({ shape, x, y, w, h, color }, i) => {
    const fill = '#' + color;
    if (shape === Mark.Circle) return <ellipse key={i} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} fill={fill} />;
    if (shape === Mark.Square) return <rect key={i} x={x} y={y} width={w} height={h} fill={fill} />;
    const points = shape === Mark.Triangle
      ? [x + w / 2, y, x + w, y + h, x, y + h]
      : [x + w / 2, y, x + w, y + h / 2, x + w / 2, y + h, x, y + h / 2];
    return <polygon key={i} points={points.join(' ')} fill={fill} />;
  });
}

const AUTO_SKELETON_WIDTHS = [62, 78, 50, 70] as const;
const STAGE_FADE_MS = 240;

function AutoDesignStageCard() {
  const t = (key: string) => i18nService.t(key);
  return (
    <div className="relative h-full w-full overflow-hidden bg-surface">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        <div className="absolute -left-10 -top-10 h-40 w-40 rounded-full bg-primary/10 blur-2xl" />
        <div className="absolute -bottom-12 right-0 h-44 w-44 rounded-full bg-emerald-500/10 blur-2xl" />
        <div className="absolute right-[7%] top-[15%] h-[34%] w-[30%] rotate-3 rounded-lg border border-border/70 bg-surface-raised/80 p-2 shadow-subtle">
          <div className="h-1.5 w-1/2 rounded-full bg-foreground/20" />
          <div className="mt-1.5 h-1 w-2/3 rounded-full bg-foreground/10" />
          <div className="mt-3 flex items-end gap-1">
            <span className="h-4 w-2 rounded-sm bg-emerald-500/50" />
            <span className="h-6 w-2 rounded-sm bg-primary/50" />
            <span className="h-5 w-2 rounded-sm bg-amber-400/60" />
          </div>
        </div>
        <div className="absolute bottom-[14%] right-[16%] h-[28%] w-[26%] -rotate-3 rounded-lg border border-border/70 bg-surface-raised/80 p-2 shadow-subtle">
          <div className="grid grid-cols-2 gap-1">
            <span className="h-5 rounded bg-primary/25" />
            <span className="h-5 rounded bg-amber-400/35" />
            <span className="col-span-2 h-3 rounded bg-foreground/10" />
          </div>
        </div>
      </div>
      <div className="relative flex h-full w-[58%] flex-col justify-center pl-[6%]">
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-primary/25 bg-primary-muted/80 px-2.5 py-1 text-[11px] font-medium text-primary">
          <SparklesIcon aria-hidden="true" className="h-3.5 w-3.5" />
          {t('pptAutoDesignTitle')}
        </span>
        <p className="mt-2 text-balance text-[11px] leading-4 text-secondary">{t('pptAutoDesignSubtitle')}</p>
        <div aria-hidden="true" className="mt-3.5 space-y-2.5">
          {AUTO_SKELETON_WIDTHS.map((width, index) => (
            <div key={index} className="flex items-center gap-2">
              <span className="h-3 w-3 shrink-0 rounded-full border border-primary/30 bg-primary/10" />
              <span className="h-1.5 rounded-full bg-foreground/10" style={{ width: width + '%' }} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DesignSlide({ value }: { value: TemplateChoice }) {
  const t = (key: string) => i18nService.t(key);
  const locale = i18nService.getLanguage();
  const style = value.style ?? (value.role ? scenarioDefaultStyle[value.role] : VisualStyle.Professional);
  const role = value.role ?? DEFAULT_THUMB_ROLE[style];
  const d = designs.find(item => item.role === role && item.style === style)!;
  const p = d.appearance;
  const dark = p.darkOpeners;
  const storyline = value.role ? scenarioStorylines[value.role] : autoStoryline;
  const eyebrow = value.role ? scenarios[value.role].title[locale] : t('pptScenarioAuto');
  const title = storyline.title[locale];
  const steps = storyline.steps[locale];
  const label = '#' + (dark ? p.highlight : p.accent);
  const background = '#' + (dark ? p.ink : p.paper);
  const eyebrowUnits = Array.from(eyebrow).reduce((sum, ch) => sum + (ch.charCodeAt(0) > 127 ? 20 : 11.5), 0);
  const playfulPillWidth = Math.min(480, Math.max(112, Math.round(eyebrowUnits + 36)));
  const playfulBadges = [p.accent, p.series[1], p.series[2], p.highlight];

  return (
    <>
      <svg
        viewBox="0 0 960 540"
        role="img"
        aria-label={[eyebrow, title, ...steps].join(' · ')}
        className="block h-full w-full"
      >
        <rect width={960} height={540} fill={background} />

        {style === VisualStyle.Creative && (
          <rect x={0} y={0} width={14} height={540} fill={label} />
        )}

        {style === VisualStyle.Professional && (
          <rect x={54} y={76} width={44} height={5} rx={2} fill={label} />
        )}

        {style === VisualStyle.Playful ? (
          <>
            <rect x={54} y={80} width={playfulPillWidth} height={38} rx={19} fill={'#' + p.tint} />
            <text x={72} y={99} fontSize={20} fontWeight={600} dominantBaseline="central" fill={label}>{eyebrow}</text>
          </>
        ) : (
          <text
            x={54}
            y={style === VisualStyle.Professional ? 114 : 110}
            fontSize={style === VisualStyle.Minimal ? 20 : 23}
            fontWeight={600}
            letterSpacing={style === VisualStyle.Minimal ? 2 : 0}
            fill={label}
          >
            {eyebrow}
          </text>
        )}

        <text
          x={54}
          y={style === VisualStyle.Minimal ? 182 : 190}
          fontSize={locale === 'zh' ? (style === VisualStyle.Creative ? 58 : style === VisualStyle.Minimal ? 52 : 54) : (style === VisualStyle.Creative ? 46 : 42)}
          fontWeight={style === VisualStyle.Minimal ? 600 : 'bold'}
          fill={dark ? '#FFFFFF' : '#' + p.ink}
        >
          {title}
        </text>

        {style === VisualStyle.Minimal && (
          <line x1={54} y1={218} x2={520} y2={218} stroke={'#' + p.ink} strokeOpacity={0.12} strokeWidth={1.5} />
        )}

        {style === VisualStyle.Professional && (
          <line x1={74} y1={262} x2={74} y2={436} stroke="#FFFFFF" strokeOpacity={0.16} strokeWidth={2} />
        )}

        {steps.map((step, index) => {
          const y = 262 + index * 58;
          if (style === VisualStyle.Minimal) {
            return (
              <g key={index}>
                <text x={54} y={y} fontSize={18} fontWeight={600} dominantBaseline="central" fill={label}>
                  {String(index + 1).padStart(2, '0')}
                </text>
                <text x={100} y={y} fontSize={24} dominantBaseline="central" fill={'#' + p.ink} fillOpacity={0.82}>
                  {step}
                </text>
              </g>
            );
          }
          if (style === VisualStyle.Creative) {
            return (
              <g key={index}>
                <rect x={54} y={y - 4} width={22} height={8} rx={4} fill={index === 0 ? label : '#' + p.tint} fillOpacity={index === 0 ? 1 : 0.72} />
                <text x={92} y={y} fontSize={25} fontWeight={index === 0 ? 600 : 400} dominantBaseline="central" fill={index === 0 ? '#FFFFFF' : '#F3E8DD'}>
                  {step}
                </text>
              </g>
            );
          }
          if (style === VisualStyle.Playful) {
            const badgeColor = playfulBadges[index % playfulBadges.length];
            const onLightBadge = badgeColor === p.highlight;
            return (
              <g key={index}>
                <circle cx={72} cy={y} r={17} fill={'#' + badgeColor} />
                <text x={72} y={y} fontSize={16} fontWeight={700} textAnchor="middle" dominantBaseline="central" fill={onLightBadge ? '#' + p.ink : '#FFFFFF'}>
                  {index + 1}
                </text>
                <text x={104} y={y} fontSize={25} fontWeight={500} dominantBaseline="central" fill={'#' + p.ink}>
                  {step}
                </text>
              </g>
            );
          }
          return (
            <g key={index}>
              <circle cx={74} cy={y} r={17} fill={background} stroke={label} strokeWidth={2} />
              <text x={74} y={y} fontSize={16} fontWeight={700} textAnchor="middle" dominantBaseline="central" fill={label}>
                {index + 1}
              </text>
              <text x={106} y={y} fontSize={25} dominantBaseline="central" fill="#D0E3E5">
                {step}
              </text>
            </g>
          );
        })}
        {renderDesignShapes(d)}
      </svg>
      {!value.style && (
        <span className="absolute right-2.5 top-2.5 rounded-full bg-black/45 px-2.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
          {t('pptStyleAutoBadge')}
        </span>
      )}
    </>
  );
}

function StageContent({ value }: { value: TemplateChoice }) {
  return value.role || value.style ? <DesignSlide value={value} /> : <AutoDesignStageCard />;
}

export function DesignPreview({ value }: { value: TemplateChoice }) {
  const key = (value.role ?? '') + '.' + (value.style ?? '');
  const [shown, setShown] = useState({ key, value });
  const [leaving, setLeaving] = useState<typeof shown | null>(null);
  if (shown.key !== key) {
    setLeaving(shown);
    setShown({ key, value });
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(null), STAGE_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-border/80 bg-surface shadow-card">
      {leaving && (
        <div key={leaving.key} aria-hidden="true" className="absolute inset-0">
          <StageContent value={leaving.value} />
        </div>
      )}
      <div key={shown.key} className="absolute inset-0 animate-fade-in motion-reduce:animate-none">
        <StageContent value={shown.value} />
      </div>
    </div>
  );
}

function SectionLabel({ title, hint }: { title: string; hint: string }) {
  return (
    <p className="flex min-w-0 items-baseline gap-2 text-xs">
      <span className="shrink-0 font-medium text-foreground/85">{title}</span>
      <span className="truncate text-[11px] text-secondary">{hint}</span>
    </p>
  );
}

function StyleMiniThumb({ design }: { design: DesignPreset }) {
  const { style, appearance: p } = design;
  if (style === VisualStyle.Professional) {
    return (
      <svg viewBox="0 0 160 90" aria-hidden="true" className="block h-full w-full">
        <rect width={160} height={90} fill={'#' + p.ink} />
        <rect x={12} y={14} width={16} height={3} rx={1} fill={'#' + p.highlight} />
        <rect x={12} y={23} width={58} height={8} rx={2} fill="#FFFFFF" />
        <rect x={12} y={36} width={44} height={4} rx={1.5} fill="#FFFFFF" fillOpacity={0.5} />
        <rect x={12} y={50} width={38} height={3.5} rx={1.5} fill="#D0E3E5" fillOpacity={0.55} />
        <rect x={12} y={59} width={48} height={3.5} rx={1.5} fill="#D0E3E5" fillOpacity={0.45} />
        <rect x={12} y={68} width={32} height={3.5} rx={1.5} fill="#D0E3E5" fillOpacity={0.35} />
        <rect x={96} y={71} width={52} height={2} fill={'#' + p.tint} fillOpacity={0.8} />
        <rect x={99} y={50} width={9} height={20} rx={1} fill={'#' + p.accent} />
        <rect x={111} y={40} width={9} height={30} rx={1} fill={'#' + p.tint} />
        <rect x={123} y={31} width={9} height={39} rx={1} fill={'#' + p.accent} />
        <rect x={135} y={20} width={9} height={50} rx={1} fill={'#' + p.highlight} />
      </svg>
    );
  }
  if (style === VisualStyle.Creative) {
    return (
      <svg viewBox="0 0 160 90" aria-hidden="true" className="block h-full w-full">
        <rect width={160} height={90} fill={'#' + p.ink} />
        <rect x={0} y={0} width={5} height={90} fill={'#' + p.highlight} />
        <rect x={14} y={15} width={22} height={4} rx={2} fill={'#' + p.highlight} />
        <rect x={14} y={25} width={62} height={10} rx={2} fill="#FFFFFF" />
        <rect x={14} y={41} width={46} height={4.5} rx={1.5} fill="#F3E8DD" fillOpacity={0.7} />
        <rect x={14} y={55} width={12} height={3.5} rx={1.75} fill={'#' + p.highlight} />
        <rect x={30} y={55} width={34} height={3.5} rx={1.5} fill="#FFFFFF" fillOpacity={0.75} />
        <rect x={14} y={65} width={12} height={3.5} rx={1.75} fill={'#' + p.tint} fillOpacity={0.7} />
        <rect x={30} y={65} width={28} height={3.5} rx={1.5} fill="#F3E8DD" fillOpacity={0.55} />
        <ellipse cx={102} cy={45} rx={4.5} ry={16} fill={'#' + p.tint} />
        <ellipse cx={113} cy={45} rx={4.5} ry={27} fill={'#' + p.highlight} />
        <ellipse cx={124} cy={45} rx={4.5} ry={20} fill={'#' + p.accent} />
        <ellipse cx={135} cy={45} rx={4.5} ry={30} fill={'#' + p.highlight} />
        <ellipse cx={146} cy={45} rx={4.5} ry={15} fill={'#' + p.tint} />
      </svg>
    );
  }
  if (style === VisualStyle.Minimal) {
    return (
      <svg viewBox="0 0 160 90" aria-hidden="true" className="block h-full w-full">
        <rect width={160} height={90} fill="#FFFFFF" />
        <rect x={14} y={17} width={14} height={2.5} rx={1} fill={'#' + p.accent} />
        <rect x={14} y={26} width={54} height={6.5} rx={1.5} fill={'#' + p.ink} />
        <line x1={14} y1={39} x2={82} y2={39} stroke={'#' + p.ink} strokeOpacity={0.14} strokeWidth={1} />
        <rect x={14} y={48} width={38} height={3} rx={1.5} fill={'#' + p.muted} fillOpacity={0.55} />
        <rect x={14} y={57} width={48} height={3} rx={1.5} fill={'#' + p.muted} fillOpacity={0.4} />
        <rect x={14} y={66} width={30} height={3} rx={1.5} fill={'#' + p.muted} fillOpacity={0.3} />
        <rect x={96} y={16} width={1.5} height={58} fill={'#' + p.tint} />
        <rect x={104} y={16} width={44} height={58} rx={2} fill={'#' + p.tint} />
        <rect x={104} y={16} width={16} height={3} fill={'#' + p.accent} />
        <circle cx={137} cy={63} r={4.5} fill={'#' + p.accent} />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 160 90" aria-hidden="true" className="block h-full w-full">
      <rect width={160} height={90} fill={'#' + p.paper} />
      <rect x={12} y={13} width={28} height={8} rx={4} fill={'#' + p.tint} />
      <rect x={17} y={15.7} width={18} height={2.6} rx={1.3} fill={'#' + p.accent} />
      <rect x={12} y={27} width={56} height={8} rx={2.5} fill={'#' + p.ink} />
      <circle cx={16} cy={47} r={3.5} fill={'#' + p.accent} />
      <rect x={24} y={45.2} width={40} height={3.5} rx={1.75} fill={'#' + p.ink} fillOpacity={0.7} />
      <circle cx={16} cy={58} r={3.5} fill={'#' + p.series[1]} />
      <rect x={24} y={56.2} width={46} height={3.5} rx={1.75} fill={'#' + p.ink} fillOpacity={0.55} />
      <circle cx={16} cy={69} r={3.5} fill={'#' + p.highlight} />
      <rect x={24} y={67.2} width={34} height={3.5} rx={1.75} fill={'#' + p.ink} fillOpacity={0.55} />
      <circle cx={112} cy={31} r={11} fill={'#' + p.highlight} />
      <polygon points="137,20 148,31 137,42 126,31" fill={'#' + p.accent} />
      <polygon points="112,48 123,70 101,70" fill={'#' + p.series[1]} />
      <rect x={127} y={49} width={20} height={20} rx={5} fill={'#' + p.series[2]} />
    </svg>
  );
}

export function VisualStyleCards({
  value,
  change,
  disabled,
}: {
  value: TemplateChoice;
  change: (next: TemplateChoice) => void;
  disabled?: boolean;
}) {
  const t = (key: string) => i18nService.t(key);
  const locale = i18nService.getLanguage();
  const autoActive = !value.style;
  return (
    <div>
      <p className="mb-1.5 text-xs font-medium text-foreground/85">
        {t('pptPickStyle')}
      </p>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        <button
          type="button"
          disabled={disabled}
          aria-pressed={autoActive}
          onClick={() => change({ role: value.role, style: undefined })}
          className={`flex min-w-0 flex-col items-center gap-1 rounded-xl border p-1 pb-1.5 text-center transition-colors disabled:opacity-50 ${
            autoActive
              ? 'border-primary bg-primary-muted/45 ring-2 ring-primary/15'
              : 'border-border/80 bg-surface hover:border-primary/40 hover:bg-surface-raised/60'
          }`}
        >
          <div className="relative flex aspect-video w-full flex-col items-center justify-center gap-1 overflow-hidden rounded-lg border border-black/[0.06] bg-gradient-to-br from-primary/10 via-surface to-amber-500/10 dark:border-white/[0.08]">
            <SparklesIcon aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
            <div aria-hidden="true" className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-[#0F1F3B] dark:bg-slate-200" />
              <span className="h-1.5 w-1.5 rounded-full bg-[#F5C35A]" />
              <span className="h-1.5 w-1.5 rounded-full bg-[#0F766E]" />
            </div>
          </div>
          <span className={`truncate text-[11px] font-medium leading-4 ${autoActive ? 'text-primary' : 'text-foreground/85'}`}>
            {t('pptStyleAuto')}
          </span>
        </button>
        {Object.values(VisualStyle).map(style => {
          const thumbRole = value.role ?? DEFAULT_THUMB_ROLE[style];
          const d = designs.find(item => item.role === thumbRole && item.style === style)!;
          const active = value.style === style;
          return (
            <button
              key={style}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              title={visualStyles[style].guide[locale]}
              onClick={() => change({ role: value.role, style: active ? undefined : style })}
              className={`flex min-w-0 flex-col items-center gap-1 rounded-xl border p-1 pb-1.5 text-center transition-colors disabled:opacity-50 ${
                active
                  ? 'border-primary bg-primary-muted/45 ring-2 ring-primary/15'
                  : 'border-border/80 bg-surface hover:border-primary/40 hover:bg-surface-raised/60'
              }`}
            >
              <div className="aspect-video w-full overflow-hidden rounded-lg border border-black/[0.08] dark:border-white/[0.1]">
                <StyleMiniThumb design={d} />
              </div>
              <span className={`truncate text-[11px] font-medium leading-4 ${active ? 'text-primary' : 'text-foreground/85'}`}>
                {visualStyles[style][locale]}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ScenarioPillGrid({
  value,
  change,
  disabled,
}: {
  value: TemplateChoice;
  change: (next: TemplateChoice) => void;
  disabled?: boolean;
}) {
  const t = (key: string) => i18nService.t(key);
  const locale = i18nService.getLanguage();
  return (
    <div>
      <div className="mb-1.5">
        <SectionLabel title={t('pptPickScenario')} hint={t('pptScenarioHelper')} />
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={disabled}
          aria-pressed={!value.role}
          onClick={() => change({ role: undefined, style: value.style })}
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium leading-4 transition-colors disabled:opacity-50 ${
            !value.role
              ? 'border-primary/50 bg-primary-muted/75 text-primary'
              : 'border-border/80 bg-surface text-foreground/80 hover:border-primary/35 hover:text-foreground'
          }`}
        >
          <SparklesIcon aria-hidden="true" className="h-3 w-3 shrink-0" />
          {t('pptScenarioAuto')}
        </button>
        {Object.values(Audience).map(role => {
          const active = value.role === role;
          return (
            <button
              key={role}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              title={scenarios[role].guide[locale]}
              onClick={() => change({ role, style: value.style })}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] font-medium leading-4 transition-colors disabled:opacity-50 ${
                active
                  ? 'border-primary/50 bg-primary-muted/75 text-primary'
                  : 'border-border/80 bg-surface text-foreground/80 hover:border-primary/35 hover:text-foreground'
              }`}
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: '#' + scenarios[role].accent }}
              />
              {scenarios[role].title[locale]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ScenarioInlineSelect({
  value,
  change,
  disabled,
}: {
  value: TemplateChoice;
  change: (next: TemplateChoice) => void;
  disabled?: boolean;
}) {
  const t = (key: string) => i18nService.t(key);
  const locale = i18nService.getLanguage();
  return (
    <div className="rounded-xl border border-border/80 bg-surface-raised/40 px-3 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <label htmlFor="ppt-inline-scenario" className="text-xs font-medium text-foreground">
              {t('pptScenarioOptional')}
            </label>
            <span className="rounded-md bg-surface px-1.5 py-0.5 text-[10px] font-medium text-secondary">
              {t('pptScenarioOptionalTag')}
            </span>
          </div>
          <p className="mt-0.5 line-clamp-1 text-[11px] leading-4 text-secondary">
            {value.role ? scenarios[value.role].guide[locale] : t('pptScenarioTemplateHint')}
          </p>
        </div>
        <select
          id="ppt-inline-scenario"
          disabled={disabled}
          aria-label={t('pptPickScenario')}
          value={value.role ?? ''}
          onChange={e => change({ role: (e.target.value as Audience) || undefined, style: value.style })}
          className="h-8 shrink-0 rounded-lg border border-border-input bg-surface px-2.5 text-xs font-medium text-foreground transition-colors focus:border-primary focus:outline-none disabled:opacity-50"
        >
          <option value="">{t('pptScenarioAuto')}</option>
          {Object.values(Audience).map(role => (
            <option key={role} value={role}>{scenarios[role].title[locale]}</option>
          ))}
        </select>
      </div>
    </div>
  );
}

export function VersionPreview({
  library,
  selected,
  data,
  onRemoved,
}: {
  library: TemplateLibrary;
  selected: TemplateRevision;
  data: string;
  onRemoved?: () => void;
}) {
  const t = (key: string) => i18nService.t(key);
  const [peer, compare] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const sameFamily = useMemo(
    () => (library.snapshot?.revisions ?? [])
      .filter(r => r.scope === selected.scope && r.name.normalize().toLowerCase() === selected.name.normalize().toLowerCase())
      .sort((a, b) => b.version - a.version),
    [library.snapshot?.revisions, selected.scope, selected.name],
  );
  const versions = useMemo(
    () => sameFamily.filter(r => r.id !== selected.id),
    [sameFamily, selected.id],
  );
  const other = useRevisionFile(library, versions.some(r => r.id === peer) ? TemplateSelection.Library + peer : '');
  const labelFor = (r: TemplateRevision) => 'v' + r.version + ' · ' + t('pptCreationPages').replace('{count}', String(r.pages));

  const pinned = library.snapshot?.pinned;
  const isPinned = pinned === selected.id;
  const managed = selected.scope === TemplateScope.Personal || !!library.snapshot?.canPublish;
  const hasMenuActions = sameFamily.length > 1 || managed;

  useEffect(() => {
    setRemoving(false);
    setMenuOpen(false);
    compare('');
  }, [selected.id]);

  useEffect(() => {
    if (!menuOpen) return;
    const onOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [menuOpen]);

  return (
    <div className="space-y-2.5">
      <Suspense fallback={
        <div className="flex aspect-video w-full items-center justify-center rounded-xl border border-border/80 bg-surface text-xs text-secondary">
          {t('pptLoadingLibrary')}
        </div>
      }>
        <TemplatePreview data={data} />
      </Suspense>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/75 bg-surface px-2.5 py-2 text-xs">
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">
            {selected.name}
            <span className="ml-1.5 font-normal text-secondary">v{selected.version}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {library.project && (
            <button
              type="button"
              disabled={library.busy}
              onClick={() => void library.run(isPinned ? { action: TemplateAction.Pin } : { action: TemplateAction.Pin, id: selected.id })}
              className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                isPinned
                  ? 'border-primary/40 bg-primary-muted/70 text-primary hover:bg-primary-muted'
                  : 'border-border bg-background text-foreground/80 hover:border-primary/35 hover:text-primary'
              }`}
            >
              <MapPinIcon aria-hidden="true" className="h-3.5 w-3.5" />
              {t(isPinned ? 'pptUnpin' : 'pptPinHere')}
            </button>
          )}

          {versions.length > 0 && (
            <label className="relative inline-flex items-center">
              <ArrowsRightLeftIcon
                aria-hidden="true"
                className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-secondary"
              />
              <select
                aria-label={t('pptCompareRevision')}
                value={other.revision?.id ?? ''}
                disabled={library.busy}
                onChange={e => compare(e.target.value)}
                className={`h-7 cursor-pointer appearance-none rounded-lg border pl-6 pr-2.5 text-[11px] font-medium transition-colors focus:border-primary focus:outline-none disabled:opacity-50 ${
                  other.revision
                    ? 'border-primary/40 bg-primary-muted/70 text-primary'
                    : 'border-border bg-background text-foreground/80 hover:border-primary/35 hover:text-primary'
                }`}
              >
                <option value="">{t('pptCompareBtn')}</option>
                {versions.map(r => (
                  <option key={r.id} value={r.id}>{labelFor(r)}</option>
                ))}
              </select>
            </label>
          )}

          {hasMenuActions && (
            <div ref={menuRef} className="relative">
              <button
                type="button"
                disabled={library.busy}
                aria-label={t('pptTemplateMoreActions')}
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(prev => !prev)}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-background text-secondary transition-colors hover:border-primary/35 hover:text-foreground disabled:opacity-50"
              >
                <EllipsisHorizontalIcon aria-hidden="true" className="h-4 w-4" />
              </button>
              {menuOpen && (
                <div className="absolute right-0 top-8 z-20 w-44 rounded-xl border border-border bg-surface p-1 shadow-popover">
                  {sameFamily.length > 1 && (
                    <div className="mb-1 border-b border-border/70 pb-1">
                      <p className="px-2 py-1 text-[10px] font-medium text-secondary">
                        {t('pptTemplateSwitchVersion')}
                      </p>
                      {sameFamily.map(rev => (
                        <button
                          key={rev.id}
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            library.select(TemplateSelection.Library + rev.id);
                          }}
                          className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-surface-raised"
                        >
                          <span className="truncate">
                            v{rev.version} · {t('pptCreationPages').replace('{count}', String(rev.pages))}
                          </span>
                          {rev.id === selected.id && <CheckIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />}
                        </button>
                      ))}
                    </div>
                  )}
                  {managed && !selected.active && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        void library.run({ action: TemplateAction.Activate, scope: selected.scope, id: selected.id });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-surface-raised"
                    >
                      <CheckIcon aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
                      {t('pptRestore')}
                    </button>
                  )}
                  {managed && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setRemoving(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-destructive transition-colors hover:bg-destructive/10"
                    >
                      <TrashIcon aria-hidden="true" className="h-3.5 w-3.5" />
                      {t('pptRemove')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {managed && removing && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <p className="min-w-0 flex-1">{t('pptRemoveHint')}</p>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setRemoving(false)}
              className="rounded-lg border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-surface-raised"
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              onClick={async () => {
                if (await library.run({ action: TemplateAction.Remove, scope: selected.scope, id: selected.id })) {
                  setRemoving(false);
                  library.select('');
                  onRemoved?.();
                }
              }}
              className="rounded-lg bg-destructive px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90"
            >
              {t('pptRemove')}
            </button>
          </div>
        </div>
      )}

      {other.file && other.revision && (
        <div className="rounded-xl border border-border bg-surface p-2.5 shadow-subtle">
          <div className="mb-2 flex items-center justify-between gap-2 text-[11px]">
            <span className="font-medium text-secondary">
              {t('pptComparisonOnly')} · {labelFor(other.revision)}
            </span>
            <button
              type="button"
              onClick={() => compare('')}
              className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-secondary hover:bg-surface-raised hover:text-foreground"
            >
              <XMarkIcon aria-hidden="true" className="h-3 w-3" />
              {t('pptExitCompare')}
            </button>
          </div>
          <Suspense fallback={<p className="text-xs text-secondary">{t('pptLoadingLibrary')}</p>}>
            <TemplatePreview key={other.revision.id} data={other.file.base64Data} />
          </Suspense>
        </div>
      )}
    </div>
  );
}

interface TemplateGroup {
  key: string;
  scope: TemplateScope;
  primary: TemplateRevision;
  versions: TemplateRevision[];
}

export function TemplateImportPanel({
  library,
  read,
  initialFile,
  onCancel,
  onSaved,
}: {
  library: TemplateLibrary;
  read: (file: File) => Promise<{ base64Data: string }>;
  initialFile?: File;
  onCancel: () => void;
  onSaved: (selectionId: string) => void;
}) {
  const t = (key: string) => i18nService.t(key);
  const { run, snapshot } = library;
  const cleanFileName = (raw: string) =>
    raw.replace(/\.pptx$/i, '').replace(/[^\p{L}\p{N} _()+-]/gu, ' ').trim().slice(0, 70);
  const [file, setFile] = useState<File | undefined>(initialFile);
  const [name, setName] = useState(() => (initialFile ? cleanFileName(initialFile.name) : ''));
  const [team, setTeam] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const scope = team ? TemplateScope.Team : TemplateScope.Personal;

  const pickFile = (next: File | undefined) => {
    if (!next || !/\.pptx$/i.test(next.name)) return;
    setFile(next);
    setName(cleanFileName(next.name));
    setTeam(false);
    setFailed(false);
  };

  const upload = async () => {
    if (!file || !name.trim() || saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const { base64Data } = await read(file);
      const result = await run({ action: TemplateAction.Save, name: name.trim(), scope, base64Data });
      const saved = result?.revisions.find(r => r.scope === scope && r.active
        && r.name.normalize().toLowerCase() === name.trim().normalize().toLowerCase());
      if (saved) {
        onSaved(TemplateSelection.Library + saved.id);
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-2xl border border-border bg-surface p-4 shadow-subtle">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-xs font-semibold text-foreground">{t('pptLibraryImport')}</p>
        <button
          type="button"
          disabled={saving}
          onClick={onCancel}
          className="rounded-lg px-2 py-1 text-xs text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-40"
        >
          {t('cancel')}
        </button>
      </div>
      <p className="mb-3 text-[11px] leading-4 text-secondary">{t('pptLibraryHint')}</p>
      <label
        onDragOver={event => { event.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={event => {
          event.preventDefault();
          setDragOver(false);
          pickFile(event.dataTransfer.files?.[0]);
        }}
        className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-4 py-6 text-center transition-colors ${
          dragOver
            ? 'border-primary bg-primary-muted/50 text-primary'
            : 'border-border-input bg-surface-raised/40 text-primary hover:border-primary/50 hover:bg-primary-muted/25'
        }`}
      >
        <ArrowUpTrayIcon aria-hidden="true" className="mb-1.5 h-5 w-5" />
        <span className="max-w-full truncate text-xs font-medium">{file?.name ?? t('pptSelectPpt')}</span>
        <input
          type="file"
          className="sr-only"
          accept=".pptx"
          onChange={event => {
            pickFile(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </label>
      {file && (
        <div className="mt-3 space-y-2.5">
          <input
            aria-label={t('pptLibraryTitle')}
            maxLength={70}
            value={name}
            disabled={saving}
            placeholder={t('pptLibraryTitle')}
            onChange={e => setName(e.target.value)}
            className="h-9 w-full rounded-xl border border-border-input bg-background px-3 text-xs text-foreground placeholder:text-foreground/45 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15"
          />
          {snapshot?.canPublish && (
            <label className="flex items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={team}
                disabled={saving}
                onChange={event => setTeam(event.target.checked)}
              />
              {t('pptTeamAdmin')}
            </label>
          )}
          <p className="text-[11px] leading-4 text-secondary">{t(team ? 'pptPublishHint' : 'pptLocalOnly')}</p>
          {failed && <p role="alert" className="text-xs text-destructive">{t('pptLibraryError')}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={onCancel}
              className="rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground hover:bg-surface-raised disabled:opacity-50"
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              disabled={!name.trim() || saving || library.busy}
              onClick={() => void upload()}
              className="rounded-xl bg-action px-3.5 py-1.5 text-xs font-medium text-action-foreground hover:bg-action-hover disabled:opacity-50"
            >
              {saving ? t('pptMyTemplatesImporting') : t(team ? 'pptPublish' : 'pptSaveHere')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function TemplateLibraryStage({
  library,
  catalog,
  id,
  selected,
  savedData,
  hasAttachedPptx,
  read,
  importing,
  pendingImportFile,
  onStartImport,
  onCloseImport,
}: {
  library: TemplateLibrary;
  catalog: PptCatalog;
  id: string;
  selected?: TemplateRevision;
  savedData?: string;
  hasAttachedPptx: boolean;
  read: (file: File) => Promise<{ base64Data: string }>;
  importing: boolean;
  pendingImportFile?: File;
  onStartImport: (file?: File) => void;
  onCloseImport: () => void;
}) {
  const t = (key: string) => i18nService.t(key);
  const locale = i18nService.getLanguage();
  const [filter, setFilter] = useState<TemplateFilter>(TemplateFilter.All);
  const [stageDragOver, setStageDragOver] = useState(false);

  const { snapshot, select, run } = library;
  const revisions = snapshot?.revisions;
  const pinned = snapshot?.pinned;
  const revisionId = selected?.id;
  const recent = revisions?.find(r => r.id === snapshot?.recent?.id);
  const unavailable = id.startsWith(TemplateSelection.Library) && !selected;
  const selectedOfficial = catalog.templates.find(item => item.id === id);

  const groups = useMemo<TemplateGroup[]>(() => {
    const map = new Map<string, TemplateRevision[]>();
    for (const row of revisions ?? []) {
      const key = `${row.scope}:${row.name.normalize().toLowerCase()}`;
      const list = map.get(key) ?? [];
      list.push(row);
      map.set(key, list);
    }
    const items: TemplateGroup[] = [];
    for (const [key, list] of map.entries()) {
      const sorted = [...list].sort((a, b) => b.version - a.version);
      const primary = sorted.find(r => r.id === revisionId)
        ?? sorted.find(r => r.id === pinned)
        ?? sorted.find(r => r.active)
        ?? sorted[0];
      items.push({ key, scope: primary.scope, primary, versions: sorted });
    }
    return items.sort((a, b) => {
      const aScore = (a.primary.id === pinned ? 2 : 0) + (a.primary.id === recent?.id ? 1 : 0);
      const bScore = (b.primary.id === pinned ? 2 : 0) + (b.primary.id === recent?.id ? 1 : 0);
      return bScore - aScore;
    });
  }, [revisions, revisionId, pinned, recent?.id]);

  const personalGroups = groups.filter(g => g.scope === TemplateScope.Personal);
  const teamGroups = groups.filter(g => g.scope === TemplateScope.Team);
  const showTeamFilter = Boolean(snapshot?.team || teamGroups.length > 0);
  const showOfficialFilter = catalog.templates.length > 0;

  const visibleGroups = filter === TemplateFilter.Official
    ? []
    : filter === TemplateFilter.Personal
      ? personalGroups
      : filter === TemplateFilter.Team
        ? teamGroups
        : groups;
  const visibleOfficials = (filter === TemplateFilter.All || filter === TemplateFilter.Official)
    ? catalog.templates
    : [];

  if (importing) {
    return (
      <TemplateImportPanel
        library={library}
        read={read}
        initialFile={pendingImportFile}
        onCancel={onCloseImport}
        onSaved={selectionId => {
          select(selectionId);
          onCloseImport();
        }}
      />
    );
  }

  return (
    <div className="space-y-3">
      {recent && snapshot?.recent && (
        <div
          title={`${t('pptLastUsedHere')} · ${new Date(snapshot.recent.at).toLocaleString(locale)}`}
          className="flex items-center justify-between gap-2 rounded-xl border border-primary/20 bg-primary-muted/45 px-3 py-2 text-xs"
        >
          <span className="min-w-0 truncate text-foreground/85">
            <span className="text-secondary">{t('pptUseLast')}：</span>
            <span className="font-medium">{recent.name}</span>
            <span className="ml-1 text-secondary">v{recent.version}</span>
          </span>
          {recent.id === revisionId ? (
            <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
              {t('pptTemplateSelectedBadge')}
            </span>
          ) : (
            <button
              type="button"
              disabled={library.busy}
              onClick={() => select(TemplateSelection.Library + recent.id)}
              className="shrink-0 rounded-lg bg-surface px-2.5 py-1 text-[11px] font-medium text-primary shadow-subtle transition-colors hover:bg-primary-muted disabled:opacity-50"
            >
              {t('pptUseLast')}
            </button>
          )}
        </div>
      )}

      {(library.error || unavailable) && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <span>{t(unavailable ? 'pptPinMissing' : 'pptLibraryError')}</span>
          {unavailable && pinned && (
            <button
              type="button"
              disabled={library.busy}
              onClick={async () => {
                if (await run({ action: TemplateAction.Pin })) select('');
              }}
              className="shrink-0 rounded-lg border border-destructive/30 bg-surface px-2 py-0.5 text-[11px] font-medium text-destructive hover:bg-destructive/10"
            >
              {t('pptUnpin')}
            </button>
          )}
        </div>
      )}

      <div
        onDragOver={event => {
          if (!library.available) return;
          event.preventDefault();
          setStageDragOver(true);
        }}
        onDragLeave={() => setStageDragOver(false)}
        onDrop={event => {
          if (!library.available) return;
          event.preventDefault();
          setStageDragOver(false);
          const dropped = Array.from(event.dataTransfer.files ?? []).find(f => /\.pptx$/i.test(f.name));
          if (dropped) onStartImport(dropped);
        }}
        className={`rounded-2xl transition-all ${stageDragOver ? 'ring-2 ring-primary ring-offset-2' : ''}`}
      >
        {selected && savedData ? (
          <VersionPreview key={selected.id} library={library} selected={selected} data={savedData} />
        ) : selected ? (
          <div role="status" className="flex aspect-video w-full items-center justify-center rounded-2xl border border-border/80 bg-surface text-xs text-secondary shadow-card">
            {t('pptLoadingLibrary')}
          </div>
        ) : selectedOfficial ? (
          <div className="space-y-2">
            <PptPreviewImage
              url={selectedOfficial.previewUrl}
              alt={selectedOfficial.title[locale]}
              className="aspect-video w-full rounded-2xl border border-border/80 bg-surface shadow-card"
            />
            <div className="flex items-center justify-between rounded-xl border border-border/75 bg-surface px-3 py-1.5 text-xs">
              <span className="truncate font-medium text-foreground">{selectedOfficial.title[locale]}</span>
              <span className="shrink-0 rounded-md bg-surface-raised px-2 py-0.5 text-[11px] text-secondary">
                {t('pptOfficeCatalog')}
              </span>
            </div>
          </div>
        ) : id === TemplateSelection.Upload ? (
          <div className="flex aspect-video w-full flex-col items-center justify-center rounded-2xl border border-primary/30 bg-surface px-6 text-center shadow-card">
            <DocumentTextIcon aria-hidden="true" className="mb-2 h-7 w-7 text-primary" />
            <p className="text-xs font-semibold text-foreground">{t('pptOneTimeUploadCard')}</p>
            <p className="mt-1 max-w-xs text-[11px] leading-4 text-secondary">{t('pptOneTimeStageHint')}</p>
            <span className={`mt-3 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
              hasAttachedPptx ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
            }`}>
              {t(hasAttachedPptx ? 'pptStrictModeReady' : 'pptStrictModeNeedPpt')}
            </span>
          </div>
        ) : (
          <div className="flex aspect-video w-full flex-col items-center justify-center rounded-2xl border border-dashed border-border-input bg-surface/80 px-5 text-center">
            <ArrowUpTrayIcon aria-hidden="true" className="mb-2 h-6 w-6 text-secondary" />
            <p className="text-xs font-medium text-foreground">{t('pptTemplateEmptyStageTitle')}</p>
            <p className="mt-1 max-w-xs text-[11px] leading-4 text-secondary">{t('pptTemplateEmptyStageHint')}</p>
            {library.available && (
              <button
                type="button"
                disabled={library.busy}
                onClick={() => onStartImport()}
                className="mt-3 inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-primary shadow-subtle transition-colors hover:border-primary/40 hover:bg-primary-muted/50"
              >
                <PlusIcon aria-hidden="true" className="h-3.5 w-3.5" />
                {t('pptImportBtn')}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: TemplateFilter.All, label: t('pptTemplateFilterAll'), show: true },
            { id: TemplateFilter.Personal, label: t('pptLibraryPersonal'), show: library.available || personalGroups.length > 0 },
            { id: TemplateFilter.Team, label: t('pptLibraryTeam'), show: showTeamFilter },
            { id: TemplateFilter.Official, label: t('pptOfficeCatalog'), show: showOfficialFilter },
          ].filter(item => item.show).map(tab => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(tab.id)}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-foreground text-background'
                    : 'border border-border/75 bg-surface text-secondary hover:text-foreground'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-2 gap-2">
          {visibleGroups.map(group => {
            const rev = group.primary;
            const value = TemplateSelection.Library + rev.id;
            const active = id === value;
            const isPinnedCard = rev.id === pinned;
            const palette = paletteForName(rev.name);
            return (
              <button
                key={group.key}
                type="button"
                disabled={library.busy}
                aria-pressed={active}
                onClick={() => select(value)}
                className={`group flex items-center gap-2.5 rounded-xl border p-2 text-left transition-all disabled:opacity-50 ${
                  active
                    ? 'border-primary bg-primary-muted/35 ring-2 ring-primary/15'
                    : 'border-border/80 bg-surface hover:border-primary/40 hover:shadow-subtle'
                }`}
              >
                <div
                  aria-hidden="true"
                  className="relative flex aspect-video w-14 shrink-0 flex-col justify-between overflow-hidden rounded-lg p-1.5"
                  style={{ backgroundColor: palette.bg }}
                >
                  <span className="h-1 w-7 rounded-full bg-white/85" />
                  <span className="h-0.5 w-5 rounded-full bg-white/40" />
                  <div className="flex items-center gap-1">
                    <span className="h-1.5 w-3 rounded-sm" style={{ backgroundColor: palette.accent }} />
                    <span className="h-1.5 flex-1 rounded-sm" style={{ backgroundColor: palette.soft }} />
                  </div>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-foreground">{rev.name}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-secondary">
                    <span>v{rev.version} · {t('pptCreationPages').replace('{count}', String(rev.pages))}</span>
                    {isPinnedCard && (
                      <span className="rounded bg-primary-muted px-1 py-0.2 font-medium text-primary">
                        {t('pptPinned')}
                      </span>
                    )}
                    {!isPinnedCard && rev.scope === TemplateScope.Team && (
                      <span className="rounded bg-surface-raised px-1 py-0.2 text-secondary">
                        {t('pptLibraryTeam')}
                      </span>
                    )}
                    {group.versions.length > 1 && (
                      <span className="text-secondary/80">
                        · {t('pptTemplateVersionCount').replace('{count}', String(group.versions.length))}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}

          {visibleOfficials.map(tpl => {
            const active = id === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                disabled={library.busy}
                aria-pressed={active}
                onClick={() => select(tpl.id)}
                className={`group flex items-center gap-2.5 rounded-xl border p-2 text-left transition-all disabled:opacity-50 ${
                  active
                    ? 'border-primary bg-primary-muted/35 ring-2 ring-primary/15'
                    : 'border-border/80 bg-surface hover:border-primary/40 hover:shadow-subtle'
                }`}
              >
                <div className="aspect-video w-14 shrink-0 overflow-hidden rounded-lg border border-border/60 bg-surface-raised">
                  <img
                    src={tpl.previewUrl}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-foreground">{tpl.title[locale]}</p>
                  <p className="mt-1 text-[10px] text-secondary">{t('pptOfficeCatalog')}</p>
                </div>
              </button>
            );
          })}

          {filter === TemplateFilter.All && (
            <button
              type="button"
              disabled={library.busy}
              aria-pressed={id === TemplateSelection.Upload}
              onClick={() => select(TemplateSelection.Upload)}
              className={`col-span-2 flex items-center justify-between gap-2 rounded-xl border border-dashed px-3 py-2 text-left transition-colors disabled:opacity-50 ${
                id === TemplateSelection.Upload
                  ? 'border-primary bg-primary-muted/40 text-primary'
                  : 'border-border-input bg-surface/70 text-secondary hover:border-primary/40 hover:text-foreground'
              }`}
            >
              <div className="min-w-0">
                <p className="truncate text-xs font-medium">{t('pptOneTimeUploadCard')}</p>
                <p className="truncate text-[10px] opacity-80">{t('pptOneTimeUploadSub')}</p>
              </div>
              {id === TemplateSelection.Upload && <CheckIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />}
            </button>
          )}
        </div>
      </div>

      {id && (
        <p className="flex items-center gap-1.5 text-[11px] text-secondary">
          <LockClosedIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span>{t('pptTemplateLockedNote')}</span>
        </p>
      )}
    </div>
  );
}
