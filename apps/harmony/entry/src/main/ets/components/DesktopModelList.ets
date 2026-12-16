import { moreHorizontalIcon } from './MoreHorizontalIcon';
import { SystemBarLayer } from '../model/AppTheme';
import { ModelPromotion, modelPromotion } from '../model/ModelPromotion';
import { modelPriceBadge, ModelPromotionBadge } from './ModelPriceBadge';
import { common } from '@kit.AbilityKit';
import { LengthMetrics, router } from '@kit.ArkUI';
import { SettingsModel, subscriptionLocked } from '../model/AgentSettings';
import { interfaceText } from '../model/InterfaceText';
import { ModelBrandIcon } from './ModelBrandIcon';
import { ModelRestrictionDialog, ModelRestrictionState } from './ModelRestrictionDialog';
import { iconTint } from './IconTint';
import { watchPickerPrices } from '../model/ModelPickerPrices';
import { playTapFeedback } from './CopyFeedback';
import { PricedModel, pickerTags } from '../model/ModelPricing';

interface PricedDesktopRow { model:SettingsModel; tags:string[]; promotion?:ModelPromotion }

@Component
export struct DesktopModelList {
  @Prop @Watch('modelsChanged') models:SettingsModel[] = [];
  @Prop activeKey:string = '';
  initialSource:string = 'subscription';
  @Prop aliasLabel:string = '';
  @Prop missingAlias:boolean = false;
  select:(model:SettingsModel)=>void = () => {};
  configure:(model:SettingsModel)=>void = () => {};
  inherit:()=>void = () => {};
  close:()=>void = () => {};
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @StorageProp('appFontScale') fontScale:number = 1;
  @State modelSource:string = 'subscription';
  private readonly searchField: SearchController = new SearchController();
  private searchFocused: boolean = false;
  @State modelQuery:string = '';
  private notice?:CustomDialogController;
  private restrictedKey:string = '';
  @State restriction:ModelRestrictionState = new ModelRestrictionState();
  private modelsChanged():void {
    if (this.restrictedKey && !this.models.some(m => this.modelKey(m) === this.restrictedKey && subscriptionLocked(m))) {
      this.notice?.close();
      this.restrictedKey = '';
    }
  }
  private tr(value:string):string { return interfaceText(value,this.language); }
  private modelKey(m:SettingsModel):string { return JSON.stringify([m.modelRef,m.version]); }
  private context():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private largeText():boolean { return this.fontScale >= 1.5; }
  private configurable(m:SettingsModel):boolean {
    const options = m.thinking?.options;
    return m.available && Array.isArray(options) && options.some(level => typeof level === 'string' && !!level && level !== 'off');
  }
  private source(m:SettingsModel):string { return m.source === 'custom' ? 'custom' : 'subscription'; }
  private selected(m:SettingsModel):boolean { return m.available && this.modelKey(m) === this.activeKey; }
  private effectiveSource():string {
    return this.modelSource === 'custom' && this.models.some(m => this.source(m) === 'custom') ? 'custom' : 'subscription';
  }
  private rows():SettingsModel[] {
    const tokens = this.modelQuery.trim().toLowerCase().split(/\s+/).filter(word => !!word);
    const source = this.effectiveSource();
    const visible = this.models.filter(m => this.source(m) === source && tokens.every(word =>
      [m.displayName,m.providerLabel,m.modelId].some(field => field?.toLowerCase().includes(word))));
    return tokens.length ? visible : visible.sort((a,b) => Number(this.selected(b))-Number(this.selected(a)));
  }
  private shownHeading(m:SettingsModel,index:number):string {
    if (this.modelQuery.trim()) { return ''; }
    if (index === 0) { return this.selected(m) ? '当前使用' : this.effectiveSource() === 'custom' ? '自定义模型' : '全部模型'; }
    return index === 1 && this.models.some(row => this.source(row) === this.effectiveSource() && this.selected(row)) ? '更多' : '';
  }
  private tags(m:SettingsModel):string[] { return pickerTags(m.modelId,m.source,this.priceModels,this.pricePresets,Date.now()); }
  private updatePrices(rows:PricedModel[]):void {
    this.priceModels = rows;
    // The restriction may already be visible when the public pricing response arrives.
    if (!this.restrictedKey) return;
    const locked = this.models.find(m => this.modelKey(m) === this.restrictedKey && subscriptionLocked(m));
    this.restriction.priority = !!locked && this.tags(locked).includes('订阅优先');
  }
  private pricedRows():PricedDesktopRow[] {
    return this.rows().map((model:SettingsModel):PricedDesktopRow => ({
      model:model, tags:this.tags(model), promotion:modelPromotion(model.modelId,model.source,this.priceModels)
    }));
  }
  private tap(m:SettingsModel):void {
    this.getUIContext().getFocusController().clearFocus();
    if (!this.selected(m)) playTapFeedback();
    if (m.available) { this.select(m); return; }
    if (!subscriptionLocked(m) || this.restrictedKey) { return; }
    this.restrictedKey = this.modelKey(m);
    this.restriction.priority = this.tags(m).includes('订阅优先');
    const dialogBars = new SystemBarLayer();
    this.notice = new CustomDialogController({
      onWillDisappear:() => { dialogBars.hide(); this.restrictedKey = ''; },
      builder:ModelRestrictionDialog({bars:dialogBars,modelName:m.displayName || this.tr('未命名模型'),restriction:this.restriction,
        openPlans:() => { this.close(); router.pushUrl({url:'pages/PurchasePlans'}).catch(() => {}); }}),
      customStyle:true,autoCancel:true,maskColor:$r('app.color.modal_scrim'),alignment:DialogAlignment.Center,width:'100%'
    });
    this.notice.open();
  }
  @State priceModels:PricedModel[] = [];
  @State pricePresets:PricedModel[] = [];
  private stopPrices?:()=>void;
  aboutToAppear():void {
    this.modelSource = this.initialSource;
    this.stopPrices = watchPickerPrices(this.context(),rows => this.updatePrices(rows),rows => { this.pricePresets = rows; });
  }
  aboutToDisappear():void {
    this.notice?.close();
    this.stopPrices?.();
  }
  @Builder
  modelSearch() {
    Search({controller:this.searchField,value:this.modelQuery,placeholder:this.tr('搜索模型…')}).id('settings-model-search').constraintSize({minHeight:44})
      .width('calc(100% - 32vp)').margin({top:4,bottom:4}).backgroundColor($r('app.color.surface'))
      .border({width:0.5,color:$r('app.color.border'),radius:22}).accessibilityText(this.tr('搜索模型…'))
      .onFocus(() => { this.searchFocused = true; }).onBlur(() => { this.searchFocused = false; })
      .onChange(value => { this.modelQuery = value; })
  }

