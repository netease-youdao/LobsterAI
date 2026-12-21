/** Select the highest message format both the desktop and mobile client support. */
export function negotiateProjection(versions: number[], capabilities: string[]): number | null {
  const replies = capabilities.includes('reply_content_v1');
  const questions = capabilities.includes('question_response_v1');
  if (versions.includes(6) && replies && questions && capabilities.includes('task_credits_v1')) {
    return 6;
  }
  if (versions.includes(5) && questions) {
    return 5;
  }
  if (versions.includes(4) && replies) {
    return 4;
  }
  return null;
}
