import { navigationPadding } from '../components/GlassSurface';
import { SheetIconButton } from '../components/SheetIconButton';
import { analytics } from '../model/AppAnalytics';
import { ActivityIndicator, refreshIndicator } from '../components/ActivityIndicator';
import { ProfileRetryAction } from '../components/ProfileRetryAction';
import { tapOutsideEditors } from '../model/KeyboardDismiss';
import { SystemBarLayer } from '../model/AppTheme';
import { signInFromProfile } from '../auth/ProfileSignIn';
import { ProfileNavigationButton } from '../components/ProfileNavigationButton';
import { iconTint } from '../components/IconTint';
import { interfaceText } from '../model/InterfaceText';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { requestBilling } from '../model/BillingRequest';
import { sameBusinessLogin } from '../model/BusinessIdentity';
import { router } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { localPreview } from '../auth/LocalPreview';
import { InputConnection } from '../model/RemoteInputFile';
import { InvoiceDetail, parseInvoiceDetail, billingFailureText, billingOffline, batchCandidates, batchCheckState, InvoiceDraft, invoiceErrors, invoiceOrdersCurrent, readBillingData, billingLoadFailed, billingLoginExpired, parseBillOrders, BillOrder, billStatus, eligible, invoiceApplication, money, selectedOrders } from '../model/Billing';

interface InvoiceReceipt { invoiceNo?:string }


