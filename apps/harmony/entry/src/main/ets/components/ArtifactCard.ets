import { glassMenu } from './GlassSurface';
import { playTapFeedback, playCopyFeedback } from './CopyFeedback';
import { analytics } from '../model/AppAnalytics';
import { businessFormsConnection } from '../model/BusinessFormsConnection';
import { feedbackDiagnostics } from '../model/FeedbackDiagnostics';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';
import { downloadFailureMessage } from '../model/ArtifactDownload';
import { thumbnailQueue, thumbnailUnavailable } from '../model/ThumbnailQueue';
import { image } from '@kit.ImageKit';
import { MessageAttachmentLabel } from './MessageAttachmentLabel';
import { fileUri } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { Artifact, ArtifactLoader, ArtifactResolver, artifactKind, artifactSize, artifactStatus, artifactSubtitle, artifactFeedback, inlineImage, safeName, representation, exportFile, isPreviewCopy, exportUnavailable } from '../model/Artifacts';
import { ActivityIndicator } from './ActivityIndicator';
import { decodeArtifactImage, shareArtifact } from '../model/ArtifactFiles';
import { verifiedVideoName } from '../model/DownloadedVideo';
import { videoMime } from '../model/DownloadedVideoPolicy';
import { ArtifactIcon } from './ArtifactIcon';
import { openWebsite, SiteResource } from '../model/WebsiteArchive';
import { ArtifactPreview } from './ArtifactPreview';

