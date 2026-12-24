import { glassBackFace } from './GlassSurface';
import { SystemBarLayer } from '../model/AppTheme';
import { ConversationReveal } from '../model/ConversationScroll';
import { SheetIconButton } from './SheetIconButton';
import { playTapFeedback, playCopyFeedback } from './CopyFeedback';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';
import { url as urlKit } from '@kit.ArkTS';
import { util } from '@kit.ArkTS';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { shareArtifact, copyArtifact } from '../model/ArtifactFiles';
import { picker, fileIo, fileUri } from '@kit.CoreFileKit';
import { webview } from '@kit.ArkWeb';
import { pasteboard } from '@kit.BasicServicesKit';
import { window } from '@kit.ArkUI';
import { CodeReader } from './CodeReader';
import { common } from '@kit.AbilityKit';

class ReplyActions {
  private context: UIContext;
  private regions: number[][] = [];
  setScrollRegions(data:string):void {
    this.regions = JSON.parse(data) as number[][];
  }
  scrollHit(x:number,y:number,width:number):boolean {
    return width > 0 && this.regions.some((r:number[]) =>
      x >= r[0]*width && y >= r[1]*width && x <= r[2]*width && y <= r[3]*width);
  }
  selectionFeedback():void { playTapFeedback(); }
  openReader: (source: string) => void;
  openCode: (source: string, language: string) => void;
  localFile: (path:string) => void = () => {};
  constructor(context: UIContext, code: (source: string, language: string) => void, expand: (value: string) => void) { this.context = context; this.openCode = code; this.openReader = expand; }
  private toast(message: string): void {
    const language = AppStorage.get<string>('appLanguage') || 'zh-Hans';
    this.context.getPromptAction().showToast({ message: interfaceText(message, language) });
  }
  openExport: (csv: string) => void = () => {};
  copying:(request:number) => void = () => {};
  copyResult:(request:number,success:boolean) => void = () => {};
  async copyText(value:string,request:number):Promise<void> {
    if (!Number.isSafeInteger(request)) return;
    this.copying(request);
    try {
      await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,value));
      playCopyFeedback();
      this.copyResult(request,true);
    } catch (_) {
      this.toast('复制失败');
      this.copyResult(request,false);
    }
  }
  openLink(url: string): void {
    const path = url.replace(/\\/g,'/');
    if (!path.trim() || path.startsWith('#')) { return; }
    const scheme = path.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
    if (!scheme || ['file','sandbox','localfile'].includes(scheme) || /^[A-Za-z]:\//.test(path)) {
      playTapFeedback(); this.localFile(path); return;
    }
    if (scheme === 'http' || scheme === 'https') {
      let host = '';
      try { host = new urlKit.URL(path).hostname.toLowerCase(); } catch (_) { return; }
      if (!host) { return; }
      if (['localhost','127.0.0.1','[::1]','::1','0.0.0.0'].includes(host) || host.endsWith('.localhost') || host.endsWith('.local')) {
        pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,url))
          .then(() => { playCopyFeedback(); this.toast('本地服务仅可在电脑端访问，已复制地址'); })
          .catch(() => this.toast('复制失败'));
        return;
      }
    } else if (scheme !== 'mailto' && scheme !== 'tel') { return; }
    const ability = this.context.getHostContext() as common.UIAbilityContext;
    ability.startAbility({ action: 'ohos.want.action.viewData', entities: ['entity.system.browsable'], uri: url })
      .catch(() => { this.toast('无法打开链接'); });
  }
}

// Rotate the table and its controls within the available safe area. The
// underlying conversation and code reader keep their original orientation.
@Component
struct LandscapeTableStage {
  @BuilderParam content: () => void;
  @State stageWidth:number = 0;
  @State stageHeight:number = 0;

  build() {
    Stack({alignContent:Alignment.Center}) {
      if (this.stageWidth > 0 && this.stageHeight > 0) {
        Stack() { this.content() }
          .width(Math.max(this.stageWidth,this.stageHeight))
          .height(Math.min(this.stageWidth,this.stageHeight))
          .rotate({angle:this.stageHeight > this.stageWidth ? 90 : 0})
      }
    }.width('100%').height('100%').clip(true)
      .onAreaChange((_,area) => {
        this.stageWidth = Number(area.width);
        this.stageHeight = Number(area.height);
      })
  }
}

