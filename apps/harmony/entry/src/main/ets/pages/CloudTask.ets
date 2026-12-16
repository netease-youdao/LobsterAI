import { router } from '@kit.ArkUI';
import { CloudDetailContent, CloudTaskParams } from '../components/CloudDetailContent';

@Entry
@Component
struct CloudTask {
  private task:CloudTaskParams = router.getParams() as CloudTaskParams;
  @State hostVisible:boolean = true;
  private handleDetailBack:()=>boolean = () => false;
  onPageShow():void { this.hostVisible = true; }
  onPageHide():void { this.hostVisible = false; }
  onBackPress():boolean { return this.handleDetailBack(); }
  build() {
    Stack() {
      CloudDetailContent({task:this.task,hostVisible:this.hostVisible,onExit:() => router.back(),
        registerBack:(fn:()=>boolean) => { this.handleDetailBack = fn; }})
    }.width('100%').height('100%')
  }
}
