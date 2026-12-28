import { navigationPadding } from './GlassSurface';
import { analytics, AnalyticsOperation } from '../model/AppAnalytics';
import { ReadRetryRow } from './ReadStateContent';
import { ActivityIndicator } from './ActivityIndicator';
import { interfaceText } from '../model/InterfaceText';
import { ShareImagePreview } from './ShareImagePreview';
import { SystemBarLayer } from '../model/AppTheme';
import { iconTint } from './IconTint';
import { ProfileNavigationButton } from './ProfileNavigationButton';
import { replyDigest } from '../model/ReadReplyBlock';
import { InputConnection, downloadInputImage } from '../model/RemoteInputFile';
import { historyRequest } from '../model/RemoteHistoryRequest';
import { shareReplyText } from '../model/ShareReplyContent';
import { common } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { util } from '@kit.ArkTS';
import { fileIo, fileUri } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { webview } from '@kit.ArkWeb';
import { systemShare } from '@kit.ShareKit';
import { observeSharePanel } from '../model/SharePanel';
import { ShareRow, ShareBlock } from '../model/ConversationShare';
import { ArtifactLoader } from '../model/Artifacts';
import { ToolBlock } from '../model/ToolCalls';
import { maintainActivityShares, protectCacheFile } from '../model/ProfileCache';
import { ShareExportGeometry } from '../model/ShareExportGeometry';
import { writeSharePng } from '../model/SharePngExport';

interface RenderRow { user:boolean; blocks:ShareBlock[] }
interface SelectionRow extends RenderRow { id:string; eligible:boolean }
class SelectionBridge {
  private choose:(id:string)=>void;
  constructor(choose:(id:string)=>void) { this.choose = choose; }
  toggle(id:string):void { this.choose(id); }
}