@Component
export struct ReplyMarkdown {
  reveal?:ConversationReveal;
  onScrollTouch?: (active:boolean) => void;
  @StorageProp('appLanguage') language: string = 'zh-Hans';
  openFile: (path:string) => void = () => {};
  @Prop fileNames:string[] = [];
  @Prop source: string = '';
  @State readerSource: string = '';
  @State readerTop: number = 0;
  @State readerGlobalTop: number = 0;
  @State readerLanguage: string = '';
  @State expanded: boolean = false;
  private readerBars = new SystemBarLayer();
  private readerTopPaint(): Resource {
    return this.readerLanguage ? $r('app.color.code_toolbar') : $r('app.color.surface');
  }
  private showReaderBars(): void {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const bottom = this.readerLanguage ? $r('app.color.code_reader_canvas') : $r('app.color.surface');
    this.readerBars.page(ctx,this.readerTopPaint(),bottom);
  }
  aboutToDisappear(): void { this.readerBars.hide(); }
  @Builder
  readerView() {
    Column() {
      if (this.readerLanguage) {
        CodeReader({source:this.readerSource,language:this.readerLanguage,onClose:() => { this.expanded = false; }})
      } else {
        LandscapeTableStage() {
          ReplyContent({ openFile:this.openFile, fileNames:this.fileNames, source:this.readerSource,
            expanded:true, closeReader:() => { this.expanded = false; } })
        }
      }
    }.width('100%').height('100%').padding({top:Math.max(0,this.readerTop - this.readerGlobalTop)})
      .backgroundColor(this.readerTopPaint())
      .onAppear(() => {
        window.getLastWindow(this.getUIContext().getHostContext()!).then((w: window.Window) => {
          this.readerTop = this.getUIContext().px2vp(w.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM).topRect.height);
        }).catch(() => {});
      }).onAreaChange((_old: Area, area: Area) => { this.readerGlobalTop = Number(area.globalPosition.y) || 0; })
  }
  build() {
    ReplyContent({ reveal:this.reveal, onScrollTouch:this.onScrollTouch, openFile:this.openFile, source:this.source, fileNames:this.fileNames,
      openCode:(source:string, language:string) => {
        playTapFeedback('primary');
        this.readerLanguage = language || '代码';
        this.readerSource = source;
        this.expanded = true;
      },
      expand:(source:string) => {
        playTapFeedback('primary');
        this.readerLanguage = '';
        this.readerSource = source;
        this.expanded = true;
      } })
      .bindContentCover($$this.expanded, this.readerView(),{
        onWillAppear:() => this.showReaderBars(),onWillDisappear:() => this.readerBars.hide()})
  }
}