@Component
export struct ArtifactCard {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.language); }
  @Prop file: Artifact = {};
  @Prop listRow: boolean = false;
  @Prop artifactList:boolean = false;
  @Prop cloud:boolean = false;
  @Prop inputAttachment:boolean = false;
  @Prop otherTransfer:boolean = false;
  transferChanged?:(active:boolean)=>void;
  beginPresentation?:()=>()=>boolean;
  @Prop showShare: boolean = true;
  @Prop compact: boolean = false;
  @Prop tile: boolean = false;
  loader: ArtifactLoader = async () => { throw new Error('offline'); };
  resolveFile?:ArtifactResolver;
  @State previewFile:Artifact = {};
  @State path: string = '';
  @Prop @Watch('loadThumbnail') thumbnailsEnabled:boolean = true;
  @State thumbnail?:image.PixelMap | string = undefined;
  @State thumbnailRatio:number = 1;
  private thumbnailGeneration:number = 0;
  @State loadingThumbnail:boolean = false;
  @State thumbnailFailed:boolean = false;
  @State unavailable:boolean = false;
  @State retry: string = '';
  @State busy: boolean = false;
  @State percent: number = -1;
  @State @Watch('previewVisibility') open: boolean = false;
  private siteInvalid: boolean = false;
  private site?: Map<string,SiteResource>;
  private generation: number = 0;
  private previewVisibility(): void {
    if (!this.open) { this.site = undefined; }
  }
  private readable(): boolean {
    return !!this.file.artifactId && this.file.availability === 'ready' && (this.file.referenceMode !== 'pinned' || !!this.file.artifactVersion);
  }
  private detail(): string {
    const size = Number(this.file.sizeBytes) > 0 ? artifactSize(this.file.sizeBytes,this.language === 'en') : '';
    const state = this.busy ? (this.percent >= 0 ? this.tr('正在下载 %d%%').replace('%d%%',this.percent + '%') : this.tr('正在下载…')) :
      this.tr(this.retry ? '下载失败，点击重试' : this.artifactList && !this.readable() ? '不可用' : artifactSubtitle(this.file)) || size;
    return [this.tr(artifactKind(this.file)),state].filter((x: string) => !!x).join(' · ');
  }
  aboutToAppear(): void { this.loadThumbnail(); }
  aboutToDisappear(): void {
    this.generation++;
    this.thumbnailGeneration++;
    this.thumbnail = undefined;
    if (this.busy) this.transferChanged?.(false);
  }
  // Cached replies may appear before the session is readable. Retry when the live snapshot arrives.
  private async loadThumbnail():Promise<void> {
    if (this.listRow || this.thumbnail || !this.readable() || !inlineImage(this.file)) return;
    const generation = ++this.thumbnailGeneration;
    this.loadingThumbnail = this.thumbnailsEnabled;
    if (!this.thumbnailsEnabled) return;
    this.thumbnailFailed = false;
    this.unavailable = false;
    const current = ():boolean => generation === this.thumbnailGeneration;
    let selected = this.file;
    const load = async ():Promise<string> => {
      const file = this.resolveFile ? await this.resolveFile(this.file) : this.file;
      if (!current() || !inlineImage(file)) return '';
      selected = representation(file, exportUnavailable(file) ? 'preview' : 'content');
      if (exportUnavailable(file) && !selected.representation) return '';
      return this.loader(selected, () => {});
    };
    try {
      const path = this.cloud ? await load() : await thumbnailQueue.load(current,load);
      if (!current() || !path) return;
      // Let ArkUI play animated images. A single PixelMap contains only the first frame.
      if (this.cloud || /\.(gif|webp)$/i.test(selected.name ?? '') || /^image\/(gif|webp)\b/i.test(selected.mimeType ?? '')) {
        this.thumbnail = fileUri.getUriFromPath(path);
        return;
      }
      const bitmap = await decodeArtifactImage(path,current,720);
      if (!bitmap) { if (current()) this.thumbnailFailed = !this.cloud; return; }
      if (!current()) { await bitmap.release(); return; }
      const size = bitmap.getImageInfoSync().size;
      this.thumbnailRatio = size.width / size.height;
      this.thumbnail = bitmap;
    } catch (error) {
      if (current() && !this.cloud) {
        this.thumbnailFailed = true;
        this.unavailable = thumbnailUnavailable(error as Error);
      }
    } finally {
      if (current()) this.loadingThumbnail = false;
    }
  }
  private toast(text: string): void { this.getUIContext().getPromptAction().showToast({ message: this.tr(text) }); }
  private async request(action: string): Promise<void> {
    if (!this.readable()) { this.toast(artifactFeedback(this.file)); return; }
    if (this.busy || this.otherTransfer || this.open) { return; }
    const presenting = this.beginPresentation?.();
    if (presenting && !presenting()) return;
    playTapFeedback(action === 'preview' ? 'primary' : 'selection');
    const operation = action==='share' ? 'export' : 'preview';
    const transfer = this.cloud ?
      analytics.begin('file_action',{operation,page:'cloud_conversation',entry:this.artifactList ? 'cloud_list' : 'message',
        resource_source:this.inputAttachment ? 'attachment' : 'artifact'}) :
      analytics.begin('file_action',{operation,page:this.artifactList ? 'artifacts' : 'conversation',entry:this.artifactList ? 'computer_list' : 'message',
        resource_source:'artifact',version_mode:!this.artifactList && this.file.referenceMode==='pinned' ? 'pinned' : 'latest'});
    const generation = ++this.generation;
    const account = businessFormsConnection();
    if (action === 'preview') feedbackDiagnostics.record(account,'artifact_opened');
    const current = (): boolean => generation === this.generation && (!presenting || presenting());
    this.retry = '';
    this.busy = true;
    this.transferChanged?.(true);
    this.percent = -1;
    try {
      const file = this.resolveFile ? await this.resolveFile(this.file) : this.file;
      if (!current()) return;
      if (exportUnavailable(file) && action === 'share') { this.toast('原文件不可用'); return; }
      const selected = representation(file, operation);
      if (exportUnavailable(file) && !selected.representation) {
        this.toast('原文件不可用');
        return;
      }
      const path = await this.loader(selected, (n: number) => { if (current()) this.percent = n; });
      if (!current()) { return; }
      let site: Map<string,SiteResource> | undefined;
      let invalid = false;
      if (selected.representation === 'preview-bundle') {
        try { site = await openWebsite(path,file); }
        catch (e) { if (action !== 'preview') { throw e as Error; } invalid = true; }
      }
      if (!current()) { return; }
      transfer?.finish('ready');
      if (action !== 'share') { this.path = path; this.site = site; this.siteInvalid = invalid; }
      if (action === 'preview') {
        feedbackDiagnostics.record(account,'artifact_preview');
        const presentation = analytics.begin('file_action',{operation:'present_preview',resource_source:this.cloud || this.artifactList ? 'artifact' : 'message_artifact'});
        this.previewFile = file;
        this.open = true;
        presentation.finish('presented');
      }
      if (action === 'share') {
        let exported = exportFile(file,this.tr('仅预览副本'));
        const name = safeName(exported.name);
        const video = file.downloadOnly ? '' : await verifiedVideoName(path,name).catch(() => '');
        if (!current()) return;
        if (video && video !== name) exported = {name:video,mimeType:videoMime(video)};
        const sharing = analytics.begin('file_action',{operation:'present_share_sheet',resource_source:'download'});
        try {
          await shareArtifact(exported,path,this.getUIContext().getHostContext() as common.UIAbilityContext,current,() => {
            if (current()) this.toast('操作成功');
          });
          sharing.finish(current() ? 'presented' : 'cancelled');
        } catch (e) {
          sharing.failure(e as Error);
          if (current()) { this.toast('无法分享此文件'); }
        }
      }
    } catch (error) { if (current()) {
      this.path = '';
      if (action === 'preview') feedbackDiagnostics.record(account,'artifact_failed');
      this.retry = action === 'share' ? 'share' : 'preview';
      this.toast(downloadFailureMessage(error as Error,isPreviewCopy(this.file) ? '预览副本下载失败，请重试' : '原文件下载失败，请重试'));
    } }
    finally {
      transfer?.finish(current() ? 'failed' : 'cancelled');
      if (generation === this.generation) {
        if (this.busy) this.transferChanged?.(false);
        this.busy = false;
      }
    }
  }
  @Builder
  menu() {
    Menu() {
      if (this.readable()) {
        MenuItem({content:this.tr('预览文件'),startIcon:$r('app.media.message_document_text')}).onClick(() => { this.request('preview'); })
        if (this.showShare) { MenuItem({content:this.tr('分享文件'),startIcon:$r('app.media.device_share')}).onClick(() => { this.request('share'); }) }
      }
      MenuItem({content:this.tr('复制文件名'),startIcon:$r('app.media.preview_copy')}).onClick(() => {
        pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,safeName(this.file.name)))
          .then(() => { playCopyFeedback(); this.toast('已复制'); }).catch(() => { this.toast('复制失败'); });
      })
    }.attributeModifier(glassMenu)
  }
  @Builder
  viewer() {
    Stack() {
      ArtifactPreview({ file: this.previewFile, path: this.path, website: this.site, invalidWebsite: this.siteInvalid, loader: this.loader, close: () => { this.open = false; } })
    }.width('100%').height('100%')
  }
  @Builder
  contents() {
    Column() {
      if (this.loadingThumbnail || this.thumbnailFailed ||
        (!this.cloud && !this.listRow && !this.thumbnail && !this.thumbnailsEnabled && this.readable() && inlineImage(this.file))) {
        Stack() {
          if (this.thumbnailFailed) {
            Column({space:6}) {
              if (!this.unavailable) {
                Image($r('app.media.device_refresh')).width(18).height(18).colorFilter(iconTint($r('app.color.secondary')))
              }
              Text(this.tr(this.unavailable ? '文件已不可用' : '加载失败，点击重试'))
                .fontSize(12).textAlign(TextAlign.Center).fontColor($r('app.color.secondary'))
            }.padding(8)
          } else { ActivityIndicator() }
        }
          .width('100%').constraintSize({maxWidth:this.tile ? '100%' : 260})
          .aspectRatio(this.tile ? 1 : 260 / 176).borderRadius(this.tile ? 12 : 16).backgroundColor($r('app.color.chat_bubble'))
          .accessibilityText(this.thumbnailFailed ? this.tr(this.unavailable ? '文件已不可用' : '加载失败，点击重试') : safeName(this.file.name))
          .onClick(() => {
            if (this.unavailable || !this.thumbnailsEnabled) return;
            if (this.thumbnailFailed) this.loadThumbnail();
            else this.request('preview');
          })
      } else if (this.thumbnail) {
        Image(this.thumbnail).width('100%').constraintSize({maxWidth:this.tile ? '100%' : 280 * this.thumbnailRatio})
          .aspectRatio(this.tile ? 1 : this.thumbnailRatio).draggable(false)
          .onComplete(event => {
            if (!this.tile && typeof this.thumbnail === 'string' && event && event.width > 0 && event.height > 0) {
              this.thumbnailRatio = event.width / event.height;
            }
          })
          .onError(() => { this.thumbnail = undefined; this.thumbnailFailed = !this.cloud; })
          .objectFit(this.tile ? ImageFit.Cover : ImageFit.Contain).accessibilityText(safeName(this.file.name))
          .border({width:0.5,color:$r('app.color.border'),radius:this.tile ? 12 : 16}).clip(true)
          .bindContextMenu(this.menu(),ResponseType.LongPress,{placement:Placement.BottomLeft})
          .onClick(() => { this.request('preview'); })
        if (isPreviewCopy(this.file)) { Text(this.tr('仅预览副本')).fontSize(12).fontColor($r('app.color.secondary')) }
      } else if (this.inputAttachment) {
        MessageAttachmentLabel({
          file:{type:'attachment',name:safeName(this.file.name),mimeType:this.file.mimeType,availability:this.file.availability},
          busy:this.busy,failed:!!this.retry,interactive:this.readable() && !this.busy && !this.otherTransfer,
          openFile:() => { this.request('preview'); }
        })
      } else {
        Row({ space: this.compact ? 10 : 12 }) {
          ArtifactIcon({ file: this.file, iconSize: this.compact ? 32 : 42 })
          Column({ space: this.compact ? 2 : 3 }) {
            Text(safeName(this.file.name)).fontSize(this.compact ? 13.5 : 15).fontWeight(600)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).ellipsisMode(EllipsisMode.CENTER)
            Text(this.detail()).fontSize(this.compact ? 11.5 : 12.5).fontColor($r('app.color.secondary'))
              .maxLines(1).textOverflow({ overflow:TextOverflow.Ellipsis })
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          if (this.busy) { ActivityIndicator() }
          else if (this.retry) {
            Button({type:ButtonType.Normal,stateEffect:false}) {
              Text(this.tr('重试')).fontSize(15).lineHeight('21fp').fontWeight(FontWeight.Medium)
                .fontColor($r('app.color.history_active'))
            }.id('retry-original').height('auto').constraintSize({minWidth:48,minHeight:48}).padding({left:4,right:4})
              .backgroundColor(Color.Transparent).enabled(!this.otherTransfer).onClick(() => { this.request(this.retry); })
          } else if ((this.readable() || this.artifactList) && this.showShare) {
            Button({type:ButtonType.Circle,stateEffect:false}) { Image($r('app.media.device_share')).width(this.compact ? 13.5 : 15).height(this.compact ? 13.5 : 15).colorFilter(iconTint($r('app.color.supporting_icon'))) }
              .width(36).height(36).backgroundColor(Color.Transparent).accessibilityText(this.tr(this.listRow ? '下载或分享' : '分享文件'))
              .enabled(this.readable() && !this.otherTransfer).opacity(this.readable() && !this.otherTransfer ? 1 : .38)
              .onClick(() => { this.request('share'); })
          } else if (this.readable()) {
            Stack() {
              Image($r('app.media.conversation_arrow_up')).width(13).height(13).rotate({angle:45}).colorFilter(iconTint($r('app.color.supporting_icon')))
            }.width(30).height(30).borderRadius(15).backgroundColor($r('app.color.chat_bubble'))
          }
          else if (artifactStatus(this.file) === '请在电脑查看') { Image($r('app.media.drawer_computer')).width(15).height(15).colorFilter(iconTint($r('app.color.supporting_icon'))) }
        }.width('100%').padding({left:this.compact ? 10 : 12,right:this.compact ? 8 : 10,top:this.compact ? 8 : 11,bottom:this.compact ? 8 : 11})
          .border({width:0.75,color:$r('app.color.border'),radius:this.compact ? 12 : 16})
          .backgroundColor($r('app.color.surface')).enabled(!this.busy && (!this.artifactList || this.readable() && !this.otherTransfer))
          .onClick(() => { this.request(this.retry || 'preview'); })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
  build() {
    Column() {
      if (this.artifactList || this.thumbnail) { this.contents() }
      else {
        Column() { this.contents() }.width('100%').bindContextMenu(this.menu(),ResponseType.LongPress,{placement:Placement.BottomLeft})
      }
    }.width('100%').bindContentCover($$this.open,this.viewer())
  }
}
