import { navigationPadding } from '../components/GlassSurface';
import { analytics } from '../model/AppAnalytics';
import { feedbackDiagnostics } from '../model/FeedbackDiagnostics';
import { tapOutsideEditors } from '../model/KeyboardDismiss';
import { SystemBarLayer } from '../model/AppTheme';
import { CompactConfirmationDialog } from '../components/CompactConfirmationDialog';
import { ActivityIndicator } from '../components/ActivityIndicator';
import { ProfileSwitchVisual } from '../components/ProfileSwitch';
import { ProfileNavigationButton } from '../components/ProfileNavigationButton';
import { iconTint } from '../components/IconTint';
import { interfaceText } from '../model/InterfaceText';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { InputConnection } from '../model/RemoteInputFile';
import { submitFeedback } from '../model/FeedbackRequest';
import { router, window } from '@kit.ArkUI';
import { fileIo } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { image } from '@kit.ImageKit';
import { FeedbackPhoto, readFeedbackPhoto, validatePhoto,feedbackImageSize,feedbackPhotoExtension,trimFeedbackText } from '../model/FeedbackDraft';

interface SelectedPhoto extends FeedbackPhoto { id:string; thumbnail:image.PixelMap }
const categories = ['问题反馈','功能建议','AI 内容举报'];

