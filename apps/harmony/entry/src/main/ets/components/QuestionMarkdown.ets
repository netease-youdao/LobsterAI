interface QuestionMarkdownPart { text:string; bold:boolean }

function questionMarkdownParts(source:string):QuestionMarkdownPart[] {
  const normalized = source.replace(/\r\n/g,'\n').replace(/^#{1,3}\s+/gm,'').replace(/^(?:- |\* )/gm,'• ');
  const result:QuestionMarkdownPart[] = [];
  let rest = normalized;
  while (rest.length > 0) {
    const opening = rest.indexOf('**');
    if (opening < 0) {
      result.push({text:rest,bold:false});
      break;
    }
    if (opening > 0) result.push({text:rest.slice(0,opening),bold:false});
    const closing = rest.indexOf('**',opening + 2);
    if (closing < 0) {
      result.push({text:rest.slice(opening),bold:false});
      break;
    }
    if (closing > opening + 2) result.push({text:rest.slice(opening + 2,closing),bold:true});
    rest = rest.slice(closing + 2);
  }
  return result.length > 0 ? result : [{text:'',bold:false}];
}

@Component
export struct QuestionMarkdown {
  @Prop source:string = '';
  @Prop textSize:number = 16;
  @Prop lineHeight:string = '24fp';
  @Prop weight:number = 400;
  @Prop color:ResourceColor = $r('app.color.ink');

  build() {
    Text() {
      ForEach(questionMarkdownParts(this.source),(part:QuestionMarkdownPart) => {
        Span(part.text).fontSize(this.textSize).lineHeight(this.lineHeight)
          .fontWeight(part.bold ? 600 : this.weight).fontColor(this.color);
      },(part:QuestionMarkdownPart,index:number) => String(index)+'-'+part.text);
    }.width('100%').lineHeight(this.lineHeight);
  }
}
