export class ConversationMessageSpacing {
  static readonly desktopSideInset = 16;
  static readonly userTop = 18;
  static readonly userBottom = 14;
  static readonly assistantTop = 10;
  static readonly assistantBottom = 22;
  static readonly defaultTop = 10;
  static readonly defaultBottom = 10;
  static readonly assistantContentVertical = 6;
  static readonly modelChangeTop = 10;
  static readonly modelChangeBottom = 14;
  static readonly loadingTop = 10;
  static readonly loadingBottom = 18;
  static readonly noticeVertical = 8;
  static readonly responseSectionGap = 2;
  static readonly cloudResponseSectionGap = 8;
}

export interface ConversationRowInsets {
  top: number;
  bottom: number;
}

export interface CloudSpacingRow {
  section: string;
  role?: string;
  runId?: string;
}

export function conversationRowSpacing(role?: string): ConversationRowInsets {
  const spacing = ConversationMessageSpacing;
  if (role === undefined) return { top: spacing.defaultTop, bottom: spacing.defaultBottom };
  return {
    top: role === 'user' ? spacing.userTop : spacing.assistantTop,
    bottom: role === 'assistant' ? spacing.assistantBottom : spacing.userBottom
  };
}

function isResponse(row: CloudSpacingRow): boolean {
  return row.section === 'process' || row.section === 'activity' || row.section === 'artifacts' ||
    (row.section === 'messages' && row.role !== 'user');
}

function sharesResponse(row: CloudSpacingRow, neighbor?: CloudSpacingRow): boolean {
  return !!neighbor && isResponse(neighbor) &&
    (neighbor.runId === undefined || row.runId === undefined || neighbor.runId === row.runId);
}

export function cloudRowSpacing(entries: CloudSpacingRow[], index: number): ConversationRowInsets {
  const row = entries[index];
  if (row.section === 'messages' && row.role === 'user') return conversationRowSpacing('user');
  if (!isResponse(row)) return conversationRowSpacing();

  const spacing = ConversationMessageSpacing;
  const previous = entries[index - 1];
  let top = spacing.assistantTop;
  if (sharesResponse(row, previous)) {
    top = previous.section === 'process' ? spacing.responseSectionGap : spacing.cloudResponseSectionGap;
  }
  return { top, bottom: sharesResponse(row, entries[index + 1]) ? 0 : spacing.assistantBottom };
}
