export const DEFAULT_IM_EMPTY_REPLY = '处理完成，但没有生成回复。';

export const ImReplyMessageType = {
  Assistant: 'assistant',
  ToolUse: 'tool_use',
  ToolResult: 'tool_result',
} as const;

export const stripThinkingBlocks = (value: string): string => {
  return value
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .trim();
};

export function isDeepSeekInhouse(modelRef?: string): boolean {
  return /^(?:deepseek|ds)(?:[-_.][^/]*)?[-_.]inhouse(?:[-_.]|$)/i.test(modelRef?.split('/').pop()?.trim() ?? '');
}

export function stripInhouseThinking(value: string): string {
  let depth = 0;
  let start = 0;
  let visible = '';
  for (const tag of value.matchAll(/<(\/?)think(?:ing)?\b[^>]*>/gi)) {
    if (tag[1]) {
      // A missing opener can mean the model started directly in reasoning mode.
      if (depth > 0) depth--;
      if (!depth) start = tag.index + tag[0].length;
    } else if (depth++ === 0) {
      visible += value.slice(start, tag.index);
    }
  }
  // Never expose an unterminated block, even after the turn has completed.
  return (depth ? visible : visible + value.slice(start)).trim();
}
