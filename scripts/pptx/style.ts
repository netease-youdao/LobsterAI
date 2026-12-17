import { styleSchema } from '../../src/shared/pptCreation/style';
import { Kind, type Page, planSchema, resolveDesign } from './plan';

function describe(page: Page) {
  return {
    kind: page.kind,
    image: 'image' in page && Boolean(page.image),
    ...('alongside' in page && page.alongside && { paired: true }),
    arrangement: page.arrangement,
    ...(page.kind === Kind.Chart && { chart: page.chart.type }),
    ...(page.kind === Kind.Table && { columns: page.rows[0].length, roles: page.roles, weights: page.weights }),
  };
}

/** Describe the intended sequence before pagination. Never serialize arbitrary keys, labels, values or source locations. */
export function exportStyle(input: unknown) {
  const plan = resolveDesign(planSchema.parse(input));
  return styleSchema.parse({ version: 1, design: plan.design, theme: plan.theme, appearance: plan.appearance, pages: plan.pages.map(describe) });
}

export function applyStyle(input: unknown, saved: unknown) {
  const plan = planSchema.parse(input);
  if (plan.design !== undefined) throw new Error('Choose one saved style or design.');
  const layout = styleSchema.parse(saved);
  if (plan.appearance && JSON.stringify(plan.appearance) !== JSON.stringify(layout.appearance)) {
    throw new Error('The selected style conflicts with the requested colors.');
  }
  if (layout.pages.length !== plan.pages.length) throw new Error('Confirm the new page order before reusing the style.');
  plan.pages.forEach((page, i) => {
    const expected = layout.pages[i], current = describe(page);
    if (expected.kind !== current.kind || expected.image !== current.image || expected.paired !== current.paired || expected.chart !== current.chart
      || expected.columns !== current.columns || (expected.roles && JSON.stringify(expected.roles) !== JSON.stringify(current.roles))
      || (current.arrangement && expected.arrangement && current.arrangement !== expected.arrangement)
      || (expected.weights && (expected.weights.length !== current.columns
        || (current.weights && JSON.stringify(expected.weights) !== JSON.stringify(current.weights))))) {
      throw new Error('Review the page type, layout or column roles before reusing the style on slide ' + (i + 1) + '.');
    }
    if (expected.arrangement) page.arrangement = expected.arrangement;
    if (page.kind === Kind.Table && expected.weights) page.weights = expected.weights;
  });
  if (layout.design) {
    const result = { ...plan, theme: layout.theme, design: layout.design, appearance: undefined };
    const expected = resolveDesign(result);
    if (expected.theme !== layout.theme || JSON.stringify(expected.appearance) !== JSON.stringify(layout.appearance)) {
      throw new Error('The saved design and colors do not match.');
    }
    return result;
  }
  return { ...plan, theme: layout.theme, appearance: layout.appearance };
}
