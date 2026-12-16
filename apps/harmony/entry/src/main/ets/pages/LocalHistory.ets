import { tapOutsideEditors } from '../model/KeyboardDismiss';
import { appendMessage } from '../model/LocalConversation';

PersistentStorage.persistProp('localConversationV1', '[]');

@Preview
@Component
struct LocalHistory {
  @StorageLink('localConversationV1') saved: string = '[]';
  @State messages: string[] = [];
  @State draft: string = '';
  private focused:boolean = false;
  private field:TextInputController = new TextInputController();

  aboutToAppear(): void {
    this.messages = JSON.parse(this.saved) as string[];
  }

  private saveMessage(): void {
    const next = appendMessage(this.messages, this.draft);
    if (next.length === this.messages.length) {
      return;
    }
    this.messages = next;
    this.saved = JSON.stringify(next);
    this.draft = '';
  }

  build() {
    Column({ space: 12 }) {
      Text('本地会话').fontSize(26).fontWeight(FontWeight.Bold)
      Text('消息仅保存在本机。').fontSize(16)
      List({ space: 10 }) {
        ForEach(this.messages, (message: string, index: number) => {
          ListItem() {
            Text(message).width('100%').padding(12)
          }
        }, (message: string, index: number) => index.toString())
      }.layoutWeight(1).width('100%')
      TextInput({ placeholder: '输入消息', text: this.draft,controller:this.field }).id('local-history-input')
        .onFocus(() => { this.focused = true; }).onBlur(() => { this.focused = false; })
        .accessibilityText('消息内容')
        .onChange((value: string) => { this.draft = value; })
        .onSubmit(() => { this.saveMessage(); })
      Button('保存到本机',{stateEffect:false}).id('local-history-save').width('100%').height(48)
        .enabled(this.draft.trim().length > 0)
        .onClick(() => { this.saveMessage(); })
    }.alignItems(HorizontalAlign.Start).width('100%').height('100%').padding(20)
      .parallelGesture(TapGesture().onAction(event => {
        if (this.focused && tapOutsideEditors(this.getUIContext(),event,['local-history-input','local-history-save'])) {
          this.field.stopEditing();
          this.getUIContext().getFocusController().clearFocus();
        }
      }))
  }
}
