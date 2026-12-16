import { analytics } from '../model/AppAnalytics';
import { tapOutsideEditors } from '../model/KeyboardDismiss';
import { ModelPromotion, modelPromotion } from '../model/ModelPromotion';
import { modelPriceBadge, ModelPromotionBadge } from './ModelPriceBadge';
import { iconTint } from './IconTint';
import { SheetIconButton, sheetHandle } from './SheetIconButton';
import { common } from '@kit.AbilityKit';
import { CloudModelChoice,CloudPickerItem,followPickerItems } from '../model/CloudModels';
import { interfaceText } from '../model/InterfaceText';
import { ModelBrandIcon } from './ModelBrandIcon';
import { multiplierLabel,pickerTags,PricedModel } from '../model/ModelPricing';
import { watchPickerPrices } from '../model/ModelPickerPrices';
import { playTapFeedback } from './CopyFeedback';

interface PricedCloudRow { item:CloudPickerItem; tags:string[]; promotion?:ModelPromotion }

@Component
export struct CloudModelSheet {
  @Prop rows:CloudModelChoice[] = [];
  @Prop selected?:CloudModelChoice = undefined;
  @Prop searchable:boolean = false;
  @Prop busy:boolean = false;
  @Prop locked:boolean = false;
  @Prop banner:string = '';
  @Prop emptyTitle:string = '暂无可用模型';
  @Prop emptyHint:string = '当前账号还没有可用于云端对话的模型';
  onClose:()=>void = () => {};
  onRefresh:()=>void = () => {};
  onSelect:(choice:CloudModelChoice)=>void = () => {};
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private readonly searchField: SearchController = new SearchController();
  private searchFocused: boolean = false;
  @State query:string = '';
  @State prices:PricedModel[] = [];
  @State presets:PricedModel[] = [];
  @StorageProp('overlayWindowWidth') windowWidth:number = 400;
  @StorageProp('appFontScale') fontScale:number = 1;
  private stopPrices?:()=>void;
  private tr(text:string):string { return interfaceText(text,this.language); }
  private context():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  aboutToAppear():void {
    this.stopPrices = watchPickerPrices(this.context(),rows => { this.prices = rows; },rows => { this.presets = rows; });
  }
  aboutToDisappear():void { this.stopPrices?.(); }
  private matches():CloudPickerItem[] { return followPickerItems(this.rows,this.selected,this.query); }
  private pricedRows():PricedCloudRow[] {
    return this.matches().map((item:CloudPickerItem):PricedCloudRow => ({
      item:item, tags:this.tags(item.choice),
      promotion:item.choice.presetId ? undefined : modelPromotion(item.choice.modelRef,'subscription',this.prices)
    }));
  }
  private showsSearch():boolean { return this.searchable && (this.rows.length>=4 || !!this.query); }
  private largeText():boolean { return this.fontScale >= 1.5; }
  private compactRows():boolean { return this.windowWidth < 400 && this.fontScale <= 1.1; }
  private tags(row:CloudModelChoice):string[] {
    if (!row.presetId) return pickerTags(row.modelRef,'subscription',this.prices,this.presets,Date.now());
    const label = multiplierLabel(row.costMultiplier);
    return label ? [label] : [];
  }
  @Builder
  field() {
    Search({controller:this.searchField,value:this.query,placeholder:this.tr('搜索模型…')}).id('cloud-model-search').width('100%')
      .constraintSize({minHeight:44}).margin({top:4,bottom:4})
      .backgroundColor($r('app.color.surface')).border({width:0.5,color:$r('app.color.border'),radius:22})
      .onFocus(() => { this.searchFocused = true; }).onBlur(() => { this.searchFocused = false; })
      .onChange(value => { this.query = value; }).accessibilityText(this.tr('搜索模型…'))
  }
  @Builder
  priceLabels(tags:string[],promotion:ModelPromotion|undefined) {
    if (tags.some(tag => !tag.startsWith('x')) || promotion) {
      Column({space:3}) {
        ForEach(tags.filter(tag => !tag.startsWith('x')),(tag:string) => {
          modelPriceBadge(this.tr(tag),tag === '限时免费')
        },(tag:string) => tag)
        if (promotion) { ModelPromotionBadge({promotion:promotion,language:this.language}) }
      }.alignItems(HorizontalAlign.Start)
    }
    ForEach(tags.filter(tag => tag.startsWith('x')),(tag:string) => {
      Text(tag).fontSize(11).maxLines(1).fontColor($r('app.color.secondary'))
    },(tag:string) => tag)
  }
  @Builder
  choice(item:CloudPickerItem,tags:string[],promotion?:ModelPromotion) {
    if (item.heading) {
      Text(this.tr(item.heading)).width('100%').fontSize(13.5).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.secondary')).padding({top:item.heading==='更多' ? (this.compactRows() ? 10 : 20) : 0,bottom:4})
    }
    if (!item.choice.modelRef) {
      Column() {
        Text(item.choice.displayName).fontSize(16).lineHeight('24fp').fontColor($r('app.color.secondary'))
        if (item.choice.reason) { Text(item.choice.reason).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary')) }
      }.width('100%').alignItems(HorizontalAlign.Start).padding({top:10,bottom:10}).accessibilityGroup(true).enabled(false)
    } else {
      Row({space:12}) {
        ModelBrandIcon({name:item.choice.displayName,modelId:item.choice.modelRef,diameter:20})
        Text(item.choice.displayName).fontSize(16).lineHeight('24fp').layoutWeight(1).fontColor($r('app.color.ink'))
        if (tags.length || promotion) {
          Row({space:8}) { this.priceLabels(tags,promotion) }
        }
        if (item.selected) { Image($r('app.media.device_check')).width(18).height(18).scale({x:1.05,y:1.05}).colorFilter(iconTint($r('app.color.ink'))) }
      }.width('100%').constraintSize({minHeight:this.compactRows() ? 44 : 52}).enabled(!this.locked)
        .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilitySelected(item.selected)
        .onClick(() => {
          analytics.record('model_selected',{page:this.searchable ? 'cloud_new' : 'cloud_followup',
            selection_mode:item.selected ? 'keep' : 'selected'});
          if (!item.selected) playTapFeedback();
          this.onSelect(item.choice);
        })
      if (item.divider) { Divider().strokeWidth(0.5).color($r('app.color.session_modal_border')) }
    }
  }
  build() {
    Column() {
      sheetHandle()
      Row() {
        SheetIconButton({label:this.tr('关闭'),action:this.onClose})
        Text(this.tr('云端模型')).layoutWeight(1).textAlign(TextAlign.Center).fontSize(17).lineHeight('24fp').fontWeight(600)
        SheetIconButton({icon:$r('app.media.device_refresh'),label:this.tr('刷新'),busy:this.busy,action:this.onRefresh})
      }.width('100%')
      if (this.showsSearch() && !this.largeText()) { this.field() }
      Scroll() {
        Column() {
          if (this.banner) { Text(this.tr(this.banner)).width('100%').padding(12).borderRadius(14).backgroundColor($r('app.color.context')) }
          if (this.showsSearch() && this.largeText()) { this.field() }
          if (this.busy && !this.rows.length) {
            Column({space:8}) {
              LoadingProgress().width(20).height(20).color($r('app.color.history_neutral'))
              Text(this.tr('正在加载云端选项…')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
            }.width('100%').padding({top:44,bottom:44})
          } else if (this.query.trim() && !this.matches().length) {
            Column({space:6}) {
              Image($r('app.media.drawer_search')).width(24).height(24).colorFilter(iconTint($r('app.color.secondary')))
              Text(this.tr('没有找到匹配的模型')).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
              Text(this.tr('试试其他模型名称或厂商关键词')).fontSize(14).lineHeight('20fp')
                .textAlign(TextAlign.Center).fontColor($r('app.color.secondary'))
              Button(this.tr('清除搜索'),{type:ButtonType.Normal,stateEffect:false}).fontSize(15.5).fontWeight(600)
                .backgroundColor(Color.Transparent).fontColor($r('app.color.history_active'))
                .constraintSize({minHeight:44}).onClick(() => { this.query = ''; })
            }.width('100%').padding({top:16,bottom:16})
          } else if (!this.rows.length) {
            Column({space:8}) {
              Image(this.emptyTitle==='暂无可用模型' ? $r('app.media.cloud_reply_model') : $r('app.media.reply_alert_circle'))
                .width(24).height(24).colorFilter(iconTint($r('app.color.ink')))
              if (this.emptyTitle==='加载失败，点击重试') {
                Button(this.tr(this.emptyTitle),{type:ButtonType.Normal,stateEffect:false}).fontSize(15.5).fontWeight(600)
                  .backgroundColor(Color.Transparent).fontColor($r('app.color.history_active'))
                  .constraintSize({minHeight:44}).enabled(!this.busy && !this.locked).onClick(this.onRefresh)
              } else {
                Text(this.tr(this.emptyTitle)).fontSize(15.5).lineHeight('22fp').fontWeight(600)
                  .textAlign(TextAlign.Center).fontColor($r('app.color.ink'))
              }
              Text(this.tr(this.emptyHint)).fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary')).textAlign(TextAlign.Center)
            }.width('100%').padding({left:20,right:20,top:44,bottom:44})
          }
          ForEach(this.pricedRows(),(row:PricedCloudRow) => {
            this.choice(row.item,row.tags,row.promotion)
          },(row:PricedCloudRow) => JSON.stringify(row))
        }.width('100%').padding({top:this.compactRows() ? 8 : 16,bottom:this.compactRows() ? 8 : 16})
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%').padding({left:16,right:16})
      .parallelGesture(TapGesture().onAction((event:GestureEvent) => {
        if (this.searchFocused && tapOutsideEditors(this.getUIContext(),event,['cloud-model-search'])) {
          this.searchField.stopEditing();
          this.getUIContext().getFocusController().clearFocus();
        }
      }))
  }
}
