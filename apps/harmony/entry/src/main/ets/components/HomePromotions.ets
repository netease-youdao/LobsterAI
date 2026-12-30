import { common, bundleManager } from '@kit.AbilityKit';
import { router } from '@kit.ArkUI';
import { preferences } from '@kit.ArkData';
import { wechatCheckoutAvailable } from '../auth/WechatChannel';
import { AdExposure, reportAd } from '../model/MobileAdAnalytics';
import { InputConnection } from '../model/RemoteInputFile';
import { serviceOrigin } from '../model/ServiceEnvironment';
import { historyRequest } from '../model/RemoteHistoryRequest';
import { workspaceTeamId } from '../model/Workspace';
import { elapsed, fetchTrial, openTrial } from '../model/TrialRequest';
import { AdResponse, MobileAd, MobileRoute, TrialOffer, mobileAds, chooseAd } from '../model/MobileOffers';

const closed = new Set<string>();
const presented = new Set<string>();

@Component
export struct HomePromotions {
  @Prop @Watch('restart') active:boolean = false;
  @Prop showBanner:boolean = false;
  @StorageProp('businessConnection') @Watch('restart') account?:InputConnection = undefined;
  @StorageProp('testEnvironment') @Watch('restart') test:boolean = false;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @StorageProp('availableAppVersion') @Watch('restart') availableVersion:string = '';
  @StorageProp('dismissedAppVersion') @Watch('restart') dismissedVersion:string = '';
  @State @Watch('updateExposures') banner?:MobileAd = undefined;
  @State @Watch('updateExposures') modal?:MobileAd = undefined;
  @State @Watch('updateExposures') showModal:boolean = false;
  private bannerExposure:AdExposure = new AdExposure();
  private modalExposure:AdExposure = new AdExposure();

