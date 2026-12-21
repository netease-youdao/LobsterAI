import { navigationPadding, glassBackFace, glassMenu } from './GlassSurface';
import { playTapFeedback, playCopyFeedback } from './CopyFeedback';
import { analytics } from '../model/AppAnalytics';
import { ActivityIndicator } from './ActivityIndicator';
import { videoCandidate,videoMime } from '../model/DownloadedVideoPolicy';
import { verifiedVideoName } from '../model/DownloadedVideo';
import { iconTint } from './IconTint';
import { SystemBarLayer } from '../model/AppTheme';
import { interfaceText } from '../model/InterfaceText';
import { downloadFailureMessage } from '../model/ArtifactDownload';
import { image } from '@kit.ImageKit';
import { previewDecodeSize } from '../model/ImageTransform';
import { PreviewImage } from './PreviewImage';
import { AudioAttachmentPreview } from './AudioAttachmentPreview';
import { OfficeAttachmentPreview } from './OfficeAttachmentPreview';
import { textPreviewPage } from '../model/TextPreviewPage';
import { CodeReader } from './CodeReader';
import { SiteResource } from '../model/WebsiteArchive';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { window } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { VideoAttachmentPreview } from './VideoAttachmentPreview';
import { prepareHlgPreview,removeHlgPreview } from '../model/HlgVideoPreview';
import { fileIo } from '@kit.CoreFileKit';
import { pdfService, pdfViewManager, PdfView } from '@kit.PDFKit';
import { webview } from '@kit.ArkWeb';
import { Artifact, ArtifactLoader, representation, exportFile, isPreviewCopy, exportUnavailable, audioPreview, artifactKind, artifactSize, ext, officePreviewName, previewKind, safeName } from '../model/Artifacts';
import { saveArtifactPhoto, exportArtifact, openArtifact, previewOffice, shareArtifact } from '../model/ArtifactFiles';
import { ReplyMarkdown } from './ReplyMarkdown';
import { ArtifactIcon } from './ArtifactIcon';

