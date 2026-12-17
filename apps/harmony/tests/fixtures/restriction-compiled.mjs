import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {join} from 'node:path';
import {pickerTags} from '../../entry/src/main/ets/model/ModelPricing.ts';
import {subscriptionLocked} from '../../entry/src/main/ets/model/AgentSettings.ts';

const dir=join(process.env.LOBSTER_HARMONY_BUILD,'entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/components');

test('compiled restriction dialog builder passes live pricing state and opens only once',()=>{
  const src=readFileSync(join(dir,'DesktopModelList.ts'),'utf8')
    .replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
  const dialogs=[];
  const prototype=runInNewContext(stripTypeScriptTypes(src+'\nDesktopModelList.prototype',{mode:'transform'}),{
    ViewPU:class {static create(dialog){dialogs.push(dialog);}},
    ModelRestrictionDialog:class {
      constructor(_parent,params){this.params=params;}
      setController(controller){this.controller=controller;}
    },
    CustomDialogController:class {
      constructor(options){this.options=options;}
      open(){this.options.builder();}
      close(){this.options.onWillDisappear();}
    },
    DialogAlignment:{Center:0},SystemBarLayer:class {hide(){}},playTapFeedback(){},subscriptionLocked,pickerTags
  });
  const locked={modelId:'beta',modelRef:'opaque',version:'1',source:'subscription',available:false,
    displayName:'Beta',unavailableReason:'PERMISSION_DENIED'};
  const view={models:[locked],priceModels:[],pricePresets:[],restriction:{priority:false},
    getUIContext:()=>({getFocusController:()=>({clearFocus(){}})}),select:()=>assert.fail('locked model selected')};
  for(const key of ['tap','tags','selected','updatePrices','modelKey'])view[key]=prototype[key];
  view.tap(locked);
  view.tap(locked);
  assert.equal(dialogs.length,1);
  assert.equal(dialogs[0].params.restriction,view.restriction);
  assert.equal(dialogs[0].params.restriction.priority,false);
  view.updatePrices([{modelId:'beta',subscriptionPriority:'true'}]);
  assert.equal(dialogs[0].params.restriction.priority,true);
  dialogs[0].controller.close();
  assert.equal(view.restrictedKey,'');
  view.tap(locked);
  assert.equal(dialogs.length,2);
});