  private updateExposures():void {
    this.bannerExposure.update(this.banner,this.active && this.showBanner && !this.showModal);
    this.modalExposure.update(this.modal,this.active && this.showModal);
  }
  private offer?:TrialOffer;
  private timer:number = -1;
  private expiry:number = -1;
  private revision:number = 0;
  private scope:string = '';
  private day:number = 0;
  private context():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private store():preferences.Preferences { return preferences.getPreferencesSync(this.context(),{name:'mobile_ads'}); }
  aboutToAppear():void { this.restart(); }
  aboutToDisappear():void { this.stop(); }
  private stop():void {
    this.revision++;
    clearTimeout(this.timer);
    clearTimeout(this.expiry);
    this.showModal = false;
    this.modal = undefined;
    this.banner = undefined;
  }
  private restart():void {
    this.stop();
    if (this.availableVersion && this.availableVersion !== this.dismissedVersion) return;
    if (this.active && !workspaceTeamId(this.account?.owner) && wechatCheckoutAvailable) this.refresh(this.revision);
  }
  private eligible(ad:MobileAd):boolean {
    const key = this.scope+ad.key;
    if (closed.has(key)) return false;
    const last = this.store().getSync(key,-1);
    if (ad.row.displayFrequency === 'once') return last === -1;
    if (ad.row.displayFrequency === 'daily') return last !== this.day;
    return true;
  }
  private mark(ad:MobileAd):void {
    const key = this.scope+ad.key;
    closed.add(key);
    try {
      if (ad.row.displayFrequency !== 'every_launch') {
        const store = this.store();
        store.putSync(key,this.day);
        store.flush().catch(() => {});
      }
    } catch (_) {}
  }
  private dismiss():void {
    if (this.modal) this.mark(this.modal);
    this.showModal = false;
    this.modal = undefined;
  }
  private async refresh(revision:number):Promise<void> {
    const origin = serviceOrigin(this.test);
    const conn = AppStorage.get<InputConnection>('businessConnection');
    if (conn && conn.origin !== origin) return;
    const guest:InputConnection = {origin:origin,owner:'',headers:{}};
    const received = elapsed();
    let interval = 60000;
    try {
      const version = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionName;
      const path = '/api/client-banners/mobile?platform=android&clientVersion='+encodeURIComponent(version);
      const data = JSON.parse(await historyRequest(conn || guest)(path)) as AdResponse;
      const trial = data.banners.some(row => row?.linkUrl === MobileRoute.trial || row?.card?.secondaryLink === MobileRoute.trial) ?
        await fetchTrial(conn) : undefined;
      if (revision !== this.revision || conn !== AppStorage.get<InputConnection>('businessConnection')) return;
      const now = elapsed();
      this.offer = trial && trial.expires > now ? trial : undefined;
      this.scope = JSON.stringify([origin,conn?.owner || 'guest'])+'.';
      this.day = Math.floor((data.serverTimeEpochMs+28800000)/86400000);
      const ads = mobileAds(data,received,!!conn,wechatCheckoutAvailable,this.offer).filter(row => row.expires > now);
      const headers = ads.filter(item => item.row.placement === 'mobile_home_banner');
      this.banner = headers.find(item => item.key === this.banner?.key) ||
        chooseAd(headers.filter(item => this.eligible(item)),Math.random());
      const modals = ads.filter(item => item.row.placement === 'mobile_launch_modal');
      if (!presented.has(this.scope)) {
        this.modal = chooseAd(modals.filter(item => this.eligible(item)),Math.random());
        if (this.modal) {
          presented.add(this.scope);
          if (this.modal.row.displayFrequency !== 'once') this.mark(this.modal);
          this.showModal = true;
        }
      } else if (this.modal && !modals.some(item => item.key === this.modal?.key)) this.dismiss();
      if (Number.isSafeInteger(data.nextRefreshAtEpochMs) && Number.isSafeInteger(data.serverTimeEpochMs) &&
        data.nextRefreshAtEpochMs > data.serverTimeEpochMs) {
        interval = data.nextRefreshAtEpochMs-data.serverTimeEpochMs-(now-received);
      }
      clearTimeout(this.expiry);
      const earliest = Math.min(this.banner?.expires || Infinity,this.modal?.expires || Infinity,this.offer?.expires || Infinity);
      if (Number.isFinite(earliest)) {
        const delay = Math.max(1,earliest-now);
        interval = Math.min(interval,delay);
        this.expiry = setTimeout(() => {
          if (this.banner && !this.valid(this.banner)) this.banner = undefined;
          if (this.modal && !this.valid(this.modal)) this.dismiss();
        },Math.min(2147483000,delay+1));
      }
    } catch (_) { /* Promotions are optional when offline or unavailable. */ }
    if (revision === this.revision) this.timer = setTimeout(() => this.refresh(revision),Math.min(300000,Math.max(1000,interval)));
  }
  private valid(ad:MobileAd):boolean {
    const now = elapsed();
    return ad.expires > now && (![ad.row.linkUrl,ad.row.card.secondaryLink].includes(MobileRoute.trial) ||
      !!this.offer && this.offer.expires > now);
  }
  private open(ad:MobileAd,link:string,entry:string):void {
    const clickable = this.active && this.valid(ad) && !!link;
    if (clickable) reportAd(ad,entry);
    if (ad.row.placement === 'mobile_launch_modal') this.dismiss();
    if (!clickable) return;
    if (link === MobileRoute.trial) {
      if (this.offer) openTrial(this.offer);
    } else if (link === MobileRoute.plans) {
      router.pushUrl({url:'pages/PurchasePlans'}).catch(() => {});
    } else if (link === MobileRoute.profile || link === MobileRoute.usage) {
      router.pushUrl({url:'pages/Profile',params:{showUsage:link === MobileRoute.usage}}).catch(() => {});
    } else {
      this.context().startAbility({action:'ohos.want.action.viewData',entities:['entity.system.browsable'],uri:link})
        .catch(() => this.getUIContext().getPromptAction().showToast({message:this.language === 'en' ? 'Unable to open link' : '无法打开链接'}));
    }
  }
  private startColor(ad:MobileAd):string {
    if (ad.row.card.theme === 'ocean') return '#1663CC';
    return ad.row.card.theme === 'ink' ? '#161922' : '#7045EF';
  }
  private endColor(ad:MobileAd):string {
    if (ad.row.card.theme === 'ocean') return '#138EA8';
    return ad.row.card.theme === 'ink' ? '#41435A' : '#9159F6';
  }
  @Builder
  artwork(ad:MobileAd,modal:boolean) {
    Stack() {
      if (ad.row.imageUrl) {
        Image(ad.row.imageUrl).objectFit(ImageFit.Cover).width('100%').aspectRatio(modal ? 408/267 : 392/71)
          .accessibilityText(ad.row.card.headline || ad.row.card.title || '')
          .onComplete(event => {
            if (event && event.width > 0 && event.height > 0) {
              const exposure = modal ? this.modalExposure : this.bannerExposure;
              exposure.loadedUrl = ad.row.imageUrl || '';
              this.updateExposures();
            }
          })
          .onError(() => { if (modal) this.dismiss(); else this.banner = undefined; })
      } else {
        Blank().width('100%').aspectRatio(modal ? 408/267 : 392/71)
        Text() {
          Span(ad.row.card.headline || '')
          Span((modal ? '\n' : ' ')+(ad.row.card.highlight || '')).fontColor('#EBFF68')
        }.textAlign(TextAlign.Center).fontWeight(700).fontColor(Color.White).fontSize(modal ? 26 : 16)
          .padding({left:20,right:modal ? 20 : 34,top:14,bottom:14})
      }
    }.width('100%').borderRadius(modal ? 0 : 15).clip(true)
      .linearGradient({angle:135,colors:[[this.startColor(ad),0],[this.endColor(ad),1]]})
      .onVisibleAreaChange([0],(visible:boolean) => {
        const exposure = modal ? this.modalExposure : this.bannerExposure;
        exposure.visible = visible;
        this.updateExposures();
      })
      .onDisAppear(() => {
        const exposure = modal ? this.modalExposure : this.bannerExposure;
        exposure.visible = false;
        exposure.loadedUrl = '';
        this.updateExposures();
      })
      .onClick(() => { if (!modal) this.open(ad,ad.row.linkUrl,'creative'); })
  }
  @Builder
  sheet() {
    Column() {
      if (this.modal) {
        this.artwork(this.modal,true)
        Column() {
          if (this.modal.row.card.title) {
            Text(this.modal.row.card.title).fontSize(18).fontWeight(600).fontColor($r('app.color.ink')).textAlign(TextAlign.Center)
          }
          if (this.modal.row.card.body) {
            Text(this.modal.row.card.body).fontSize(15).fontColor($r('app.color.secondary'))
              .lineHeight('24fp').textAlign(TextAlign.Center).margin({top:14})
          }
          Button(this.modal.row.card.primary || (this.language === 'en' ? 'View details' : '查看详情'))
            .width('100%').height(50).borderRadius(15).margin({top:28}).fontSize(16).fontWeight(600)
            .backgroundColor($r('app.color.primary_action_surface')).fontColor($r('app.color.primary_action_text'))
            .onClick(() => { if (this.modal) this.open(this.modal,this.modal.row.linkUrl,'primary'); })
          if (this.modal.row.card.secondary) {
            Button(this.modal.row.card.secondary).width('100%').height(50).borderRadius(15).margin({top:12})
              .fontSize(16).fontWeight(600).backgroundColor($r('app.color.profile_canvas')).fontColor($r('app.color.ink'))
              .onClick(() => { if (this.modal) this.open(this.modal,this.modal.row.card.secondaryLink || '','secondary'); })
          }
        }.padding({left:24,right:24,top:28,bottom:28})
      }
    }.width('100%')
  }
  build() {
    Column() {
      if (this.showBanner && this.banner) {
        Stack({alignContent:Alignment.TopEnd}) {
          this.artwork(this.banner,false)
          Stack() {
            Text('×').width(20).height(20).fontSize(17).textAlign(TextAlign.Center).borderRadius(10)
              .backgroundColor('#47000000').fontColor(Color.White)
          }.width(44).height(44).accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'en' ? 'Dismiss offer' : '关闭广告').id('close-promotion')
            .onClick(() => { if (this.banner) this.mark(this.banner); this.banner = undefined; })
        }.id('home-promotion').width('100%').padding({left:16,right:16,top:6,bottom:6})
      }
    }.width('100%').bindSheet($$this.showModal,this.sheet(),{
      preferType:SheetType.BOTTOM,borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
      height:SheetSize.FIT_CONTENT,showClose:false,dragBar:false,radius:{topLeft:26,topRight:26},backgroundColor:$r('app.color.surface'),
      onWillDisappear:() => this.dismiss()})
  }
}
