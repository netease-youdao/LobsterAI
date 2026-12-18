import { modelIconKey } from '../model/ModelIconCatalog';
import { currentModelIcons, loadModelIcons } from '../model/ModelIconStore';

function brandResource(brand:string):Resource {
  switch (brand) {
    case 'Anthropic': return $r('app.media.brand_anthropic');
    case 'BalancedModel': return $r('app.media.brand_balancedmodel');
    case 'DeepSeek': return $r('app.media.brand_deepseek');
    case 'Doubao': return $r('app.media.brand_doubao');
    case 'Gemini': return $r('app.media.brand_gemini');
    case 'GitHubCopilot': return $r('app.media.brand_githubcopilot');
    case 'HappyHorse': return $r('app.media.brand_happyhorse');
    case 'LmStudio': return $r('app.media.brand_lmstudio');
    case 'MiniMax': return $r('app.media.brand_minimax');
    case 'Moonshot': return $r('app.media.brand_moonshot');
    case 'Ollama': return $r('app.media.brand_ollama');
    case 'OpenAI': return $r('app.media.brand_openai');
    case 'OpenRouter': return $r('app.media.brand_openrouter');
    case 'Qianfan': return $r('app.media.brand_qianfan');
    case 'Qwen': return $r('app.media.brand_qwen');
    case 'Stepfun': return $r('app.media.brand_stepfun');
    case 'UltimateModel': return $r('app.media.brand_ultimatemodel');
    case 'Volcengine': return $r('app.media.brand_volcengine');
    case 'Xai': return $r('app.media.brand_xai');
    case 'Xiaomi': return $r('app.media.brand_xiaomi');
    case 'YouDaoZhiYun': return $r('app.media.brand_youdaozhiyun');
    case 'Zhipu': return $r('app.media.brand_zhipu');
    default: return $r('app.media.brand_custom');
  }
}
@Component
export struct ModelBrandIcon {
  @Prop @Watch('resolve') name:string = '';
  @Prop @Watch('resolve') modelId:string = '';
  @Prop @Watch('resolve') provider:string = '';
  @Prop diameter:number = 18;
  @StorageProp('modelBrandRevision') @Watch('resolve') revision:number = 0;
  @State brand:string = 'Custom';
  private resolve():void { this.brand = modelIconKey(currentModelIcons(),this.name,this.modelId,this.provider); }
  aboutToAppear():void {
    const ctx = this.getUIContext().getHostContext();
    if (ctx) loadModelIcons(ctx);
    this.resolve();
  }
  build() {
    Image(brandResource(this.brand))
      .width(this.diameter).height(this.diameter).objectFit(ImageFit.Contain).accessibilityLevel('no')
  }
}
