import { lazy, Suspense, useState } from 'react';

import type { PptCatalog } from '../../../shared/pptCreation/constants';
import { designMarks, Mark } from '../../../shared/pptCreation/designMarks';
import { TemplateAction, type TemplateRevision, TemplateScope } from '../../../shared/pptCreation/library';
import { Audience, designs, directions, scenarios } from '../../../shared/pptCreation/scenarios';
import { Theme } from '../../../shared/pptCreation/style';
import { i18nService } from '../../services/i18n';
import { TemplateSelection } from '../../services/pptTemplateSelection';
import { type TemplateLibrary, useRevisionFile } from './useTemplateLibrary';

const TemplatePreview = lazy(() => import('./TemplatePreview'));

const control = 'mt-1 min-h-9 w-full rounded-lg border border-border-input bg-background px-2 text-xs text-foreground';
const button = 'rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-primary disabled:opacity-50 hover:bg-primary-muted';
const label = 'block min-w-0 text-xs font-medium text-secondary';

export interface TemplateChoice {
  role?: Audience;
  theme?: Theme;
}

export function DesignPreview({ value }: { value: TemplateChoice }) {
  const locale = i18nService.getLanguage();
  const d = designs.find(d => d.role === value.role && d.theme === value.theme);
  if (!d) return null;
  const p = d.appearance;
  const title = scenarios[d.role].title[locale];
  return <svg viewBox="0 0 960 540" role="img" aria-label={title + ' · ' + directions[d.theme][locale]}
    className="mt-2 w-full rounded-lg border border-border">
    <rect width={960} height={540} fill={'#' + (p.darkOpeners ? p.ink : p.paper)} />
    <text x={50} y={276} fontSize={locale === 'zh' ? 58 : 44} fontWeight="bold" fill={p.darkOpeners ? 'white' : '#' + p.ink}>{title}</text>
    <text x={54} y={345} fontSize={27} fill={p.darkOpeners ? '#D0E3E5' : '#' + p.muted}>{directions[d.theme][locale]}</text>
    {designMarks(d).map(({ shape, x, y, w, h, color }, i) => {
      const fill = '#' + color;
      if (shape === Mark.Circle) return <ellipse key={i} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} fill={fill} />;
      if (shape === Mark.Square) return <rect key={i} x={x} y={y} width={w} height={h} fill={fill} />;
      const points = shape === Mark.Triangle ? [x + w / 2, y, x + w, y + h, x, y + h]
        : [x + w / 2, y, x + w, y + h / 2, x + w / 2, y + h, x, y + h / 2];
      return <polygon key={i} points={points.join(' ')} fill={fill} />;
    })}
  </svg>;
}

export function ScenarioPicker({ value, change, constrained }: {
  value: TemplateChoice; change: (c: TemplateChoice) => void; constrained: boolean;
}) {
  const t = (key: string) => i18nService.t(key);
  const locale = i18nService.getLanguage();
  return <div className="grid grid-cols-2 gap-2">
    <label className={label}>{t('pptPickScenario')}
      <select className={control} value={value.role ?? ''} onChange={e => change({
        role: e.target.value as Audience || undefined, theme: value.theme,
      })}>
        <option value="">{t('pptScenarioAuto')}</option>
        {Object.values(Audience).map(r => <option key={r} value={r}>{scenarios[r].title[locale]}</option>)}
      </select>
    </label>
    <label className={label}>{t('pptPickDirection')}
      <select className={control} disabled={constrained || !value.role} value={constrained ? '' : value.theme ?? ''}
        onChange={e => change({ ...value, theme: e.target.value as Theme || undefined })}>
        <option value="">{t(constrained ? 'pptFollowBrand' : 'pptScenarioAuto')}</option>
        {Object.values(Theme).map(s => <option key={s} value={s}>{directions[s][locale]}</option>)}
      </select>
    </label>
    {value.role && <p className="col-span-2 text-xs leading-5 text-secondary">{scenarios[value.role].guide[locale]}</p>}
  </div>;
}

