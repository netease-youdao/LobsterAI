const markdown = window.markdownit({html:false,breaks:true});
markdown.disable('image');
window.installReplyExtensions(markdown);
// Match the Android share document without changing the live chat renderer.
markdown.renderer.rules.math = (tokens, i) => {
  const {content, block} = tokens[i];
  const kind = block ? 'math-display' : 'math-inline';
  try {
    if (content.length > 12000) throw new Error('formula');
    const html = window.katex.renderToString(content, {
      displayMode: block, throwOnError: true, trust: false, strict: 'ignore',
      maxSize: 30, maxExpand: 500, output: 'htmlAndMathml'
    });
    return '<span class="math-source ' + kind + '">' + html + '</span>';
  } catch (_) {
    return '<span class="math-fallback ' + kind + '">' + markdown.utils.escapeHtml(content) + '</span>';
  }
};

// Keep the row label in every group of up to three value columns.
function splitShareTable(table) {
  const rows = Array.from(table.rows);
  const count = rows.reduce((n, row) => Math.max(n, row.cells.length), 0);
  if (count <= 4) return;
  const groups = document.createDocumentFragment();
  for (let start = 1; start < count; start += 3) {
    const group = document.createElement('table');
    for (const row of rows) {
      const tr = group.insertRow();
      if (row.cells[0]) tr.append(row.cells[0].cloneNode(true));
      for (let i = start; i < Math.min(start + 3, row.cells.length); i++) {
        tr.append(row.cells[i].cloneNode(true));
      }
    }
    groups.append(group);
  }
  table.replaceWith(groups);
}

function renderBlocks(section, row) {
  for (const block of row.blocks) {
    const node = document.createElement('div');
    node.dataset.shareBlock = String(section.childElementCount);
    if (block.image) {
      const img = document.createElement('img'); img.className='attachment'; img.src=block.image; node.append(img);
    } else if (block.file) {
      node.className='file'; node.textContent=block.file;
    } else if (row.user) {
      node.className='plain'; node.textContent=block.text;
    } else {
      node.innerHTML=markdown.render(block.text);
      node.querySelectorAll('details').forEach(el => { el.open = true; });
      node.querySelectorAll('table').forEach(splitShareTable);
      node.querySelectorAll('a').forEach(link=>link.removeAttribute('href'));
    }
    section.append(node);
  }
}

let cardNeedsLayout = true;
window.appendCardRow = row => {
  cardNeedsLayout = true;
  const section = document.createElement('section');
  section.className = row.user ? 'question' : 'answer';
  renderBlocks(section, row);
  document.querySelector('#messages').append(section);
};

window.prepareCard = (title, rows, language) => {
  document.querySelector('h1').textContent = title;
  const english = language === 'en';
  document.documentElement.lang = english ? 'en' : 'zh-Hans';
  const date = new Date().toLocaleDateString(english ? 'en-US' : 'zh-CN', {year:'numeric', month:'long', day:'numeric'});
  document.querySelector('.date').textContent = date + (english ? ' · Conversation' : ' · 对话分享');
  document.querySelector('footer span').textContent = english ? 'AI-generated content. For reference only.' : '内容由 AI 生成，仅供参考';
  const root = document.querySelector('#messages');
  root.replaceChildren();
  rows.forEach(window.appendCardRow);
};
window.cardHeight = () => {
  const card = document.querySelector('#capture');
  // Measure after fonts load, once per document, never between capture strips.
  const before = card.getBoundingClientRect().height;
  if (document.fonts.status !== 'loaded') return 0;
  if (cardNeedsLayout) {
    card.querySelectorAll('.math-source').forEach(window.fitConversationMath);
    cardNeedsLayout = false;
  }
  const height = card.getBoundingClientRect().height;
  if (height !== before) return 0;
  if (document.fonts.status !== 'loaded' || [...document.images].some(img => !img.complete)) return 0;
  return [...document.images].some(img => !img.naturalWidth) ? -1 : Math.ceil(height);
};

// Move the document behind a fixed-size viewport. The last strip can start at
// any offset, even where normal scrolling would clamp to the bottom of the page.
let paintedTop = -1;
window.positionCardStrip = (top, height, viewport, capture = viewport, red = 0, green = 0) => {
  paintedTop = -1;
  const card = document.querySelector('#capture');
  document.documentElement.style.overflow = 'hidden';
  document.body.style.overflow = 'hidden';
  document.body.style.height = capture + 'px';
  let stage = card.parentElement;
  if (stage.id !== 'card-strip-stage') {
    stage = document.createElement('div');
    stage.id = 'card-strip-stage';
    stage.style.position = 'relative';
    card.replaceWith(stage);
    stage.append(card);
  }
  stage.style.top = -top + 'px';
  if (capture > viewport) {
    let stamp = stage.querySelector('.frame-stamp');
    if (!stamp) {
      stamp = document.createElement('div');
      stamp.className = 'frame-stamp';
      stamp.style.cssText = 'position:absolute;left:0;width:8px;height:4px';
      stage.append(stamp);
    }
    stamp.style.top = (top + viewport) + 'px';
    stamp.style.backgroundColor = 'rgb(' + red + ',' + green + ',173)';
  }
  const deadline = performance.now() + 5000;
  const check = () => {
    if (window.innerHeight >= capture - 1 && window.cardHeight() === height &&
        Math.abs(card.getBoundingClientRect().top + top) < 1) {
      requestAnimationFrame(() => { paintedTop = top; });
    }
    else if (performance.now() < deadline) requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
};
window.cardStripReady = (top, height) => paintedTop === top && window.cardHeight() === height &&
  Math.abs(document.querySelector('#capture').getBoundingClientRect().top + top) < 1 ? 1 : 0;
