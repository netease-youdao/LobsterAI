import { common } from '@kit.AbilityKit';
import { PricedModel } from './ModelPricing';
import { loadCatalog, loadPresets } from './ModelPricingRequest';

const dayMillis = 86400000;

function nextPriceRefresh(rows:PricedModel[],now:number):number {
  let delay = dayMillis;
  for (const model of rows) {
    for (const bound of [model.limitedFreeStartAt,model.limitedFreeEndAt]) {
      const until = Date.parse(bound || '') - now;
      if (until > 0) delay = Math.min(delay,until + 100);
    }
  }
  return delay;
}

// Both pickers need fresh rates when returning to the foreground and at promotion boundaries.
// Keep the public catalog and signed-in preset prices independent so either may fail.
export function watchPickerPrices(context:common.UIAbilityContext,models:(rows:PricedModel[])=>void,
  presets:(rows:PricedModel[])=>void):()=>void {
  const hub = context.getApplicationContext().eventHub;
  let generation = 0;
  let timer = -1;
  const stop = ():void => {
    generation++;
    clearTimeout(timer);
  };
  const refresh = ():void => {
    stop();
    const current = generation;
    models([]);
    presets([]);
    loadPresets().then(rows => {
      if (current === generation) presets(rows);
    }).catch(() => {});
    loadCatalog().then(catalog => {
      if (current !== generation) return;
      models(catalog.textModels);
      timer = setTimeout(refresh,nextPriceRefresh(catalog.textModels,Date.now()));
    }).catch(() => {
      if (current === generation) timer = setTimeout(refresh,dayMillis);
    });
  };
  hub.on('lobsterBackground',stop);
  hub.on('lobsterForeground',refresh);
  refresh();
  return ():void => {
    stop();
    hub.off('lobsterBackground',stop);
    hub.off('lobsterForeground',refresh);
  };
}