export function VersionPreview({ library, selected, data }: {
  library: TemplateLibrary; selected: TemplateRevision; data: string;
}) {
  const t = (key: string) => i18nService.t(key);
  const [peer, compare] = useState('');
  const versions = library.snapshot?.revisions.filter(r => r.scope === selected.scope && r.id !== selected.id
    && r.name.normalize().toLowerCase() === selected.name.normalize().toLowerCase()) ?? [];
  const other = useRevisionFile(library, versions.some(r => r.id === peer) ? TemplateSelection.Library + peer : '');
  const labelFor = (r: TemplateRevision) => 'v' + r.version + ' · ' + t('pptCreationPages').replace('{count}', String(r.pages));
  return <Suspense fallback={<p>{t('pptLoadingLibrary')}</p>}>
    {versions.length > 0 && <label className={label}>{t('pptCompareRevision')} · {labelFor(selected)}
      <select value={other.revision?.id ?? ''} className={control + ' mb-2'} disabled={library.busy}
        onChange={e => compare(e.target.value)}>
        <option value="">{t('pptSingleRevision')}</option>
        {versions.map(r => <option key={r.id} value={r.id}>{labelFor(r)}</option>)}
      </select>
    </label>}
    <TemplatePreview data={data} />
    {other.file && other.revision && <div className="mt-4 border-t border-border pt-3">
      <p className="mb-2 text-xs text-secondary">{t('pptComparisonOnly')} · {labelFor(other.revision)}</p>
      <TemplatePreview key={other.revision.id} data={other.file.base64Data} />
    </div>}
  </Suspense>;
}