  @Builder
  labels(row:PricedDesktopRow,part:string) {
    ForEach(row.tags.filter(tag => (part === 'rate') === tag.startsWith('x')),(tag:string) => {
      if (tag.startsWith('x')) {
        Text(tag).fontSize(11).maxLines(1).fontColor($r('app.color.secondary'))
      } else {
        modelPriceBadge(this.tr(tag), tag === '限时免费')
      }
    },(tag:string) => tag)
    if (part === 'badges') {
      ModelPromotionBadge({promotion:row.promotion,language:this.language})
    }
  }
  @Builder
  modelRow(m:SettingsModel,row:PricedDesktopRow,index:number) {
    if (index > 0 && this.shownHeading(m,index) !== '更多') { Divider().strokeWidth(1).margin({left:20,right:20}) }
    if (this.shownHeading(m,index)) {
      Text(this.tr(this.shownHeading(m,index))).fontSize(14).fontWeight(500).fontColor($r('app.color.secondary'))
        .padding({left:20,right:20,top:index ? 18 : 0,bottom:4})
    }
    Row() {
      Row({space:11}) {
        ModelBrandIcon({name:m.displayName || '',modelId:m.modelId || '',provider:m.providerLabel || '',diameter:20})
        Column() {
          Flex({wrap:FlexWrap.Wrap,alignItems:ItemAlign.Center,space:{main:LengthMetrics.vp(7)}}) {
            Text(m.displayName || this.tr('未命名模型')).fontSize(16).maxLines(this.largeText() ? undefined : 1)
              .textOverflow({overflow:TextOverflow.Ellipsis}).fontColor(m.available ? $r('app.color.ink') : $r('app.color.secondary'))
            if (!this.largeText() && (row.promotion || row.tags.some(tag => !tag.startsWith('x')))) {
              Column({space:3}) { this.labels(row,'badges') }.alignItems(HorizontalAlign.Start)
            }
          }
          if (this.largeText() && (row.promotion || row.tags.length)) {
            Row({space:8}) {
              if (row.promotion || row.tags.some(tag => !tag.startsWith('x'))) {
                Column({space:3}) { this.labels(row,'badges') }.alignItems(HorizontalAlign.Start)
              }
              this.labels(row,'rate')
            }
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (!this.largeText()) { this.labels(row,'rate') }
        if (!m.available) { Image($r('app.media.desktop_model_lock')).width(15.75).height(15.75).colorFilter(iconTint($r('app.color.secondary'))) }
      }.id('settings-model-'+m.modelRef).layoutWeight(1).constraintSize({minHeight:54}).opacity(m.available ? 1 : 0.62)
        .padding({left:20,right:this.configurable(m) ? 4 : this.selected(m) ? 11 : 18,top:8,bottom:8})
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityDescription(m.available ? '' : this.tr('已锁定'))
        .accessibilitySelected(this.selected(m)).onClick(() => this.tap(m))
      if (this.configurable(m)) {
        Button({type:ButtonType.Circle,stateEffect:false}) {
          moreHorizontalIcon(16.8,$r('app.color.secondary'))
        }.id('settings-parameters-'+m.modelRef).width(48).height(48).padding(0).backgroundColor(Color.Transparent)
          .accessibilityText(this.tr('配置参数')+' · '+(m.displayName || this.tr('未命名模型'))).onClick(() => { this.getUIContext().getFocusController().clearFocus(); playTapFeedback(); this.configure(m); })
      }
      if (this.selected(m)) {
        Image($r('app.media.device_check')).width(18.9).height(18.9).colorFilter(iconTint($r('app.color.ink')))
          .accessibilityLevel('no').onClick(() => this.tap(m))
      }
    }.width('100%').padding({right:this.selected(m) ? 18 : this.configurable(m) ? 8 : 0})
  }
  private dismissSearch():void {
    if (!this.searchFocused) return;
    this.searchField.stopEditing();
    this.getUIContext().getFocusController().clearFocus();
  }
  build() {
    Column() {
      if (!this.largeText() && (this.models.length >= 4 || !!this.modelQuery)) { this.modelSearch() }
      if (this.models.some(m => this.source(m) === 'custom')) {
        Row({space:4}) {
          ForEach(['subscription','custom'],(source:string) => {
            Button(this.tr(source === 'custom' ? '自定义模型' : '套餐模型'),{stateEffect:false}).id('model-source-'+source).layoutWeight(1)
              .constraintSize({minHeight:32}).fontSize(14).fontWeight(this.modelSource === source ? 500 : 400)
              .fontColor(this.modelSource === source ? $r('app.color.ink') : $r('app.color.secondary'))
              .border({width:0.5,color:this.modelSource === source ? $r('app.color.border') : Color.Transparent,radius:20})
              .backgroundColor(this.modelSource === source ? (this.dark ? '#262B38' : '#FFFFFF') : Color.Transparent)
              .accessibilitySelected(this.modelSource === source).onClick(() => {
                if (this.modelSource !== source) playTapFeedback();
                this.modelSource = source;
              })
          })
        }.width('calc(100% - 32vp)').padding({left:3,right:3,top:6,bottom:6}).margin({top:12,bottom:12})
          .backgroundColor(this.dark ? '#151821' : '#F1F2F7').borderRadius(24)
          .parallelGesture(TapGesture().onAction(() => this.dismissSearch()))
      }
      Scroll() {
        Column() {
          if (this.largeText() && (this.models.length >= 4 || !!this.modelQuery)) { this.modelSearch() }
          // Keep the dismiss gesture off the input, including when it scrolls with the list.
          Column() {
            if (this.modelQuery.trim() && !this.rows().length) {
              Column({space:6}) {
                Image($r('app.media.drawer_search')).width(24).height(24).colorFilter(iconTint($r('app.color.secondary')))
                Text(this.tr('没有找到匹配的模型')).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
                Text(this.tr('试试其他模型名称或厂商关键词')).fontSize(14).lineHeight('20fp')
                  .textAlign(TextAlign.Center).fontColor($r('app.color.secondary'))
                Button(this.tr('清除搜索'),{type:ButtonType.Normal,stateEffect:false}).fontSize(15.5).fontWeight(600)
                  .backgroundColor(Color.Transparent).fontColor($r('app.color.history_active'))
                  .constraintSize({minHeight:44}).onClick(() => { this.modelQuery = ''; })
              }.width('100%').padding({top:16,bottom:16})
            } else if (this.modelQuery.trim()) { Text(this.tr('搜索结果')).fontSize(14).margin({left:20}) }
            if (!this.models.length) { Text(this.tr('暂无可用模型，请连接电脑并刷新模型列表。')).margin({left:20,right:20}) }
            if (!this.modelQuery.trim() && this.effectiveSource() === 'subscription') {
              if (this.aliasLabel) {
                Text(this.tr(this.aliasLabel)).id('model-inherit').width('100%').constraintSize({minHeight:54}).padding({left:20,right:20})
                  .fontSize(16).onClick(() => { playTapFeedback(); this.inherit(); })
              } else if (this.missingAlias) {
                Text(this.tr('当前 Agent 没有可用的默认模型，请选择一个模型。')).padding({left:20,right:20}).fontColor($r('app.color.secondary'))
              }
            }
            ForEach(this.pricedRows(),(row:PricedDesktopRow,index:number) => {
              this.modelRow(row.model,row,index)
            },(row:PricedDesktopRow,index:number) => JSON.stringify([row,index,this.selected(row.model),this.shownHeading(row.model,index)]))
          }.width('100%').alignItems(HorizontalAlign.Start)
            .constraintSize({minHeight:this.largeText() ? 'calc(100% - 92vp)' : 'calc(100% - 40vp)'})
            .parallelGesture(TapGesture().onAction(() => this.dismissSearch()))
        }.width('100%').alignItems(HorizontalAlign.Start)
          .padding({top:this.models.some(m => this.source(m) === 'custom') ? 4 : 16,bottom:24})
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%')
  }
}
