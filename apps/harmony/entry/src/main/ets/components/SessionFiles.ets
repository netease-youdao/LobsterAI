import { SheetIconButton } from './SheetIconButton';
import { playTapFeedback } from './CopyFeedback';
import { iconTint } from './IconTint';
import { interfaceText } from '../model/InterfaceText';
import { Artifact, ArtifactLoader } from '../model/Artifacts';
import { ArtifactHistory } from '../model/ArtifactHistory';
import { ArtifactPages, ReadArtifactPage, localArtifactPages } from '../model/ArtifactPages';
import { ArtifactCard } from './ArtifactCard';
import { ActivityIndicator, refreshIndicator } from './ActivityIndicator';
import { ReadRetryRow } from './ReadStateContent';

@Component
struct VersionedFile {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(label:string):string { return interfaceText(label,this.language); }
  @Prop history: ArtifactHistory;
  loader: ArtifactLoader = async () => { throw new Error('No artifact source'); };
  @Prop selected: string = '';
  choose: (version: string) => void = () => {};
  beginPresentation?:()=>()=>boolean;
  @State expanded: boolean = false;

  private currentFile(): Artifact {
    return this.history.versions.find((f: Artifact) => f.artifactVersion === this.selected) ?? (this.selected ?
      {artifactId:this.history.id,artifactVersion:this.selected,name:this.history.versions[0].name,availability:'missing',referenceMode:'pinned'} : this.history.versions[0]);
  }

  build() {
    Column({space:4}) {
      // Recreate the card on version changes, including its preview cover, pending work and cached path.
      ForEach([this.currentFile()], (f: Artifact) => {
        ArtifactCard({file:f, loader:this.loader, listRow:true,beginPresentation:this.beginPresentation})
      }, (f: Artifact) => JSON.stringify([this.history.id,f]))
      if (this.history.versions.length > 1 || this.selected && this.selected !== this.history.versions[0].artifactVersion) {
        Button(this.tr('历史版本 · v%s').replace('%s',this.currentFile().artifactVersion ?? ''),{stateEffect:false}).id('artifact-history-' + this.history.id)
          .fontSize(13).fontColor($r('app.color.secondary')).backgroundColor(Color.Transparent)
          .onClick(() => { playTapFeedback(); this.expanded = !this.expanded; })
        if (this.expanded) {
          ForEach(this.history.versions, (f: Artifact, i: number) => {
            Button({type:ButtonType.Normal,stateEffect:false}) {
              Row() {
                Text('v' + f.artifactVersion + (i === 0 ? this.tr('（最新）') : '')).fontSize(14).layoutWeight(1)
                if (this.currentFile().artifactVersion === f.artifactVersion) { Text(this.tr('已选中')).fontSize(13) }
              }.padding({left:16,right:16})
            }.width('100%').height(44).id('choose-version-' + f.artifactVersion).backgroundColor($r('app.color.surface'))
              .onClick(() => { if (this.currentFile().artifactVersion !== f.artifactVersion) playTapFeedback(); this.expanded = false; this.choose(f.artifactVersion!); })
          }, (f: Artifact) => f.artifactVersion!)
        }
      }
    }.alignItems(HorizontalAlign.Start).width('100%')
  }
}

@Component
export struct SessionFiles {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  private tr(label:string):string { return interfaceText(label,this.language); }
  readPage: ReadArtifactPage = localArtifactPages(() => []);
  @State busyFile:string = '';
  @State rows: ArtifactHistory[] = [];
  @State busy: boolean = false;
  @State refreshing: boolean = false;
  @State error: string = '';
  @State refreshError: boolean = false;
  @State more: boolean = false;
  @State selected: Map<string,string> = new Map<string,string>();
  remember: (id: string, version: string) => void = () => {};
  pages: ArtifactPages = new ArtifactPages();
  @Prop localVersions:boolean = false;
  @Prop @Watch('filesChanged') revision:number = 0;
  private pendingRefresh:boolean = false;
  private filesChanged():void {
    if (this.pages.busy) this.pendingRefresh = true;
    else this.refresh();
  }
  private sync(): void {
    this.rows = this.pages.rows;
    this.busy = this.pages.busy;
    this.error = this.pages.error;
    this.refreshError = this.pages.refreshError;
    this.more = this.pages.more;
    if (!this.busy) {
      this.refreshing = false;
      if (this.pendingRefresh) { this.pendingRefresh = false; this.refresh(); }
    }
  }
  private refresh(): void { this.pages.load('refresh',this.readPage,() => this.sync()); }
  aboutToAppear(): void { this.refresh(); }
  aboutToDisappear(): void { this.pages.dispose(); }

