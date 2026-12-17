import { navigationPadding } from '../components/GlassSurface';
import { analytics } from '../model/AppAnalytics';
import { ActivityIndicator } from '../components/ActivityIndicator';
import { ProfileRetryAction } from '../components/ProfileRetryAction';
import { SystemBarLayer } from '../model/AppTheme';
import { ProfileNavigationButton } from '../components/ProfileNavigationButton';
import { common } from '@kit.AbilityKit';
import { modelLogo } from '../model/ModelLogo';
import { interfaceText } from '../model/InterfaceText';
import { router } from '@kit.ArkUI';
import { PriceCatalog, PricedModel, PriceTier, modelTags, pricingDescription, numberText, rangeText, mediaLabel } from '../model/ModelPricing';
import { loadCatalog } from '../model/ModelPricingRequest';

const categories:string[] = ['文本','图片','视频'];
@Entry
@Component
struct ModelPricing {
  private bars:SystemBarLayer = new SystemBarLayer();
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @StorageProp('testEnvironment') @Watch('environmentChanged') testEnvironment:boolean = false;
  private tr(source:string):string { return interfaceText(source,this.language); }
  @State category:number = 0;
  @State catalog:PriceCatalog | undefined = undefined;
  @State failed:boolean = false;
  private epoch:number = 0;
  private visible:boolean = false;
  private scroll:Scroller = new Scroller();
  @State largeText:boolean = false;
  onPageShow():void {
    analytics.page('modelPricing');
    if (this.visible) return;
    this.visible = true;
    this.bars.page(this.getUIContext().getHostContext() as common.UIAbilityContext,$r('app.color.pricing_surface'));
    this.largeText = ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) >= 1.5;
    this.reload();
  }
  onPageHide():void { this.visible = false; this.bars.hide(); this.epoch++; }
  private environmentChanged():void {
    if (this.visible) this.reload();
  }
  private chooseCategory(index:number):void {
    if (this.category === index) return;
    analytics.record('pricing_action',{operation:'change_category',category:['text','image','video'][index]});
    this.category = index;
    this.scroll.scrollEdge(Edge.Top);
  }
  private async reload():Promise<void> {
    const epoch = ++this.epoch;
    this.failed = false;
    this.catalog = undefined;
    try {
      const result = await loadCatalog();
      if (epoch === this.epoch) this.catalog = result;
    } catch (_) { if (epoch === this.epoch) this.failed = true; }
  }
  private models():PricedModel[] {
    if (!this.catalog) return [];
    return [this.catalog.textModels,this.catalog.imageModels,this.catalog.videoModels][this.category];
  }
  @Builder
  label(value:string) { Text(value).fontSize(12).lineHeight('16fp').fontColor($r('app.color.pricing_secondary')) }
  @Builder
  price(value:string) {
    Text(value).fontSize(16).lineHeight('22fp').fontWeight(FontWeight.Medium).fontFeature('"tnum" 1')
      .fontColor($r('app.color.pricing_primary'))
  }
  @Builder
  rate(label:string,value:string) {
    Column({space:4}) {
      this.label(this.tr(label))
      this.price(value)
    }.alignItems(HorizontalAlign.Start).layoutWeight(1)
  }
  @Builder
  rates(t:PriceTier,fallback?:PricedModel) {
    if (this.largeText) {
      Column({space:8}) {
        Text(this.tr('输入')+': '+numberText(t.inputCredits,fallback?.inputCredits)).fontSize(14).lineHeight('20fp').fontColor($r('app.color.pricing_primary'))
        Text(this.tr('输出')+': '+numberText(t.outputCredits,fallback?.outputCredits)).fontSize(14).lineHeight('20fp').fontColor($r('app.color.pricing_primary'))
        Text(this.tr('缓存命中')+': '+numberText(t.cacheInputCredits,fallback?.cacheInputCredits)).fontSize(14).lineHeight('20fp').fontColor($r('app.color.pricing_primary'))
      }.alignItems(HorizontalAlign.Start)
    } else {
      Row({space:8}) {
        this.rate('输入',numberText(t.inputCredits,fallback?.inputCredits))
        this.rate('输出',numberText(t.outputCredits,fallback?.outputCredits))
        this.rate('缓存命中',numberText(t.cacheInputCredits,fallback?.cacheInputCredits))
      }.width('100%').alignItems(VerticalAlign.Top)
    }
  }
  @Builder
  period(name:string,current:boolean,t:PriceTier) {
    Text(this.tr(name)+(current ? ' · '+this.tr('当前'):'')).fontSize(12).lineHeight('16fp').fontColor(current ? $r('app.color.pricing_current'):$r('app.color.pricing_secondary'))
      .padding({left:current ? 6 : 0,right:current ? 6 : 0,top:3,bottom:3}).borderRadius(4)
      .backgroundColor(current ? $r('app.color.pricing_current_surface') : Color.Transparent)
    this.rates(t)
  }
  @Builder
  card(m:PricedModel) {
    Column({space:12}) {
      Row({space:10}) {
        Stack() {
          Image(modelLogo(m.modelName,m.modelId,m.providerLabel)).width(24).height(24).objectFit(ImageFit.Contain)
            .accessibilityLevel('no')
        }.width(36).height(36).borderRadius(10).backgroundColor(Color.White)
        Text(m.modelName).fontColor($r('app.color.pricing_primary')).fontSize(16).lineHeight('22fp').fontWeight(FontWeight.Medium).layoutWeight(1)
      }.width('100%')
      if (modelTags(m,this.category === 0).length) {
        Scroll() {
          Row({space:4}) {
            ForEach(modelTags(m,this.category === 0),(tag:string) => {
              Text(this.tr(tag)).fontSize(12).lineHeight('16fp').fontWeight(FontWeight.Medium).maxLines(1)
                .padding({left:8,right:8,top:5,bottom:5}).borderRadius(6)
                .fontColor(tag === '订阅优先' ? $r('app.color.pricing_priority') : ['可读图','深度思考'].includes(tag) ? $r('app.color.pricing_capability') : $r('app.color.pricing_warning'))
                .backgroundColor(tag === '订阅优先' ? $r('app.color.pricing_priority_surface') : ['可读图','深度思考'].includes(tag) ? $r('app.color.pricing_capability_bg') : $r('app.color.pricing_warning_surface'))
            })
          }
        }.width('100%').scrollable(ScrollDirection.Horizontal).align(Alignment.Start).scrollBar(BarState.Off)
      }
      if (pricingDescription(m)) {
        Text(pricingDescription(m)).fontSize(14).lineHeight('20fp').fontColor($r('app.color.pricing_secondary'))
      }
      Column({space:8}) {
        if (this.category === 0) { this.label(this.tr('积分 / 百万 tokens')) }
        if (this.category === 0 && m.timeBasedPricing) {
          if (m.timeBasedPricing.offPeak) { this.period('空闲时段',m.timeBasedPricing.currentPeriod === 'offPeak',m.timeBasedPricing.offPeak) }
          if (m.timeBasedPricing.peak) {
            if (m.timeBasedPricing.offPeak) { Divider().strokeWidth(0.5).color($r('app.color.pricing_border')).margin({top:4,bottom:4}) }
            this.period('高峰时段',m.timeBasedPricing.currentPeriod === 'peak',m.timeBasedPricing.peak)
          }
        } else if (m.pricingTiers?.length) {
          ForEach(m.pricingTiers,(tier:PriceTier,index:number) => {
            if (index > 0) { Divider().strokeWidth(0.5).color($r('app.color.pricing_border')).margin({top:4,bottom:4}) }
            if (this.category === 0) {
              Text(rangeText(tier,this.language)).fontSize(12).lineHeight('16fp').fontColor($r('app.color.pricing_primary'))
              this.rates(tier,m)
            } else {
              Column({space:6}) {
                this.label(mediaLabel(tier,this.language))
                this.price(this.amount(tier.credits,tier.unitLabel ?? m.unitLabel,m.unitCredits))
              }.alignItems(HorizontalAlign.Start)
            }
          })
        } else if (this.category === 0) { this.rates(m) }
        else { this.price(this.amount(m.unitCredits,m.unitLabel)) }
      }.alignItems(HorizontalAlign.Start).width('100%').padding(12).borderRadius(10).backgroundColor($r('app.color.pricing_surface'))
    }.alignItems(HorizontalAlign.Start).padding(16).width('100%').backgroundColor($r('app.color.pricing_card')).borderRadius(16)
      .border({width:0.5,color:$r('app.color.pricing_border')})
  }
  private amount(n:number|string|undefined,unit?:string,fallback?:number|string):string {
    const value = numberText(n,fallback);
    if (typeof unit !== 'string' || !unit.trim()) return value;
    return this.tr('%@ 积分 / %@').replace('%@',value).replace('%@',() => unit);
  }
  build() {
    Column() {
      Stack({alignContent:Alignment.Start}) {
        Text(this.tr('模型与计费')).width('100%').textAlign(TextAlign.Center).fontSize(17).lineHeight('24fp')
          .fontWeight(600).fontColor($r('app.color.ink'))
        ProfileNavigationButton({label:this.tr('返回'), action:() => router.back()})
      }.width('100%').height(56).padding(navigationPadding())
      Row({space:4}) {
        ForEach(categories,(name:string,index:number) => {
          Stack() {
            Text(this.tr(name)).width('100%').constraintSize({minHeight:36}).padding({top:8,bottom:8}).textAlign(TextAlign.Center).fontSize(14).lineHeight('20fp').borderRadius(8)
              .fontColor(index === this.category ? $r('app.color.pricing_selected_text') : $r('app.color.pricing_secondary')).fontWeight(index === this.category ? FontWeight.Medium : FontWeight.Normal)
              .border({width:0.5,color:index === this.category ? $r('app.color.pricing_border') : Color.Transparent,radius:8})
              .backgroundColor(index === this.category ? $r('app.color.pricing_selected'):Color.Transparent)
          }.layoutWeight(1).constraintSize({minHeight:48}).accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.tr(name))
            .accessibilitySelected(index === this.category).onClick(() => this.chooseCategory(index))
        })
      }.padding({left:4,right:4}).margin({left:20,right:20,top:8,bottom:8}).borderRadius(12)
        .backgroundColor($r('app.color.pricing_track')).accessibilityRole(AccessibilityRoleType.TAB_BAR)
      Scroll(this.scroll) {
        Column({space:12}) {
          Column({space:8}) {
            Text(this.tr('选择适合你的模型')).fontSize(20).lineHeight('28fp').fontWeight(600).fontColor($r('app.color.pricing_primary'))
            Text(this.tr('对比 LobsterAI 提供的文本、图片、视频模型的能力与价格，帮你快速匹配你的工作流')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.pricing_secondary'))
          }.width('100%').alignItems(HorizontalAlign.Start)
          if (numberText(this.catalog?.creditsPerYuan) !== '—') { this.label(this.tr('价格换算：1元 = %@ 积分').replace('%@',numberText(this.catalog?.creditsPerYuan))) }
          if (this.failed) {
            Column() {
              Text(this.tr('暂时无法加载模型目录，请重试。')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.pricing_primary'))
              ProfileRetryAction({controlId:'pricing-retry',label:this.tr('重新加载'),appearance:'pricing',
                action:() => {
                  if (!this.failed) return;
                  analytics.record('pricing_action',{operation:'retry'});
                  this.reload();
                }})
            }.width('100%').alignItems(HorizontalAlign.Start)
          } else if (!this.catalog) { Row() { ActivityIndicator() }.width('100%').padding(30).justifyContent(FlexAlign.Center) }
          else if (!this.models().length) {
            Text(this.tr('暂无模型')).fontSize(16).lineHeight('24fp').fontColor($r('app.color.pricing_secondary'))
              .padding({top:20,bottom:20})
          }
          else { ForEach(this.models(),(m:PricedModel) => { this.card(m) },(m:PricedModel,index:number) => JSON.stringify([this.category,index,m])) }
        }.alignItems(HorizontalAlign.Start).width('100%').constraintSize({maxWidth:760}).padding({left:20,right:20,top:12,bottom:20})
      }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
    }.width('100%').height('100%').backgroundColor($r('app.color.pricing_surface'))
  }
}
