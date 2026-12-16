export function appendMessage(history: string[], draft: string): string[] {
  const message = draft.trim();
  if (message.length === 0) {
    return history;
  }
  return history.concat(message);
}
