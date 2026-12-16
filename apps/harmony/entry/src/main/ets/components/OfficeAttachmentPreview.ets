import { ActivityIndicator } from './ActivityIndicator';
import { util } from '@kit.ArkTS';
import { webview } from '@kit.ArkWeb';
import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { openOffice } from '../model/WebsiteArchive';

@Component
export struct OfficeAttachmentPreview {
  @StorageProp('avatarDarkMode') dark:boolean = false;
  path:string = '';
  csv:boolean = false;
  onFailure:() => void = () => {};
  onWarning:() => void = () => {};
  @State loaded:boolean = false;
  private controller:webview.WebviewController = new webview.WebviewController();
  private active:boolean = false;
  private started:boolean = false;
  private remainingPixels:number = 24 * 1024 * 1024;
  aboutToAppear():void { this.active = true; }
  aboutToDisappear():void { this.active = false; }

  // Only the packaged reader executes. Document and CSV data are passed as strings,
  // never navigated to, inserted as HTML, or exposed through an ArkTS bridge.
  private async transfer(name:string,data:string):Promise<void> {
    for (let start=0; start<data.length; start+=32768) {
      if (!this.active) return;
      await this.controller.runJavaScript('chunks.push('+JSON.stringify(data.slice(start,start+32768))+')');
    }
    if (this.active) await this.controller.runJavaScript('storePart('+JSON.stringify(name)+')');
  }
  private async readableImage(data:ArrayBuffer,mime:string):Promise<boolean> {
    // ZIP byte limits do not bound the cost of decoded images. Validate the
    // actual codec and dimensions before handing data to ArkWeb.
    try {
      const source = image.createImageSource(data);
      try {
        const info = await source.getImageInfo();
        const pixels = info.size.width * info.size.height;
        if (info.mimeType !== mime || pixels <= 0 || pixels > 12 * 1024 * 1024 || pixels > this.remainingPixels) return false;
        if (await source.getFrameCount() !== 1) return false;
        this.remainingPixels -= pixels;
        return true;
      } finally { await source.release(); }
    } catch (_) { return false; }
  }
  private async render():Promise<void> {
    if (this.started || !this.active) return;
    this.started = true;
    if (this.csv) {
      const size = (await fileIo.stat(this.path)).size;
      if (!size || size > 8 * 1024 * 1024) throw new Error('Use plain text');
      const file = await fileIo.open(this.path,fileIo.OpenMode.READ_ONLY);
      const bytes = new Uint8Array(size);
      try {
        if (await fileIo.read(file.fd,bytes.buffer as ArrayBuffer) !== size) throw new Error('Truncated CSV');
      } finally { await fileIo.close(file); }
      const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' :
        bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
      await this.transfer('csv',util.TextDecoder.create(encoding).decodeToString(bytes));
    } else {
      const files = await openOffice(this.path);
      const encoder = new util.Base64Helper();
      const decoder = util.TextDecoder.create('utf-8',{fatal:true});
      for (const name of files.keys()) {
        if (!this.active) return;
        const part = files.get(name)!;
        files.delete(name);
        if (part.mime !== 'application/xml' && !(await this.readableImage(part.bytes,part.mime))) {
          if (this.active) this.onWarning();
          continue;
        }
        const bytes = new Uint8Array(part.bytes);
        const data = part.mime === 'application/xml' ? decoder.decodeToString(bytes) :
          'data:'+part.mime+';base64,'+encoder.encodeToStringSync(bytes);
        await this.transfer(name,data);
      }
    }
    if (!this.active) return;
    const result = Number(await this.controller.runJavaScript('render()'));
    if (!this.active) return;
    if (result === 2) this.onWarning();
    else if (result !== 1) throw new Error('Unsupported document');
    this.loaded = true;
  }

  build() {
    Stack() {
      Web({src:$rawfile('chat/office.html'),controller:this.controller})
        .width('100%').height('100%').blockNetwork(true).fileAccess(false)
        .domStorageAccess(false).darkMode(this.dark ? WebDarkMode.On : WebDarkMode.Off)
        .onPageEnd(() => { this.render().catch(() => { if (this.active) this.onFailure(); }); })
        .onRenderExited(() => { if (this.active) this.onFailure(); })
      if (!this.loaded) { ActivityIndicator() }
    }.width('100%').height('100%')
  }
}
