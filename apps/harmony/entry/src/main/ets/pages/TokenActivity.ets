import { navigationPadding, glassMenu } from '../components/GlassSurface';
import { analytics } from '../model/AppAnalytics';
import { accountService } from '../auth/provider';
import { ActivityIndicator, refreshIndicator } from '../components/ActivityIndicator';
import { ProfileRetryAction } from '../components/ProfileRetryAction';
import { usageExpired,usageFailure } from '../components/UsageFailure';
import { NoticeDialog } from '../components/NoticeDialog';
import { SystemBarLayer } from '../model/AppTheme';
import { signInFromProfile } from '../auth/ProfileSignIn';
import { interfaceText } from '../model/InterfaceText';
import { ProfileNavigationButton } from '../components/ProfileNavigationButton';
import { iconTint } from '../components/IconTint';
import { localPreview } from '../auth/LocalPreview';
import { common } from '@kit.AbilityKit';
import { router, LengthMetrics } from '@kit.ArkUI';
import { fileIo, fileUri } from '@kit.CoreFileKit';
import { systemShare } from '@kit.ShareKit';
import { showSharePanel } from '../model/SharePanel';
import { metricLayout, MetricLayout, ActivityDay, ActivityChart, ActivityWeek, ActivityCell, activityChart, activityColors, activityModes, compactTokens } from '../model/TokenActivity';
import { renderActivityCard } from '../model/TokenActivityShare';
import { readUsage } from '../model/UsageRequest';
import { sameBusinessLogin } from '../model/BusinessIdentity';
import { InputConnection } from '../model/RemoteInputFile';

interface ActivityPayload { daily:ActivityDay[] }
interface ActivityParams { account?:string }

@Component
struct ActivityMetricValue {
  @Prop amount:string;
  @Prop label:string;
  @Prop metric:string;
  @State available:number = 0;

  private measure():MetricLayout {
    const ui = this.getUIContext();
    const measure = ui.getMeasureUtils();
    const unitWidth = this.label ? Number(measure.measureTextSize({textContent:this.label,fontSize:'12.5fp'}).width)+ui.vp2px(5) : 0;
    return metricLayout(this.available || Number.MAX_SAFE_INTEGER,unitWidth,(size:number):number =>
      Number(measure.measureTextSize({textContent:this.amount,fontSize:size+'fp',fontWeight:FontWeight.Bold}).width));
  }