@Entry
@Component
struct Billing {
  private barsVisible:boolean = false;
  private sheetBars:SystemBarLayer = new SystemBarLayer();
  private updateBars():void {
    if (!this.barsVisible) return;
    const bottom = !this.panel && (this.selecting || this.submitted) ? $r('app.color.surface') : $r('app.color.profile_canvas');
    this.bars.page(this.getUIContext().getHostContext() as common.UIAbilityContext,$r('app.color.profile_canvas'),bottom);
  }
  onPageShow():void {
    analytics.page('billing');
    this.barsVisible = true;
    this.updateBars();
  }
  onPageHide():void { this.barsVisible = false; if (!this.sheetOpen) this.bars.hide(); }
  private bars:SystemBarLayer = new SystemBarLayer();
  @StorageProp('overlayWindowWidth') overlayWindowWidth:number = 640;
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(label:string):string { return interfaceText(label,this.language); }
  @State rows: BillOrder[] = [];
  @State selected: string[] = [];
  @State @Watch('updateBars') selecting: boolean = false;
  @State sheetOpen:boolean = false;
  @State viewportHeight:number = 0;
  @State @Watch('updateBars') panel: string = '';
  @State orders: BillOrder[] = [];
  @State enterprise: boolean = false;
  @State special: boolean = false;
  @State name: string = '';
  @State tax: string = '';
  @State email: string = '';
  @State notice: string = '';
  @State refreshing: boolean = false;
  @State detail?:InvoiceDetail = undefined;
  @State failure:string = '';
  @State detailError:string = '';
  @State submitting:boolean = false;
  @State action:string = 'submit';
  @State errors:Record<string,string> = {};
  private needsRefresh:boolean = false;
  @State private editingInvoiceField:string = '';
  private dismissInvoiceKeyboard(event:GestureEvent):void {
    if (this.panel !== '填写开票信息' || !this.editingInvoiceField) return;
    const controls = ['invoice-header','invoice-email','invoice-header-choices','invoice-close','invoice-submit'];
    if (this.enterprise) controls.push('invoice-tax','invoice-type-choices');
    if (tapOutsideEditors(this.getUIContext(),event,controls)) this.getUIContext().getFocusController().clearFocus();
  }
  private draft():InvoiceDraft {
    return {enterprise:this.enterprise,special:this.special,name:this.name,tax:this.tax,email:this.email};
  }
  private updateField(field:string):void {
    if (this.errors[field]) this.errors[field] = invoiceErrors(this.draft())[field] || '';
    this.notice = '';
  }
  private chooseHeader(enterprise:boolean):void {
    this.enterprise = enterprise;
    if (!enterprise) { this.special = false; this.tax = ''; this.errors.tax = ''; }
    this.updateField('header');
  }
  private advance(field:string,next:string):void {
    const message = invoiceErrors(this.draft())[field];
    this.errors[field] = message || '';
    if (message || next) this.getUIContext().getFocusController().requestFocus('invoice-'+(message ? field : next));
    else this.getUIContext().getFocusController().clearFocus();
  }
  private focusError():void {
    const field = ['header','tax','email'].find(key => !!this.errors[key]);
    if (field) this.getUIContext().getFocusController().requestFocus('invoice-'+field);
  }
  private formConnection?:InputConnection;
  private version:number = 0;
  private detailVersion:number = 0;
  @State private loading:boolean = false;
  @State private hasLoadedRows:boolean = false;
  @State @Watch('updateBars') submitted:boolean = false;
  @StorageProp('businessConnection') @Watch('connectionChanged') connection?:InputConnection = undefined;
  private source?:InputConnection;
  private currentLogin(conn:InputConnection):boolean {
    const latest = businessFormsConnection();
    return !!latest && sameBusinessLogin(conn,latest);
  }
  private connectionChanged():void {
    if (this.source && this.currentLogin(this.source)) return;
    this.version++; this.detailVersion++;
    this.hasLoadedRows = false; this.loading = false; this.refreshing = false; this.submitting = false; this.selecting = false;
    this.selected = []; this.rows = []; this.orders = []; this.sheetOpen = false; this.panel = ''; this.submitted = false;
    this.formConnection = undefined; this.detail = undefined; this.name = ''; this.tax = ''; this.email = '';
    this.reload();
  }
  aboutToDisappear(): void { this.version++; this.detailVersion++; this.sheetBars.hide(); this.bars.hide(); }
  private sample(): boolean { return localPreview && AppStorage.get<boolean>('billingSample') === true; }
  aboutToAppear(): void { this.reload(); }
  private async reload(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    const version = ++this.version;
    const conn = businessFormsConnection();
    this.source = conn;
    if (conn) {
      this.refreshing = this.hasLoadedRows;
      try {
        const rows = parseBillOrders(readBillingData(await requestBilling(conn,'/api/invoice/billing',() => version === this.version)));
        if (version !== this.version || !this.currentLogin(conn)) { return; }
        this.rows = rows;
        this.hasLoadedRows = true;
        this.failure = '';
      } catch (e) {
        if (version !== this.version || !this.currentLogin(conn)) return;
        this.failure = billingFailureText(e as Error); this.rows = []; this.hasLoadedRows = false; this.selecting = false;
      }
    } else {
      this.failure = '';
      this.hasLoadedRows = true;
      this.rows = this.sample() ? [{orderNo:'SAMPLE-003',amount:'19.90',planName:'积分包',paidAt:'2026-12-03T10:30:00'},
        {orderNo:'SAMPLE-002',amount:'39.00',planName:'积分包',paidAt:'2026-12-02T08:00:00'},
        {orderNo:'SAMPLE-001',amount:'39.00',planName:'积分包',paidAt:'2026-12-01T08:00:00',invoiceStatus:'issued',invoiceNo:'SAMPLE-INV-001'}] : [];
    }
    if (!this.rows.some(eligible)) { this.selecting = false; }
    this.selected = selectedOrders(this.rows,this.selected).map(o => o.orderNo);
    this.refreshing = false; this.loading = false;
  }
  private open(orders: BillOrder[]): void {
    this.submitted = false; this.detail = undefined; this.detailError = '';
    this.formConnection = businessFormsConnection();
    this.action = 'submit'; this.needsRefresh = false; this.errors = {};
    this.orders = orders;
    this.panel = eligible(orders[0]) ? '填写开票信息' : '发票详情';
    this.sheetOpen = true;
    if (this.panel === '发票详情') { this.loadDetail(orders[0]); }
    this.enterprise = false; this.special = false; this.name = ''; this.tax = ''; this.email = ''; this.notice = '';
  }
  private async loadDetail(order:BillOrder): Promise<void> {
    const version = ++this.detailVersion;
    this.detailError = '';
    const conn = businessFormsConnection();
    if (!conn) {
      if (this.sample() && order.invoiceNo) {
        this.detail = {invoiceNo:order.invoiceNo,status:order.invoiceStatus || 'issued',amount:order.amount,
          headerType:'personal',invoiceType:'ordinary',headerName:'测试用户',email:'sample@example.com'};
      } else { this.detailError = billingLoadFailed; }
      return;
    }
    try {
      const data = parseInvoiceDetail(readBillingData(await requestBilling(conn,'/api/invoice/order/'+encodeURIComponent(order.orderNo),
        () => version === this.detailVersion)));
      if (version === this.detailVersion && this.currentLogin(conn)) { this.detail = data; }
    } catch (error) {
      if (version === this.detailVersion && this.currentLogin(conn)) {
        this.detailError = billingFailureText(error as Error);
      }
    }
  }
  private back(): void { if (this.submitting) { return; } if (this.panel) { const refresh = this.panel === '发票详情' || this.needsRefresh; this.detailVersion++; this.sheetOpen = false; this.panel = ''; if (refresh) this.reload(); } else { router.back(); } }
  onBackPress(): boolean { this.back(); return true; }
  private async submitInvoice():Promise<void> {
    if (this.submitting) { return; }
    if (this.action === 'refresh') {
      this.selected = []; this.selecting = false; this.back(); return;
    }
    if (this.action === 'submit') {
      const checked = invoiceErrors(this.draft());
      for (const field of ['header','tax','email']) {
        if (checked[field]) this.errors[field] = checked[field];
      }
      if (this.errors.header || this.errors.tax || this.errors.email) { this.focusError(); return; }
    }
    const conn = this.formConnection;
    const epoch = this.detailVersion;
    const current = ():boolean => epoch === this.detailVersion && !!conn && this.currentLogin(conn);
    if (!conn || !current()) {
      this.notice = billingLoginExpired; this.action = 'refresh'; this.needsRefresh = true; return;
    }
    this.submitting = true; this.notice = '';
    try {
      if (this.action === 'verify') {
        const latest = parseBillOrders(readBillingData(await requestBilling(conn,'/api/invoice/billing',current)));
        if (!current()) { return; }
        if (!invoiceOrdersCurrent(this.orders,latest)) {
          this.action = 'refresh'; this.notice = '订单状态已变化，请刷新账单后重新选择。'; return;
        }
        this.action = 'submit';
        this.notice = '所选订单仍可开票，请重新提交申请。'; return;
      }
      const application = invoiceApplication(this.draft(),this.orders);
      const result = await requestBilling(conn,'/api/invoice/create',current,JSON.stringify(application));
      if (!current()) return;
      const code = result.code;
      if ([40700,40701,40702,40709,40710].includes(code ?? -1)) {
        this.action = 'refresh'; this.needsRefresh = true;
        this.notice = result.message || '订单状态已变化，请刷新账单后重新选择。';
        return;
      }
      const field = code === 40707 ? 'header' : code === 40706 ? 'email' : code === 40705 && this.enterprise ? 'tax' : '';
      if (field) {
        this.errors = {};
        this.errors[field] = field === 'header' ? '请填写发票抬头，最多 200 个字符。' : field === 'email' ? '请填写有效的电子邮箱。' : '请填写 15 至 20 位字母或数字组成的税号。';
        return;
      }
      if (result.status < 500 && typeof code === 'number' && code !== 0) {
        this.notice = result.message || billingLoadFailed; return;
      }
      const receipt = result.data as InvoiceReceipt | undefined;
      if (result.status < 200 || result.status >= 300 || code !== 0 ||
          typeof receipt?.invoiceNo !== 'string' || !receipt.invoiceNo.trim()) {
        throw new Error();
      }
      this.action = 'submit'; this.sheetOpen = false; this.panel = ''; this.selecting = false; this.selected = [];
      this.submitted = true;
      await this.reload();
    } catch (e) {
      if (current()) {
        const message = billingFailureText(e as Error);
        if (message === billingLoginExpired) { this.action = 'refresh'; this.notice = message; }
        else if (this.action === 'verify' || message === billingOffline) this.notice = message;
        else { this.action = 'verify'; this.notice = '暂时无法确认申请是否已提交，请先核对订单状态。'; }
        if (this.action !== 'submit') this.needsRefresh = true;
      }
    }
    finally { if (epoch === this.detailVersion) { this.submitting = false; if (this.panel && (this.errors.header || this.errors.tax || this.errors.email)) this.focusError(); } }
  }
  private toggle(o: BillOrder): void {
    if (!eligible(o)) { return; }
    if (this.selected.includes(o.orderNo)) { this.selected = this.selected.filter(id => id !== o.orderNo); }
    else if (this.selected.length < 50) { this.selected = this.selected.concat([o.orderNo]); }
  }
  private invoiceInset():number {
    return this.panel === '填写开票信息' && this.overlayWindowWidth < 600 ? 12 : 20;
  }
  private cardInset():number {
    return this.overlayWindowWidth < 600 ? 12 : 16;
  }
  private rowEnabled(order:BillOrder):boolean {
    return !this.loading && (!this.selecting || eligible(order) &&
      (this.selected.includes(order.orderNo) || this.selected.length < 50));
  }
  @Builder
  invoiceField(field:string,label:string,hint:string,value:string,next:string) {
    Column({space:6}) {
      Text(this.tr(label)).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
      TextInput({text:value,placeholder:this.tr(hint)}).id('invoice-'+field)
        .width('100%').constraintSize({minHeight:46}).padding({left:12,right:12})
        .fontSize(16).fontColor($r('app.color.ink')).caretColor($r('app.color.primary_action_surface'))
        .backgroundColor($r('app.color.profile_canvas')).placeholderColor($r('app.color.profile_tertiary'))
        .border({radius:10,width:this.errors[field] || this.editingInvoiceField === field ? 1 : 0.5,
          color:this.errors[field] ? $r('app.color.drawer_failure') : this.editingInvoiceField === field ?
            $r('app.color.secondary') : $r('app.color.profile_separator')})
        .accessibilityText(this.tr(label)).accessibilityDescription(this.tr(this.errors[field] || ''))
        .onFocus(() => { this.editingInvoiceField = field; })
        .onBlur(() => { if (this.editingInvoiceField === field) this.editingInvoiceField = ''; })
        .type(field === 'email' ? InputType.Email : InputType.Normal)
        .enterKeyType(next ? EnterKeyType.Next : EnterKeyType.Done)
        .onSubmit((_,event) => {
          if (next || invoiceErrors(this.draft())[field]) event.keepEditableState();
          this.advance(field,next);
        })
        .onChange(v => {
          if (field === 'header') this.name = v;
          else if (field === 'tax') this.tax = v;
          else this.email = v;
          this.updateField(field);
        })
      if (this.errors[field]) {
        Text(this.tr(this.errors[field])).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.drawer_failure'))
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
  @Builder
  link(label:string, address:string) {
    Text(this.tr(label)).fontSize(14).fontColor($r('app.color.history_neutral')).decoration({type:TextDecorationType.Underline}).constraintSize({minHeight:48})
      .onClick(() => {
        const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
        ctx.startAbility({action:address.startsWith('tel:') ? 'ohos.want.action.dial' : 'ohos.want.action.viewData',uri:address})
          .catch(() => this.getUIContext().getPromptAction().showToast({message:this.tr('无法打开链接。')}));
      })
  }
  @Builder
  appleLinks() {
    this.link('查看 Apple 购买记录','https://reportaproblem.apple.com/')
    this.link('联系 Apple 支持','https://support.apple.com/zh-cn/contact')
  }
  private statusInk(status?:string):Resource {
    if (status === 'issued') return $r('app.color.history_success');
    if (status === 'pending' || status === 'issuing') return $r('app.color.history_warning');
    if (status === 'failed') return $r('app.color.login_error');
    return $r('app.color.history_neutral');
  }
  private largeText():boolean {
    return ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) > 1.3;
  }
  @Builder
  metric(label:string,value:string) {
    Column({space:4}) {
      Text(this.tr(label)).fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
      Text(value).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
    }.alignItems(HorizontalAlign.Start)
  }
  @Builder
  billCheck(state:string) {
    Stack() {
      if (state === 'on') {
        Image($r('app.media.device_check')).width(16.8).height(16.8).colorFilter(iconTint($r('app.color.primary_action_text')))
      } else if (state === 'partial') {
        Row().width(10).height(2).backgroundColor($r('app.color.primary_action_text'))
      }
    }.width(22).height(22).borderRadius(11).flexShrink(0)
      .backgroundColor(state === 'off' ? Color.Transparent : $r('app.color.plan_badge_ink'))
      .border({width:state === 'off' ? 1.5 : 0,color:$r('app.color.secondary'),radius:11})
  }
  @Builder
  batchActions() {
    Row({space:8}) {
      if (this.selecting) {
        Row({space:6}) {
          this.billCheck(batchCheckState(batchCandidates(this.rows),this.selected))
          Text(this.tr(this.rows.filter(eligible).length > 50 ? '选择前 50 笔' : '全选')).fontSize(14).fontWeight(FontWeight.Medium)
        }.constraintSize({minHeight:48}).padding({left:6,right:6}).accessibilityGroup(true)
          .accessibilityChecked(batchCheckState(batchCandidates(this.rows),this.selected) === 'on')
          .accessibilityDescription(batchCheckState(batchCandidates(this.rows),this.selected) === 'partial' ? this.tr('部分已选') : '')
          .onClick(() => {
            const ids = batchCandidates(this.rows);
            this.selected = batchCheckState(ids,this.selected) === 'on' ? [] : ids;
          })
      }
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Text(this.tr(this.selecting ? '取消' : '批量开票')).fontSize(14).fontWeight(FontWeight.Medium)
          .padding({left:12,right:12,top:8,bottom:8}).borderRadius(24)
          .backgroundColor(this.selecting ? Color.Transparent : $r('app.color.context'))
      }.constraintSize({minWidth:48,minHeight:48}).backgroundColor(Color.Transparent).padding(0)
        .enabled(this.rows.some(eligible)).onClick(() => { this.submitted = false; this.selecting = !this.selecting; this.selected = []; })
    }
  }
  @Builder
  invoiceNext() {
    Button(this.tr('去开票'),{stateEffect:false}).constraintSize({minWidth:140,minHeight:48}).width(this.largeText() ? '100%' : undefined)
      .borderRadius(12).backgroundColor($r('app.color.primary_action_surface')).fontColor($r('app.color.primary_action_text')).fontSize(15.5).fontWeight(600)
      .enabled(!this.loading && !!this.selected.length).onClick(() => this.open(selectedOrders(this.rows,this.selected)))
  }
  @Builder
  batchTotal() {
    this.metric(this.tr('已选 %d 笔').replace('%d',String(this.selected.length)),money(selectedOrders(this.rows,this.selected),true))
  }
  @Builder
  listing() {
    if (this.failure) {
      Column() {
        Text(this.tr(this.failure)).fontColor($r('app.color.ink'))
        ProfileRetryAction({controlId:'billing-retry',label:this.tr(this.failure === billingLoginExpired ? '去登录' : '重试'),
          available:!this.loading,action:() => {
            if (this.failure === billingLoginExpired) signInFromProfile('Billing').catch(() => console.warn('Unable to open sign-in'));
            else this.reload();
          }})
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if (this.loading && !this.hasLoadedRows) {
      Row() { ActivityIndicator() }.width('100%').padding(32).justifyContent(FlexAlign.Center)
    }
    else if (!localPreview && !businessFormsConnection()) {
      Column() {
        Text(this.tr('登录状态已过期，请返回账单后重新登录。')).fontColor($r('app.color.ink'))
        ProfileRetryAction({controlId:'billing-login',label:this.tr('去登录'),
          action:() => signInFromProfile('Billing').catch(() => console.warn('Unable to open sign-in'))})
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else {
      if (!this.rows.length) {
        Column({space:12}) {
          Image($r('app.media.profile_bill_document')).width(28).height(28).colorFilter(iconTint($r('app.color.secondary')))
          Text(this.tr('暂无账单记录')).fontColor($r('app.color.secondary')).fontSize(15)
        }.width('100%').padding(44).backgroundColor($r('app.color.surface')).borderRadius(16)
      } else {
        Column({space:8}) {
          Text(this.tr('可开票金额')).fontSize(14).fontColor($r('app.color.history_neutral'))
          Text(money(this.rows.filter(eligible))).fontSize(30).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
          Divider().color($r('app.color.profile_separator'))
          if (this.largeText()) {
            this.metric('累计支付',money(this.rows))
            this.metric('已开票订单',String(this.rows.filter(o => o.invoiceStatus === 'issued').length))
          } else {
            Row() {
              Column() { this.metric('累计支付',money(this.rows)) }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              Column() { this.metric('已开票订单',String(this.rows.filter(o => o.invoiceStatus === 'issued').length)) }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            }.width('100%')
          }
        }.padding({left:18,right:18,top:16,bottom:16}).width('100%').alignItems(HorizontalAlign.Start).backgroundColor($r('app.color.surface')).borderRadius(16)
        if (this.largeText()) {
          Column() {
            Text(this.tr('支付记录')).fontSize(17).fontWeight(600).alignSelf(ItemAlign.Start)
            this.batchActions()
          }.width('100%').alignItems(HorizontalAlign.End)
        } else {
          Row({space:8}) {
            Text(this.tr('支付记录')).fontSize(17).fontWeight(600).layoutWeight(1)
            this.batchActions()
          }.width('100%')
        }
        ForEach(this.rows,(o: BillOrder) => {
          Row({space:10}) {
            if (this.selecting) { this.billCheck(this.selected.includes(o.orderNo) ? 'on' : 'off') }
            Column({space:6}) {
              if (this.largeText()) {
                Text(o.planName || this.tr('支付订单')).fontSize(15.5).fontWeight(600)
                Text(money([o])).fontSize(17).fontWeight(600)
              } else {
                Row({space:8}) {
                  Text(o.planName || this.tr('支付订单')).fontSize(15.5).fontWeight(600).layoutWeight(1)
                  Text(money([o])).fontSize(17).fontWeight(600)
                }.width('100%')
              }
              if (o.paidAt || o.createdAt) {
                Text((o.paidAt || o.createdAt || '').slice(0,16).replace('T',' ')).fontSize(14).fontColor($r('app.color.history_neutral'))
              }
              Text(this.tr('订单号 %s').replace('%s',() => o.orderNo)).fontSize(12.5).fontColor($r('app.color.history_neutral'))
              Row({space:4}) {
                Text(this.tr(billStatus(o.invoiceStatus))).fontSize(11.5).fontWeight(FontWeight.Medium)
                  .fontColor(this.statusInk(o.invoiceStatus)).padding({left:8,right:8,top:3,bottom:3}).borderRadius(16)
                  .backgroundColor(o.invoiceStatus === 'issued' ? $r('app.color.history_success_fill') :
                    o.invoiceStatus === 'pending' || o.invoiceStatus === 'issuing' ? $r('app.color.history_warning_fill') :
                    o.invoiceStatus === 'failed' ? $r('app.color.device_error_surface') : $r('app.color.history_neutral_fill'))
                Blank()
                if (!this.selecting) {
                  Text(this.tr(eligible(o) ? '开发票' : '发票详情')).fontSize(14).fontWeight(FontWeight.Medium)
                  Image($r('app.media.reply_chevron_right')).width(14.7).height(14.7).colorFilter(iconTint($r('app.color.ink')))
                }
              }.width('100%')
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }.width('100%').padding(16).alignItems(VerticalAlign.Top).backgroundColor($r('app.color.surface')).borderRadius(18)
            .border({width:this.selected.includes(o.orderNo) ? 1 : 0.5,color:this.selected.includes(o.orderNo) ? $r('app.color.secondary') : $r('app.color.border'),radius:18})
            .accessibilityGroup(true).accessibilitySelected(this.selected.includes(o.orderNo))
            .opacity(this.rowEnabled(o) ? 1 : 0.65).enabled(this.rowEnabled(o)).onClick(() => { if (this.selecting) { this.toggle(o); } else { this.open([o]); } })
        },(o:BillOrder) => JSON.stringify(o))
      }
      Column({space:4}) {
        Divider().margin({top:8,bottom:8}).color($r('app.color.profile_separator'))
        Row({space:8}) {
          Image($r('app.media.notice_info_circle')).width(18.9).height(18.9).colorFilter(iconTint($r('app.color.secondary')))
          Text(this.tr('开票说明')).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.history_neutral'))
        }
        Column() {
          Text(this.tr('有道支付的订单可在本页开票。App Store 订阅的发票问题，请联系 Apple 支持。'))
            .fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
          if (this.largeText()) {
            this.appleLinks()
          } else {
            Row({space:20}) { this.appleLinks() }
          }
          this.link(this.tr('Apple 客服 %s').replace('%s','400-666-8800'),'tel:4006668800')
        }.padding({left:26}).alignItems(HorizontalAlign.Start)
      }.alignItems(HorizontalAlign.Start).width('100%')
    }
  }
  private stickyFooter():boolean {
    return this.viewportHeight >= 480 && !this.largeText();
  }
  private invoiceNoticeColor():Resource {
    return this.notice === '所选订单仍可开票，请重新提交申请。' ? $r('app.color.history_neutral') : $r('app.color.drawer_failure');
  }
  @Builder
  invoiceFooter() {
    Column({space:8}) {
      if (this.notice) {
        Row({space:8}) {
          Image(this.notice === '所选订单仍可开票，请重新提交申请。' ? $r('app.media.profile_about_circle') : $r('app.media.profile_notice_error'))
            .width(16).height(16).colorFilter(iconTint(this.invoiceNoticeColor())).accessibilityLevel('no')
          Text(this.tr(this.notice)).fontSize(14).lineHeight('20fp').layoutWeight(1).fontColor(this.invoiceNoticeColor())
        }.width('100%').accessibilityGroup(true)
      }
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Row({space:8}) {
          if (this.submitting) { ActivityIndicator({onPrimary:true}) }
          Text(this.tr(this.submitting ? (this.action === 'verify' ? '正在核对订单…' : '正在提交…') :
            this.action === 'verify' ? '核对订单状态' : this.action === 'refresh' ? '返回并刷新账单' : '提交开票申请'))
            .fontColor($r('app.color.primary_action_text')).fontSize(15.5).lineHeight('22fp').fontWeight(600).flexShrink(1)
        }.justifyContent(FlexAlign.Center)
      }.id('invoice-submit').width('100%').constraintSize({minHeight:48}).borderRadius(12)
        .backgroundColor($r('app.color.primary_action_surface')).enabled(!this.submitting).onClick(() => {
          if (this.submitting) return;
          this.getUIContext().getFocusController().clearFocus();
          this.submitInvoice();
        })
    }.width('100%').constraintSize({maxWidth:600}).padding({left:this.stickyFooter() ? this.invoiceInset() : 0,right:this.stickyFooter() ? this.invoiceInset() : 0,
      top:this.stickyFooter() ? 10 : 0,bottom:this.stickyFooter() ? 10 : 0})
  }
  @Builder
  invoiceLine(label:string,value:string,secondary:boolean = false) {
    Row({space:12}) {
      Text(this.tr(label)).layoutWeight(1).fontSize(14).fontColor($r('app.color.history_neutral'))
      Text(value).fontSize(14).fontColor(secondary ? $r('app.color.history_neutral') : $r('app.color.ink'))
    }.width('100%')
  }
  @Builder
  invoiceChoice(label:string,options:string[],selected:number) {
    Column({space:6}) {
      Text(this.tr(label)).fontSize(15.5).fontWeight(600)
      Row({space:4}) {
        ForEach(options,(option:string,index:number) => {
          Button(this.tr(option),{type:ButtonType.Normal,stateEffect:false}).layoutWeight(1).constraintSize({minHeight:44})
            .borderRadius(8).fontSize(15.5).fontWeight(600).padding({left:4,right:4})
            .backgroundColor(index === selected ? $r('app.color.pricing_selected') : Color.Transparent)
            .fontColor(index === selected ? $r('app.color.ink') : $r('app.color.history_neutral'))
            .accessibilitySelected(index === selected).onClick(() => {
              if (label === '抬头类型') {
                this.chooseHeader(index === 1);
                this.getUIContext().getFocusController().clearFocus();
              } else {
                this.special = index === 1;
                this.notice = '';
              }
            })
        },(option:string) => option)
      }.id(label === '抬头类型' ? 'invoice-header-choices' : 'invoice-type-choices').width('100%').padding(3).borderRadius(10).backgroundColor($r('app.color.profile_canvas'))
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
  @Builder
  detailField(label:string,value:string) {
    Column({space:4}) {
      Text(this.tr(label)).fontSize(12.5).fontColor($r('app.color.history_neutral'))
      Text(value).fontSize(15.5).fontWeight(600).fontColor($r('app.color.ink')).copyOption(CopyOptions.LocalDevice)
    }.alignItems(HorizontalAlign.Start)
  }
  @Builder
  invoiceSheet() {
    Column() {
      Row() {
        Text(this.tr(this.panel)).fontSize(17).fontWeight(600).layoutWeight(1)
        SheetIconButton({controlId:'invoice-close',label:this.tr('关闭'),available:!this.submitting,action:() => this.back()})
      }.width('100%').constraintSize({maxWidth:600}).padding({left:this.invoiceInset(),right:12,top:10,bottom:6})
      Scroll() {
        Column({space:20}) {
          if (this.panel === '发票详情') {
            if (this.detailError) {
              Text(this.tr(this.detailError)).fontColor($r('app.color.ink'))
              ProfileRetryAction({controlId:'invoice-retry',label:this.tr('重试'),
                action:() => { if (this.detailError && this.orders.length) this.loadDetail(this.orders[0]); }})
            } else if (this.detail) {
              Column({space:8}) {
                Text(this.tr(billStatus(this.detail.status))).fontSize(15.5).fontWeight(600)
                Text(money([{orderNo:this.orders[0].orderNo,amount:this.detail.amount}])).fontSize(30).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
                if (this.detail.status === 'failed' && this.detail.failedReason) { Text(this.detail.failedReason).fontSize(14) }
                Divider().strokeWidth(0.5).color($r('app.color.profile_separator'))
                this.detailField('开票申请编号',this.detail.invoiceNo)
                this.detailField('抬头类型',this.tr(this.detail.headerType === 'enterprise' ? '企业' : '个人'))
                this.detailField('发票类型',this.tr(this.detail.invoiceType === 'special' ? '专用发票' : '普通发票'))
                this.detailField('发票抬头',this.detail.headerName)
                if (this.detail.taxNumber) { this.detailField('纳税人识别号',this.detail.taxNumber) }
                this.detailField('接收邮箱',this.detail.email)
              }.alignItems(HorizontalAlign.Start).width('100%').padding({left:18,right:18,top:16,bottom:16})
                .borderRadius(16).backgroundColor($r('app.color.surface'))
            } else { ActivityIndicator() }
          } else if (this.panel === '填写开票信息') {
            Column({space:8}) {
              this.invoiceLine('开票金额',this.tr('共 %d 笔订单').replace('%d',String(this.orders.length)),true)
              Text(money(this.orders,true)).fontSize(30).fontWeight(FontWeight.Bold).fontColor($r('app.color.ink'))
              Divider().strokeWidth(0.5).color($r('app.color.profile_separator'))
              this.invoiceLine('原价',money(this.orders,true))
              this.invoiceLine('折扣价','-')
              this.invoiceLine('总可开金额',money(this.orders,true))
            }.width('100%').alignItems(HorizontalAlign.Start).padding({left:this.cardInset(),right:this.cardInset(),top:16,bottom:16}).borderRadius(16).backgroundColor($r('app.color.surface'))
            Column({space:16}) {
              this.invoiceChoice('抬头类型',['个人','企业'],this.enterprise ? 1 : 0)
              if (this.enterprise) {
                this.invoiceChoice('发票类型',['普通发票','专用发票'],this.special ? 1 : 0)
              } else {
                Column() {
                  Row() {
                    Text(this.tr('发票类型')).fontSize(15.5).fontWeight(600).layoutWeight(1)
                    Text(this.tr('普通发票')).fontSize(14).fontColor($r('app.color.history_neutral'))
                  }.width('100%').constraintSize({minHeight:44})
                  Divider().strokeWidth(0.5).color($r('app.color.profile_separator'))
                }
              }
              this.invoiceField('header','发票抬头',this.enterprise ? '请输入企业全称' : '请输入姓名',this.name,this.enterprise ? 'tax' : 'email')
              if (this.enterprise) { this.invoiceField('tax','纳税人识别号','15 至 20 位字母或数字',this.tax,'email') }
              this.invoiceField('email','接收邮箱','请输入电子邮箱',this.email,'')
            }.width('100%').alignItems(HorizontalAlign.Start).padding({left:this.cardInset(),right:this.cardInset(),top:16,bottom:16}).borderRadius(16).backgroundColor($r('app.color.surface'))
              .enabled(!this.submitting && this.action === 'submit')

          }
          if (this.panel === '填写开票信息' && !this.stickyFooter()) { this.invoiceFooter() }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({left:this.invoiceInset(),right:this.invoiceInset(),top:16,bottom:16})
      }.width('100%').constraintSize({maxWidth:600}).layoutWeight(1).align(Alignment.Top)
      if (this.panel === '填写开票信息' && this.stickyFooter()) {
        Divider().strokeWidth(0.5).color($r('app.color.profile_separator'))
        this.invoiceFooter()
      }
    }.width('100%').height('100%').backgroundColor($r('app.color.session_modal_surface'))
      .parallelGesture(TapGesture().onAction(event => this.dismissInvoiceKeyboard(event)))
  }
  build() {
    Column() {
      Stack({alignContent:Alignment.Start}) {
        Text(this.tr('账单与发票')).fontSize(17).fontWeight(FontWeight.Medium).width('100%').textAlign(TextAlign.Center)
        ProfileNavigationButton({label:this.tr('返回'), action:() => this.back()})
      }.height(56).width('100%').padding(navigationPadding())
      Refresh({refreshing:$$this.refreshing,builder:refreshIndicator}) {
        Scroll() {
          Column({space:12}) {
            this.listing()
          }.width('100%').constraintSize({maxWidth:660}).alignItems(HorizontalAlign.Start).padding({left:16,right:16,top:12,bottom:28})
        }.width('100%').height('100%').align(Alignment.Top)
      }.layoutWeight(1).pullToRefresh(!this.panel).onRefreshing(() => this.reload())
      if (this.submitted && !this.panel) {
        Divider().strokeWidth(0.5).color($r('app.color.profile_separator'))
        Row({space:12}) {
          Image($r('app.media.feedback_check_circle')).width(23.1).height(23.1).colorFilter(iconTint($r('app.color.history_success')))
          Column({space:4}) {
            Text(this.tr('开票申请已提交')).fontSize(14).fontWeight(FontWeight.Medium)
            Text(this.tr('发票开具后将发送至你填写的邮箱。')).fontSize(12.5).fontColor($r('app.color.secondary'))
          }.alignItems(HorizontalAlign.Start).layoutWeight(1)
          Button(this.tr('完成'),{stateEffect:false}).fontColor($r('app.color.ink')).backgroundColor(Color.Transparent).onClick(() => { this.submitted = false; })
        }.width('100%').padding({left:20,right:20,top:10,bottom:10}).backgroundColor($r('app.color.surface'))
      } else if (this.selecting && !this.panel) {
        Divider().strokeWidth(0.5).color($r('app.color.profile_separator'))
        if (this.largeText()) {
          Column({space:8}) { this.batchTotal(); this.invoiceNext() }.alignItems(HorizontalAlign.Start)
            .width('100%').padding({left:20,right:20,top:10,bottom:10}).backgroundColor($r('app.color.surface'))
        } else {
          Row({space:12}) { this.batchTotal(); Blank(); this.invoiceNext() }
            .width('100%').padding({left:20,right:20,top:10,bottom:10}).backgroundColor($r('app.color.surface'))
        }
      }
    }.width('100%').height('100%').padding({bottom:!this.panel && (this.selecting || this.submitted) ? 0 : 1}).backgroundColor($r('app.color.profile_canvas'))
      .onAreaChange((_,area) => { this.viewportHeight = Number(area.height); })
      .bindSheet($$this.sheetOpen,this.invoiceSheet(),{
        borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
        height:'94%',width:Math.min(this.overlayWindowWidth,640),preferType:SheetType.BOTTOM,
        dragBar:false,showClose:false,maskColor:$r('app.color.profile_sheet_scrim'),
        onWillAppear:() => this.sheetBars.sheet(this.getUIContext().getHostContext() as common.UIAbilityContext,$r('app.color.session_modal_surface'),$r('app.color.profile_sheet_scrim')),onWillDisappear:() => this.sheetBars.hide(),
        backgroundColor:$r('app.color.session_modal_surface'),
        shouldDismiss:(action:SheetDismiss) => {
          if (!this.submitting && this.sheetOpen) { this.back(); action.dismiss(); }
        }})
  }
}