@Component
export struct ConversationShare {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(value:string):string { return interfaceText(value,this.language); }
  @Prop @Watch('back') backRequest:number = 0;
  @Prop rows:ShareRow[] = [];
  @Prop initial:string[] = [];
  @Prop session:string = '';
  @Prop title:string = '';
  @State @Watch('syncSelected') selected:string[] = [];
  @State selectorReady:boolean = false;
  @State selectorFailed:boolean = false;
  @State phase:string = 'select';
  @State output:string = '';
  @State delivering:boolean = false;
  @State previewFailed:boolean = false;
  @State renderToken:number = 0;
  @State stage:number = 0;
  @State preparationHeight:number = 0;
  @State safeTop:number = 0;
  @State safeBottom:number = 0;
  @State safeLeft:number = 0;
  @State safeRight:number = 0;
  @State coverTop:number = 0;
  @State coverLeft:number = 0;
  @State coverWidth:number = 0;
  @State coverHeight:number = 0;
  @StorageProp('overlayWindowWidth') windowWidth:number = 0;
  @StorageProp('overlayWindowHeight') windowHeight:number = 0;
  @StorageProp('avatarDarkMode') dark:boolean = false;
  @State documentHeight:number = 1;
  @State pixelWidth:number = 1;
  @State pixelHeight:number = 1;
  @State notice:string = '';
  validateRows?:(rows:ShareRow[])=>boolean;
  loadInput?: (message:string,block:ToolBlock) => Promise<string>;
  loader:ArtifactLoader = async () => '';
  close:() => void = () => {};
  desktopPreviews:boolean = false;
  private bars:SystemBarLayer = new SystemBarLayer();
  private coverWindow?:window.Window;
  private windowEpoch:number = 0;
  private onAvoidArea = (change:window.AvoidAreaOptions):void => {
    if ([window.AvoidAreaType.TYPE_SYSTEM,window.AvoidAreaType.TYPE_CUTOUT,
      window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR].includes(change.type)) this.readInsets(change);
  };
  private readInsets(change?:window.AvoidAreaOptions):void {
    const w = this.coverWindow;
    if (!w) return;
    let left = 0, right = 0, top = 0, bottom = 0;
    for (const type of [window.AvoidAreaType.TYPE_SYSTEM,window.AvoidAreaType.TYPE_CUTOUT,
      window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR]) {
      try {
        const area = change?.type === type ? change.area : w.getWindowAvoidArea(type);
        left = Math.max(left,area.leftRect.width);
        right = Math.max(right,area.rightRect.width);
        top = Math.max(top,area.topRect.height);
        bottom = Math.max(bottom,area.bottomRect.height);
      } catch (_) { /* Some windows have no cutout or navigation indicator. */ }
    }
    const ui = this.getUIContext();
    this.safeTop = ui.px2vp(top);
    this.safeBottom = ui.px2vp(bottom);
    this.safeLeft = ui.px2vp(left);
    this.safeRight = ui.px2vp(right);
  }
  private coverPadding():Padding {
    // Content covers may already exclude a system bar or a side cutout.
    return {left:Math.max(0,this.safeLeft-this.coverLeft),top:Math.max(0,this.safeTop-this.coverTop),
      right:Math.max(0,this.safeRight-Math.max(0,this.windowWidth-this.coverLeft-this.coverWidth)),
      bottom:Math.max(0,this.safeBottom-Math.max(0,this.windowHeight-this.coverTop-this.coverHeight))};
  }
  private selector:webview.WebviewController = new webview.WebviewController();
  private bridge:SelectionBridge = new SelectionBridge((id:string) => {
    if (!this.active || this.phase !== 'select' || !this.selectorReady || !this.rows.some(row => row.id === id && row.eligible)) return;
    this.selected = this.selected.includes(id) ? this.selected.filter(item => item !== id) : this.selected.concat([id]);
  });
  private selectionEpoch:number = 0;
  private active:boolean = false;
  private selectionTimeout:number = -1;
  private renderTimeout:number = -1;
  private running:number = -1;
  private handedOff:boolean = false;
  private detachSheet?:()=>void;
  private previewConnection?:InputConnection;
  private web:webview.WebviewController = new webview.WebviewController();
  private epoch:number = 0;
  private connection?:InputConnection;
  private signature:string = '';
  private ctx():common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private chosen():ShareRow[] { return this.rows.filter(r => r.eligible && this.selected.includes(r.id)); }
  aboutToAppear():void {
    this.active = true;
    this.bars.page(this.ctx(),$r('app.color.home_canvas'));
    analytics.record('navigation',{page:'conversation_share',entry:this.desktopPreviews ? 'conversation' : 'cloud_conversation'});
    this.previewConnection = AppStorage.get<InputConnection>('remoteInputConnection');
    this.selected = this.initial.slice();
    const epoch = ++this.windowEpoch;
    window.getLastWindow(this.ctx()).then(w => {
      if (epoch !== this.windowEpoch) return;
      this.coverWindow = w;
      this.readInsets();
      w.on('avoidAreaChange',this.onAvoidArea);
    }).catch(() => {});
  }
  aboutToDisappear():void {
    this.bars.hide();
    this.deactivate();
    this.windowEpoch++;
    const w = this.coverWindow;
    this.coverWindow = undefined;
    try { w?.off('avoidAreaChange',this.onAvoidArea); } catch (_) { /* Window already destroyed. */ }
  }
  private deactivate():void {
    if (!this.active) return;
    this.active = false;
    this.resetExport();
    this.selectionEpoch++;
    this.clearSelectionTimeout();
    this.selectorReady = false;
  }
  private clearRenderTimeout():void {
    if (this.renderTimeout!==-1) clearTimeout(this.renderTimeout);
    this.renderTimeout = -1;
  }
  private exportOperation?:AnalyticsOperation;
  private watchRender(epoch:number):void {
    this.clearRenderTimeout();
    // Bound each pending download or rendering step, not the entire long export.
    const timer = setTimeout(() => {
      if (timer!==this.renderTimeout || epoch!==this.epoch || this.phase!=='generate') return;
      this.renderTimeout = -1;
      this.epoch++;
      this.exportOperation?.finish('failed');
      this.exportOperation = undefined;
      this.notice = '准备图片超时，请返回后重试。';
    },45000);
    this.renderTimeout = timer;
  }
  private resetExport():void {
    this.exportOperation?.finish('cancelled');
    this.exportOperation = undefined;
    this.epoch++;
    this.clearRenderTimeout();
    this.detachSheet?.();
    this.detachSheet = undefined;
    this.delivering = false;
    this.previewFailed = false;
    // A recipient may still be reading a handed-off URI after the sheet closes.
    if (this.output && !this.handedOff) fileIo.unlink(this.output).catch(() => {});
    this.handedOff = false;
    this.output = '';
    this.notice = '';
    this.phase = 'select';
  }
  private current(epoch:number):void {
    if (!this.active || epoch !== this.epoch || this.connection !== AppStorage.get<InputConnection>('remoteInputConnection') ||
        this.signature !== JSON.stringify(this.chosen()) || this.validateRows && !this.validateRows(this.chosen())) {
      throw new Error('消息内容已更新，请返回后重新选择');
    }
  }
  private allSelected():boolean {
    const eligible = this.rows.filter(row => row.eligible);
    return eligible.length > 0 && eligible.every(row => this.selected.includes(row.id));
  }