@Component
struct ReplyContent {
  reveal?:ConversationReveal;
  private finishRender?:() => void;
  private renderRevision:number = 0;
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @StorageProp('overlayLandscape') overlayLandscape:boolean = false;
  @StorageProp('overlayWindowWidth') overlayWindowWidth:number = 640;
  openFile: (path:string) => void = () => {};
  aboutToAppear(): void {
    this.finishRender = this.reveal?.trackMarkdown();
    this.actions.copying = (request:number) => { this.latestCopy = request; };
    this.actions.copyResult = (request:number,success:boolean) => {
      if (this.ready && this.expanded && success && request === this.latestCopy) {
        clearTimeout(this.copyTimeout);
        this.copied = true;
        this.copyTimeout = setTimeout(() => { this.copied = false; },1800);
      }
      if (this.ready) this.controller.runJavaScript('window.replyCopyResult(' + request + ',' + success + ')').catch(() => {});
    };
    this.actions.openExport = (csv: string) => this.openExport(csv); this.actions.localFile = (path:string) => this.openFile(path); }
  private exportBars = new SystemBarLayer();
  private showExportBars(): void {
    this.exportBars.sheet(this.getUIContext().getHostContext() as common.UIAbilityContext,
      $r('app.color.session_modal_surface'),$r('app.color.table_export_scrim'));
  }
  onScrollTouch?: (active:boolean) => void;
  private holdingScroll:boolean = false;
  private releaseScroll():void {
    if (this.holdingScroll) this.onScrollTouch?.(false);
    this.holdingScroll = false;
  }
  private replyTouch(event:TouchEvent):void {
    if (!this.onScrollTouch) return;
    if (event.type === TouchType.Down && event.touches.length === 1) {
      const point = event.touches[0];
      this.holdingScroll = this.actions.scrollHit(point.x,point.y,Number(event.target.area.width));
      this.onScrollTouch(this.holdingScroll);
    } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
      this.releaseScroll();
    }
  }
  aboutToDisappear():void {
    this.finishRender?.();
    this.finishRender = undefined;
    this.releaseScroll();
    this.ready = false;
    clearTimeout(this.copyTimeout);
    this.exportBars.hide();
  }
  expanded: boolean = false;
  closeReader: () => void = () => {};
  @State private copied:boolean = false;
  private copyTimeout:number = -1;
  private latestCopy:number = 0;
  expand: (source: string) => void = () => {};
  openCode: (source: string, language: string) => void = () => {};
  @Prop @Watch('refresh') fileNames:string[] = [];
  @Prop @Watch('refresh') source: string = '';
  private controller: webview.WebviewController = new webview.WebviewController();
  private ready: boolean = false;
  private actions: ReplyActions = new ReplyActions(this.getUIContext(), (s: string,l: string) => this.openCode(s,l), (source: string) => { this.expand(source); });

  @StorageProp('appLanguage') @Watch('refresh') language: string = 'zh-Hans';
  @State exporting: boolean = false;
  @State busy: boolean = false;
  @State name: string = '';
  @State sizeLabel: string = '';
  private csv: string = '';
  private tr(value: string): string { return interfaceText(value, this.language); }
  private openExport(csv: string): void {
    if (this.busy || !this.ready || this.exporting) { return; }
    playTapFeedback();
    const today = new Date();
    this.name = 'Sheet_' + today.getFullYear() + String(today.getMonth()+1).padStart(2,'0') +
      String(today.getDate()).padStart(2,'0') + '.csv';
    this.csv = '\uFEFF' + csv;
    const size = new util.TextEncoder().encodeInto(this.csv).byteLength;
    this.sizeLabel = size < 1024 ? size + 'B' : size < 1048576 ? (size/1024).toFixed(1) + 'KB' : (size/1048576).toFixed(1) + 'MB';
    this.exporting = true;
  }
  private async writeTable(path:string,data:Uint8Array,mode:number):Promise<void> {
    const file = await fileIo.open(path,mode);
    try {
      let offset = 0;
      while (offset < data.byteLength) {
        const count = await fileIo.write(file.fd,data.buffer.slice(data.byteOffset + offset,data.byteOffset + data.byteLength) as ArrayBuffer);
        if (count <= 0) throw new Error('Incomplete table export');
        offset += count;
      }
    } finally { await fileIo.close(file); }
  }
  private async removeStaged(path:string):Promise<void> {
    try { if (await fileIo.access(path)) await fileIo.unlink(path); }
    catch (_) { /* Profile cache maintenance can retry expired temporary files. */ }
  }
  private async runExport(action: string): Promise<void> {
    if (this.busy || !this.ready || !this.exporting) { return; }
    this.busy = true;
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const prompt = this.getUIContext().getPromptAction();
    try {
      if (action === '本地保存') {
        const uris = await new picker.DocumentViewPicker(ctx).save({newFileNames:[this.name]});
        if (!uris.length) { return; }
        await this.writeTable(uris[0],new util.TextEncoder().encodeInto(this.csv),fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
        if (this.ready) prompt.showToast({message:this.tr('保存成功')});
      } else {
        const dir = ctx.cacheDir + '/table-' + util.generateRandomUUID();
        await fileIo.mkdir(dir);
        if (action === '其他') {
          const path = dir + '/' + this.name;
          try {
            await this.writeTable(path,new util.TextEncoder().encodeInto(this.csv),fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
            // shareArtifact publishes an independent, correctly named copy in shared/.
            await shareArtifact({name:this.name,mimeType:'text/csv'},path,ctx,() => this.ready && this.exporting,() => {
              if (this.ready) prompt.showToast({message:this.tr('操作成功')});
            });
          } finally { await this.removeStaged(path); }
        } else {
          const path = dir + '/table.png';
          try {
            const result = await this.controller.runJavaScript('window.tablePng()');
            const encoded = result.startsWith('"') ? JSON.parse(result) as string : result;
            if (!encoded) { throw new Error('empty table image'); }
            const bytes = new util.Base64Helper().decodeSync(encoded);
            await this.writeTable(path,bytes,fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
            if (!this.ready || !this.exporting) return;
            const album = photoAccessHelper.getPhotoAccessHelper(ctx);
            const uris = await album.showAssetsCreationDialog([fileUri.getUriFromPath(path)],
              [{title:this.name.slice(0,-4),fileNameExtension:'png',photoType:photoAccessHelper.PhotoType.IMAGE}]);
            if (!uris.length) { return; }
            await copyArtifact(path,uris[0]);
            if (this.ready) {
              playCopyFeedback();
              prompt.showToast({message:this.tr('已保存到相册')});
            }
          } finally {
            await this.removeStaged(path);
            await fileIo.rmdir(dir).catch(() => {});
          }
        }
      }
      this.exporting = false;
    } catch (_) {
      this.exporting = false;
      if (this.ready) prompt.showToast({message:this.tr(action === '转存图片' ? '保存图片失败，请重试' : action === '其他' ? '无法分享此文件' : '保存失败，请重试')});
    } finally { this.busy = false; }
  }
  @Builder
  exportAction(label:string, icon:Resource) {
    Column({space:8}) {
      Image(icon).width(52).height(52).padding(15).objectFit(ImageFit.Contain)
        .colorFilter(iconTint($r('app.color.ink'))).backgroundColor($r('app.color.surface')).borderRadius(26)
      Text(this.tr(label)).fontSize(13).fontColor($r('app.color.ink'))
    }.constraintSize({minWidth:56}).accessibilityText(this.tr(label)).enabled(!this.busy).onClick(() => this.runExport(label))
  }
  @Builder
  exportSheet() {
    Column() {
      Row({space:12}) {
        Stack() {
          Rect().width(40).height(40).radius(10).foregroundColor($r('app.color.file_table')).opacity(0.14)
          Image($r('app.media.attachment_table')).width(23.1).height(23.1)
        }.width(40).height(40)
        Column({space:2}) {
          Text(this.name).fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.ink'))
          Text('CSV  ' + this.sizeLabel).fontSize(13).fontColor($r('app.color.secondary'))
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        SheetIconButton({label:this.tr('关闭'),controlId:'table-export-close',action:() => { this.exporting = false; }})
      }.width('100%').padding({left:20,right:12,top:16,bottom:12})
      Row() { Divider().width('100%').strokeWidth(0.5).color($r('app.color.border')) }.width('100%').padding({left:20,right:20})
      Row({space:this.expanded || this.overlayLandscape ? 28 : 24}) {
        this.exportAction('本地保存',$r('app.media.table_download'))
        this.exportAction('转存图片',$r('app.media.message_photo'))
        this.exportAction('其他',$r('app.media.table_more'))
      }.width('100%').padding({left:24,right:24,top:18,bottom:18})
    }.width('100%').backgroundColor($r('app.color.session_modal_surface'))
  }
  private async refresh():Promise<void> {
    if (!this.ready) return;
    const labels:Record<string,string> = {};
    for (const key of ['代码','收起代码','展开代码','自动换行','全屏阅读','复制代码','表格','复制表格','下载表格','详细内容','已复制']) {
      labels[key] = this.tr(key);
    }
    // A fresh snapshot can replace the cached reply before ArkWeb finishes
    // rendering it. Only the latest render can release this row.
    const revision = ++this.renderRevision;
    this.finishRender ??= this.reveal?.trackMarkdown();
    try {
      await this.controller.runJavaScript('window.showReply(' + JSON.stringify(this.source) + ',' + this.expanded + ',' +
        JSON.stringify(this.fileNames) + ',' + JSON.stringify(this.language) + ',' + JSON.stringify(labels) + ')');
    } catch (_) {
      // The Web view may have gone away. A later render or the deadline can still release the curtain.
      return;
    }
    if (revision === this.renderRevision && this.finishRender) {
      this.finishRender();
      this.finishRender = undefined;
    }
  }
  private readerAction(download:boolean):void {
    if (!this.ready || this.busy || this.exporting) return;
    this.controller.runJavaScript('window.readerTableAction(' + download + ')').catch(() => {
      this.getUIContext().getPromptAction().showToast({message:this.tr(download ? '保存失败，请重试' : '复制失败')});
    });
  }
  @Builder
  tableHeader() {
    Stack() {
      Text(this.tr('表格')).fontSize(17).fontWeight(600).fontColor($r('app.color.ink'))
        .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis}).width('100%').padding({left:82,right:82}).textAlign(TextAlign.Center)
      Row({space:4}) {
        Button({type:ButtonType.Circle,stateEffect:false}) {
          glassBackFace()
        }.id('table-back').width(44).height(44).padding(0).margin({left:-2}).backgroundColor(Color.Transparent)
          .accessibilityText(this.tr('返回')).onClick(this.closeReader)
        Blank()
        Button({type:ButtonType.Circle,stateEffect:false}) {
          Image(this.copied ? $r('app.media.device_check') : $r('app.media.preview_copy'))
            .width(20).height(20).colorFilter(iconTint($r('app.color.ink')))
        }.id('table-copy').width(38).height(38).padding(0).backgroundColor(Color.Transparent)
          .accessibilityText(this.tr(this.copied ? '已复制' : '复制表格')).onClick(() => this.readerAction(false))
        Button({type:ButtonType.Circle,stateEffect:false}) {
          Image($r('app.media.table_download')).width(20).height(20).colorFilter(iconTint($r('app.color.ink')))
        }.id('table-download').width(38).height(38).padding(0).backgroundColor(Color.Transparent)
          .accessibilityText(this.tr('下载表格')).onClick(() => this.readerAction(true))
      }.width('100%')
    }.width('100%').height(44)
  }
  @Builder
  markdownView() {
    Web({ src: $rawfile('chat/index.html'), controller: this.controller, renderMode: RenderMode.SYNC_RENDER })
      .width('100%').height(this.expanded ? '100%' : undefined)
      .layoutMode(this.expanded ? WebLayoutMode.NONE : WebLayoutMode.FIT_CONTENT)
      .verticalScrollBarAccess(false).backgroundColor(Color.Transparent)
      .javaScriptAccess(true).blockNetwork(true).zoomAccess(false).darkMode(this.dark ? WebDarkMode.On : WebDarkMode.Off)
      .onTouch((event:TouchEvent) => this.replyTouch(event))
      .javaScriptProxy({ object: this.actions, name: 'bridge', methodList: ['selectionFeedback', 'setScrollRegions', 'copyText', 'openLink', 'openReader', 'openCode', 'openExport'], controller: this.controller })
      .onPageEnd(() => { this.ready = true; this.refresh(); })
  }
  @Builder
  readerExport() {
    LandscapeTableStage() {
      Stack({alignContent:Alignment.Bottom}) {
        Column().width('100%').height('100%').onClick(() => { this.exporting = false; })
        Column() { this.exportSheet() }
          .width('75%').constraintSize({maxWidth:330}).borderRadius({topLeft:20,topRight:20}).clip(true)
      }.width('100%').height('100%')
    }
  }
  build() {
    if (this.expanded) {
      Column({space:10}) {
        this.tableHeader()
        Stack() { this.markdownView() }
          .width('100%').layoutWeight(1).align(Alignment.Top).borderRadius(16).clip(true)
          .backgroundColor($r('app.color.table_reader_card')).border({width:1,color:$r('app.color.table_reader_border')})
      }.padding({left:16,right:16,top:10,bottom:10}).height('100%').width('100%').backgroundColor($r('app.color.surface'))
        .bindContentCover($$this.exporting,this.readerExport(),{backgroundColor:$r('app.color.table_export_scrim'),
          onWillAppear:() => this.showExportBars(),onWillDisappear:() => this.exportBars.hide()})
    } else {
      Stack() { this.markdownView() }.width('100%')
      .bindSheet($$this.exporting,this.exportSheet(),{
        borderWidth:0.75,borderColor:$r('app.color.sheet_border'),
        height:205,width:this.overlayLandscape ? Math.min(this.overlayWindowWidth,440)*0.75 : this.overlayWindowWidth,
        backgroundColor:$r('app.color.session_modal_surface'),maskColor:$r('app.color.table_export_scrim'),
        onWillAppear:() => this.showExportBars(),onWillDisappear:() => this.exportBars.hide(),
        preferType:SheetType.BOTTOM,dragBar:false,showClose:false})
    }
  }
}
