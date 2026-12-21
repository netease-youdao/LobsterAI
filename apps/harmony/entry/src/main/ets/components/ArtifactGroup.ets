import { playTapFeedback } from './CopyFeedback';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';
import { Artifact, ArtifactLoader, ArtifactResolver, fileGroups, FileGroups } from '../model/Artifacts';
import { ArtifactCard } from './ArtifactCard';

@Component
export struct ArtifactGroup {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(label:string):string { return interfaceText(label,this.language); }
  private itemsKey:string = '';
  private imagesKey:string = '';
  @Prop cloud:boolean = false;
  @Prop thumbnailsEnabled:boolean = true;
  @Prop @Watch('group') files: Artifact[] = [];
  @Prop @Watch('group') reply: string = '';
  resolveFile?:ArtifactResolver;
  beginPresentation?:()=>()=>boolean;
  loader: ArtifactLoader = async () => { throw new Error('offline'); };
  @State groups: FileGroups = { primary: [], process: [], images: [] };
  @State more: boolean = false;
  @State process: boolean = false;
  @State images: boolean = false;
  aboutToAppear(): void { this.group(); }
  private group(): void {
    const groups = fileGroups(this.files,this.reply);
    const itemsKey = JSON.stringify(this.files);
    const imagesKey = JSON.stringify(groups.images);
    if (this.itemsKey !== itemsKey) { this.more = false; this.process = false; }
    if (this.imagesKey !== imagesKey) this.images = false;
    this.itemsKey = itemsKey;
    this.imagesKey = imagesKey;
    this.groups = groups;
  }
  private fileKey(f: Artifact): string { return JSON.stringify(f); }
  build() {
    Column({ space: 8 }) {
      if (this.groups.images.length === 1) {
        ForEach(this.groups.images,(f:Artifact) => {
          ArtifactCard({cloud:this.cloud,file:f,resolveFile:this.resolveFile,loader:this.loader,
            thumbnailsEnabled:this.thumbnailsEnabled,beginPresentation:this.beginPresentation})
        },(f:Artifact) => this.fileKey(f))
      }
      else if (this.groups.images.length > 1) {
        GridRow({ columns: 2, gutter: 8 }) {
          ForEach(this.groups.images.slice(0,this.images ? this.groups.images.length : 4),(f: Artifact, i: number) => {
            GridCol() {
              Stack() {
                ArtifactCard({cloud:this.cloud, file: f, resolveFile:this.resolveFile,loader: this.loader, tile: true,
                  thumbnailsEnabled:this.thumbnailsEnabled,beginPresentation:this.beginPresentation })
                if (i === 3 && !this.images && this.groups.images.length > 4) {
                  Button('+' + (this.groups.images.length - 4),{type:ButtonType.Normal,stateEffect:false}).width('100%').height('100%')
                    .backgroundColor('#73000000').borderRadius(12).fontColor(Color.White).fontSize(20).fontWeight(600)
                    .onClick(() => { playTapFeedback('primary'); this.images = true; })
                }
              }.width('100%').aspectRatio(1).clip(true)
            }
          }, (f: Artifact) => this.fileKey(f))
        }.width('100%').constraintSize({ maxWidth: 360 })
      }
      ForEach(this.groups.primary.slice(0,this.more ? this.groups.primary.length : 3),(f: Artifact) => {
        ArtifactCard({cloud:this.cloud, file: f, resolveFile:this.resolveFile,loader: this.loader,beginPresentation:this.beginPresentation })
      }, (f: Artifact) => this.fileKey(f))
      if (this.groups.primary.length > 3) {
        Row({space:4}) {
          Text(this.more ? this.tr('收起') : this.tr('展开其余 %d 个文件').replace('%d',String(this.groups.primary.length-3)))
            .fontSize(12.5).fontColor($r('app.color.secondary'))
          Image($r('app.media.profile_disclosure')).width(11).height(11).rotate({angle:this.more ? -90 : 90}).colorFilter(iconTint($r('app.color.secondary')))
        }.accessibilityGroup(true).padding({left:8,right:8,top:6,bottom:6}).onClick(() => { playTapFeedback(); this.more = !this.more; })
      }
      if (this.groups.process.length) {
        Row({space:5}) {
          Image($r('app.media.profile_disclosure')).width(10.5).height(10.5).rotate({angle:this.process ? 90 : 0}).colorFilter(iconTint($r('app.color.secondary')))
          Text(this.groups.process.length === 1 ? this.tr('过程文件（1 个）') : this.tr('过程文件（%d 个）').replace('%d',String(this.groups.process.length)))
            .fontSize(12.5).fontColor($r('app.color.secondary'))
        }.accessibilityGroup(true).padding({top:4,bottom:4}).onClick(() => { playTapFeedback(); this.process = !this.process; })
      }
      if (this.process) {
        ForEach(this.groups.process,(f: Artifact) => { ArtifactCard({cloud:this.cloud, file: f, resolveFile:this.resolveFile,loader: this.loader, compact: true,beginPresentation:this.beginPresentation }) }, (f: Artifact) => this.fileKey(f))
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 4 })
  }
}
