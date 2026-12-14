const digits = '零一二三四五六七八九';
const english = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

function numberOf(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  if (/^[a-z]/.test(value)) return english.indexOf(value) + 1;
  const [tens, units] = value.replace('两', '二').split('十');
  return units === undefined ? digits.indexOf(tens) : (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0);
}

// A range or more than one total belongs to the brief. Do not add a competing default.
export function requestedSlideCount(topic: string): number | undefined | null {
  const text = topic.normalize('NFKC').toLowerCase();
  const counts = new Set<number>();
  const numeric = /\d+|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九]/;
  const unit = /(?:页|张(?:幻灯片|投影片|ppt)|slides?\b|pages?\b)/;
  const pattern = new RegExp('(' + numeric.source + '|\\b' + english.join('|\\b') + ')(?:\\s*[- ]?\\s*)' + unit.source, 'gu');
  for (const match of text.matchAll(pattern)) {
    const before = text.slice(0, match.index).trimEnd();
    const after = text.slice(match.index! + match[0].length);
    if (/(?:第|前|后|末|最后|每|其中|取|删去?|改第|追加|增加|附件|参考|材料|手册|pdf|文档|原稿|资料|模板|来源|附录|章节|摘要|[.\d])\s*$/.test(before)
      || /^\s*(?:讲义|文档|资料|材料|报告原文|手册|pdf|的?原稿)/.test(after)) continue;
    if (/(?:至|到|[~–—-]|不超过|不少于|至少|最多|at (?:least|most)|up to|\bto|between|between \S+ and)\s*$/.test(before)
      || /^\s*(?:以内|以上|以下|左右|上下)/.test(after)) return null;
    counts.add(numberOf(match[1]));
  }
  if (!counts.size) return undefined;
  const [count] = counts;
  return counts.size === 1 && count >= 3 && count <= 40 ? count : null;
}
