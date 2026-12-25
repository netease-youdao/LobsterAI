import { navigationPadding, glassMenu } from '../components/GlassSurface';
import { playTapFeedback } from '../components/CopyFeedback';
import { analytics } from '../model/AppAnalytics';
import { ProfileRetryAction } from '../components/ProfileRetryAction';
import { SubscriptionAgreementCheckbox } from '../components/ConsentCircle';
import { SystemBarLayer } from '../model/AppTheme';
import { common } from '@kit.AbilityKit';
import { router, LengthMetrics } from '@kit.ArkUI';
import { wechatCheckoutAvailable } from '../auth/WechatChannel';
import { iconTint } from '../components/IconTint';
import { ActivityIndicator } from '../components/ActivityIndicator';
import { ProfileNavigationButton } from '../components/ProfileNavigationButton';
import { wechatAvailability } from '../auth/WechatAvailability';
import { InputConnection } from '../model/RemoteInputFile';
import { checkedAt, CheckoutChoice, pricedPlans, CheckoutAvailability, PlanBenefit,PlanCard } from '../model/PurchasePlans';
import { loadPurchasePlans } from '../model/PurchaseCatalogRequest';

interface Params { planId?:string }
@Entry
@Component
struct PurchasePlans {
  private bars:SystemBarLayer = new SystemBarLayer();
  @StorageProp('appLanguage') @Watch('resetCatalog') language:string = 'zh-Hans';
  @State plans:PlanCard[] = [];
  @State selected:string = '';
  @State tipCode:string = '';
  @State cardSpace:number = 360;
  @State @Watch('updateBars') viewportHeight:number = 700;
  @StorageProp('testEnvironment') @Watch('resetCatalog') testEnvironment:boolean = false;
  @State agreed:boolean = false;
  @State busy:boolean = true;
  @State failed:boolean = false;
  @StorageProp('businessConnection') @Watch('availabilityChanged') account?:InputConnection = undefined;
  @State availability?:CheckoutAvailability = undefined;
  @State checkingEntry:boolean = false;
  @State checkTime:string = '';
  private availabilityEpoch:number = 0;
  private visible:boolean = false;
  private currentId:string = '';
  private epoch:number = 0;
  private timer:number = -1;
  private expiresAt:number = 0;
  private expiryTimer:number = -1;
  private catalog:PlanCard[] = [];
  private baseline:PlanCard[] = [];
  private cardScroll:Scroller = new Scroller();
  @State private preferred:Map<string,string> = new Map();
  private fontScale():number {
    return (this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1;
  }
  private updateBars():void {
    if (this.visible) this.bars.page(this.getUIContext().getHostContext() as common.UIAbilityContext,$r('app.color.profile_canvas'),$r('app.color.surface'));
  }
  private inlineCheckout():boolean { return this.fontScale() > 1.3 || this.viewportHeight < 500; }
  private cardWidth():number { return Math.max(132*Math.max(1,this.fontScale()),(this.cardSpace-10*(this.tiers().length-1))/Math.max(1,this.tiers().length)); }
  private centerTier():void {
    const selected = this.tiers().findIndex(row => row.id === this.selected);
    if (selected < 0) return;
    const width = this.cardWidth();
    this.cardScroll.scrollTo({xOffset:Math.max(0,selected*(width+10)-(this.cardSpace-width)/2),yOffset:0});
  }
  private t(zh:string,en:string):string { return this.language === 'en' ? en : zh; }
  aboutToAppear():void { this.currentId = String((router.getParams() as Params)?.planId || ''); }
  private resetCatalog():void {
    this.availabilityChanged();
    this.catalog = []; this.plans = []; this.baseline = []; this.expiresAt = 0; this.selected = '';
    clearTimeout(this.expiryTimer); this.reload();
  }
  private expireCampaign():void {
    if (!this.expiresAt || Date.now() < this.expiresAt) return;
    this.catalog = this.baseline; this.updatePrices(); this.baseline = []; this.expiresAt = 0;
  }
  private scheduleExpiry():void {
    clearTimeout(this.expiryTimer);
    this.expireCampaign();
    if (this.expiresAt) this.expiryTimer = setTimeout(() => this.scheduleExpiry(),Math.min(2147483000,this.expiresAt-Date.now()+1));
  }
  private updatePrices():void {
    const tier = this.chosen()?.tier;
    const choices = this.availability?.choices || [];
    this.plans = pricedPlans(this.catalog,choices);
    const cards = this.tiers();
    const conversion = choices.find(choice => choice.convertLegacy);
    const samePlan = cards.find(row => row.id === conversion?.id);
    const previous = cards.find(row => row.tier === tier);
    const fallback = cards.find(row => row.tier === 'advanced') || cards[0];
    const preferred = this.preferred.size ? previous : samePlan || previous;
    this.selected = (preferred || fallback)?.id || '';
  }
  private availabilityChanged():void { this.loadAvailability(false); }
  private async loadAvailability(manual:boolean):Promise<void> {
    const generation = ++this.availabilityEpoch;
    if (!wechatCheckoutAvailable || !this.visible) return;
    const selected = this.selected;
    this.checkingEntry = manual;
    this.checkTime = '';
    if (!manual) {
      this.availability = undefined;
      this.updatePrices();
    }
    const current = ():boolean => this.visible && generation === this.availabilityEpoch;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const info = await wechatAvailability(context,this.language === 'en',current);
    if (!current()) return;
    this.checkingEntry = false;
    this.availability = info;
    this.updatePrices();
    if (manual && this.selected === selected && !info.pending && !info.error && this.accountPrice(selected)?.notice) {
      this.checkTime = checkedAt(this.language === 'en');
    }
  }
  private canRecheck():boolean {
    return !!this.availability && !this.availability.pending &&
      (!!this.availability.error || !!this.accountPrice(this.selected)?.canRecheck);
  }
  private checkoutTitle():string {
    if (this.checkingEntry) return this.t('正在核对…','Checking…');
    if (this.canRecheck()) return this.t('重新核对','Check again');
    return this.accountPrice(this.selected)?.action || this.t('订阅套餐','Subscribe');
  }
  private availabilityNotice():string {
    if (this.checkingEntry) return this.t('正在核对购买资格…','Checking availability…');
    if (!this.availability) return this.t('正在读取购买资格…','Checking availability…');
    if (this.availability.pending) return '';
    if (this.availability.error) return this.availability.error;
    if (!this.selected) return '';
    const selected = this.availability.choices.find(choice => choice.id === this.selected);
    if (!selected) return this.t('该套餐暂不可订阅','This plan is currently unavailable');
    return selected.notice && this.checkTime ? selected.notice+'\n'+this.checkTime : selected.notice;
  }
  private checkoutEnabled():boolean {
    if (!this.availability || this.checkingEntry) return false;
    if (this.availability.pending || this.canRecheck()) return true;
    return !!this.chosen() && !this.failed && !this.accountPrice(this.selected)?.blocked;
  }
  onPageShow():void {
    analytics.page('purchase');
    this.visible = true;
    this.updateBars();
    this.scheduleExpiry();
    this.reload();
    this.availabilityChanged();
  }
  onPageHide():void { this.visible = false; this.bars.hide(); this.availabilityEpoch++; this.epoch++; clearTimeout(this.timer); clearTimeout(this.expiryTimer); }
  private async reload():Promise<void> {
    const epoch = ++this.epoch;
    clearTimeout(this.timer); this.busy = !this.plans.length; this.failed = false;
    try {
      const result = await loadPurchasePlans(this.language);
      if (this.epoch !== epoch) return;
      const rows = result.plans;
      this.catalog = rows;
      this.updatePrices();
      this.baseline = result.baseline; this.expiresAt = result.expiresAt; this.scheduleExpiry();
      const changes = rows.map(row => row.nextChange).filter(value => value > 0);
      const until = changes.length ? Math.min(...changes)-Date.now() : 0;
      if (changes.length) this.timer = setTimeout(() => this.reload(),until > 0 ? Math.min(2147483000,until+25) : 5000);
      else if (rows.length > 0 && rows.every(row => !row.serverDriven)) this.timer = setTimeout(() => this.reload(),30000);
    } catch (_) { if (this.epoch === epoch) {
      this.failed = !this.plans.length;
      if (!this.failed) this.timer = setTimeout(() => this.reload(),30000);
    } }
    finally { if (this.epoch === epoch) this.busy = false; }
  }
  private accountPrice(id:string):CheckoutChoice|undefined {
    return this.availability?.choices.find(item => item.id === id);
  }
  private chosen():PlanCard|undefined { return this.plans.find(row => row.id === this.selected); }
  private options(tier:string):PlanCard[] { return this.plans.filter(row => row.tier === tier).sort((a,b) => a.amount-b.amount); }
  private tiers():PlanCard[] {
    const keys = new Set(this.plans.map(row => row.tier));
    const result:PlanCard[] = [];
    keys.forEach(key => {
      const options = this.options(key);
      result.push(options.find(row => row.id === this.preferred.get(key)) ||
        options.find(row => this.accountPrice(row.id)?.convertLegacy) ||
        options.find(row => row.id === this.currentId) || options[0]);
    });
    return result;
  }
  private pick(plan:PlanCard):void {
    this.checkTime = '';
    if (plan.id !== this.selected) playTapFeedback();
    analytics.record('purchase_action',{operation:'select_plan',plan_id:plan.id});
    const next = new Map(this.preferred);
    next.set(plan.tier,plan.id);
    this.preferred = next;
    this.selected = plan.id;
    this.tipCode = '';
    this.centerTier();
  }
  private terms(file:string):void { router.pushUrl({url:'pages/Profile',params:{policyFile:file}}); }
  @Builder
  planOptions() {
    Menu() {
      ForEach(this.options(this.chosen()?.tier || ''),(row:PlanCard) => {
        MenuItem({content:row.monthlyPoints+' · '+row.displayPrice}).id('plan-option-'+row.id)
          .selected(row.id === this.selected).onClick(() => this.pick(row))
      },(row:PlanCard) => JSON.stringify([row.id,row.displayPrice,row.monthlyPoints]))
    }.attributeModifier(glassMenu)
  }
  @Builder
  badge(label:string,highlighted:boolean = false) {
    Text(label).fontSize(10).fontWeight(600).fontColor(highlighted ? $r('app.color.purchase_badge_ink') : $r('app.color.purchase_muted'))
      .padding({left:6,right:6,top:2,bottom:2}).borderRadius(6).backgroundColor(highlighted ? $r('app.color.purchase_badge_fill') : $r('app.color.purchase_badge_neutral'))
  }
  @Builder
  cards() {
    Scroll(this.cardScroll) {
      Row({space:10}) {
        ForEach(this.tiers(),(row:PlanCard) => {
          Column({space:3}) {
            Row() {
              if (row.tier === this.chosen()?.tier) {
                Image($r('app.media.subscription_consent_checked')).width(18.9).height(18.9)
              } else { Row().width(18).height(18).border({width:1,radius:9,color:$r('app.color.secondary')}) }
              Blank()
              if (row.id === this.currentId || row.tag) { this.badge(row.id === this.currentId ? this.t('当前套餐','Current plan') : row.tag,row.id !== this.currentId) }
            }.width('100%')
            Blank().height(8)
            Text(row.title).fontSize(13.5).fontWeight(row.tier === this.chosen()?.tier ? 600 : 500)
              .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
            Text() {
              Span(row.displayPrice).fontSize(23).fontWeight(700)
              Span(this.t(' / 月',' / month')).fontSize(11.5).fontColor($r('app.color.secondary'))
            }.maxLines(1)
            if (this.accountPrice(row.id)?.staffBadge) {
              Flex({wrap:FlexWrap.Wrap,alignItems:ItemAlign.Center}) {
                this.badge(this.accountPrice(row.id)?.staffBadge || '',true)
                Text(this.accountPrice(row.id)?.originalPrice || '').fontSize(11.5).margin({left:4})
                  .decoration({type:TextDecorationType.LineThrough}).fontColor($r('app.color.secondary'))
              }
            }
            Text(row.monthlyPoints).fontSize(11.5).fontColor($r('app.color.secondary'))
          }.padding({left:13,right:13,top:12,bottom:12}).alignItems(HorizontalAlign.Start).width(this.cardWidth())
            .constraintSize({minHeight:122}).borderRadius(16)
            .backgroundColor(row.tier === this.chosen()?.tier ? $r('app.color.purchase_selected_card') : $r('app.color.surface'))
            .border({width:row.tier === this.chosen()?.tier ? 1.5 : 0.75,color:row.tier === this.chosen()?.tier ? $r('app.color.ink') : $r('app.color.border'),radius:16})
            .id('plan-tier-'+row.tier).accessibilityRole(AccessibilityRoleType.BUTTON).accessibilitySelected(row.tier === this.chosen()?.tier)
            .onClick(() => this.pick(row))
        },(row:PlanCard) => JSON.stringify([row.id,row.title,row.displayPrice,row.monthlyPoints,row.tag,this.accountPrice(row.id)?.staffBadge,this.accountPrice(row.id)?.originalPrice]))
      }
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%')
      .onAreaChange((_,area) => { this.cardSpace = Number(area.width); this.centerTier(); })
  }
  @Builder
  benefitPopover(benefit:PlanBenefit) {
    Scroll() {
      Column({space:10}) {
        Text(benefit.text).width('100%').fontSize(14).lineHeight('20fp').fontWeight(500).fontColor($r('app.color.ink'))
        Text(benefit.tooltip || '').width('100%').fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
      }.alignItems(HorizontalAlign.Start).width('100%').padding(18)
    }.width(Math.min(280,Math.max(180,this.cardSpace-60))).constraintSize({maxHeight:'65%'})
      .border({width:0.75,color:$r('app.color.session_modal_border'),radius:24})
  }
  @Builder
  detail(plan:PlanCard) {
    Column({space:12}) {
      Flex({wrap:FlexWrap.Wrap,alignItems:ItemAlign.Center,space:{main:LengthMetrics.vp(8)}}) {
        Text(plan.title).fontSize(15).fontWeight(600)
        if (plan.validity) { this.badge(plan.validity) }
        if (plan.bonusBadge) { Blank(); this.badge(plan.bonusBadge,true) }
      }
      if (this.options(plan.tier).length > 1) {
        Row({space:8}) {
          Text(plan.monthlyPoints).fontWeight(700).fontSize(20).layoutWeight(1)
          Image($r('app.media.down')).width(16.8).height(16.8).colorFilter(iconTint($r('app.color.ink')))
        }.constraintSize({minHeight:48}).width('100%').padding({left:12,right:12})
          .border({width:1,radius:12,color:$r('app.color.border')}).id('plan-credits')
          .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.t('选择每月积分','Choose monthly credits'))
          .bindMenu(this.planOptions(),{placement:Placement.BottomLeft,showInSubWindow:false})
      } else { Text(plan.monthlyPoints).fontWeight(700).fontSize(20).id('plan-credits') }
      if (plan.bonus) { Text(plan.bonus).fontSize(14).fontColor($r('app.color.secondary')) }
      if (plan.checkIn) { Text(plan.checkIn).fontSize(14).fontColor($r('app.color.secondary')) }
      if (plan.benefits.length) { Divider().strokeWidth(0.5) }
      ForEach(plan.benefits,(b:PlanBenefit) => {
        Row({space:8}) {
          Image($r('app.media.device_check')).width(13.65).height(13.65).colorFilter(iconTint($r('app.color.ink'))).opacity(.82)
          Text(b.text).fontSize(14.5).layoutWeight(1)
          if (b.tooltip) {
            Button({type:ButtonType.Circle,stateEffect:false}) {
              Image($r('app.media.profile_about_circle')).width(14).height(14).colorFilter(iconTint($r('app.color.profile_tertiary')))
            }.width(36).height(32).padding(0).backgroundColor(Color.Transparent).accessibilityText(b.text)
              .id('benefit-tip-'+b.code).onClick(() => { playTapFeedback(); this.tipCode = b.code; })
              .bindPopup(this.tipCode === b.code,{builder:() => { this.benefitPopover(b); },placement:Placement.Left,autoCancel:true,
                popupColor:$r('app.color.surface'),radius:24,enableArrow:true,targetSpace:0,
                onStateChange:e => { if (!e.isVisible && this.tipCode === b.code) this.tipCode = ''; }})
          }
        }.constraintSize({minHeight:34}).width('100%')
      },(b:PlanBenefit) => JSON.stringify(b))
    }.padding(20).alignItems(HorizontalAlign.Start).width('100%').borderRadius(18).backgroundColor($r('app.color.surface'))
      .border({width:0.5,color:$r('app.color.border'),radius:18})
  }
  @Builder
  priceSummary() {
    Text() {
      Span(this.chosen()?.displayPrice || '—').fontSize(22).fontWeight(700)
      if (this.chosen()) { Span(this.t(' / 月',' / month')).fontSize(13).fontColor($r('app.color.secondary')) }
    }
  }
  @Builder
  checkout() {
    Column({space:8}) {
      if (this.fontScale() > 1.3) {
        Column({space:4}) { Text(this.chosen()?.title || '—').fontWeight(600); this.priceSummary() }
          .width('100%').alignItems(HorizontalAlign.Start)
      } else {
        Row() { Text(this.chosen()?.title || '—').fontWeight(600).layoutWeight(1); this.priceSummary() }.width('100%')
      }
      if (wechatCheckoutAvailable) {
        if (this.availabilityNotice()) { Text(this.availabilityNotice()).id('plan-checkout-status').width('100%').fontSize(14).fontColor($r('app.color.secondary')) }
        Button(this.checkoutTitle(),{stateEffect:false}).width('100%').height(48).borderRadius(13)
          .fontColor($r('app.color.primary_action_text')).backgroundColor($r('app.color.primary_action_surface'))
          .enabled(this.checkoutEnabled()).id('plan-subscribe')
          .onClick(() => {
            if (!this.checkoutEnabled()) return;
            if (this.canRecheck()) this.loadAvailability(true);
            else router.pushUrl({url:'pages/WechatOrder',params:{planId:this.selected,planName:this.chosen()?.title,displayPrice:this.chosen()?.displayPrice}});
          })
      } else {
        Row() {
          Text(this.t('订阅套餐','Subscribe')).fontSize(16).fontWeight(600).fontColor($r('app.color.purchase_muted'))
        }.width('100%').height(48).justifyContent(FlexAlign.Center).borderRadius(13)
          .backgroundColor($r('app.color.purchase_disabled_fill')).enabled(false).id('plan-subscribe')
          .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.t('订阅套餐','Subscribe'))
        Row() {
          SubscriptionAgreementCheckbox({ selected:this.agreed, label:this.t('已阅读并同意','I have read and agree'),
            onToggle:() => { this.agreed = !this.agreed; } })
          Flex({wrap:FlexWrap.Wrap,alignItems:ItemAlign.Center}) {
            Text(this.t('已阅读并同意','I have read and agree')).fontSize(13).onClick(() => { this.agreed = !this.agreed; })
            Text(this.t('《订阅服务条款》','Subscription Terms of Service')).fontSize(13).decoration({type:TextDecorationType.Underline}).onClick(() => this.terms('service_terms.html'))
            Text(this.t('和',' and ')).fontSize(13)
            Text(this.t('《会员自动续费规则》','Membership Auto-Renewal Rules')).fontSize(13).decoration({type:TextDecorationType.Underline}).onClick(() => this.terms('auto_penewal.html'))
          }.layoutWeight(1)
        }.width('100%')
      }
    }.width('100%').padding({left:20,right:20,top:8,bottom:8}).backgroundColor($r('app.color.surface'))
  }
  @Builder
  catalogRetry() {
    ProfileRetryAction({controlId:'plan-retry',label:this.t('重试','Retry'),appearance:'plans',available:!this.busy,
      action:() => { if (!this.busy) this.reload(); }})
  }
  @Builder
  catalogFailure() {
    if (this.fontScale() > 1.3) {
      Column({space:8}) {
        Text(this.t('暂时无法加载订阅套餐，请重试。','Couldn’t load subscription plans. Try again.'))
          .width('100%').fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
        this.catalogRetry()
      }.alignItems(HorizontalAlign.Start).width('100%').padding({left:16,right:16,top:10,bottom:10})
        .backgroundColor($r('app.color.surface')).borderRadius(16)
    } else {
      Row() {
        Text(this.t('暂时无法加载订阅套餐，请重试。','Couldn’t load subscription plans. Try again.'))
          .layoutWeight(1).fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
        this.catalogRetry()
      }.width('100%').padding({left:16,right:16,top:10,bottom:10}).backgroundColor($r('app.color.surface')).borderRadius(16)
    }
  }
  build() {
    Column() {
      Stack({alignContent:Alignment.Start}) {
        Text(this.t('升级套餐','Upgrade plan')).width('100%').textAlign(TextAlign.Center).fontSize(17).fontWeight(600)
        ProfileNavigationButton({label:this.t('返回','Back'),action:() => router.back()})
      }.height(56).width('100%').padding(navigationPadding())
      Scroll() {
        Column({space:16}) {
          Text(this.t('选择适合你的套餐','Choose the plan that fits you')).width('100%').fontSize(22).fontWeight(700)
          Text(this.accountPrice(this.selected)?.staffLabel || this.chosen()?.subscription || this.t('每月自动续订，可随时取消。','Renews monthly. Cancel anytime.')).width('100%').fontSize(14).fontColor($r('app.color.secondary'))
          if (this.busy) { ActivityIndicator() }
          if (this.failed || !this.busy && !this.plans.length) {
            this.catalogFailure()
          }
          if (this.chosen()) {
            this.cards()
            ForEach(this.plans.filter(row => row.id === this.selected),(row:PlanCard) => { this.detail(row) },
              (row:PlanCard) => JSON.stringify(row))
          }
          if (this.inlineCheckout()) { this.checkout() }
        }.width('100%').padding(16)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
      if (!this.inlineCheckout()) { this.checkout() }
      else { Row().width('100%').height(1).backgroundColor($r('app.color.surface')) }
    }.width('100%').height('100%').backgroundColor($r('app.color.profile_canvas'))
      .onAreaChange((_,area) => { this.viewportHeight = Number(area.height); })
  }
}
