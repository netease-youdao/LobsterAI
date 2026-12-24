import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

function fixture(manual = false,animations = undefined,deviceType = "tablet") {
  const code = readFileSync(new URL('../entry/src/main/ets/model/AppTheme.ets',import.meta.url),'utf8')
    .split('type BarPaint =')[1].replaceAll('export ','');
  const namespace = runInNewContext(stripTypeScriptTypes('type BarPaint ='+code)+
    '\n;({SystemBarLayer,bindThemeWindow,releaseThemeWindow,updateSystemBars});',
    {deviceInfo:{deviceType},$r: name => ({id:name})});
  const colors = {'app.color.home_canvas':0xffffffff,'app.color.drawer_canvas':0xfff7f8fa,
    'app.color.modal_scrim':0x5c000000,'app.color.ink':0xff131313};
  const ctx = {resourceManager:{getColorSync:key=>colors[key]}};
  const writes=[],releases=[];
  namespace.bindThemeWindow({getUIContext:()=>({createAnimator:options=>{
    if (!animations) throw Error('motion disabled in fixture');
    const animator={options,play(){},cancel(){this.cancelled=true;}};
    animations.push(animator);return animator;
  }}),setWindowBackgroundColor:()=>{},setWindowSystemBarProperties:props=>{
    writes.push({...props});return manual ? new Promise(done=>releases.push(done)) : Promise.resolve();
  }},ctx);
  return { ...namespace,ctx,colors,writes,releases,
    layer:()=>new namespace.SystemBarLayer(),last:()=>writes.at(-1) };
}
const tick = () => new Promise(done=>setImmediate(done));

test('device setup uses the grouped canvas through both safe areas and restores home and drawer colors', () => {
  const root = new URL('../entry/src/main/ets/',import.meta.url);
  const devices = readFileSync(new URL('components/DeviceSetup.ets',root),'utf8');
  const index = readFileSync(new URL('pages/Index.ets',root),'utf8');
  assert.match(devices,/\.backgroundColor\(\$r\('app\.color\.profile_canvas'\)\)/);
  assert.match(index,/\.backgroundColor\(this\.pageCanvas\(\)\)\s*\.borderRadius[^\n]+\s*\.expandSafeArea/);
  const methods = index.match(/  private (?:pageCanvas|syncShellBars)\([\s\S]*?\n  }/g);
  const page = runInNewContext(stripTypeScriptTypes('new class {\n'+methods.join('\n')+'\n}'),{$r:id=>id});
  let paint;
  Object.assign(page,{pageVisible:true,cancelResend(){},host:()=>({}),shellBars:{rootPage:(_,color)=>{paint=color;}}});
  for (const [devicesOpen,drawerOpen,expected] of [
    [true,false,'profile_canvas'],[true,true,'drawer_canvas'],[true,false,'profile_canvas'],[false,false,'home_canvas']
  ]) {
    Object.assign(page,{devicesOpen,drawerOpen});
    page.syncShellBars();
    assert.equal(paint,'app.color.'+expected);
  }
});

test('purchase canvas, fixed navigation background and sheet colors match the Android palette', () => {
  for (const [theme,canvas,surface,sheet,scrim] of [
    ['base','#F5F6FA','#FFFFFF','#FFFFFF','#33000000'],
    ['dark','#0B0C10','#191C26','#181B24','#80000000']
  ]) {
    const values = JSON.parse(readFileSync(new URL('../entry/src/main/resources/'+theme+'/element/color.json',import.meta.url),'utf8'));
    const colors = Object.fromEntries(values.color.map(item => [item.name,item.value.toUpperCase()]));
    assert.deepEqual([colors.profile_canvas,colors.surface,colors.session_modal_surface,colors.profile_sheet_scrim],
      [canvas,surface,sheet,scrim]);
  }
  const purchase = readFileSync(new URL('../entry/src/main/ets/pages/PurchasePlans.ets',import.meta.url),'utf8');
  assert.match(purchase,/this\.bars\.page\([^;]+\$r\('app\.color\.profile_canvas'\),\$r\('app\.color\.surface'\)\)/);
});

