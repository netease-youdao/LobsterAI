import MarkdownIt from '../../resources/rawfile/chat/markdown-it.min.js';

const markdown = new MarkdownIt({html:true});

function inlineText(tokens) {
  return (tokens || []).map(token => {
    if (token.type === 'text' || token.type === 'code_inline') return token.content;
    if (token.type === 'softbreak' || token.type === 'hardbreak') return ' ';
    return token.children ? inlineText(token.children) : '';
  }).join('');
}

export function agentIdentityExcerpt(source) {
  const blocks = markdown.parse(source, {});
  const fragments = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.level || block.nesting !== 1) continue;
    let end = i + 1;
    while (end < blocks.length && blocks[end].level > block.level) end++;
    const list = block.type === 'ordered_list_open' || block.type === 'bullet_list_open';
    if (list || block.type === 'paragraph_open' || block.type === 'blockquote_open' ||
      (block.type === 'heading_open' && !fragments.length)) {
      let fragment = '', items = 0;
      for (let j = i + 1; j < end; j++) {
        const child = blocks[j];
        if (list && child.level === 1 && child.type === 'list_item_open' && ++items > 3) break;
        if (child.type === 'inline') fragment += inlineText(child.children);
        if (list && child.level === 1 && child.type === 'list_item_close') {
          fragments.push(fragment.trim());
          fragment = '';
        }
      }
      if (!list) fragments.push(fragment.trim());
      if (fragments.reduce((length, part) => length + part.length, 0) >= 120) break;
    }
    i = end;
  }
  return fragments.filter(Boolean).join(' · ');
}
