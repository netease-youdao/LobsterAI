import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { avatarColors, AvatarColors } from '../model/AgentAvatarPalette';
import { image } from '@kit.ImageKit';
import { expertAvatars } from '../model/ExpertAvatarStore';
import { expertImageRef } from '../model/ExpertAvatarCatalog';
interface AvatarStyle { glyph:Resource; light:string; dark:string }
const variants:Record<string,AvatarStyle> = {
  'artboard': { glyph:$r('app.media.agent_avatar_artboard'), light:'#F79CF7', dark:'#8C1D8C' },
  'books': { glyph:$r('app.media.agent_avatar_books'), light:'#9C9CF7', dark:'#1D1D8C' },
  'brain': { glyph:$r('app.media.agent_avatar_brain'), light:'#C99CF7', dark:'#541D8C' },
  'briefcase': { glyph:$r('app.media.agent_avatar_briefcase'), light:'#9CBAF7', dark:'#1D428C' },
  'code': { glyph:$r('app.media.agent_avatar_code'), light:'#9CB9F7', dark:'#1D408C' },
  'creation': { glyph:$r('app.media.agent_avatar_creation'), light:'#F79CC9', dark:'#8C1D54' },
  'data': { glyph:$r('app.media.agent_avatar_data'), light:'#9CD6F7', dark:'#1D648C' },
  'diagnosis': { glyph:$r('app.media.agent_avatar_diagnosis'), light:'#9CF7DE', dark:'#187359' },
  'document': { glyph:$r('app.media.agent_avatar_document'), light:'#9CC0F7', dark:'#1D498C' },
  'entertainment': { glyph:$r('app.media.agent_avatar_entertainment'), light:'#D39CF7', dark:'#601D8C' },
  'experiment': { glyph:$r('app.media.agent_avatar_experiment'), light:'#9CF7A9', dark:'#187525' },
  'fitness': { glyph:$r('app.media.agent_avatar_fitness'), light:'#F7BF9C', dark:'#8C481D' },
  'folder': { glyph:$r('app.media.agent_avatar_folder'), light:'#F7DE9C', dark:'#7D621A' },
  'graduation-cap': { glyph:$r('app.media.agent_avatar_graduation_cap'), light:'#9CAFF7', dark:'#1D348C' },
  'headphones': { glyph:$r('app.media.agent_avatar_headphones'), light:'#B59CF7', dark:'#3B1D8C' },
  'heart': { glyph:$r('app.media.agent_avatar_heart'), light:'#F79CAB', dark:'#8C1D2F' },
  'inspiration': { glyph:$r('app.media.agent_avatar_inspiration'), light:'#F7E49C', dark:'#796519' },
  'lightning': { glyph:$r('app.media.agent_avatar_lightning'), light:'#F7D69C', dark:'#865F1C' },
  'lobster': { glyph:$r('app.media.agent_avatar_lobster'), light:'#F7B29C', dark:'#8C371D' },
  'meditation': { glyph:$r('app.media.agent_avatar_meditation'), light:'#BA9CF7', dark:'#421D8C' },
  'music': { glyph:$r('app.media.agent_avatar_music'), light:'#D79CF7', dark:'#641D8C' },
  'pet': { glyph:$r('app.media.agent_avatar_pet'), light:'#F7CC9C', dark:'#8C571D' },
  'potted-plant': { glyph:$r('app.media.agent_avatar_potted_plant'), light:'#CEF79C', dark:'#487117' },
  'repair': { glyph:$r('app.media.agent_avatar_repair'), light:'#9CDEF7', dark:'#1D6D8C' },
  'scales': { glyph:$r('app.media.agent_avatar_scales'), light:'#F7E09C', dark:'#7B6219' },
  'shopping-cart': { glyph:$r('app.media.agent_avatar_shopping_cart'), light:'#F7B89C', dark:'#8C3F1D' },
  'tag': { glyph:$r('app.media.agent_avatar_tag'), light:'#F7D69C', dark:'#865F1C' },
  'translation': { glyph:$r('app.media.agent_avatar_translation'), light:'#9CF7E9', dark:'#187365' },
  'translation-alt': { glyph:$r('app.media.agent_avatar_translation_alt'), light:'#9CF1F7', dark:'#197177' },
  'travel': { glyph:$r('app.media.agent_avatar_travel'), light:'#9CCDF7', dark:'#1D588C' }
};
const emojiUnit = '[\\u{1F000}-\\u{1FAFF}\\u2190-\\u23FF\\u2600-\\u27BF\\u2B00-\\u2BFF©®〰〽㊗㊙][\\uFE0E\\uFE0F]?[\\u{1F3FB}-\\u{1F3FF}]?';
const emoji = new RegExp('^(?:[0-9#*]\\uFE0F?\\u20E3|[\\u{1F1E6}-\\u{1F1FF}]{2}|'+emojiUnit+'(?:\\u200D'+emojiUnit+')*(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?)$','u');