export function PptTemplatePicker({ library, catalog, id, selected, read, expanded }: {
  library: TemplateLibrary; catalog: PptCatalog; id: string; selected?: TemplateRevision;
  read: (file: File) => Promise<{ base64Data: string }>; expanded: boolean;
}) {
  const t = (key: string) => i18nService.t(key);
  const locale = i18nService.getLanguage();
  const { run, snapshot, project, select } = library;
  const [file, setFile] = useState<File>();
  const [name, setName] = useState('');
  const [failed, fail] = useState(false);
  const [team, setTeam] = useState(false);
  const [removing, remove] = useState<string>();
  const scope = team ? TemplateScope.Team : TemplateScope.Personal;
  const upload = async () => {
    if (!file || !name.trim()) return;
    fail(false);
    try {
      const { base64Data } = await read(file);
      const result = await run({ action: TemplateAction.Save, name: name.trim(), scope, base64Data });
      const saved = result?.revisions.find(r => r.scope === scope && r.active &&
        r.name.normalize().toLowerCase() === name.trim().normalize().toLowerCase());
      if (saved) {
        setFile(undefined);
        setTeam(false);
        setName('');
        select(TemplateSelection.Library + saved.id);
      }
    } catch { fail(true); }
  };
  const revisionId = selected?.id;
  const pinned = snapshot?.pinned;
  const managed = selected && (selected.scope === TemplateScope.Personal || snapshot?.canPublish);
  const unavailable = id.startsWith(TemplateSelection.Library) && !selected;
  const rows = snapshot?.revisions ?? [];
  const recent = rows.find(r => r.id === snapshot?.recent?.id);
  return <fieldset className="min-w-0 space-y-2 text-xs" disabled={library.busy}>
    <label className={label}>{t('pptCreationTemplate')}
      <select className={control} value={id} onChange={e => { remove(undefined); select(e.target.value); }}>
        <option value="">{t('pptCreationNoTemplate')}</option>
        <option value={TemplateSelection.Upload}>{t('pptExplicitUse')}</option>
        {unavailable && <option disabled value={id}>{t('pptPinMissing')}</option>}
        {[TemplateScope.Personal, TemplateScope.Team].map(group => rows.some(r => r.scope === group) &&
          <optgroup key={group} label={t(group === TemplateScope.Personal ? 'pptLibraryPersonal' : 'pptLibraryTeam')}>
            {rows.filter(r => r.scope === group).map(r => <option key={r.id} value={TemplateSelection.Library + r.id}>
              {r.name} · v{r.version}{r.id === pinned ? ' · ' + t('pptPinned') : r.active ? ' · ' + t('pptCurrent') : ''}
            </option>)}
          </optgroup>)}
        <optgroup label={t('pptOfficeCatalog')}>
          {catalog.templates.map(r => <option key={r.id} value={r.id}>{r.title[locale]}</option>)}
        </optgroup>
      </select>
    </label>
    {recent && snapshot?.recent && <div className="flex flex-wrap items-center gap-2 text-secondary">
      <span>{t('pptLastUsedHere')} · {new Date(snapshot.recent.at).toLocaleString(locale)}</span>
      {recent.id !== revisionId && <button className={button + ' max-w-full truncate'} type="button"
        onClick={() => { remove(undefined); select(TemplateSelection.Library + recent.id); }}>
        {t('pptUseLast')} · {recent.name} v{recent.version}
      </button>}
    </div>}
    {library.busy && <p role="status">{t('pptLoadingLibrary')}</p>}
    {(failed || library.error || unavailable) && <p className="text-destructive" role="alert">{t(unavailable ? 'pptPinMissing' : 'pptLibraryError')}</p>}
    {(selected || pinned) && <div className="space-y-1.5">
      <p className="truncate text-secondary" title={project}>{project ? t('pptReadOnlyProject') + ' · ' + project : t('pptNoProject')}</p>
      <div className="flex flex-wrap gap-1">
        {selected && project && pinned !== revisionId && <button type="button" className={button}
          onClick={() => void run({ action: TemplateAction.Pin, id: revisionId })}>{t('pptPinHere')}</button>}
        {pinned && <button type="button" className={button} onClick={async () => {
          if (await run({ action: TemplateAction.Pin })) select(unavailable ? '' : id);
        }}>{t('pptUnpin')}</button>}
        {managed && !selected.active && <button type="button" className={button}
          onClick={() => void run({ action: TemplateAction.Activate, scope: selected.scope, id: revisionId })}>{t('pptRestore')}</button>}
        {managed && <button type="button" className={button} onClick={() => remove(revisionId)}>{t('pptRemove')}</button>}
      </div>
      {managed && removing === revisionId && <div className="space-y-1 text-destructive">
        <p>{t('pptRemoveHint')}</p>
        <button type="button" className={button} onClick={() => remove(undefined)}>{t('cancel')}</button>
        <button type="button" className={button} onClick={async () => {
          if (await run({ action: TemplateAction.Remove, scope: selected.scope, id: revisionId })) {
            remove(undefined);
            select('');
          }
        }}>{t('pptRemove')}</button>
      </div>}
    </div>}
    {library.available && <details open={expanded || undefined} className="rounded-xl border border-border bg-surface-raised/50 p-3">
      <summary className="cursor-pointer font-medium text-primary">{t('pptLibraryImport')}</summary>
      <p className="my-2 leading-5 text-secondary">{t('pptLibraryHint')}</p>
      <label className="block cursor-pointer rounded-lg border border-dashed border-border-input bg-background px-2 py-2.5 text-center text-primary">
        {file?.name ?? t('pptSelectPpt')}
        <input type="file" className="sr-only" accept=".pptx" onChange={event => {
          const next = event.target.files?.[0];
          event.target.value = '';
          if (!next) return;
          setFile(next);
          setName(next.name.replace(/\.pptx$/i, '').replace(/[^\p{L}\p{N} _()+-]/gu, ' ').trim().slice(0, 70));
          setTeam(false);
          fail(false);
        }}/>
      </label>
      {file && <>
        <input aria-label={t('pptLibraryTitle')} maxLength={70} value={name} className={control} placeholder={t('pptLibraryTitle')}
          onChange={e => setName(e.target.value)} />
        {snapshot?.canPublish && <label className="my-2 flex items-center gap-2">
          <input type="checkbox" checked={team} onChange={event => setTeam(event.target.checked)} />{t('pptTeamAdmin')}
        </label>}
        <p className="my-2 leading-5 text-secondary">{t(team ? 'pptPublishHint' : 'pptLocalOnly')}</p>
        <button type="button" className={button} disabled={!name.trim()} onClick={() => void upload()}>{t(team ? 'pptPublish' : 'pptSaveHere')}</button>
      </>}
    </details>}
  </fieldset>;
}