@Component
export struct ArtifactPreview {
  private bars = new SystemBarLayer();
  private codeBars = new SystemBarLayer();
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.language); }
  @Prop file: Artifact = {};
  invalidWebsite: boolean = false;
  website?: Map<string,SiteResource>;
  loader: ArtifactLoader = async () => { throw new Error('offline'); };
  private page?: SiteResource;
  @State backOffset: number = 0;
  private viewportWidth: number = 1;
  @State systemTop: number = 0;
  @State globalTop: number = 0;
  private origin: string = 'https://' + util.generateRandomUUID() + '.preview.invalid/';
  @State preparingOriginal: boolean = false;
  @State exporting: boolean = false;
  path: string = '';
  close: () => void = () => {};
  @State byteLength: number = 0;
  @State source: boolean = false;
  @State section: number = 0;
  @State sections: number = 1;
  @State warning: boolean = false;
  @State csvFailed: boolean = false;
  @State content: string = '';
  @State ready: boolean = false;
  @State private openingOffice: boolean = false;
  @State failed: boolean = false;
  @State bitmap?:image.PixelMap = undefined;
  private decodeGeneration:number = 0;
  private textGeneration:number = 0;
  @State turning:boolean = false;
  @State videoName:string = '';
  private unsupportedVideo():boolean {
    return !!this.videoName || this.file.previewKind === 'video' ||
      previewKind(this.file)==='media' && !audioPreview(this.file);
  }
  private async checkVideo(generation:number):Promise<void> {
    const name = await verifiedVideoName(this.path,this.file.name || '');
    if (generation!==this.decodeGeneration || !this.visible) return;
    this.videoName = name;
    if (!name && previewKind(this.file)==='text') this.loadText(0);
    else this.ready = true;
  }
  private visible: boolean = false;
  private retryPhotoPath: string = '';
  private web: webview.WebviewController = new webview.WebviewController();
  @State private hlgPath:string = '';
  @State private preparingVideo:boolean = false;
  private coverWindow?:window.Window;
  private onAvoidArea = (change:window.AvoidAreaOptions):void => {
    if (this.coverWindow && change.type===window.AvoidAreaType.TYPE_SYSTEM) {
      this.systemTop = this.getUIContext().px2vp(change.area.topRect.height);
    }
  };
  private async videoError():Promise<void> {
    if (!this.visible || this.preparingVideo || this.failed) return;
    if (this.hlgPath) {
      this.failed = true;
      removeHlgPreview(this.hlgPath);
      this.hlgPath = '';
      return;
    }
    this.preparingVideo = true;
    const generation = this.decodeGeneration;
    const active = ():boolean => this.visible && generation===this.decodeGeneration;
    const path = await prepareHlgPreview(this.path,this.ctx().cacheDir,active);
    if (!active()) { removeHlgPreview(path); return; }
    this.hlgPath = path;
    this.failed = !path;
    this.preparingVideo = false;
  }
  private pdf: pdfViewManager.PdfController = new pdfViewManager.PdfController();

  private ctx(): common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private toast(message: string): void { this.getUIContext().getPromptAction().showToast({ message: this.tr(message) }); }
  aboutToAppear(): void {
    this.retryPhotoPath = '';
    this.bars.page(this.ctx(),$r('app.color.surface'));
    this.visible = true;
    window.getLastWindow(this.ctx()).then((w: window.Window) => {
      if (!this.visible) return;
      this.coverWindow = w;
      w.on('avoidAreaChange',this.onAvoidArea);
      this.systemTop = this.getUIContext().px2vp(w.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM).topRect.height);
    }).catch(() => {});
    if (this.invalidWebsite) { return; }
    if (this.website) { this.ready = true; return; }
    const officeName = officePreviewName(this.file);
    if (officeName) {
      this.openingOffice = true;
      const generation = this.decodeGeneration;
      const current = ():boolean => this.openingOffice && this.visible && generation === this.decodeGeneration;
      previewOffice(officeName,this.path,this.ctx(),current).then(opened => {
        if (!current()) return;
        this.openingOffice = false;
        if (opened) this.close();
        else this.ready = true;
      });
      return;
    }
    if (['text','external'].includes(previewKind(this.file)) && videoCandidate(this.file.name || '')) {
      this.checkVideo(++this.decodeGeneration);
      return;
    }
    if (previewKind(this.file)==='image') { this.decodeImage(++this.decodeGeneration); return; }
    if (['text','markdown','html'].includes(previewKind(this.file))) {
      this.loadText(0);
    } else { this.ready = true; }
  }
  private async loadText(index:number):Promise<void> {
    if (this.turning || !this.visible) return;
    const generation = ++this.textGeneration;
    // Keep the current section on screen until the new one is complete.
    this.turning = this.ready && this.sections > 1;
    if (!this.turning) this.ready = false;
    try {
      const size = (await fileIo.stat(this.path)).size;
      const file = await fileIo.open(this.path,fileIo.OpenMode.READ_ONLY);
      try {
        const page = await textPreviewPage(size,index,previewKind(this.file),async (offset:number,length:number) => {
          if (!length) return new Uint8Array(0);
          fileIo.lseek(file.fd,offset,fileIo.WhenceType.SEEK_SET);
          const buffer = new Uint8Array(length);
          let used = 0;
          while (used < length) {
            if (generation !== this.textGeneration) throw new Error('Preview closed');
            const target = used === 0 ? buffer : new Uint8Array(length-used);
            const count = await fileIo.read(file.fd,target.buffer as ArrayBuffer);
            if (!count) break;
            if (used) buffer.set(target.subarray(0,count),used);
            used += count;
          }
          return buffer.subarray(0,used);
        },(bytes:Uint8Array,encoding:string) => bytes.length ? util.TextDecoder.create(encoding).decodeToString(bytes) : '');
        if (!this.visible || generation !== this.textGeneration) return;
        this.byteLength = size;
        this.content = page.text;
        this.section = page.index;
        this.sections = page.count;
        if (previewKind(this.file) === 'html') {
          this.page = { mime:'text/html', bytes:util.TextEncoder.create().encodeInto(this.content).buffer as ArrayBuffer };
        }
        this.ready = true;
      } finally { await fileIo.close(file); }
    } catch (_) { if (this.visible && generation===this.textGeneration) this.failed = true; }
    finally { if (generation===this.textGeneration) this.turning = false; }
  }
  private async decodeImage(generation:number):Promise<void> {
    try {
      const file = await fileIo.open(this.path,fileIo.OpenMode.READ_ONLY);
      try {
        const source = image.createImageSource(file.fd);
        try {
          const info = await source.getImageInfo();
          if (generation!==this.decodeGeneration) return;
          const bitmap = await source.createPixelMap({desiredSize:previewDecodeSize(info.size.width,info.size.height)});
          if (generation!==this.decodeGeneration) { await bitmap.release(); return; }
          this.bitmap = bitmap;
          this.ready = true;
        } finally { await source.release(); }
      } finally { await fileIo.close(file); }
    } catch (_) { if (generation===this.decodeGeneration) this.failed = true; }
  }
  private dismissPreview(): void {
    // The cover's exit animation can outlast Preview Kit's pending availability check.
    this.openingOffice = false;
    this.close();
  }
  aboutToDisappear(): void {
    this.codeBars.hide();
    this.bars.hide();
    this.visible = false;
    this.textGeneration++;
    this.decodeGeneration++;
    this.bitmap = undefined;
    const w = this.coverWindow;
    this.coverWindow = undefined;
    try { w?.off('avoidAreaChange',this.onAvoidArea); } catch (_) { /* Window already destroyed. */ }
    removeHlgPreview(this.hlgPath);
    this.hlgPath = '';
    this.preparingVideo = false;
    if (previewKind(this.file) === 'pdf') this.pdf.releaseDocument();
  }
  private async performExport(action: string): Promise<void> {
    if (this.exporting || !this.visible) { return; }
    if (exportUnavailable(this.file)) { this.toast('原文件不可用'); return; }
    if (action === 'share' || action === 'external') playTapFeedback();
    this.exporting = true;
    const preparing = action==='external' ? undefined : analytics.begin('file_action',{
      operation:action==='share' ? 'prepare_share' : 'prepare_save',resource_source:'preview'});
    const saveResult = (outcome:string):void => analytics.record('file_action',{
      operation:action==='photo' ? 'save_to_photos' : 'save_to_files',resource_source:'preview',outcome});
    let prepared = false;
    try {
      let path = this.path;
      if (action === 'photo' && this.retryPhotoPath) {
        path = this.retryPhotoPath;
        this.retryPhotoPath = '';
      } else if (representation(this.file,'preview').representation === 'compatible-preview') {
        this.preparingOriginal = true;
        try { path = await this.loader(this.file, () => {}); }
        catch (error) { if (this.visible) { this.toast(downloadFailureMessage(error as Error,'原文件下载失败，请重试')); } return; }
        finally { this.preparingOriginal = false; }
      }
      if (!this.visible) { return; }
      const file = exportFile(this.videoName && !isPreviewCopy(this.file) ?
        {name:this.videoName,mimeType:videoMime(this.videoName),sizeBytes:this.file.sizeBytes} : this.file,this.tr('仅预览副本'));
      prepared = true;
      preparing?.success();
      if (action === 'external') {
        await openArtifact(file,path,this.ctx(),() => this.visible);
      } else if (action === 'share') {
        const sharing = analytics.begin('file_action',{operation:'open_share_sheet',resource_source:'preview'});
        try {
          await shareArtifact(file,path,this.ctx(),() => this.visible);
          sharing.finish(this.visible ? 'presented' : 'cancelled');
        } catch (e) {
          sharing.failure(e as Error);
          throw e as Error;
        }
      } else if (action === 'photo') {
        try { await saveArtifactPhoto(file,path,this.ctx(),() => this.visible); }
        catch (error) {
          if ((error as BusinessError).code !== 201) { throw error as Error; }
          // The original download may outlast the SaveButton's temporary grant.
          if (this.visible) { this.retryPhotoPath = path; this.toast('请再点一次保存到相册'); }
          return;
        }
        this.retryPhotoPath = '';
        saveResult('saved');
        if (this.visible) { playCopyFeedback(); this.toast('已保存到相册'); }
      } else {
        const saved = await exportArtifact(file,path,this.ctx());
        saveResult(saved ? 'saved' : 'cancelled');
        if (saved && this.visible) { playCopyFeedback(); this.toast('已保存'); }
      }
    } catch (_) {
      if (prepared && (action==='save' || action==='photo')) saveResult('failed');
      if (this.visible) { this.toast(action === 'external' ? '没有可打开此文件的应用' : action === 'share' ? '无法分享此文件' : '保存文件失败，请重试'); }
    } finally {
      if (!prepared) preparing?.finish(this.visible ? 'failed' : 'cancelled');
      this.exporting = false;
    }
  }
  private canShowSource(): boolean {
    return this.ready && !this.failed && ((previewKind(this.file) === 'markdown' && this.byteLength <= 1048576) ||
      (previewKind(this.file) === 'csv' && !this.csvFailed));
  }
  private sourceLabel():string {
    if (previewKind(this.file) === 'csv') return this.tr(this.source ? '表格' : '原文');
    return this.tr(this.source ? '排版' : '源码');
  }
  private toggleSource():void {
    playTapFeedback();
    this.source = !this.source;
    if (previewKind(this.file) === 'csv' && this.source) this.loadText(0);
  }
  private titleInset(): number {
    if (this.canShowSource()) return this.language === 'en' ? 132 : 108;
    return previewKind(this.file) === 'image' ? 96 : 64;
  }
  private entryName(): string { return this.file.name || 'index.html'; }
  private resource(e: OnInterceptRequestEvent): WebResourceResponse {
    const response = new WebResourceResponse();
    const url = e.request.getRequestUrl().split(/[?#]/)[0];
    let path = '';
    if (url.startsWith(this.origin)) {
      try { path = decodeURIComponent(url.slice(this.origin.length)); } catch (_) { path = ''; }
    }
    const asset = e.request.getRequestMethod() === 'GET' && e.request.isMainFrame() === (path === this.entryName())
      ? (this.website?.get(path) ?? (path === this.entryName() ? this.page : undefined)) : undefined;
    response.setResponseCode(asset ? 200 : 403);
    response.setReasonMessage(asset ? 'OK' : 'Blocked');
    response.setResponseMimeType(asset?.mime ?? 'text/plain');
    response.setResponseEncoding('UTF-8');
    response.setResponseHeader([{headerKey:'Content-Security-Policy', headerValue:this.website ?
      "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'" :
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'"},
      {headerKey:'X-Content-Type-Options',headerValue:'nosniff'}]);
    response.setResponseData(asset ? asset.bytes : '');
    return response;
  }
  @Builder
  fileAction(title:string,icon:Resource,action:string) {
    MenuItem() {
      Row({space:14}) {
        Image(icon).width(20).height(20).colorFilter(iconTint($r('app.color.ink')))
        Text(this.tr(title)).fontSize(16).fontColor($r('app.color.ink')).layoutWeight(1)
      }.width('100%').constraintSize({minHeight:46}).padding({left:16,right:16,top:8,bottom:8})
    }.onClick(() => this.performExport(action))
  }
  @Builder
  actions() {
    Menu() {
      this.fileAction('分享文件',$r('app.media.device_share'),'share')
      this.fileAction('保存到“文件”',$r('app.media.device_folder_filled'),'save')
      this.fileAction('用其他 App 打开',$r('app.media.message_share_forward'),'external')
      if (this.warning && !this.source && !this.failed) {
        MenuItem() {
          Column() {
            Divider().strokeWidth(0.5).color($r('app.color.border'))
            Text(this.tr('部分内容或格式可能与原文件不同。')).width('100%').fontSize(14).fontColor($r('app.color.secondary'))
              .padding({top:12,bottom:8})
          }.width('100%').padding({left:16,right:16,top:4})
        }.enabled(false)
      }
    }.width(240).attributeModifier(glassMenu)
  }
  @Builder
  pageArrow(next:boolean) {
    Button({type:ButtonType.Circle,stateEffect:false}) {
      Image($r('app.media.reply_chevron_right')).width(18).height(18).rotate({angle:next ? 0 : 180})
        .colorFilter(iconTint($r('app.color.ink')))
    }.width(48).height(48).backgroundColor(Color.Transparent)
      .id(next ? 'preview-section-next' : 'preview-section-previous')
      .accessibilityText(this.tr(next ? '下一段' : '上一段'))
      .enabled(!this.turning && (next ? this.section + 1 < this.sections : this.section > 0))
      .onClick(() => this.loadText(this.section + (next ? 1 : -1)))
  }
  @Builder
  plainText() {
    Column() {
      ForEach([this.section],(index:number) => {
        Scroll() {
          Text(this.content).fontSize(13).fontFamily('monospace').fontColor($r('app.color.ink'))
            .copyOption(CopyOptions.LocalDevice).width('100%').padding(16)
        }.layoutWeight(1).width('100%').align(Alignment.Top).id('preview-section-'+index)
      },(index:number) => String(index))
      if (this.sections > 1) {
        Divider().strokeWidth(0.5)
        Row() {
          this.pageArrow(false)
          Text(this.tr('纯文本')+' · '+(this.section+1)+' / '+this.sections).fontSize(13)
            .fontColor($r('app.color.secondary')).textAlign(TextAlign.Center).layoutWeight(1)
          this.pageArrow(true)
        }.width('100%').padding({left:8,right:8})
      }
    }.width('100%').height('100%')
  }
  @Builder
  shareButton() {
    Image($r('app.media.device_share')).width(18).height(18).colorFilter(iconTint($r('app.color.ink')))
  }
  @Builder
  fallback() {
    Scroll() {
      Column() {
        ArtifactIcon({ file: this.videoName ? {name:this.videoName} : this.file, iconSize: 84 })
        Text(this.videoName || safeName(this.file.name)).fontSize(19).fontWeight(FontWeight.Medium).textAlign(TextAlign.Center)
          .fontColor($r('app.color.ink')).margin({top:18}).maxLines(3).textOverflow({overflow:TextOverflow.Ellipsis})
        Text([this.tr(this.videoName ? '视频' : artifactKind(this.file)),Number(this.file.sizeBytes)>0 ? artifactSize(this.file.sizeBytes,this.language === 'en') : ''].filter((v: string) => !!v).join(' · '))
          .fontSize(14).fontColor($r('app.color.secondary')).margin({top:6})
        Text(this.tr(this.unsupportedVideo() ? '此设备暂不支持该视频编码。' : '你可以将此文件保存到“文件”或使用其他 App 打开。'))
          .fontSize(14).textAlign(TextAlign.Center).fontColor($r('app.color.secondary')).margin({top:18})
        Button({type:ButtonType.Capsule,stateEffect:false}) {
          Row({space:8}) {
            Image($r('app.media.preview_save_folder')).width(16).height(16).colorFilter(iconTint($r('app.color.primary_action_text')))
            Text(this.tr('保存到“文件”')).fontSize(15.5).fontWeight(600).fontColor($r('app.color.primary_action_text')).textAlign(TextAlign.Center)
          }
        }.id('artifact-save-file').width('100%').constraintSize({maxWidth:260,minHeight:48}).height('auto').padding({left:16,right:16,top:12,bottom:12}).margin({top:24})
          .backgroundColor($r('app.color.primary_action_surface')).enabled(!this.exporting).onClick(() => this.performExport('save'))
        Button({type:ButtonType.Capsule,stateEffect:false}) {
          Row({space:8}) {
            Image($r('app.media.device_share')).width(16).height(16).colorFilter(iconTint($r('app.color.ink')))
            Text(this.tr('用其他 App 打开')).fontSize(15.5).fontWeight(600).fontColor($r('app.color.ink')).textAlign(TextAlign.Center)
          }
        }.id('artifact-external').width('100%').constraintSize({maxWidth:260,minHeight:48}).height('auto').padding({left:16,right:16,top:12,bottom:12}).margin({top:10})
          .backgroundColor($r('app.color.drawer_canvas')).border({color:$r('app.color.border'),width:0.75,radius:24})
          .enabled(!this.exporting).onClick(() => this.performExport('external'))
      }.width('100%').padding(24)
    }.width('100%').height('100%').align(Alignment.Center)
  }
  build() {
    Stack({alignContent:Alignment.Start}) {
      Column() {
        Stack() {
          Text(this.videoName || safeName(this.file.name)).width('100%').padding({left:this.titleInset(),right:this.titleInset()}).fontSize(15.5).maxLines(1)
            .textAlign(TextAlign.Center).textOverflow({overflow:TextOverflow.Ellipsis}).ellipsisMode(EllipsisMode.CENTER)
            .fontColor($r('app.color.ink')).fontWeight(600).id('preview-title')
          Row({space:4}) {
            Button({ type: ButtonType.Circle, stateEffect: false }) { glassBackFace() }
              .id('preview-back').padding(0).width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.tr('返回')).onClick(() => this.dismissPreview())
            Blank()
            if (this.canShowSource()) {
              Button({type:ButtonType.Normal,stateEffect:false}) {
                Text(this.sourceLabel()).height(30).fontSize(13).fontWeight(FontWeight.Medium)
                  .padding({left:10,right:10}).backgroundColor($r('app.color.drawer_canvas'))
                  .border({width:0.5,color:$r('app.color.border'),radius:15}).fontColor($r('app.color.ink'))
              }.id('preview-source').height(44).padding(0).backgroundColor(Color.Transparent)
                .accessibilityText(this.sourceLabel()).onClick(() => this.toggleSource())
            }
            if (previewKind(this.file) === 'image') {
              // SaveButton requires a visible background. Match the toolbar in both themes.
              SaveButton({icon:SaveIconStyle.LINES,buttonType:ButtonType.Normal})
                .width(44).height(44).padding(13).iconSize(18)
                .iconColor($r('app.color.ink')).backgroundColor($r('app.color.surface'))
                .onClick((_e:ClickEvent,result:SaveButtonOnClickResult) => {
                  if (result === SaveButtonOnClickResult.SUCCESS) { this.performExport('photo'); }
                })
            }
            if (this.website || this.invalidWebsite) {
              Button({type:ButtonType.Circle,stateEffect:false}) { this.shareButton() }
                .id('website-share').width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.tr('分享'))
                .enabled(!this.exporting && !this.invalidWebsite).onClick(() => this.performExport('share'))
            } else {
              Button({type:ButtonType.Circle,stateEffect:false}) { this.shareButton() }
                .id('artifact-share').width(44).height(44).backgroundColor(Color.Transparent).accessibilityText(this.tr('分享'))
                .enabled(!this.exporting && !this.openingOffice).bindMenu(this.actions(),{placement:Placement.BottomRight,showInSubWindow:false})
            }
          }.width('100%')
        }.width('100%').height(54).padding(navigationPadding(44))
        if (this.website || previewKind(this.file) === 'html') { Divider().strokeWidth(0.5) }
        if (isPreviewCopy(this.file)) {
          Row({space:6}) {
            Image($r('app.media.preview_copy')).width(14).height(14).colorFilter(iconTint($r('app.color.ink')))
            Text(this.tr('仅预览副本')).fontSize(13).fontColor($r('app.color.secondary'))
          }.width('100%').padding({left:16,right:16,top:8,bottom:8}).backgroundColor($r('app.color.border'))
        }
        if (this.preparingOriginal) { ActivityIndicator().accessibilityText(this.tr('正在获取原文件')) }
        Stack() {
          if (this.invalidWebsite) { Text(this.tr('网页资源包校验失败')).fontSize(16) }
          else if (this.failed || (this.ready && !this.videoName && previewKind(this.file) === 'external')) { this.fallback() }
          else if (!this.ready) { ActivityIndicator() }
          else if (previewKind(this.file) === 'image') {
            if (this.bitmap) { PreviewImage({uri:this.bitmap,onFailure:() => { this.failed = true; }}) }
          } else if (previewKind(this.file) === 'pdf') {
            PdfView({ controller: this.pdf }).width('100%').height('100%').onAppear(() => {
              this.pdf.loadDocument(this.path).then((r: pdfService.ParseResult) => { this.failed = r !== pdfService.ParseResult.PARSE_SUCCESS; })
                .catch(() => { this.failed = true; });
            })
          } else if (this.website || previewKind(this.file) === 'html') {
            Web({ src:this.origin + encodeURIComponent(this.entryName()), controller:this.web })
              .width('100%').height('100%').javaScriptAccess(true).fileAccess(false).blockNetwork(true)
              .domStorageAccess(false)
              .onRenderExited(() => { if (this.visible) this.failed = true; })
              .onInterceptRequest((e: OnInterceptRequestEvent) => this.resource(e))
              .onLoadIntercept((e: OnLoadInterceptEvent) => e.data.getRequestUrl().split('#')[0] !== this.origin + encodeURIComponent(this.entryName()))
          } else if (previewKind(this.file) === 'media' && audioPreview(this.file)) {
            AudioAttachmentPreview({path:this.path,onFailure:() => { this.failed = true; }})
          } else if (this.videoName || previewKind(this.file) === 'media') {
            if (this.preparingVideo) { ActivityIndicator() }
            else { VideoAttachmentPreview({path:this.hlgPath || this.path,onFailure:() => { this.videoError(); }}) }
          } else if (previewKind(this.file) === 'office' || (previewKind(this.file) === 'csv' && !this.source)) {
            OfficeAttachmentPreview({path:this.path,csv:previewKind(this.file) === 'csv',
              onWarning:() => { this.warning = true; },onFailure:() => {
                if (previewKind(this.file) === 'csv') {
                  this.csvFailed = true;
                  this.source = true;
                  this.loadText(0);
                } else this.failed = true;
              }})
          } else if (this.sections > 1 || previewKind(this.file) === 'csv') {
            this.plainText()
          } else if ((previewKind(this.file) === 'markdown' && (this.source || this.byteLength > 1048576)) ||
            (previewKind(this.file) === 'text' && (['code','text'].includes(this.file.previewKind ?? '') ||
            ['代码','文档','文本'].includes(artifactKind(this.file))))) {
            CodeReader({source:this.content,language:previewKind(this.file) === 'markdown' ? 'markdown' :
              this.file.previewKind === 'text' && !['代码','文本'].includes(artifactKind(this.file)) ? 'text' : ext(this.file)})
              .onAppear(() => this.codeBars.page(this.ctx(),$r('app.color.surface'),$r('app.color.code_reader_canvas')))
              .onDisAppear(() => this.codeBars.hide())
          } else {
            Scroll() {
              Column() {
                if (previewKind(this.file) === 'markdown' && !this.source && this.ready && this.byteLength <= 1048576) { ReplyMarkdown({ source: this.content }) }
                else { Text(this.content).fontSize(14).fontFamily('monospace').copyOption(CopyOptions.LocalDevice).width('100%') }
              }.width('100%').padding({ left: 20, right: 20, top: 16, bottom: 16 })
            }.height('100%').width('100%').align(Alignment.Top)
          }
        }.layoutWeight(1).width('100%').clip(true)
      }.width('100%').height('100%').padding({top:Math.max(0,this.systemTop - this.globalTop)})
        .onAreaChange((_old: Area, area: Area) => { this.globalTop = Number(area.globalPosition.y) || 0; this.viewportWidth = Number(area.width) || 1; })
        .backgroundColor($r('app.color.surface')).translate({x:this.backOffset})
      // The back gesture overlaps the video play button and the previous section control.
      Column() {}.width(28).height('100%').margin({top:56}).accessibilityLevel('no')
        .hitTestBehavior(HitTestMode.Transparent).gesture(
        PanGesture({direction:PanDirection.Horizontal}).onActionUpdate(e => {
          this.backOffset = Math.min(this.viewportWidth,Math.max(0,e.offsetX));
        }).onActionEnd(e => {
          if (this.backOffset >= this.viewportWidth * 0.23 || e.velocityX >= 900) { this.dismissPreview(); }
          else { animateTo({duration:180},() => { this.backOffset = 0; }); }
        }).onActionCancel(() => { this.backOffset = 0; }))
    }.width('100%').height('100%').clip(true)
  }
}