@Entry
@Component
struct Feedback {
  private bars:SystemBarLayer = new SystemBarLayer();
  onPageShow():void {
    analytics.page('feedback');
    this.bars.page(this.getUIContext().getHostContext() as common.UIAbilityContext,$r('app.color.profile_canvas'));
  }
  onPageHide():void { if (!this.discardDialog) this.bars.hide(); }
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @State receipt:string = '';
  @State stage:string = '';
  @State previewFailed:boolean = false;
  private tr(s:string):string { return interfaceText(s,this.language); }
  private editor:TextAreaController = new TextAreaController();
  @State keyboardVisible:boolean = false;
  @State wide:boolean = false;
  private keyboardWindow?:window.Window;
  private keyboardChanged = (height:number):void => { this.keyboardVisible = height > 0; };
  private async watchKeyboard():Promise<void> {
    const epoch = this.windowEpoch;
    try {
      const current = await window.getLastWindow(this.getUIContext().getHostContext() as common.UIAbilityContext);
      if (epoch !== this.windowEpoch) return;
      this.keyboardWindow = current;
      current.on('keyboardHeightChange',this.keyboardChanged);
      this.keyboardChanged(current.getWindowAvoidArea(window.AvoidAreaType.TYPE_KEYBOARD).bottomRect.height);
    } catch (_) {}
  }
  private windowEpoch:number = 0;
  @State category: number = 0;
  @State draft: string = '';
  @State editorText:string = '';
  @State composingText:string = '';
  private updateText(value:string,preview?:PreviewText):void {
    if (this.sending || this.receipt) return;
    if (preview?.value) {
      const offset = Math.max(0,Math.min(value.length,preview.offset));
      this.composingText = value.slice(0,offset) + preview.value + value.slice(offset);
      return;
    }
    this.composingText = '';
    const clipped = trimFeedbackText(value);
    this.editorText = clipped;
    if (this.draft !== clipped) { this.edited(); this.draft = clipped; }
    if (clipped !== value) {
      this.editor.caretPosition(clipped.length);
      this.report('反馈内容最多 10,000 字');
    }
  }
  private finishEditing():void {
    this.editor.stopEditing();
    if (this.composingText) this.updateText(this.composingText);
  }
  private hasEditorContent():boolean {
    return !!(this.composingText || this.draft).trim();
  }
  @State logs: boolean = true;
  @State photos: SelectedPhoto[] = [];
  @State photoColumns:number = 1;
  @State preview: string = '';
  @State previewBitmap?:image.PixelMap = undefined;
  @State showImport:boolean = false;
  private importTimer:number = -1;
  private async openPhoto(photo:SelectedPhoto):Promise<void> {
    if (this.sending || this.receipt || this.preview || this.discardDialog || !this.photos.some(item => item.id === photo.id)) return;
    this.finishEditing();
    const revision = ++this.previewRevision;
    this.preview=photo.id; this.previewFailed=false; this.previewBitmap=undefined;
    let source:image.ImageSource|undefined;
    try {
      source=image.createImageSource(photo.bytes);
      const info=await source.getImageInfo();
      if (this.previewRevision !== revision) return;
      const bitmap=await source.createPixelMap({desiredSize:feedbackImageSize(info.size.width,info.size.height,1600)});
      if (this.previewRevision===revision) this.previewBitmap=bitmap; else await bitmap.release();
    } catch (_) { if (this.previewRevision===revision) this.previewFailed=true; }
    finally { await source?.release().catch(() => {}); }
  }
  private previewRevision:number = 0;
  private viewportWidth:number = 1;
  @State previewOffset:number = 0;
  @State previewSettling:boolean = false;
  private settlePreview(close:boolean):void {
    if (!this.preview || this.previewSettling) return;
    const revision = this.previewRevision;
    this.previewSettling = true;
    this.getUIContext().animateTo({duration:180,onFinish:() => {
      if (revision !== this.previewRevision) return;
      this.previewSettling = false;
      if (close) this.closePreview();
    }},() => { this.previewOffset = close ? this.viewportWidth : 0; });
  }
  private closePreview():void {
    this.previewOffset = 0;
    this.previewSettling = false;
    this.previewRevision++;
    this.preview = '';
    const bitmap = this.previewBitmap;
    this.previewBitmap = undefined;
    bitmap?.release();
  }
  private removePhoto(photo:SelectedPhoto):void {
    if (this.sending || this.receipt || this.discardDialog || !this.photos.some(item => item.id === photo.id)) return;
    if (this.preview === photo.id) this.closePreview();
    this.edited();
    this.photos = this.photos.filter(item => item.id !== photo.id);
    photo.thumbnail.release();
  }
  @State reading: boolean = false;
  @State sending:boolean = false;
  private requestId:string = '';
  @State notice:string = '';
  private noticeTimer:number = -1;
  private edited():void { this.requestId=''; this.notice=''; clearTimeout(this.noticeTimer); }
  private report(message:string):void {
    clearTimeout(this.noticeTimer); this.notice=message;
    this.noticeTimer=setTimeout(()=>{ this.notice=''; },3500);
  }
  @StorageProp('businessConnection') @Watch('connectionChanged') connection?:InputConnection = undefined;
  private owner?:InputConnection;
  private sameOwner(next?:InputConnection):boolean {
    return this.owner?.origin === next?.origin && this.owner?.owner === next?.owner;
  }
  private connectionChanged():void {
    const next = businessFormsConnection();
    if (!this.sameOwner(next)) {
      this.discardDialog?.close();
      this.generation++;
      this.closePreview();
      clearTimeout(this.importTimer);
      this.showImport = false;
      this.reading = false;
      this.sending = false;
      this.receipt = '';
      this.stage = '';
      this.edited();
      this.editor.stopEditing();
      this.draft = '';
      this.editorText = '';
      this.composingText = '';
      this.category = 0;
      this.logs = true;
      this.photos.forEach(photo => { photo.thumbnail.release(); });
      this.photos = [];
    }
    this.owner = next;
  }
  aboutToAppear():void { this.owner = businessFormsConnection(); feedbackDiagnostics.record(this.owner,'feedback_opened'); this.watchKeyboard(); }
  private async send():Promise<void> {
    if (this.sending || this.reading || this.receipt || this.preview || this.discardDialog) return;
    this.finishEditing();
    if (!this.draft.trim()) return;
    const conn = businessFormsConnection();
    const generation = this.generation;
    const current = ():boolean => generation === this.generation && this.sameOwner(conn) && this.sameOwner(businessFormsConnection());
    if (!conn || !current()) {
      this.report('登录已失效，请重新登录后提交'); return;
    }
    if (!this.requestId) this.requestId=util.generateRandomUUID().toLowerCase();
    this.notice='';
    this.sending = true; this.stage = '正在准备…';
    const category = ['issue','suggestion','ai_report'][this.category];
    const operation = analytics.begin('feedback_action',{category,image_count:this.photos.length.toString(),include_logs:this.logs.toString()});
    try {
      const receipt = await submitFeedback(this.getUIContext().getHostContext() as common.UIAbilityContext,conn,current,this.requestId,
        category,this.draft,this.photos.slice(),this.logs,value => { if (current()) this.stage=value; });
      operation.success();
      if (current()) { this.receipt=receipt; }
    } catch (e) {
      operation.failure(e as Error);
      if (current()) {
        feedbackDiagnostics.record(conn,'feedback_failed');
        const message = (e as Error).message;
        this.report(/^[一-龥]/.test(message) ? message : '提交失败，请稍后重试');
      }
    } finally { if (generation === this.generation) this.sending = false; }
  }
  private generation: number = 0;
  aboutToDisappear():void {
    this.windowEpoch++;
    this.keyboardWindow?.off('keyboardHeightChange',this.keyboardChanged);
    this.generation++;
    this.discardDialog?.close();
    this.bars.hide();
    this.closePreview();
    this.photos.forEach(photo => { photo.thumbnail.release(); });
    clearTimeout(this.importTimer); clearTimeout(this.noticeTimer);
  }
  private cancelImport():void {
    if (!this.reading) return;
    this.generation++;
    clearTimeout(this.importTimer);
    this.showImport = false; this.reading = false;
  }
  private discardDialog?:CustomDialogController;
  private back(): void {
    if (this.sending || this.discardDialog) { return; }
    if (this.preview) { this.settlePreview(true); return; }
    if (this.receipt || !this.hasEditorContent() && !this.photos.length && !this.reading) { router.back(); return; }
    this.finishEditing();
    const dialogBars = new SystemBarLayer();
    const generation = this.generation;
    this.discardDialog = new CustomDialogController({
      onWillDisappear:() => dialogBars.hide(),
      onDidDisappear:() => { this.discardDialog = undefined; },
      builder:CompactConfirmationDialog({bars:dialogBars,title:this.tr('放弃这次反馈？'),message:this.tr('返回后，已填写的内容和图片不会保存。'),
        cancelLabel:this.tr('继续编辑'),confirmLabel:this.tr('放弃反馈'),cancelId:'feedback-keep',confirmId:'feedback-discard',confirmAction:() => {
          if (generation !== this.generation) return;
          this.cancelImport();
          router.back();
        }}),customStyle:true,alignment:DialogAlignment.Center,
      autoCancel:true,maskColor:$r('app.color.modal_scrim')
    });
    this.discardDialog.open();
  }
  onBackPress(): boolean { this.back(); return true; }
  private async pick(): Promise<void> {
    if (this.reading || this.sending || this.receipt || this.preview || this.discardDialog || this.photos.length >= 10) return;
    const generation = ++this.generation;
    this.finishEditing();
    this.reading = true;
    const imported:SelectedPhoto[] = [];
    let picked = false;
    try {
      const result = await new photoAccessHelper.PhotoViewPicker().select({
        MIMEType:photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE,maxSelectNumber:10-this.photos.length});
      if (generation!==this.generation || !result?.photoUris?.length) return;
      picked = true;
      this.notice = '';
      if (result.photoUris.length + this.photos.length > 10) throw new Error('最多上传 10 张图片');
      this.importTimer=setTimeout(()=>{ if (generation===this.generation) this.showImport=true; },250);
      for (const uri of result.photoUris) {
        if (generation !== this.generation) { return; }
        const file = await fileIo.open(uri,fileIo.OpenMode.READ_ONLY);
        try {
          const bytes = await readFeedbackPhoto(buffer => fileIo.read(file.fd,buffer),() => generation === this.generation);
          const size = bytes.byteLength;
          const header=new Uint8Array(bytes,0,Math.min(size,12));
          const error=validatePhoto(header,size,this.photos.concat(imported));
          if (error) throw new Error(error);
          const source=image.createImageSource(bytes);
          try {
            const info=await source.getImageInfo();
            if (generation !== this.generation) return;
            const thumbnail=await source.createPixelMap({desiredSize:feedbackImageSize(info.size.width,info.size.height,384)});
            const extension=feedbackPhotoExtension(header);
            imported.push({id:util.generateRandomUUID(),bytes,size,extension,thumbnail});
          } finally { await source.release(); }
        } finally { await fileIo.close(file); }
      }
      if (generation === this.generation && imported.length) {
        this.edited();
        this.photos = this.photos.concat(imported.splice(0));
        feedbackDiagnostics.record(this.owner,'image_import_ok');
      }
    } catch (e) {
      if (generation === this.generation) {
        if (!picked && Number(e.code) === 16000050) return;
        if (picked) feedbackDiagnostics.record(this.owner,'image_import_failed');
        const error = e as Error;
        this.report(!picked ? '无法打开相册，请稍后重试' : /^(图片|单张|最多)/.test(error.message) ? error.message : '图片读取失败，请重新选择');
      }
    } finally {
      imported.forEach(photo => { photo.thumbnail.release(); });
      if (generation === this.generation) { clearTimeout(this.importTimer); this.showImport=false; this.reading = false; }
    }
  }
  private diagnosticSummary():string {
    return this.language === 'en' ?
      'Logs include app status, device information and notification diagnostics for troubleshooting (up to 50 MB). See ' :
      '日志包含运行状态、设备信息及通知诊断信息，仅用于排查问题，最大 50 MB。详见 ';
  }
  private largeCategoryText():boolean {
    return ((this.getUIContext().getHostContext() as common.UIAbilityContext)?.config?.fontSizeScale ?? 1) >= 1.35;
  }
  private activeSubmitColor():boolean {
    return this.sending || (!this.showImport && this.hasEditorContent());
  }
  @Builder
  form() {
    Stack({alignContent:Alignment.Bottom}) {
    Scroll() {
      Column({space:18}) {
        Column({space:8}) {
        Text(this.tr('反馈类型')).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink'))
        Flex({direction:this.largeCategoryText() ? FlexDirection.Column : FlexDirection.Row}) {
          ForEach(categories,(label:string,index:number) => {
            Button({type:ButtonType.Normal,stateEffect:false}) {
              Text(this.tr(label)).fontSize(14).lineHeight('20fp').fontWeight(FontWeight.Medium).textAlign(TextAlign.Center)
                .fontColor(index === this.category ? $r('app.color.primary_action_text') : $r('app.color.history_neutral'))
            }.width(this.largeCategoryText() ? '100%' : '33.333%').constraintSize({minHeight:44}).borderRadius(10)
              .padding({left:6,right:6,top:8,bottom:8}).accessibilitySelected(index === this.category)
              .backgroundColor(index === this.category ? $r('app.color.primary_action_surface') : Color.Transparent)
              .onClick(() => { if (this.category !== index) { this.edited(); this.category=index; } })
          },(label:string) => label)
        }.width('100%').padding(4).borderRadius(14).backgroundColor($r('app.color.surface'))
          .border({width:0.5,color:$r('app.color.border'),radius:14})
        }.width('100%').alignItems(HorizontalAlign.Start)
        Column({space:8}) {
        Row({space:8}) {
          Text(this.tr('反馈内容')).fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.ink')).layoutWeight(1)
          Text(this.draft.length + ' / 10,000').accessibilityText(this.language.startsWith('en') ?
            this.draft.length + ' of 10,000 characters' : '已输入 ' + this.draft.length + '，共可输入 10,000 个字符').fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral'))
        }
        Column() {
        TextArea({controller:this.editor,text:$$this.editorText,placeholder:this.tr(this.category === 2 ?
          '请描述需要举报的 AI 内容及原因，并提供相关截图，便于我们核查。' :
          '请描述遇到的问题或建议。提供操作步骤、预期结果或截图，有助于我们更快定位。')})
          .id('feedback-content').accessibilityText(this.tr('反馈内容')).fontSize(16).height('180fp').padding(16).lineHeight('24fp').backgroundColor($r('app.color.surface')).onChange((value:string,preview?:PreviewText) => this.updateText(value,preview))
        if (this.photos.length) {
          GridRow({columns:this.photoColumns,gutter:{x:12,y:8}}) {
            ForEach(this.photos,(photo:SelectedPhoto,index:number) => {
              GridCol({span:1}) {
                Stack({alignContent:Alignment.TopEnd}) {
                  Image(photo.thumbnail).width(88).height(88).margin({top:6,right:6}).borderRadius(8).objectFit(ImageFit.Cover)
                    .id('feedback-preview-' + index).accessibilityText(this.tr('预览第 %@ 张图片').replace('%@',String(index+1))).onClick(() => this.openPhoto(photo))
                  Button({type:ButtonType.Normal,stateEffect:false}) {
                    Stack({alignContent:Alignment.TopEnd}) {
                      Image($r('app.media.attachment_close_circle_filled')).width(18.9).height(18.9)
                        .colorFilter(iconTint('#8E8E93')).backgroundColor(Color.White).borderRadius(9)
                    }.width(48).height(48)
                  }.width(48).height(48).backgroundColor(Color.Transparent).padding(0)
                    .id('feedback-remove-' + index).accessibilityText(this.tr('移除第 %@ 张图片').replace('%@',String(index+1))).onClick(() => this.removePhoto(photo))
                }.width(94).height(94)
              }.align(Alignment.Center)
            },(photo:SelectedPhoto,index:number) => photo.id + ':' + index)
          }.width('100%').padding({left:16,right:16,top:8,bottom:8}).onAreaChange((_,area) => {
            this.photoColumns = Math.max(1,Math.floor((Number(area.width)-32+12)/106));
          })
        }
        Divider().strokeWidth(0.5).margin({left:16,right:16}).color($r('app.color.border'))
        Row() {
          Button({type:ButtonType.Normal,stateEffect:false}) {
            Row({space:8}) {
              Image($r('app.media.profile_photo')).id('feedback-add-photo-icon').width(16).height(16).colorFilter(iconTint($r('app.color.ink')))
              Text(this.tr('添加图片')).id('feedback-add-photo-label').fontSize(14).lineHeight('20fp').fontColor($r('app.color.ink'))
            }.alignItems(VerticalAlign.Center)
          }.id('feedback-add-photo').constraintSize({minHeight:48}).padding({left:16,right:16,top:0,bottom:0})
            .backgroundColor(Color.Transparent).enabled(!this.sending && !this.reading && this.photos.length < 10)
            .opacity(this.sending || this.showImport || this.photos.length >= 10 ? 0.45 : 1).onClick(() => this.pick())
          Blank()
          if (this.showImport) {
            ActivityIndicator().accessibilityText(this.tr('正在读取图片…'))
            Button(this.tr('取消'),{stateEffect:false}).id('feedback-cancel-import').constraintSize({minWidth:48,minHeight:48})
              .backgroundColor(Color.Transparent).fontSize(14).fontColor($r('app.color.ink')).onClick(() => this.cancelImport())
          } else { Text(this.photos.length + '/10').fontSize(12.5).lineHeight('17fp').fontColor($r('app.color.history_neutral')) }
        }.width('100%').padding({right:16})
        }.width('100%').borderRadius(18).clip(true).backgroundColor($r('app.color.surface'))
          .border({width:0.5,color:$r('app.color.border'),radius:18})
        Text(this.tr('最多 10 张，单张 5 MB 以内')).fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
        }.width('100%').alignItems(HorizontalAlign.Start)
        Column({space:8}) {
        Button({type:ButtonType.Normal,stateEffect:false}) {
          Row({space:8}) {
            Text(this.tr('附上诊断日志')).layoutWeight(1).fontSize(15.5).lineHeight('22fp')
              .fontColor($r('app.color.ink')).fontWeight(600)
            ProfileSwitchVisual({checked:this.logs})
          }.width('100%').constraintSize({minHeight:48})
        }.width('100%').padding(0).backgroundColor(Color.Transparent)
          .id('feedback-logs').accessibilityRole(AccessibilityRoleType.SWITCH).accessibilityChecked(this.logs)
          .accessibilityText(this.tr('附上诊断日志')).onClick(() => { this.edited(); this.logs = !this.logs; })
        Text() {
          Span(this.diagnosticSummary())
          Span(this.tr('《个人信息处理规则》')).decoration({type:TextDecorationType.Underline})
            .onClick(() => {
              this.finishEditing();
              analytics.record('help_action',{operation:'open_document',page:'feedback',category:'privacy'});
              router.pushUrl({url:'pages/Profile',params:{feedbackPolicy:true}});
            })
        }.fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
        }.width('100%').alignItems(HorizontalAlign.Start).padding({left:18,right:18,top:14,bottom:14})
          .borderRadius(18).backgroundColor($r('app.color.surface')).border({width:0.5,color:$r('app.color.border'),radius:18})
        if (this.notice === '登录已失效，请重新登录后提交') {
          Button(this.tr('重新登录'),{stateEffect:false}).constraintSize({minHeight:48}).fontSize(15.5).fontWeight(600)
            .fontColor($r('app.color.ink')).backgroundColor(Color.Transparent).enabled(!this.sending)
            .onClick(() => { this.finishEditing(); router.pushUrl({url:'pages/LoginMethod'}); })
        }
      }.width('100%').constraintSize({maxWidth:720}).alignItems(HorizontalAlign.Start).padding({left:16,right:16,top:12,bottom:12})
    }.enabled(!this.sending).height('100%').width('100%').align(Alignment.Top)
    if (this.notice) {
      Text(this.tr(this.notice)).id('feedback-notice').fontSize(16).fontColor($r('app.color.primary_action_text'))
        .backgroundColor($r('app.color.primary_action_surface')).padding({left:18,right:18,top:12,bottom:12}).borderRadius(12)
        .textAlign(TextAlign.Center).hitTestBehavior(HitTestMode.None)
        .constraintSize({maxWidth:520}).margin({left:24,right:24,bottom:16})
    }
    }.layoutWeight(1).width('100%')
    Divider().strokeWidth(0.5).color($r('app.color.border'))
    Column() {
      Button({type:ButtonType.Normal,stateEffect:false}) {
        Row({space:10}) {
          if (this.sending) { ActivityIndicator({onPrimary:true}) }
          Text(this.tr(this.sending ? this.stage : '提交反馈')).fontSize(15.5).lineHeight('22fp').fontWeight(600)
            .textAlign(TextAlign.Center).padding({top:4,bottom:4}).flexShrink(1)
            .fontColor(this.activeSubmitColor() ? $r('app.color.primary_action_text') : $r('app.color.history_neutral'))
        }.justifyContent(FlexAlign.Center)
      }.width('100%').constraintSize({minHeight:56}).borderRadius(14).enabled(!this.sending && !this.reading && this.hasEditorContent())
        .backgroundColor(this.activeSubmitColor() ? $r('app.color.primary_action_surface') : $r('app.color.border')).onClick(() => this.send())
    }.width('100%').constraintSize({maxWidth:720}).padding({left:16,right:16,top:12,bottom:12})
  }
  @Builder
  feedbackPage() {
    Column() {
      Stack({alignContent:Alignment.Start}) {
        Text(this.tr('意见反馈')).width('100%').textAlign(TextAlign.Center).fontSize(17).lineHeight('24fp').fontWeight(600).fontColor($r('app.color.ink'))
        ProfileNavigationButton({label:this.tr('返回'), available:!this.sending, action:() => this.back()})
        if (this.keyboardVisible && this.wide && !this.preview && !this.receipt) {
          Row() {
            Blank()
            Button({type:ButtonType.Circle,stateEffect:false}) {
              Image($r('app.media.profile_hide_keyboard')).width(21).height(21).colorFilter(iconTint($r('app.color.ink')))
            }.id('feedback-hide-keyboard').width(48).height(48).backgroundColor(Color.Transparent)
              .accessibilityText(this.tr('收起键盘')).onClick(() => this.finishEditing())
          }.width('100%').hitTestBehavior(HitTestMode.Transparent)
        }
      }.width('100%').height(56).padding(navigationPadding())
      if (this.receipt) {
        Scroll() {
          Column({space:18}) {
            Image($r('app.media.feedback_check_circle')).width(54.6).height(54.6).colorFilter(iconTint($r('app.color.history_success')))
            Text(this.tr('反馈已提交')).id('feedback-success').fontSize(22).lineHeight('29fp').fontWeight(600)
              .fontColor($r('app.color.ink')).textAlign(TextAlign.Center)
            Text(this.tr('感谢你的反馈，我们会认真查看。')).fontSize(16).lineHeight('24fp')
              .fontColor($r('app.color.history_neutral')).textAlign(TextAlign.Center)
            Text(this.tr('反馈编号：%@').replace('%@',this.receipt)).id('feedback-reference')
              .fontSize(14).lineHeight('20fp').fontColor($r('app.color.history_neutral'))
            Button({type:ButtonType.Normal,stateEffect:false}) {
              Text(this.tr('完成')).fontSize(15.5).lineHeight('22fp').fontWeight(600)
                .fontColor($r('app.color.primary_action_text'))
            }.id('feedback-done').padding({left:32,right:32}).constraintSize({minHeight:48})
              .borderRadius(12).backgroundColor($r('app.color.primary_action_surface')).onClick(() => this.back())
          }.width('100%').constraintSize({maxWidth:720}).padding({left:16,right:16,top:60,bottom:60})
        }.width('100%').layoutWeight(1).align(Alignment.Top)
      } else {
        this.form()
      }
    }.width('100%').height('100%').backgroundColor($r('app.color.profile_canvas'))
      .enabled(!this.preview).accessibilityLevel(this.preview ? 'no-hide-descendants' : 'auto')
      .parallelGesture(TapGesture().onAction((event:GestureEvent) => {
        if (this.keyboardVisible && !this.preview && tapOutsideEditors(this.getUIContext(),event,['feedback-content'])) {
          this.finishEditing();
        }
      }))
  }
  @Builder
  photoPreview() {
    Stack({alignContent:Alignment.TopStart}) {
      if (this.previewOffset > 0) {
        Column().width('100%').height('100%').backgroundColor(Color.Black).opacity(0.10*(1-this.previewOffset/this.viewportWidth))
      }
      Column() {
        Stack({alignContent:Alignment.End}) {
          Text(this.tr('图片预览')).width('100%').padding({left:64,right:64}).textAlign(TextAlign.Center)
            .fontSize(17).lineHeight('24fp').fontWeight(600).fontColor($r('app.color.ink'))
          Button(this.tr('完成'),{stateEffect:false}).constraintSize({minWidth:64,minHeight:48}).fontSize(16)
            .fontColor($r('app.color.ink')).backgroundColor(Color.Transparent).onClick(() => this.settlePreview(true))
        }.width('100%').constraintSize({minHeight:56})
        Stack() {
          if (this.previewFailed) { Text(this.tr('图片读取失败，请更换图片或稍后重试。')) }
          else if (this.previewBitmap) {
            Image(this.previewBitmap).width('100%').height('100%').objectFit(ImageFit.Contain)
              .accessibilityText(this.tr('图片预览')).onError(() => { this.previewFailed = true; })
          } else { ActivityIndicator() }
        }.width('100%').layoutWeight(1).padding(16)
      }.width('100%').height('100%').backgroundColor($r('app.color.profile_canvas'))
        .borderRadius(Math.min(28,140*this.previewOffset/this.viewportWidth)).clip(true).translate({x:this.previewOffset})
      Column() {}.margin({top:56}).width(28).height('100%').accessibilityLevel('no')
        .gesture(PanGesture({direction:PanDirection.Horizontal}).onActionUpdate(e => {
          if (!this.previewSettling && !this.keyboardVisible) {
            this.previewOffset = Math.max(0,Math.min(this.viewportWidth,e.offsetX));
          }
        }).onActionEnd(e => {
          if (!this.keyboardVisible) this.settlePreview(this.previewOffset >= this.viewportWidth*0.23 || e.velocityX >= 900);
        }).onActionCancel(() => this.settlePreview(false)))
    }.width('100%').height('100%')
  }
  build() {
    Stack() {
      this.feedbackPage()
      if (this.preview) {
        this.photoPreview()
      }
    }.width('100%').height('100%').clip(true).onAreaChange((_,area) => {
      this.viewportWidth = Number(area.width) || 1;
      this.wide = this.viewportWidth >= 600;
    })
  }
}