  @Builder
  value(layout:MetricLayout) {
    Flex({direction:layout.stacked ? FlexDirection.Column : FlexDirection.Row,
      alignItems:layout.stacked ? ItemAlign.Start : ItemAlign.Baseline,space:{main:LengthMetrics.vp(layout.stacked ? 3 : 5)}}) {
      Text(this.amount).id('activity-metric-'+this.metric).fontSize(layout.size).fontWeight(FontWeight.Bold)
        .lineHeight((layout.size+8)+'fp').fontColor($r('app.color.ink'))
      if (this.label) { Text(this.label).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary')) }
    }.width('100%')
  }
  build() {
    Column() {
      this.value(this.measure())
    }.width('100%').onAreaChange((_old:Area,area:Area) => {
      this.available = this.getUIContext().vp2px(Number(area.width));
    })
  }
}

@Entry
@Component
struct TokenActivity {
  private noticeDialog?:CustomDialogController;
  private peakInfoOpen:boolean = false;
  private showPeakInfo():void {
    const dialogBars = new SystemBarLayer();
    this.noticeDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      builder:NoticeDialog({bars:dialogBars,controlId:'activity-peak',title:this.tr('峰值 TOKEN 数'),message:this.tr('过去一年中单日消耗 Token 最多的数量'),confirmLabel:this.tr('完成')}),
      onWillAppear:() => { this.peakInfoOpen = true; },onDidDisappear:() => { this.peakInfoOpen = false; },
      customStyle:true,alignment:DialogAlignment.Center,autoCancel:false,maskColor:$r('app.color.modal_scrim')
    });
    this.noticeDialog.open();
  }
  private bars:SystemBarLayer = new SystemBarLayer();
  private sheetBars:SystemBarLayer = new SystemBarLayer();
  onPageShow():void {
    analytics.page('usage');
    if (this.preview || this.peakInfoOpen) return;
    this.bars.page(this.ctx(),$r('app.color.profile_canvas'));
    if (!this.generating) this.load();
  }
  onPageHide():void {
    if (!this.preview && !this.peakInfoOpen) this.bars.hide();
  }
  @StorageProp('overlayWindowWidth') overlayWindowWidth:number = 640;
  @StorageProp('appLanguage') @Watch('languageChanged') language:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.language); }
  private languageChanged():void {
    if (this.chart) this.chart = activityChart(this.days,this.reference,this.mode,this.language);
  }
  @State chart?:ActivityChart = undefined;
  @State mode:string = '每日';
  @State selected:string = '';
  @State failure:string = '';
  @State refreshing:boolean = false;
  @State generating:boolean = false;
  @State shareFailed:boolean = false;
  @State sharing:boolean = false;
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @State preview:boolean = false;
  @State previewLoaded:boolean = false;
  @State previewFailed:boolean = false;
  @State previewPath:string = '';
  private name:string = '';
  private days:ActivityDay[] = [];
  private epoch:number = 0;
  private loading:boolean = false;
  @StorageProp('businessConnection') @Watch('accountChanged') connection?:InputConnection = undefined;
  private login?:InputConnection;
  private accountChanged():void {
    const next = AppStorage.get<InputConnection>('businessConnection');
    if (this.login && next && sameBusinessLogin(this.login,next)) return;
    this.login = next;
    this.name = '';
    this.epoch++; this.loading = false;
    this.chart = undefined; this.days = []; this.selected = ''; this.positioned = false;
    this.preview = false; this.previewPath = ''; this.shareFailed = false;
    this.load();
  }
  private reference:number = 0;
  private scroller:Scroller = new Scroller();
  private positioned:boolean = false;
  private rows:number[] = [0,1,2,3,4,5,6];
  aboutToAppear():void {
    analytics.record('usage_action',{operation:'view',activity_mode:this.activityMode()});
    this.login = AppStorage.get<InputConnection>('businessConnection');
    this.name = (router.getParams() as ActivityParams)?.account || '';
  }
  aboutToDisappear():void { this.noticeDialog?.close(); this.epoch++; this.sheetBars.hide(); this.bars.hide(); }
  private async load():Promise<void> {
    if (this.loading) return;
    this.loading = true;
    const epoch = ++this.epoch;
    this.refreshing = true; this.failure = '';
    const conn = AppStorage.get<InputConnection>('businessConnection');
    try {
      if (!conn) {
        if (!localPreview) { throw new Error('login'); }
        this.reference = Date.now();
        this.days = [];
        const end = this.reference + 8*3600000;
        for (let i=0; i<365; i++) {
          if (i%9 < 5) {
            this.days.push({date:new Date(end-i*86400000).toISOString().slice(0,10),totalTokens:(i%31+1)*987});
          }
        }
        this.chart = activityChart(this.days,this.reference,this.mode,this.language);
        return;
      }
      this.login = conn;
      const payload = JSON.parse(await readUsage(conn,'token-activity',() => epoch === this.epoch)) as ActivityPayload;
      if (epoch !== this.epoch) return;
      if (!Array.isArray(payload.daily)) { throw new Error('data'); }
      const reference = Date.now();
      const chart = activityChart(payload.daily,reference,this.mode,this.language);
      this.reference = reference;
      this.days = payload.daily;
      this.chart = chart;
    } catch (e) {
      if (epoch === this.epoch) {
        this.failure = usageFailure(e as Error);
        if (this.failure === usageExpired) {
          this.chart = undefined; this.days = []; this.positioned = false; this.selected = '';
          this.preview = false; this.previewPath = ''; this.shareFailed = false;
        }
      }
    } finally { if (epoch === this.epoch) { this.loading = false; this.refreshing = false; } }
  }
  private activityMode():string {
    return this.mode === '每日' ? 'daily' : this.mode === '每周' ? 'weekly' : 'cumulative';
  }
  private choose(mode:string):void {
    if (mode === this.mode) { return; }
    this.mode = mode;
    analytics.record('usage_action',{operation:'change_mode',activity_mode:this.activityMode()});
    if (this.chart) { this.chart = activityChart(this.days,this.reference,mode,this.language); }
  }
  private description():string {
    if (!this.chart) { return '—'; }
    for (const week of this.chart.weeks) {
      const cell = week.cells.find(c => c.date === this.selected);
      if (cell) { return cell.description; }
    }
    const last = this.chart.weeks[this.chart.weeks.length-1].cells;
    return last[last.length-1].description;
  }
  private ctx():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private async generate():Promise<void> {
    if (!this.chart || this.failure || this.refreshing || this.generating) { return; }
    analytics.record('usage_action',{operation:'generate_share_image',activity_mode:this.activityMode()});
    this.generating = true; this.shareFailed = false;
    const epoch = this.epoch;
    try {
      const chart = this.chart;
      const language = this.language;
      const login = this.login;
      let name = this.name;
      if (login && accountService.accountDisplay) {
        const display = await accountService.accountDisplay(login.owner,login.origin);
        if (epoch !== this.epoch) return;
        if (!display?.name) throw new Error('login');
        name = display.name;
      }
      const path = await renderActivityCard(this.ctx(),chart,name,language);
      if (epoch !== this.epoch) { await fileIo.unlink(path); return; }
      this.previewLoaded = false; this.previewFailed = false;
      this.previewPath = path;
      this.preview = true;
    } catch (_) {
      if (epoch === this.epoch) this.shareFailed = true;
    } finally { this.generating = false; }
  }
  private async share():Promise<void> {
    if (this.sharing || !this.previewPath || !this.previewLoaded) return;
    const path = this.previewPath;
    this.sharing = true;
    this.previewFailed = false;
    try {
      const data = new systemShare.SharedData({utd:'general.png',uri:fileUri.getUriFromPath(this.previewPath),title:this.tr('Token 活动')});
      analytics.record('usage_action',{operation:'open_share_sheet'});
      const epoch = this.epoch;
      await showSharePanel(data, this.ctx(), () => {
        if (this.epoch === epoch && this.preview && this.previewPath === path) {
          this.getUIContext().getPromptAction().showToast({message:this.tr('操作成功')});
        }
      });
    } catch (_) {
      if (this.preview && this.previewPath === path) this.previewFailed = true;
    } finally { this.sharing = false; }
  }
  @Builder
  previewSheet() {
    Column() {
      Stack({alignContent:Alignment.Start}) {
        Text(this.tr('分享预览')).width('100%').padding({left:88,right:88}).textAlign(TextAlign.Center)
          .fontSize(17).fontWeight(600).lineHeight('24fp').fontColor($r('app.color.ink'))
        Button(this.tr('完成'),{stateEffect:false}).id('activity-preview-done').fontSize(15.5).fontWeight(600)
          .margin({left:8}).constraintSize({minHeight:48}).backgroundColor(Color.Transparent).fontColor($r('app.color.ink')).onClick(() => { this.preview = false; })
      }.constraintSize({minHeight:56}).width('100%')
      Scroll() {
        Column() {
          Image(fileUri.getUriFromPath(this.previewPath)).id('activity-preview-image').width('100%')
            .aspectRatio(1068/560).objectFit(ImageFit.Contain)
            .accessibilityText(this.tr('分享预览')).onComplete(() => { this.previewLoaded = true; })
            .onError(() => { this.previewLoaded = false; this.previewFailed = true; })
          if (this.previewFailed) { Text(this.tr('分享图片生成失败，请重试。')).fontColor($r('app.color.secondary')) }
          else if (!this.previewLoaded) { ActivityIndicator() }
        }.width('100%').padding(20)
      }.width('100%').layoutWeight(1).align(Alignment.Top)
      Row() {
        Button({type:ButtonType.Normal,stateEffect:false}) {
          Row({space:8}) {
            Image($r('app.media.device_share')).width(18.9).height(18.9).colorFilter(iconTint($r('app.color.primary_action_text')))
            Text(this.tr('分享图片')).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.primary_action_text'))
          }
        }.id('activity-preview-share').width('100%').height('auto').constraintSize({minHeight:50})
          .borderRadius(12).backgroundColor($r('app.color.primary_action_surface'))
          .enabled(this.previewLoaded && !this.sharing).onClick(() => this.share())
      }.width('100%').padding({left:20,right:20,bottom:16})
    }.height('100%').width('100%')
  }
  private textScale():number { return this.ctx()?.config?.fontSizeScale ?? 1; }
  private largeText():boolean { return this.textScale() > 1.3; }
  private monthEndPadding():number {
    const weeks = this.chart!.weeks;
    const last = weeks.map(week => week.month.length > 0).lastIndexOf(true);
    return last < 0 ? 4 : 4 + Math.max(0,56*this.textScale() - 18 - (weeks.length-last-1)*22);
  }
  private metricValue(metric:string):string {
    if (!this.chart) return '—';
    switch (metric) {
      case 'total': return compactTokens(this.chart.total,this.language);
      case 'peak': return compactTokens(this.chart.peak,this.language);
      case 'streak': return String(this.chart.streak);
      default: return String(this.chart.longest);
    }
  }
  @Builder
  metric(title:string,metric:string,info:boolean = false,unit:string = '') {
    Column({space:8}) {
      Row() {
        Text(this.tr(title)).fontSize(12.5).lineHeight('17fp').flexShrink(1).fontColor($r('app.color.secondary'))
        if (info) {
          Button({type:ButtonType.Circle,stateEffect:false}) {
            Image($r('app.media.notice_info_circle')).width(12.6).height(12.6).colorFilter(iconTint($r('app.color.secondary')))
          }.width(20).height(20).padding(0).backgroundColor(Color.Transparent)
            .id('activity-peak-info').accessibilityText(this.tr(title)).onClick(() => this.showPeakInfo())
        }
      }.constraintSize({minHeight:36})
      if (!this.chart && !this.failure) {
        Row() { Row().width(64).height(22).backgroundColor($r('app.color.border')).borderRadius(6) }.height(28)
      } else {
        ActivityMetricValue({amount:this.metricValue(metric),label:unit ? this.tr(unit) : '',metric:metric})
      }
    }.width(this.largeText() ? '100%' : 'calc(50% - 12vp)').alignItems(HorizontalAlign.Start)
  }
  @Builder
  modeMenu() {
    Menu() {
      ForEach(activityModes,(mode:string,index:number) => {
        MenuItem() {
          Column() {
            if (index > 0) { Divider().strokeWidth(0.5).color($r('app.color.border')) }
            Row({space:10}) {
              Stack() {
                if (this.mode === mode) {
                  Image($r('app.media.device_check')).width(15.75).height(15.75).colorFilter(iconTint($r('app.color.ink')))
                }
              }.width(20).height(20)
              Text(this.tr(mode)).fontSize(16).lineHeight('24fp').fontColor($r('app.color.ink')).layoutWeight(1)
            }.width('100%').constraintSize({minHeight:46}).padding({left:12,right:12,top:8,bottom:8})
          }.width('100%')
        }.id('activity-mode-'+index).accessibilityText(this.tr(mode)).accessibilitySelected(this.mode === mode)
          .onClick(() => this.choose(mode))
      },(mode:string) => mode)
    }.width(240).constraintSize({maxWidth:'calc(100% - 24vp)'})
      .attributeModifier(glassMenu)
      .border({width:0.75,color:$r('app.color.action_menu_border'),radius:26}).borderRadius(26)
  }
  private activityColor(level:number):ResourceColor {
    return level === 0 ? $r('app.color.activity_empty') : activityColors[level];
  }
  @Builder
  cell(c:ActivityCell) {
    Stack() {
      if (this.selected === c.date) {
        Blank().width(14).height(14).border({width:1,color:Color.White,radius:2})
      }
    }.width(18).height(18).backgroundColor(this.activityColor(c.level)).borderRadius(3)
      .border({width:this.selected === c.date ? 2 : 0,color:'#FF9800',radius:3})
      .id('activity-day-'+c.date).accessibilityText(c.description).accessibilitySelected(this.selected === c.date)
      .onClick(() => { this.selected = c.date; })
  }
  @Builder
  heatmap() {
    Scroll(this.scroller) {
      Row({space:4}) {
        ForEach(this.chart!.weeks,(week:ActivityWeek) => {
          Column({space:4}) {
            Stack({alignContent:Alignment.Start}) {
              if (week.month) { Text(week.month).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.secondary')).width(56*this.textScale()).maxLines(1).position({x:0,y:0}) }
            }.width(18).height(18*this.textScale())
            ForEach(this.rows,(r:number) => {
              if (r >= week.cells[0].row && r <= week.cells[week.cells.length-1].row) {
                this.cell(week.cells[r-week.cells[0].row])
              } else { Blank().width(18).height(18) }
            },(r:number) => String(r))
          }
        },(week:ActivityWeek) => this.mode+JSON.stringify(week))
      }.padding({left:4,right:this.monthEndPadding(),top:3,bottom:3})
    }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      .onAreaChange(() => {
        if (!this.positioned) { this.positioned = true; setTimeout(():void => { this.scroller.scrollEdge(Edge.End); },0); }
      })
    Text(this.description()).id('activity-description').fontSize(14).lineHeight('20fp').fontWeight(500).fontColor($r('app.color.ink'))
    Row({space:5}) {
      Blank()
      Text(this.tr('少')).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.ink'))
      ForEach(activityColors,(_color:string,level:number) => {
        Blank().width(9).height(9).backgroundColor(this.activityColor(level)).borderRadius(2)
      })
      Text(this.tr('多')).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.ink'))
    }.width('100%')
  }
  build() {
    Column() {
      Stack({alignContent:Alignment.Start}) {
        Text(this.tr('Token 活动')).width('100%').padding({left:56,right:56}).textAlign(TextAlign.Center)
          .fontSize(17).lineHeight('24fp').fontWeight(600).fontColor($r('app.color.ink'))
        ProfileNavigationButton({label:this.tr('返回'), action:() => router.back()})
      }.width('100%').constraintSize({minHeight:56}).padding(navigationPadding())
      Refresh({refreshing:$$this.refreshing,builder:refreshIndicator}) {
        Scroll() {
          Column({space:16}) {
            Column({space:14}) {
              Flex({direction:this.largeText() ? FlexDirection.Column : FlexDirection.Row,
                justifyContent:FlexAlign.SpaceBetween,space:{main:LengthMetrics.vp(this.largeText() ? 20 : 24)}}) {
                this.metric('累计 TOKEN 数','total')
                this.metric('峰值 TOKEN 数','peak',true)
              }
              Divider().strokeWidth(.5).color($r('app.color.border'))
              Flex({direction:this.largeText() ? FlexDirection.Column : FlexDirection.Row,
                justifyContent:FlexAlign.SpaceBetween,space:{main:LengthMetrics.vp(this.largeText() ? 20 : 24)}}) {
                this.metric('当前连续天数','streak',false,'天')
                this.metric('最长连续天数','longest',false,'天')
              }
            }.width('100%').padding(18).backgroundColor($r('app.color.surface')).borderRadius(18)
            Column({space:14}) {
              Row() {
                Text(this.tr('Token 活动')).fontSize(17).lineHeight('24fp').fontColor($r('app.color.ink')).fontWeight(600).layoutWeight(1)
                Button({type:ButtonType.Circle,stateEffect:false}) {
                  Stack({alignContent:Alignment.End}) {
                    if (this.generating) { ActivityIndicator() }
                    else { Image($r('app.media.device_share')).width(18.9).height(18.9).colorFilter(iconTint($r('app.color.ink'))) }
                  }.width('100%').height('100%')

                }.id('token-activity-share').height(48).width(48).padding(0).backgroundColor(Color.Transparent).accessibilityText(this.tr('分享'))
                  .enabled(!!this.chart && !this.failure && !this.generating && !this.refreshing).onClick(() => this.generate())
              }
              if (this.largeText()) {
                Button({type:ButtonType.Normal,stateEffect:false}) {
                  Row({space:6}) {
                    Text(this.tr(this.mode)).fontSize(15).fontColor($r('app.color.ink'))
                    Image($r('app.media.down')).width(12.6).height(12.6)
                      .colorFilter(iconTint($r('app.color.secondary')))
                  }
                }.id('activity-mode-menu').backgroundColor(Color.Transparent).bindMenu(this.modeMenu(),{placement:Placement.BottomLeft,showInSubWindow:false})
              } else {
                Row() {
                  ForEach(activityModes,(mode:string) => {
                    Text(this.tr(mode)).fontSize(14).lineHeight('20fp').fontWeight(500).fontColor($r('app.color.ink')).textAlign(TextAlign.Center).layoutWeight(1)
                      .constraintSize({minHeight:28}).padding({left:6,right:6,top:2,bottom:2}).borderRadius(16)
                      .accessibilitySelected(mode === this.mode)
                      .backgroundColor(mode === this.mode ? $r('app.color.surface') : Color.Transparent).onClick(() => this.choose(mode))
                  })
                }.width('100%').padding(2).backgroundColor(this.dark ? '#3D767680' : '#1F767680').borderRadius(18)
              }
              Column({space:12}) {
                if (this.chart) { this.heatmap() }
                if (this.failure) {
                  Column() {
                    Text(this.tr(this.failure)).fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
                    ProfileRetryAction({controlId:'activity-retry',label:this.tr(this.failure === usageExpired ? '去登录' : '重新加载'),
                      appearance:'usage',available:!this.refreshing,action:() => {
                        analytics.record('usage_action',{operation:'retry',category:'activity'});
                        if (this.failure === usageExpired) signInFromProfile('TokenActivity').catch(() => console.warn('Unable to open sign-in'));
                        else this.load();
                      }})
                  }.width('100%').alignItems(HorizontalAlign.Start)
                } else if (!this.chart) { ActivityIndicator() }
              }.width('100%').constraintSize({minHeight:218}).alignItems(HorizontalAlign.Start)
              if (this.shareFailed) {
                Text(this.tr('分享图片生成失败，请重试。')).id('activity-share-error').fontSize(14).lineHeight('20fp')
                  .fontColor($r('app.color.secondary'))
              }
            }.width('100%').padding(18).alignItems(HorizontalAlign.Start).backgroundColor($r('app.color.surface')).borderRadius(18)
          }.width('100%').constraintSize({maxWidth:720}).padding(16)
        }.width('100%').height('100%').align(Alignment.Top)
      }.layoutWeight(1).onRefreshing(() => {
        analytics.record('usage_action',{operation:'refresh'});
        this.load();
      })
    }.width('100%').height('100%').padding({bottom:1}).backgroundColor($r('app.color.profile_canvas'))
      .bindSheet($$this.preview,this.previewSheet(),{
        borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
        height:'94%',width:Math.min(this.overlayWindowWidth,640),preferType:SheetType.BOTTOM,showClose:false,dragBar:false,
        backgroundColor:$r('app.color.session_modal_surface'),maskColor:$r('app.color.profile_sheet_scrim'),
        onWillAppear:() => this.sheetBars.sheet(this.ctx(),$r('app.color.session_modal_surface'),$r('app.color.profile_sheet_scrim')),onWillDisappear:() => this.sheetBars.hide()})
  }
}