  loader: ArtifactLoader = async () => { throw new Error('No artifact source'); };
  close: () => void = () => {};


  @Builder
  retryNotice() {
    Column({space:6}) {
      Text(this.tr(this.error)).fontSize(16).lineHeight('24fp').textAlign(TextAlign.Center).fontColor($r('app.color.login_error'))
      ReadRetryRow({label:this.tr('重试'),controlId:'files-retry',retryEnabled:!this.busy,
        retry:() => this.pages.retry(this.readPage,() => this.sync())})
    }.width('100%').padding({top:8,bottom:8})
  }

  build() {
    Column() {
      Row() {
        Text(this.tr('产物')).layoutWeight(1).fontSize(22).lineHeight('29fp').fontWeight(600)
        SheetIconButton({controlId:'files-close',label:this.tr('关闭'),action:this.close})
      }.width('100%').constraintSize({minHeight:64}).padding({left:20,right:12})
      if (this.error && this.refreshError) { this.retryNotice() }
      Refresh({refreshing:$$this.refreshing,builder:refreshIndicator}) {
        List({space:12}) {
          ForEach(this.rows, (row: ArtifactHistory) => {
            ListItem() {
              if (!this.localVersions) {
                ArtifactCard({file:row.versions[0],loader:this.loader,listRow:true,artifactList:true,
                  beginPresentation:() => this.pages.presentation(row),
                  otherTransfer:!!this.busyFile && this.busyFile !== row.id,transferChanged:(active:boolean) => {
                    if (active) this.busyFile = row.id;
                    else if (this.busyFile === row.id) this.busyFile = '';
                  }})
              } else {
                VersionedFile({history:row, selected:this.selected.get(row.id) ?? '', loader:this.loader,
                  beginPresentation:() => this.pages.presentation(row),
                  choose:(version: string) => {
                    const next = new Map<string,string>(this.selected); next.set(row.id,version); this.selected = next;
                    this.remember(row.id,version);
                  }})
              }
            }
          }, (row: ArtifactHistory) => JSON.stringify([row,this.selected.get(row.id)]))
          if (!this.rows.length && !this.busy && !this.error && !this.more) {
            ListItem() { Text(this.tr('暂无产物')).width('100%').height('100%').textAlign(TextAlign.Center).fontColor($r('app.color.secondary')) }
          }
          if (this.busy) {
            ListItem() {
              Column({space:8}) {
                ActivityIndicator()
                if (!this.rows.length) { Text(this.tr('正在加载…')).fontSize(14).fontColor($r('app.color.secondary')) }
              }.width('100%').padding({top:this.rows.length ? 10 : 40,bottom:10})
            }
          } else if (this.error && !this.refreshError) {
            ListItem() { this.retryNotice() }
          } else if (!this.error && this.more) {
            ListItem() {
              Row() { Button(this.tr('加载更多'),{stateEffect:false}).fontSize(16).fontColor($r('app.color.history_active')).constraintSize({minHeight:48})
                .backgroundColor(Color.Transparent).id('files-more').onClick(() => { this.pages.load('more',this.readPage,() => this.sync()); }) }
                .width('100%').justifyContent(FlexAlign.Center)
            }
          }
        }.width('100%').height('100%').padding({left:16,right:16,bottom:12})
      }.width('100%').layoutWeight(1).onRefreshing(() => this.refresh())
    }.width('100%').height('100%').id('session-files-panel')
  }
}
