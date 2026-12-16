import { Artifact, artifactKind, ext, previewKind } from '../model/Artifacts';

@Component
export struct ArtifactIcon {
  @Prop file: Artifact = {};
  @Prop iconSize: number = 42;
  @Prop foldedOnly: boolean = false;
  private icon(boxed: Resource, folded: Resource): Resource { return this.foldedOnly ? folded : boxed; }
  private mark(): Resource {
    const e = ext(this.file);
    if (['rtf','odt','pages','numbers','key'].includes(e)) { return this.icon($r('app.media.artifact_generic'),$r('app.media.message_attachment_generic')); }
    if (['md','mdx','markdown'].includes(e) || previewKind(this.file) === 'markdown') { return this.icon($r('app.media.artifact_markdown'),$r('app.media.message_attachment_markdown')); }
    if (previewKind(this.file) === 'pdf') { return this.icon($r('app.media.artifact_pdf'),$r('app.media.message_attachment_pdf')); }
    if (['js','jsx','mjs','cjs'].includes(e)) { return this.icon($r('app.media.artifact_javascript'),$r('app.media.message_attachment_javascript')); }
    if (['ts','tsx','mts','cts'].includes(e)) { return this.icon($r('app.media.artifact_typescript'),$r('app.media.message_attachment_typescript')); }
    if (['py','pyi','pyw'].includes(e)) { return this.icon($r('app.media.artifact_python'),$r('app.media.message_attachment_python')); }
    switch (artifactKind(this.file)) {
      case '文档': return ['doc','docx'].includes(e) ? this.icon($r('app.media.artifact_word'),$r('app.media.message_attachment_word')) : this.icon($r('app.media.artifact_markdown'),$r('app.media.message_attachment_markdown'));
      case '电子表格': return this.icon($r('app.media.artifact_sheet'),$r('app.media.message_attachment_sheet'));
      case '幻灯片': return this.icon($r('app.media.artifact_slides'),$r('app.media.message_attachment_slides'));
      case '网页': return this.icon($r('app.media.artifact_web'),$r('app.media.message_attachment_web'));
      case '图片': return this.icon($r('app.media.artifact_image'),$r('app.media.message_attachment_image'));
      case '代码': return this.icon($r('app.media.artifact_code'),$r('app.media.message_attachment_code'));
      case '压缩包': return this.icon($r('app.media.artifact_archive'),$r('app.media.message_attachment_archive'));
      case '音频': return this.icon($r('app.media.artifact_audio'),$r('app.media.message_attachment_audio'));
      case '视频': return this.icon($r('app.media.artifact_video'),$r('app.media.message_attachment_video'));
      case '文本': return this.icon($r('app.media.artifact_text'),$r('app.media.message_attachment_text'));
      default: return this.icon($r('app.media.artifact_generic'),$r('app.media.message_attachment_generic'));
    }
  }
  build() { Image(this.mark()).width(this.iconSize).height(this.iconSize) }
}