  private start():void {
    if (!this.active || this.phase!=='select' || !this.selectorReady || !this.selected.length) return;
    const rows = this.chosen();
    if (!rows.length || rows.length !== this.selected.length) { this.notice = '消息内容已更新，请重新选择'; return; }
    this.connection = AppStorage.get<InputConnection>('remoteInputConnection');
    this.signature = JSON.stringify(rows);
    this.exportOperation = analytics.begin('conversation_action',{operation:'generate_share_image',page:'conversation_share',
      entry:this.desktopPreviews ? 'conversation' : 'cloud_conversation'});
    this.renderToken = ++this.epoch;
    this.web = new webview.WebviewController();
    this.notice = '';
    this.documentHeight = 1;
    this.stage = 0;
    this.phase = 'generate';
    this.watchRender(this.renderToken);
  }
  private async encodeBitmap(pixels:image.PixelMap):Promise<string> {
    const packer = image.createImagePacker();
    try {
      const data = await packer.packing(pixels,{format:'image/png',quality:100});
      return 'data:image/png;base64,'+new util.Base64Helper().encodeToStringSync(new Uint8Array(data));
    } finally { await packer.release(); }
  }
  private async inlineImage(path:string,maxWidth:number = 1080,maxHeight:number = 2000):Promise<string> {
    const file = await fileIo.open(path,fileIo.OpenMode.READ_ONLY);
    try {
      const source = image.createImageSource(file.fd);
      try {
        const info = await source.getImageInfo();
        const scale = Math.min(1,maxWidth/info.size.width,maxHeight/info.size.height);
        const pixels = await source.createPixelMap({desiredSize:{width:Math.max(1,Math.round(info.size.width*scale)),
          height:Math.max(1,Math.round(info.size.height*scale))}});
        try { return await this.encodeBitmap(pixels); } finally { await pixels.release(); }
      } finally { await source.release(); }
    } finally { await fileIo.close(file); }
  }
  private syncSelected():void {
    if (this.active && this.selectorReady) this.selector.runJavaScript('window.updateSelection('+JSON.stringify(this.selected)+',false)').catch(() => {});
  }
  private async sendPayload(controller:webview.WebviewController,payload:string,check:()=>void):Promise<void> {
    check();
    await controller.runJavaScript('window.cardParts=[]');
    for (let offset=0;offset<payload.length;offset+=48000) {
      check();
      await controller.runJavaScript('window.cardParts.push('+JSON.stringify(payload.slice(offset,offset+48000))+')');
    }
    check();
  }
  private async thumbnail(b:ShareBlock):Promise<string> {
    if (b.uri) return this.inlineImage(b.uri,720,720);
    const file = b.source;
    const conn = this.previewConnection;
    if (!this.desktopPreviews || !conn || conn !== AppStorage.get<InputConnection>('remoteInputConnection') ||
        !b.messageId || !file?.assetId || file.type !== 'attachment' || file.availability !== 'ready' ||
        !file.mimeType?.startsWith('image/')) return '';
    const pixels = await downloadInputImage(conn,this.session,b.messageId,file.assetId,720);
    try { return await this.encodeBitmap(pixels); } finally { await pixels.release(); }
  }
  private clearSelectionTimeout():void {
    if (this.selectionTimeout!==-1) clearTimeout(this.selectionTimeout);
    this.selectionTimeout = -1;
  }
  private selectionLoading():void {
    if (!this.active) return;
    this.clearSelectionTimeout();
    this.selectionEpoch++;
    this.selectorFailed = false;
    this.selectorReady = false;
    const timer = setTimeout(() => {
      if (!this.active || this.selectorReady || this.selectionTimeout!==timer) return;
      this.selectionTimeout = -1;
      this.selectionEpoch++;
      this.selectorFailed = true;
    },45000);
    this.selectionTimeout = timer;
  }
  private retrySelection():void {
    if (!this.active || this.phase!=='select' || !this.selectorFailed) return;
    this.selectionLoading();
    try { this.selector.refresh(); }
    catch (_) { this.clearSelectionTimeout(); this.selectorFailed = true; }
  }
  private async prepareSelection():Promise<void> {
    if (!this.active) return;
    this.selectionLoading();
    const epoch = ++this.selectionEpoch;
    this.selectorFailed = false;
    this.selectorReady = false;
    const check = ():void => { if (epoch !== this.selectionEpoch) throw new Error('Selection closed'); };
    try {
      const scale = this.ctx()?.config?.fontSizeScale || 1;
      await this.selector.runJavaScript('window.beginSelection('+JSON.stringify(this.language)+','+scale+')');
      for (const row of this.rows) {
        const content:SelectionRow = {id:row.id,user:row.user,eligible:row.eligible,
          blocks:row.blocks.map((b:ShareBlock):ShareBlock => { return {text:b.text,file:b.file}; })};
        await this.sendPayload(this.selector,JSON.stringify(content),check);
        await this.selector.runJavaScript("window.appendSelectionRow(JSON.parse(window.cardParts.join('')));window.cardParts=[]");
      }
      check();
      await this.selector.runJavaScript('window.updateSelection('+JSON.stringify(this.selected)+',true)');
      check();
      this.clearSelectionTimeout();
      this.selectorReady = true;
      for (const row of this.rows) {
        for (let i=0;i<row.blocks.length;i++) {
          check();
          const block = row.blocks[i];
          if (!block.uri && !block.source) continue;
          try {
            const data = await this.thumbnail(block);
            check();
            if (!data || this.previewConnection !== AppStorage.get<InputConnection>('remoteInputConnection')) continue;
            await this.sendPayload(this.selector,data,check);
            await this.selector.runJavaScript('window.setThumbnail('+JSON.stringify(row.id)+','+i+",window.cardParts.join(''));window.cardParts=[]");
          } catch (_) { /* Retain the filename if the thumbnail is unavailable. */ }
        }
      }
    } catch (_) {
      if (epoch === this.selectionEpoch) { this.clearSelectionTimeout(); this.selectorFailed = true; this.selectorReady = false; }
    }
  }
  private async captureStrip(epoch:number, geometry:ShareExportGeometry, top:number):Promise<image.PixelMap> {
    this.current(epoch);
    const web = this.web;
    const ready = 'window.cardStripReady('+top+','+geometry.height+')';
    const index = Math.floor(top/geometry.viewportHeight);
    const red = 32 + index % 8 * 24;
    const green = 48 + Math.floor(index/8) * 24;
    await web.runJavaScript('window.positionCardStrip('+[top,geometry.height,geometry.viewportHeight,geometry.captureHeight,red,green].join(',')+')');
    let blankFrames = 0;
    for (let i = 0; i < 100; i++) {
      await new Promise<void>(resolve => setTimeout(resolve,50));
      this.current(epoch);
      if (Number(await web.runJavaScript(ready)) !== 1) continue;
      this.current(epoch);
      const ui = this.getUIContext();
      const pixels = await ui.getComponentSnapshot().get('conversation-share-document',{
        scale:geometry.scale/ui.vp2px(1),waitUntilRenderFinished:true
      });
      try {
        this.current(epoch);
        if (Number(await web.runJavaScript(ready)) !== 1) throw new Error('Layout changed');
        const info = await pixels.getImageInfo();
        const width = geometry.pixelWidth;
        const height = geometry.captureHeight * geometry.scale;
        if (info.size.width !== width || info.size.height !== height) {
          // ArkUI rounds vp to physical pixels before applying the snapshot scale.
          if (Math.abs(width - info.size.width) > 1 || Math.abs(height - info.size.height) > 1) throw new Error('Snapshot size');
          await pixels.scale(width/info.size.width,height/info.size.height);
          const actual = await pixels.getImageInfo();
          if (actual.size.width !== width || actual.size.height !== height) throw new Error('Snapshot size');
        }
        // ArkWeb can report layout ready while the native texture still contains a blank frame or the preceding strip.
        // The narrow guard band is sampled here and never written to the PNG.
        const sample = new Uint8Array(4);
        await pixels.readPixels({pixels:sample.buffer,offset:0,stride:4,
          region:{x:2*geometry.scale,y:(geometry.viewportHeight+2)*geometry.scale,size:{width:1,height:1}}});
        if (Math.abs(sample[0]-173)>2 || Math.abs(sample[1]-green)>2 || Math.abs(sample[2]-red)>2 || sample[3]!==255) {
          await pixels.release();
          continue;
        }
        // The marker is outside the card. Check the brand inside the first strip too.
        if (top === 0 && !await this.headerPainted(pixels,geometry)) {
          this.current(epoch);
          if (++blankFrames >= 3) throw new Error('Blank share header');
          await pixels.release();
          continue;
        }
        this.current(epoch);
        return pixels;
      } catch (e) { await pixels.release(); throw e as Error; }
    }
    throw new Error('准备图片超时，请返回后重试。');
  }
  private async headerPainted(pixels:image.PixelMap, geometry:ShareExportGeometry):Promise<boolean> {
    const width = 240 * geometry.scale;
    const height = Math.min(80,geometry.viewportHeight) * geometry.scale;
    const bgra = new Uint8Array(width * height * 4);
    await pixels.readPixels({pixels:bgra.buffer,offset:0,stride:width * 4,
      region:{x:0,y:0,size:{width:width,height:height}}});
    let visiblePixels = 0;
    for (let i = 0; i < bgra.length; i += 4) {
      if (bgra[i+3] >= 200 && Math.min(bgra[i],bgra[i+1],bgra[i+2]) < 200) {
        if (++visiblePixels >= 16) return true;
      }
    }
    return false;
  }
  private async generate(epoch:number):Promise<void> {
    if (!this.active || this.phase!=='generate' || this.epoch!==epoch || this.running===epoch) return;
    this.running = epoch;
    const web = this.web;
    let path = '';
    try {
      this.current(epoch);
      await web.runJavaScript('window.prepareCard('+JSON.stringify(this.title)+',[],'+JSON.stringify(this.language)+')');
      this.current(epoch);
      let imageBytes = 0;
      let textBytes = 0;
      const encoder = new util.TextEncoder();
      for (const row of this.chosen()) {
        const parts:ShareBlock[] = [];
        for (const b of row.blocks) {
          this.current(epoch);
          this.watchRender(epoch);
          let source = b.uri || '';
          if (b.source) {
            source = b.source.type === 'artifact' ? await this.loader(b.source,() => {}) :
              await this.loadInput?.(b.messageId || '',b.source) || '';
            if (!source) { throw new Error('图片读取失败，请重试'); }
          }
          if (source) {
            this.current(epoch);
            const encoded = await this.inlineImage(source);
            imageBytes += encoded.length;
            if (imageBytes > 32000000) { throw new Error('内容较长，请返回减少选择后重试。'); }
            parts.push({image:encoded});
          } else {
            let text = b.text;
            const ref = b.referenced?.contentRef;
            if (ref && b.referenced?.blockId && this.connection) {
              const get = historyRequest(this.connection);
              text = await shareReplyText(ref,this.session,b.messageId || '',b.referenced.blockId,2000000-textBytes,
                (path:string) => { this.current(epoch); return get(path); },(value:string) => encoder.encodeInto(value),
                replyDigest);
            } else if (ref) { throw new Error('完整正文尚未加载，请重试'); }
            textBytes += encoder.encodeInto(text || b.file || '').length;
            if (textBytes > 2000000) { throw new Error('内容较长，请返回减少选择后重试。'); }
            parts.push({text:text,file:b.file});
          }
        }
        const content:RenderRow = {user:row.user,blocks:parts};
        await this.sendPayload(web,JSON.stringify(content),() => this.current(epoch));
        this.current(epoch);
        await web.runJavaScript("window.appendCardRow(JSON.parse(window.cardParts.join('')));window.cardParts=[]");
      }
      this.current(epoch);
      this.stage = 1;
      this.watchRender(epoch);
      let height = 0;
      for (let i=0;i<100 && !height;i++) {
        await new Promise<void>(resolve => setTimeout(resolve,75));
        this.current(epoch);
        height = Number(await web.runJavaScript('window.cardHeight()'));
      }
      if (!height) throw new Error('准备图片超时，请返回后重试。');
      const geometry = new ShareExportGeometry(height);
      this.current(epoch);
      this.stage = 2;
      this.documentHeight = geometry.captureHeight;
      const dir = this.ctx().cacheDir+'/usage-shares';
      try { await fileIo.mkdir(dir,true); }
      catch (e) { if (!(await fileIo.stat(dir)).isDirectory()) throw e as Error; }
      await maintainActivityShares(this.ctx().cacheDir,true);
      this.current(epoch);
      path = dir+'/conversation-'+util.generateRandomUUID()+'.png';
      const file = await fileIo.open(path,fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
      try {
        await writeSharePng(file.fd,geometry,(top:number) => {
          this.current(epoch);
          this.watchRender(epoch);
          return this.captureStrip(epoch,geometry,top);
        });
      } finally { await fileIo.close(file); }
      this.current(epoch);
      protectCacheFile(path);
      this.pixelWidth = geometry.pixelWidth;
      this.pixelHeight = geometry.pixelHeight;
      this.output = path; path = ''; this.phase = 'preview';
      this.exportOperation?.success();
      this.exportOperation = undefined;
    } catch (e) {
      if (epoch === this.epoch) {
        this.exportOperation?.finish('failed');
        this.exportOperation = undefined;
        this.notice = /^[一-龥]/.test((e as Error).message) ? (e as Error).message : '图片生成失败，请返回后重试。'; }
    } finally {
      if (epoch===this.epoch) this.clearRenderTimeout();
      if (path) { try { await fileIo.unlink(path); } catch (_) { /* No file if creation itself failed. */ } }
    }
  }
  private async deliver():Promise<void> {
    if (!this.active || this.phase!=='preview' || !this.output || this.delivering || this.previewFailed) return;
    const epoch = this.epoch;
    const path = this.output;
    const valid = ():boolean => this.active && this.epoch===epoch && this.phase==='preview' && this.output===path;
    this.delivering = true;
    this.notice = '';
    const previous = this.handedOff;
    let opened = false;
    let dismissed = false;
    const finish = ():void => {
      if (!valid() || dismissed) return;
      dismissed = true;
      this.detachSheet?.();
      this.detachSheet = undefined;
      this.delivering = false;
    };
    try {
      this.current(epoch);
      if (!await fileIo.access(path)) throw new Error('Missing export');
      if (!valid()) return;
      this.current(epoch);
      const data = new systemShare.SharedData({utd:'general.png',uri:fileUri.getUriFromPath(path),title:this.tr('对话分享')});
      const controller = new systemShare.ShareController(data);
      this.detachSheet = observeSharePanel(controller, () => {
        if (valid()) this.getUIContext().getPromptAction().showToast({message:this.tr('操作成功')});
      }, finish);
      this.handedOff = true;
      opened = true;
      analytics.record('conversation_action',{operation:'open_share_sheet',page:'conversation_share',
        entry:this.desktopPreviews ? 'conversation' : 'cloud_conversation'});
      await controller.show(this.ctx(),{});
      if (!this.detachSheet) finish();
    } catch (_) {
      if (!valid() || dismissed) return;
      if (opened) this.handedOff = previous;
      this.notice = '请重新生成分享图后重试';
      finish();
    }
  }
  private act(action:string):void {
    // A queued tap from the previous button must never activate its replacement.
    if (!this.active || action!==this.phase) return;
    if (action==='generate') this.back();
    else if (action==='preview') this.deliver();
    else this.start();
  }
  private back():void {
    if (!this.active) return;
    if (this.phase === 'select') { this.deactivate(); this.close(); }
    else this.resetExport();
  }
  @Builder
  stageIcon(index:number) {
    Stack() {
      if (index < this.stage) {
        Image($r('app.media.device_check')).width(15).height(15).scale({x:1.05,y:1.05}).colorFilter(iconTint($r('app.color.history_success')))
      } else if (index === this.stage && this.notice) {
        Image($r('app.media.reply_alert_circle')).width(20).height(20).scale({x:1.05,y:1.05}).colorFilter(iconTint($r('app.color.drawer_failure')))
      } else if (index === this.stage) {
        ActivityIndicator({diameter:16})
      } else {
        Row().width(23).height(23).border({width:1,radius:11.5,color:$r('app.color.supporting_icon')})
      }
    }.width(24).height(24).borderRadius(12).accessibilityLevel('no-hide-descendants')
      .backgroundColor(index < this.stage ? $r('app.color.history_success_fill') : $r('app.color.share_step_fill'))
  }
  @Builder
  preparation() {
    Scroll() {
      Column() {
        Column() {
          Text(this.tr('正在生成长图')).fontSize(26).lineHeight(34).fontWeight(FontWeight.Bold)
          Text(this.tr('内容较长时，请稍等片刻。')).fontSize(14).lineHeight(20).fontColor($r('app.color.process_text')).margin({top:12})
          Column() {
            ForEach(['准备内容','正在排版','生成长图'],(label:string,index:number) => {
              Row({space:12}) {
                this.stageIcon(index)
                Text(this.tr(label)).fontSize(14).lineHeight(20).layoutWeight(1)
                Text(index < this.stage && this.language === 'en' ? 'Done' : this.tr(index < this.stage ? '已完成' :
                  index > this.stage ? '等待中' : this.notice ? '未完成' : '进行中'))
                  .fontSize(12.5).lineHeight(17).fontColor($r('app.color.process_text'))
              }.width('100%').padding({top:17,bottom:17}).accessibilityGroup(true)
              if (index < 2) { Divider().strokeWidth(0.5).color($r('app.color.share_navigation_border')) }
            })
          }.width('100%').margin({top:24}).padding({left:18,right:18,top:10,bottom:10}).borderRadius(18)
            .border({width:1,color:$r('app.color.share_navigation_border')}).backgroundColor($r('app.color.surface'))
          if (this.notice) {
            Text(this.tr(this.notice)).fontSize(14).lineHeight(20).fontColor($r('app.color.drawer_failure')).margin({top:16})
          }
        }.width('100%').constraintSize({maxWidth:540}).alignItems(HorizontalAlign.Start)
          .padding({left:22,right:22,top:32,bottom:32 + Math.min(64,this.preparationHeight*0.1)})
      }.width('100%').constraintSize({minHeight:this.preparationHeight}).justifyContent(FlexAlign.Center)
    }.width('100%').height('100%').scrollBar(BarState.Off).backgroundColor($r('app.color.home_canvas'))
      .onAreaChange((_from:Area,to:Area) => { this.preparationHeight = Number(to.height); })
  }
  @Builder
  sharePage() {
    Column() {
      Row() {
        if (this.phase === 'select') {
          Row() {
            Stack() {
              Stack() {
                if (this.allSelected()) {
                  Image($r('app.media.device_check')).width(17).height(17).scale({x:1.05,y:1.05}).colorFilter(iconTint($r('app.color.message_share_selection_check')))
                }
              }.width(24).height(24).borderRadius(12)
                .backgroundColor(this.allSelected() ? $r('app.color.cloud_accent') : Color.Transparent)
                .border({width:1,color:this.allSelected() ? $r('app.color.cloud_accent') : $r('app.color.supporting_icon'),radius:12})
            }.width(46)
            Text(this.tr('全选')).fontSize(16).lineHeight('24fp').layoutWeight(1)
              .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
          }.id('share-select-all').width(106).constraintSize({minHeight:48}).accessibilityGroup(true).accessibilityText(this.tr('全选'))
            .accessibilityRole(AccessibilityRoleType.CHECKBOX).accessibilityChecked(this.allSelected())
            .enabled(this.selectorReady && this.rows.some(row => row.eligible)).onClick(() => {
            const ids = this.rows.filter(row => row.eligible).map(row => row.id);
            this.selected = ids.every(id => this.selected.includes(id)) ? [] : ids;
          })
        } else {
          Row() { ProfileNavigationButton({label:this.tr('返回'),controlId:'share-back',action:() => this.back()}) }.width(60)
        }
        Text(this.phase === 'select' ? this.tr('已选 %@ 条').replace('%@',String(this.selected.length)) :
          this.tr(this.phase === 'preview' ? '分享预览' : '生成分享图'))
          .layoutWeight(1).textAlign(TextAlign.Center).fontSize(17).lineHeight('24fp').fontWeight(600)
          .maxLines(1).textOverflow({overflow:TextOverflow.Ellipsis})
        if (this.phase === 'select') {
          Row() {
            Button(this.tr('取消'),{stateEffect:false}).id('share-cancel').fontSize(16).fontColor($r('app.color.ink'))
              .constraintSize({minHeight:48,maxWidth:106}).backgroundColor(Color.Transparent)
              .onClick(() => { if (this.phase === 'select') this.back(); })
          }
            .width(106).justifyContent(FlexAlign.End)
        } else { Row().width(60) }
      }.width('100%').constraintSize({maxWidth:720,minHeight:56}).padding(navigationPadding())
      Divider().strokeWidth(0.5).color($r('app.color.share_navigation_border'))
      Stack() {
        Web({src:$rawfile('conversation-share/selection.html'),controller:this.selector})
          .id('conversation-share-selection').width('100%').height('100%').blockNetwork(true).javaScriptAccess(true)
          .zoomAccess(false).darkMode(this.dark ? WebDarkMode.On : WebDarkMode.Off).backgroundColor($r('app.color.home_canvas'))
          .javaScriptProxy({object:this.bridge,name:'selectionBridge',methodList:['toggle'],controller:this.selector})
          .onPageBegin(() => this.selectionLoading()).onPageEnd(() => this.prepareSelection())
          .visibility(this.phase === 'select' && !this.selectorFailed ? Visibility.Visible : Visibility.Hidden)
        if (this.phase === 'select' && !this.selectorReady) {
          if (this.selectorFailed) {
            ReadRetryRow({controlId:'share-selection-retry',label:this.tr('加载失败，点击重试'),
              retry:() => this.retrySelection()})
          } else { ActivityIndicator() }
        } else if (this.phase === 'generate') {
          this.preparation()
        } else if (this.phase === 'preview') {
          ShareImagePreview({path:this.output,label:this.tr('分享图片'),pixelWidth:this.pixelWidth,pixelHeight:this.pixelHeight,
            failed:(path:string) => {
              if (this.active && this.phase==='preview' && path===this.output) {
                this.previewFailed = true;
                this.notice = '请重新生成分享图后重试';
              }
            }})
        }
      }.width('100%').layoutWeight(1)
      Divider().strokeWidth(0.5).color($r('app.color.share_navigation_border'))
      if (this.notice && this.phase !== 'generate') {
        Text(this.tr(this.notice)).fontSize(14).fontColor($r('app.color.drawer_failure')).padding({left:20,right:20,top:8,bottom:8})
      }
      ForEach([this.phase],(action:string) => {
        Button({stateEffect:false}) {
          Row({space:8}) {
            if (action !== 'generate') {
              Image(action === 'preview' ? $r('app.media.device_share') : $r('app.media.message_photo')).width(22).height(22).scale({x:1.05,y:1.05})
                .colorFilter(iconTint($r('app.color.primary_action_text')))
            }
            Text(this.tr(action === 'preview' ? '分享' : action === 'generate' ? '取消生成' : '生成分享图'))
              .fontSize(15.5).lineHeight('22fp').fontWeight(600).fontColor($r('app.color.primary_action_text'))
          }
        }.id(action === 'preview' ? 'share-deliver' : 'share-generate')
          .accessibilityText(this.tr(action === 'preview' ? '分享' : action === 'generate' ? '取消生成' : '生成分享图'))
          .width('calc(100% - 44vp)').constraintSize({maxWidth:676,minHeight:52}).borderRadius(14)
          .backgroundColor($r('app.color.primary_action_surface'))
          .enabled(action === 'select' ? this.selectorReady && this.selected.length > 0 : !this.delivering && !this.previewFailed)
          .onClick(() => this.act(action))
          .margin({top:16,bottom:16})
      },(action:string)=>action)
    }.width('100%').height('100%').padding(this.coverPadding()).backgroundColor($r('app.color.home_canvas'))
      .onAreaChange((_old:Area,area:Area) => {
        this.coverTop = Number(area.globalPosition.y) || 0;
        this.coverLeft = Number(area.globalPosition.x) || 0;
        this.coverWidth = Number(area.width) || 0;
        this.coverHeight = Number(area.height) || 0;
      })
  }

  build() {
    Stack({alignContent:Alignment.TopStart}) {
      if (this.phase === 'generate' && !this.notice) {
        // A capture strip can be taller than the progress area. Keep it behind the entire opaque page, including the footer.
        ForEach([this.renderToken],(token:number) => {
          Web({src:$rawfile('conversation-share/index.html'),controller:this.web,renderMode:RenderMode.SYNC_RENDER})
            .id('conversation-share-document').position({x:0,y:0}).width(540).height(this.documentHeight)
            .hitTestBehavior(HitTestMode.None).focusable(false).accessibilityLevel('no-hide-descendants')
            .blockNetwork(true).javaScriptAccess(true).onPageEnd(() => this.generate(token))
        },(token:number)=>String(token))
      }
      this.sharePage()
    }.width('100%').height('100%')
  }
}
