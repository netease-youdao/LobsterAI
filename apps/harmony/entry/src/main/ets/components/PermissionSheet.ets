import { iconTint } from './IconTint';
import { SheetIconButton, sheetHandle } from './SheetIconButton';
import { playTapFeedback } from './CopyFeedback';
import { interfaceText } from '../model/InterfaceText';
import { permissionValues, permissionNames } from '../model/SessionPermission';

@Component
export struct PermissionSheet {
  @StorageProp('appLanguage') language:string = 'zh-Hans';
  @Prop creating:boolean = false;
  @Prop selected:string = '';
  @Prop viewport:number = 720;
  @State private confirming:boolean = false;
  close:() => void = () => {};
  choose:(value:string) => void = () => {};

  private tr(text:string):string { return interfaceText(text,this.language); }

  private select(index:number):void {
    playTapFeedback();
    const value = permissionValues[index];
    if (value === this.selected) this.close();
    else if (value === 'danger-full-access') this.confirming = true;
    else this.choose(value);
  }

  @Builder
  private labels(title:string,detail:string) {
    Column({space:5}) {
      Text(this.tr(title)).width('100%').fontSize(16).fontColor($r('app.color.ink'))
      Text(this.tr(detail)).width('100%').fontSize(14).lineHeight('20fp').fontColor($r('app.color.secondary'))
    }.layoutWeight(1)
  }

  @Builder
  private option(index:number,icon:Resource,detail:string) {
    Button({type:ButtonType.Normal}) {
      Row({space:10}) {
        Image(icon).width(22).height(22).objectFit(ImageFit.Contain)
          .colorFilter(iconTint(index === 2 ? $r('app.color.history_warning') : $r('app.color.ink')))
        this.labels(permissionNames[index],detail)
        if (this.selected === permissionValues[index]) {
          Image($r('app.media.permission_check')).width(20).height(20).colorFilter(iconTint($r('app.color.ink')))
        }
      }.width('100%').alignItems(VerticalAlign.Top).padding({left:12,right:12,top:14,bottom:14})
    }.width('100%').padding(0).borderRadius(0).id('permission-'+permissionValues[index])
      .backgroundColor(Color.Transparent)
      .accessibilityText(this.tr(permissionNames[index])+' '+this.tr(detail))
      .accessibilitySelected(this.selected === permissionValues[index]).onClick(() => this.select(index))
  }

  @Builder
  private risk(icon:Resource,title:string,detail:string) {
    Row({space:12}) {
      Image(icon).width(22).height(22).colorFilter(iconTint($r('app.color.ink')))
      this.labels(title,detail)
    }.width('100%').alignItems(VerticalAlign.Top)
  }

  build() {
    Column() {
      sheetHandle(14)
      Stack() {
        Text(this.tr(this.confirming ? '确认启用完全权限？' : '权限模式'))
          .fontSize(17).fontWeight(600).fontColor($r('app.color.ink')).padding({left:44,right:44}).textAlign(TextAlign.Center)
        Row() {
          SheetIconButton({label:this.tr('关闭'),controlId:'permission-close',action:() => this.close()})
        }.width('100%')
      }.width('100%').constraintSize({minHeight:48})
      Scroll() {
        if (this.confirming) {
          Column({space:14}) {
            Text(this.tr('启用完全权限后，智能体将在未经逐项确认的情况下，在此计算机上直接执行命令、访问网络以及创建和编辑文件。这包括但不限于：')).width('100%').fontSize(15).lineHeight('22fp').fontColor($r('app.color.ink'))
            this.risk($r('app.media.permission_folder'),'文件和文件夹','读取、创建、修改、上传或删除此计算机上任意位置的文件')
            this.risk($r('app.media.permission_command_line'),'终端命令','运行命令、安装软件和更改系统设置')
            this.risk($r('app.media.permission_globe_alt'),'互联网和已连接的应用','访问网站、发送数据并使用已启用的技能或插件')
            Text(this.tr('这会带来敏感数据丢失或泄露、提示注入等风险。仅建议在你信任当前任务时使用，随时可在权限模式中切回。')).width('100%').fontSize(14).lineHeight('20fp')
              .fontColor($r('app.color.closure_danger')).padding(12).borderRadius(14).backgroundColor($r('app.color.closure_danger_fill'))
          }.width('100%').padding({left:14,right:14,top:8})
        } else {
          Column() {
            if (this.creating) {
              Row({space:10}) {
                Image($r('app.media.permission_shield_check')).width(22).height(22).colorFilter(iconTint($r('app.color.ink')))
                Text(this.tr('跟随桌面')).layoutWeight(1).fontSize(16).fontColor($r('app.color.ink'))
                if (!this.selected) {
                  Image($r('app.media.permission_check')).width(20).height(20).colorFilter(iconTint($r('app.color.ink')))
                }
              }.width('100%').height(52).padding({left:12,right:12}).accessibilitySelected(!this.selected)
                .onClick(() => { playTapFeedback(); this.choose(''); })
              Divider().strokeWidth(1).margin({left:12,right:12})
            }
            this.option(0,$r('app.media.permission_eye'),'仅读取和分析内容，不直接修改文件；涉及写入或命令时需确认')
            Divider().strokeWidth(1).margin({left:12,right:12})
            this.option(1,$r('app.media.permission_shield_check'),'工作区内自动读写和执行常规命令；越界或敏感操作时再确认')
            Divider().strokeWidth(1).margin({left:12,right:12})
            this.option(2,$r('app.media.permission_shield_exclamation'),'自动执行所有操作，不再反复弹窗确认（仅建议在信任任务时开启）')
          }.width('100%')
        }
      }.width('100%').constraintSize({maxHeight:Math.max(100,this.viewport-(this.confirming ? 210 : 150))})
      if (this.confirming) {
        Row({space:12}) {
          Button(this.tr('取消')).layoutWeight(1).height(48).fontSize(16).fontWeight(600)
            .fontColor($r('app.color.ink')).backgroundColor($r('app.color.modal_button_surface'))
            .id('permission-cancel').onClick(() => { this.confirming = false; })
          Button(this.tr('启用完全权限')).layoutWeight(1).height(48).fontSize(16).fontWeight(600)
            .fontColor($r('app.color.surface')).backgroundColor($r('app.color.closure_danger'))
            .id('permission-enable').onClick(() => this.choose('danger-full-access'))
        }.width('100%').padding({left:8,right:8,top:12})
      }
    }.width('100%').padding({left:8,right:8,bottom:24})
  }
}