test('ArkUI receives a live mask resource for modal scrims in preview and device themes', async () => {
  const sources = new URL('../entry/src/main/ets/', import.meta.url);
  for (const file of globSync('**/*.ets', {cwd:fileURLToPath(sources)})) {
    const source = readFileSync(new URL(file, sources), 'utf8');
    assert.doesNotMatch(source, /getColorSync\s*\(\s*\$r\(['"]app\.color\.modal_scrim['"]\)\.id\s*\)/,
      file+' resolved modal_scrim before ArkUI could apply the active theme');
  }

  const cache = readFileSync(new URL('components/ProfileCacheRow.ets',sources),'utf8');
  const mask = cache.match(/\bmaskColor\s*:\s*([^,}\n]+)/)?.[1];
  assert.ok(mask, 'cache confirmation has a mask');
  const resource = runInNewContext(mask, {$r:id=>({id})});
  assert.equal(resource.id, 'app.color.modal_scrim');

  const env=fixture(), page=env.layer(), dialog=env.layer();
  page.page(env.ctx,'#FFFFFF');
  dialog.dialog(env.ctx,resource);
  for (const [theme,expected] of [['base','#a3a3a3'],['dark','#616161']]) {
    const values = JSON.parse(readFileSync(new URL('../entry/src/main/resources/'+theme+'/element/color.json',import.meta.url),'utf8'));
    const scrim = values.color.find(color => color.name === 'modal_scrim');
    env.colors[resource.id] = Number.parseInt(scrim.value.slice(1),16);
    env.updateSystemBars(env.ctx);
    await tick();
    assert.equal(env.last().statusBarColor,expected);
    assert.equal(env.last().navigationBarColor,expected);
  }
  env.releaseThemeWindow();
});

test('nested panels blend each visible edge, use current theme resources and restore by layer ownership',async()=>{
  const env=fixture(),page=env.layer(),sheet=env.layer(),dialog=env.layer(),cover=env.layer();
  page.page(env.ctx,{id:'app.color.drawer_canvas'},'#FFFFFF');
  sheet.sheet(env.ctx,'#E0E0E0','#80000000');
  dialog.dialog(env.ctx,'#80000000');
  await tick();
  assert.equal(env.last().statusBarColor,'#3d3e3e');
  assert.equal(env.last().navigationBarColor,'#707070');
  cover.page(env.ctx,'#000000','#FFFFFF');await tick();
  assert.equal(env.last().statusBarContentColor,'#ffffff');
  assert.equal(env.last().navigationBarContentColor,'#131313');
  env.colors['app.color.drawer_canvas']=0xff202020;
  env.updateSystemBars(env.ctx);
  sheet.hide();cover.hide();await tick();
  assert.equal(env.last().statusBarColor,'#101010');
  assert.equal(env.last().navigationBarColor,'#7f7f7f');
  dialog.hide();await tick();assert.equal(env.last().statusBarColor,'#202020');
  page.hide();await tick();assert.equal(env.last().statusBarColor,'#ffffff');
});

test('native writes settle in order when a dialog dismisses while an earlier update is pending',async()=>{
  const env=fixture(true),page=env.layer(),sheet=env.layer();
  page.page(env.ctx,'#101112');
  sheet.sheet(env.ctx,'#aabbcc');sheet.hide();
  assert.equal(env.writes.length,1);
  env.releases.shift()();await tick();
  assert.equal(env.writes.length,2);assert.equal(env.last().statusBarColor,'#101112');
  env.releases.shift()();await tick();
  env.releaseThemeWindow();
});

test('foreground restores both bar colors after the platform takes over the window appearance',async()=>{
  const env=fixture(true);
  const page=env.layer(), dialog=env.layer();
  page.page(env.ctx,'#ffffff','#e0e0e0');
  dialog.dialog(env.ctx,'#80000000');
  env.releases.shift()(); await tick();
  const expected=env.last();
  const ability=readFileSync(new URL('../entry/src/main/ets/entryability/EntryAbility.ets',import.meta.url),'utf8');
  const foregroundUpdate=ability.match(/onForeground\(\): void \{\s*(updateSystemBars\([^;]+;)/)[1];
  runInNewContext('(function(){'+foregroundUpdate+'})',{updateSystemBars:env.updateSystemBars}).call({context:env.ctx});
  // A write from the previous foreground interval is still in flight.
  env.releases.shift()(); await tick();
  assert.equal(env.writes.length,3);
  assert.deepEqual(env.last(),expected);
  env.releases.shift()(); await tick();
  env.updateSystemBars(env.ctx);
  assert.equal(env.writes.length,3);
  env.releaseThemeWindow();
});

test('Markdown reader and table sheet apply their own light and dark edges and release them in nesting order',async()=>{
  const file=new URL('../entry/src/main/ets/components/ReplyMarkdown.ets',import.meta.url);
  const code=readFileSync(file,'utf8');
  const method=(name)=>code.match(new RegExp('private '+name+'\\(\\): (?:void|Resource) \\{([\\s\\S]*?)\\n  \\}'))[1]
    .replaceAll(' as common.UIAbilityContext','');
  const makeMethod=(name)=>runInNewContext('(function(){'+method(name)+'})',{$r:id=>({id})});
  for(const [variant,expectedScrim] of [['base',0x70],['dark',0xa3]]){
    const env=fixture();
    const palette=JSON.parse(readFileSync(new URL('../entry/src/main/resources/'+variant+'/element/color.json',import.meta.url))).color;
    for(const item of palette) {
      const raw=item.value.slice(1);
      env.colors['app.color.'+item.name]=Number.parseInt(raw.length===6?'ff'+raw:raw,16);
    }
    const color=name=>'#'+(env.colors['app.color.'+name]&0xffffff).toString(16).padStart(6,'0');
    const page=env.layer(), reader=env.layer(), sheet=env.layer();
    const component={getUIContext:()=>({getHostContext:()=>env.ctx}),readerBars:reader,exportBars:sheet,
      readerTopPaint:makeMethod('readerTopPaint'),readerLanguage:'arkts'};
    page.page(env.ctx,'#778899'); makeMethod('showReaderBars').call(component); await tick();
    assert.equal(env.last().statusBarColor,color('code_toolbar'));
    assert.equal(env.last().navigationBarColor,color('code_reader_canvas'));
    component.readerLanguage=''; makeMethod('showReaderBars').call(component); await tick();
    assert.equal(env.last().statusBarColor,color('surface'));
    makeMethod('showExportBars').call(component); await tick();
    assert.equal(env.colors['app.color.table_export_scrim']>>>24,expectedScrim);
    const base=env.colors['app.color.surface'];
    const composite='#'+[16,8,0].map(s=>Math.round(((base>>>s)&255)*(1-expectedScrim/255)).toString(16).padStart(2,'0')).join('');
    assert.equal(env.last().statusBarColor,composite);
    assert.equal(env.last().navigationBarColor,color('session_modal_surface'));
    sheet.hide();await tick();assert.equal(env.last().statusBarColor,color('surface'));
    reader.hide();await tick();assert.equal(env.last().navigationBarColor,'#778899');
    env.releaseThemeWindow();
  }
  assert.match(code,/bindContentCover\(\$\$this\.expanded,[\s\S]*?onWillAppear:\(\) => this\.showReaderBars\(\),onWillDisappear:\(\) => this\.readerBars\.hide\(\)/);
  assert.match(code,/bindSheet\(\$\$this\.exporting,[\s\S]*?maskColor:\$r\('app.color.table_export_scrim'\)[\s\S]*?onWillAppear:\(\) => this\.showExportBars\(\),onWillDisappear:\(\) => this\.exportBars\.hide\(\)/);
  assert.match(code,/SheetIconButton\(\{label:this\.tr\('关闭'\),controlId:'table-export-close'/);
});

test('grouped pickers and the invoice use their respective sheet surfaces and masks',()=>{
  const sources=new URL('../entry/src/main/ets/',import.meta.url);
  for(const [file,flag,layer] of [
    ['pages/Index.ets','locationOpen','locationBars'],['pages/Index.ets','showCases','casesBars'],
    ['components/DrawerAgentDirectory.ets','open','directoryBars'],['pages/Billing.ets','sheetOpen','sheetBars']
  ]){
    const source=readFileSync(new URL(file,sources),'utf8');
    const start=source.indexOf('.bindSheet($$this.'+flag+',');
    assert.notEqual(start,-1,file);
    const bound=source.slice(start,start+750);
    const surface = flag === 'sheetOpen' ? 'session_modal_surface' : 'profile_canvas';
    assert.ok(bound.includes("backgroundColor:$r('app.color."+surface+"')"),flag);
    assert.match(bound,/maskColor:\s*\$r\('app.color.profile_sheet_scrim'\)/);
    // The inset examples sheet paints its own surface. Its exposed bottom
    // corners show the same dimmed home canvas as the status bar.
    const edge = flag === 'showCases' ? 'home_canvas' : surface;
    assert.match(bound,new RegExp(layer+"\\.sheet\\([^;\\n]+"+edge+"[^;\\n]+profile_sheet_scrim"));
  }
});

test('modal colors start during entrance and exit, and foreground restoration applies immediately',async()=>{
  const src=new URL('../entry/src/main/ets/',import.meta.url);
  for (const file of globSync('**/*.ets',{cwd:fileURLToPath(src)})) {
    const text=readFileSync(new URL(file,src),'utf8');
    for (const controller of text.split('new CustomDialogController({').slice(1)) {
      if (file==='components/HomeComposer.ets' && /^\s*builder:AttachmentMenu\(/.test(controller)) {
        // The attachment picker leaves the entire underlying page and both bars undimmed.
        const menu=controller.slice(0,controller.indexOf('\n    });'));
        assert.match(menu,/maskColor:Color\.Transparent\b/);
        assert.doesNotMatch(menu,/dialogBars|SystemBarLayer/);
        continue;
      }
      assert.match(controller,/^\s*onWillDisappear:\(\) => (?:dialogBars\.hide\(\)|\{\s*dialogBars\.hide\(\);[^{}]*\}),\s*(?:onDidDisappear:\(\) => \{[^{}]*\},\s*)?builder:\s*\w+\(\{bars:dialogBars,/,file);
    }
    assert.doesNotMatch(text,/onAppear:\s*\(\)\s*=>\s*this\.\w+Bars\.sheet\(/,file);
    assert.doesNotMatch(text,/onDisappear:\s*\(\)\s*=>\s*(?:\{\s*)?this\.\w+Bars\.hide\(/,file);
  }
  const animations=[];
  const env=fixture(false,animations),page=env.layer(),sheet=env.layer(),dialog=env.layer();
  page.page(env.ctx,'#ffffff');await tick();
  assert.equal(animations.length,0);
  sheet.sheet(env.ctx,'#eef0f3','#44000000');await tick();
  const entering=animations.at(-1);
  entering.onFrame(.20);await tick();
  const intermediate=parseInt(env.last().statusBarColor.slice(1,3),16);
  assert.ok(intermediate>0xbb&&intermediate<0xff);
  dialog.dialog(env.ctx,'#88000000');await tick();
  assert.equal(entering.cancelled,true);
  const nesting=animations.at(-1);
  const replacementStart=env.last().statusBarColor;
  assert.ok(Math.abs(parseInt(replacementStart.slice(1,3),16)-intermediate)<10);
  entering.onFinish();await tick();
  assert.equal(env.last().statusBarColor,replacementStart);
  nesting.onFinish();await tick();
  dialog.hide();await tick();animations.at(-1).onFinish();await tick();
  assert.equal(env.last().statusBarColor,'#bbbbbb');
  sheet.hide();await tick();
  const leaving=animations.at(-1);
  leaving.onFrame(.30);await tick();
  const halfway=parseInt(env.last().statusBarColor.slice(1,3),16);
  assert.ok(halfway>0xbb&&halfway<0xff);
  env.updateSystemBars(env.ctx,true);await tick();
  assert.equal(leaving.cancelled,true);
  assert.equal(env.last().statusBarColor,'#ffffff');
  env.releaseThemeWindow();
});

test('replacing a modal in one ArkUI event does not briefly uncover the previous page',async()=>{
  const env=fixture(),page=env.layer(),first=env.layer(),replacement=env.layer();
  page.page(env.ctx,'#ffffff');await tick();
  first.dialog(env.ctx,'#80000000');await tick();
  const count=env.writes.length;
  first.hide();replacement.dialog(env.ctx,'#80000000');await tick();
  assert.equal(env.writes.length,count);
  assert.equal(env.last().statusBarColor,'#7f7f7f');
  replacement.hide();await tick();
  assert.equal(env.last().statusBarColor,'#ffffff');
  env.releaseThemeWindow();
});

test('a phone native dialog covers the gesture bar once while in-page masks still tint both bars',async()=>{
  const env=fixture(false,undefined,'phone'),page=env.layer(),modal=env.layer();
  page.page(env.ctx,'#ffffff','#ffffff');
  modal.nativeDialog(env.ctx);await tick();
  assert.equal(env.last().statusBarColor,'#a3a3a3');
  assert.equal(env.last().navigationBarColor,'#ffffff');
  modal.hide();await tick();
  assert.equal(env.last().statusBarColor,'#ffffff');
  modal.dialog(env.ctx);await tick();
  assert.equal(env.last().navigationBarColor,'#a3a3a3');
});

test('the drawer can paint behind both system bars without overriding a modal or a subsequent page',async()=>{
  const env=fixture(),root=env.layer(),dialog=env.layer();
  root.rootPage(env.ctx,{id:'app.color.drawer_canvas'},true);await tick();
  assert.equal(env.last().statusBarColor,'#00000000');
  assert.equal(env.last().navigationBarColor,'#00000000');
  assert.equal(env.last().statusBarContentColor,'#131313');
  dialog.dialog(env.ctx,'#80000000');await tick();
  assert.equal(env.last().statusBarColor,'#7b7c7d');
  assert.equal(env.last().navigationBarColor,'#7b7c7d');
  dialog.hide();await tick();
  assert.equal(env.last().statusBarColor,'#00000000');
  root.rootPage(env.ctx,'#FFFFFF',false);await tick();
  assert.equal(env.last().statusBarColor,'#ffffff');
  assert.equal(env.last().navigationBarColor,'#ffffff');
  env.releaseThemeWindow();
});

test('restoring or choosing an explicit theme seeds the readers and avatar before window callbacks',async()=>{
  const file=readFileSync(new URL('../entry/src/main/ets/model/AppTheme.ets',import.meta.url),'utf8');
  const code=file.slice(file.indexOf('export const themeLabels'),file.indexOf('type BarPaint')).replaceAll('export ','');
  let stored=2,mode,dark;
  const ctx={getApplicationContext:()=>({setColorMode:value=>mode=value})};
  const theme=runInNewContext(stripTypeScriptTypes(code)+';({restoreTheme,chooseTheme})',{
    ConfigurationConstant:{ColorMode:{COLOR_MODE_LIGHT:1,COLOR_MODE_DARK:0,COLOR_MODE_NOT_SET:-1}},
    preferences:{getPreferencesSync:()=>({getSync:()=>stored,putSync:(_,v)=>stored=v,flush:async()=>{}})},
    AppStorage:{setOrCreate:(key,value)=>{assert.equal(key,'avatarDarkMode');dark=value;}}
  });
  theme.restoreTheme(ctx);
  assert.deepEqual([mode,dark],[0,true]);
  await theme.chooseTheme(ctx,1);
  assert.deepEqual([mode,dark,stored],[1,false,1]);
  await theme.chooseTheme(ctx,0);
  assert.equal(mode,-1);
});

test('launch screen and cloud badge use the active palette, with identical light and dark glyphs',()=>{
  const root=new URL('../entry/src/main/resources/',import.meta.url);
  let shape;
  for(const mode of ['base','dark']) {
    const values=JSON.parse(readFileSync(new URL(mode+'/element/color.json',root),'utf8'));
    const colors=Object.fromEntries(values.color.map(item=>[item.name,item.value]));
    assert.equal(colors.start_background,colors.home_canvas);
    const svg=readFileSync(new URL(mode+'/media/cloud_filled.svg',root),'utf8');
    assert.ok(svg.includes('fill="'+colors.cloud_accent+'"'));
    const glyph=svg.replace(colors.cloud_accent,'');
    if(shape) assert.equal(glyph,shape);
    shape=glyph;
  }
});
