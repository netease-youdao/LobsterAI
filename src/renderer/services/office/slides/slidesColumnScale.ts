import { SlidesEditError } from './slidesDeck';
import { create, descendants, el, elements, ensure, num, remove } from './slidesXml';

const marker = 'urn:lobsterai:presentation:column-scale:1';

/** Some viewers truncate the automatic value axis when all bar values are close.
 * Anchor only our new column charts. Do not constrain mixed signs or take over imported axes. */
export function syncColumnScale(chart: Document, initialize = false) {
  const plot = el(chart.documentElement, 'c:chart', 'c:plotArea');
  const bars = el(plot, 'c:barChart');
  const axis = el(plot, 'c:valAx');
  const scaling = el(axis, 'c:scaling');
  if (!plot || !bars || !axis || !scaling || elements(plot, 'c:valAx').length !== 1 || el(scaling, 'c:logBase')) return;
  if (initialize) {
    const managed = create(chart, 'c:ext', { uri: marker });
    managed.appendChild(chart.createElementNS(marker, 'column:baseline'));
    ensure(axis, 'c:extLst').appendChild(managed);
  } else if (!elements(el(axis, 'c:extLst'), 'c:ext').some(e => e.getAttribute('uri') === marker)) return;

  const values = elements(bars, 'c:ser').flatMap(series => {
    const cache = el(series, 'c:val', 'c:numRef', 'c:numCache');
    return cache ? descendants(cache, 'c:v').map(node => Number(node.textContent)) : [];
  });
  if (!values.length || values.some(v => !Number.isFinite(v))) throw new SlidesEditError('Cannot verify the column chart range.');
  const min = el(scaling, 'c:min'), max = el(scaling, 'c:max');
  if ((min && num(min, 'val') !== 0) || (max && num(max, 'val') !== 0)) {
    // A user has chosen explicit bounds. Preserve them and refuse an update that would now be hidden.
    if (values.some(n => n < (num(min, 'val') ?? -Infinity) || n > (num(max, 'val') ?? Infinity))) {
      throw new SlidesEditError('The new value exceeds the custom chart axis.');
    }
    return;
  }
  const positive = values.some(n => n > 0), negative = values.some(n => n < 0);
  if (negative) remove(min);
  else ensure(scaling, 'c:min', ['c:extLst']).setAttribute('val', '0');
  if (positive || !negative) remove(max);
  else ensure(scaling, 'c:max', ['c:min', 'c:extLst']).setAttribute('val', '0');
}