@Component
export struct AgentAvatar {
  @Prop @Watch('refreshExpert') icon:string = '';
  @Prop @Watch('refreshExpert') main:boolean = false;
  @Prop diameter:number = 28;
  @StorageProp('expertAvatarRevision') @Watch('refreshExpert') catalogRevision:number = 0;
  @StorageProp('testEnvironment') @Watch('refreshExpert') testMode:boolean = false;
  @StorageProp('avatarDarkMode') night:boolean = false;
  @State expertImage?:image.PixelMap = undefined;
  private request:number = 0;
  private showing:string = '';
  private mounted:boolean = false;
  private foreground = ():void => {
    if (this.showing) this.refreshExpert();
  };

  aboutToAppear():void {
    this.mounted = true;
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    ctx?.getApplicationContext().eventHub.on('lobsterForeground',this.foreground);
    this.refreshExpert();
  }

  aboutToDisappear():void {
    this.mounted = false;
    this.request++;
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    ctx?.getApplicationContext().eventHub.off('lobsterForeground',this.foreground);
  }

  private async refreshExpert():Promise<void> {
    if (!this.mounted) return;
    const request = ++this.request;
    const key = !this.main && expertImageRef(this.icon) ? this.icon : '';
    const identity = key ? (this.testMode ? 'test/' : 'prod/') + key : '';
    if (identity !== this.showing) {
      this.showing = identity;
      this.expertImage = undefined;
    }
    const ctx = this.getUIContext().getHostContext();
    if (!ctx || !key) return;
    const store = expertAvatars(ctx.cacheDir);
    if (!store.hasImageUrl(key)) this.expertImage = undefined;
    const bitmap = await store.load(key);
    if (this.request !== request) return;
    if (!store.hasImageUrl(key)) this.expertImage = undefined;
    else if (bitmap) this.expertImage = bitmap;
  }

  private isEmoji():boolean {
    const value = this.icon.trim();
    return value.length <= 128 && emoji.test(value) && new util.TextEncoder().encodeInto(value).byteLength <= 128;
  }

  private variant():AvatarStyle {
    const match = /^agent-avatar-svg[:_]([a-z-]+)$/.exec(this.icon.trim());
    return (match && Object.keys(variants).includes(match[1]) ? variants[match[1]] : variants.lobster);
  }
  private palette():AvatarColors {
    const variant = this.variant();
    return avatarColors(variant.light,variant.dark,this.main,this.isEmoji(),this.night);
  }

  @Builder
  localAvatar(colors:AvatarColors) {
    Stack() {
      // Leave room inside the circle for the tinted rim, including the top arc.
      Stack() {
        Stack().width('100%').height('100%').borderRadius(this.diameter/2)
          .radialGradient({center:['50%','50%'],radius:this.diameter*.48,colors:[[colors.glow,0],[colors.glowEnd,1]]})
        if (this.isEmoji()) {
          Text(this.icon.trim()).fontSize(this.diameter*.60).lineHeight(this.diameter*.60).maxLines(1)
        } else {
          Stack() {
            Image(this.main && this.variant() === variants.lobster ? $r('app.media.agent_main_lobster') : this.variant().glyph)
              .width('100%').height('100%')
            Stack().width('100%').height('100%')
              .linearGradient({direction:GradientDirection.Bottom,colors:[[colors.glyphTop,0],[colors.glyphBottom,1]]})
              .blendMode(BlendMode.SRC_IN)
          }.width(this.diameter*.67).height(this.diameter*.67).blendMode(BlendMode.SRC_OVER,BlendApplyType.OFFSCREEN)
        }
      }.width(this.diameter-1.5).height(this.diameter-1.5).borderRadius((this.diameter-1.5)/2).clip(true)
        .linearGradient({direction:GradientDirection.RightBottom,colors:[[colors.surfaceTop,0],[colors.surfaceBottom,1]]})
    }.width(this.diameter).height(this.diameter).borderRadius(this.diameter/2)
      .backgroundColor(colors.surfaceBottom)
      .linearGradient({direction:GradientDirection.Bottom,colors:[[colors.borderTop,0],[colors.borderBottom,1]]})
      .shadow({radius:this.diameter*.04,color:this.night ? '#24000000' : '#0F000000'})
  }

  build() {
    if (!this.main && /^(expert_default_v1|expert_url_v1_[0-9a-f]{64})$/.test(this.icon)) {
      Image(this.expertImage ?? $r('app.media.agent_expert_default')).width(this.diameter).height(this.diameter)
        .objectFit(ImageFit.Cover).borderRadius(this.diameter/2).clip(true)
    } else {
      this.localAvatar(this.palette())
    }
  }
}
