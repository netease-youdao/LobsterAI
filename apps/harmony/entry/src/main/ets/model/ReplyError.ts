export interface ReplyError {
  title: string;
  model: string;
  details: string;
  exhausted: boolean;
}

const fields = ['provider','model','modelSource','failoverReason','providerRuntimeFailureKind','stopReason','rawErrorMessage','rawErrorPreview'];
const exhaustedPhrases = ['积分额度已用完','免费额度已用完','积分已用完','积分已用尽','credits exhausted',
  'credits have been exhausted','credits have been used up','credit quota exhausted'];

export function parseReplyError(text:string,language:string = 'zh-Hans'): ReplyError {
  const lines = text.split(/\r\n|[\r\n]/).map(line => line.trim()).filter(Boolean);
  const field = (key:string): string | undefined => {
    const line = lines.find(value => value.startsWith(key + ':'));
    return line?.slice(key.length + 1).trim();
  };
  const first = lines[0] ?? '';
  const title = first && !fields.some(key => first.startsWith(key + ':')) ? first : (language === 'en' ? 'Execution error' : '执行出错');
  const source = field('modelSource');
  const plan = source === undefined ? text.includes('(https://lobsterai.youdao.com/portal#/pricing)') : source === 'lobsterai-plan';
  const exhausted = plan && [first,...lines.filter(line => line.startsWith('rawErrorPreview:'))]
    .some(line => exhaustedPhrases.some(phrase => line.toLowerCase().includes(phrase)));
  return {title,model:[field('model'),source === 'lobsterai-plan' ? (language === 'en' ? 'LobsterAI Plan' : 'LobsterAI 套餐') : source].filter(Boolean).join(' · '),
    details:(first === title ? lines.slice(1) : lines).join('\n'),exhausted};
}
