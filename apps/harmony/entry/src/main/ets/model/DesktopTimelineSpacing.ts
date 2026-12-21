import { ConversationMessageSpacing as Spacing, conversationRowSpacing } from './ConversationMessageSpacing.ts';
import type { TimelinePart, ToolMessage } from './ToolCalls';

export interface DesktopPartInsets {
  top:number;
  bottom:number;
  beforeFooter:number;
}

function section(part:TimelinePart):string {
  if (part.processTitle !== undefined) return 'process';
  if (part.activityTitle !== undefined || part.call || part.thought !== undefined) return 'activity';
  if (part.artifacts) return 'artifacts';
  if (part.showActivity && part.text === '' && !part.pending?.length) return 'loading';
  if (part.desktopOnly || part.plainText !== undefined) return 'standalone';
  return 'body';
}

function sameResponse(a:TimelinePart,b?:TimelinePart):boolean {
  return !!b && a.responseStart !== undefined && a.responseStart === b.responseStart;
}

function sameSection(a:TimelinePart,b?:TimelinePart):boolean {
  if (!b || !sameResponse(a,b) || a.folded !== b.folded) return false;
  const kind = section(a);
  if (kind !== section(b)) return false;
  return kind === 'activity' || kind === 'body' && a.source === b.source && !!a.processNotice === !!b.processNotice;
}

export function desktopPartInsets(parts:TimelinePart[],messages:ToolMessage[],index:number,extraFooterAfter:string):DesktopPartInsets {
  const part = parts[index];
  if (part.modelChange) return {top:Spacing.modelChangeTop,bottom:Spacing.modelChangeBottom,beforeFooter:0};
  const stopped = part.key === extraFooterAfter;
  if (part.responseStart === undefined) {
    const row = conversationRowSpacing(part.reference ? undefined : messages[part.source]?.role);
    const content = part.reference ? Spacing.assistantContentVertical : 0;
    return {top:row.top+content,bottom:(stopped ? Spacing.responseSectionGap : row.bottom)+content,beforeFooter:0};
  }
  const previous = parts[index-1], next = parts[index+1];
  const kind = section(part);
  const samePrevious = sameSection(part,previous), sameNext = sameSection(part,next);
  let top = sameResponse(part,previous) ? Spacing.responseSectionGap : Spacing.assistantTop;
  if (samePrevious) top = kind === 'body' ? 10 : 0;
  else if (part.folded) top = 0;
  const body = kind === 'body' || kind === 'standalone';
  if (body && !samePrevious) top += Spacing.assistantContentVertical;
  const footer = part.footerSource !== undefined;
  const contentBottom = body && !sameNext && (!footer || kind === 'standalone') ? Spacing.assistantContentVertical : 0;
  const outerBottom = sameResponse(part,next) ? 0 : stopped ? Spacing.responseSectionGap : Spacing.assistantBottom;
  return {
    top,
    bottom:outerBottom+(footer ? Spacing.assistantContentVertical : contentBottom),
    beforeFooter:footer ? contentBottom+Spacing.responseSectionGap : 0
  };
}
