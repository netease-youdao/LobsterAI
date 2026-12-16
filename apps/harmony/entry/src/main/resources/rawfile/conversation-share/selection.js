const list = document.querySelector('#capture');
const byId = new Map();
function center(node) {
  if(node.nodeType===Node.TEXT_NODE) {
    const i=node.textContent.search(/\S/);if(i<0)return null;
    const range=document.createRange();range.setStart(node,i);range.setEnd(node,i+1);
    const r=[...range.getClientRects()].find(r=>r.width>0&&r.height>0);return r?r.top+r.height/2:null;
  }
  if(node.nodeType!==Node.ELEMENT_NODE)return null;
  const style=getComputedStyle(node);if(style.display==='none'||style.visibility==='hidden'||node.classList.contains('katex-mathml'))return null;
  if(node.matches('.katex-html,img,hr')){const r=node.getBoundingClientRect();return r.top+r.height/2;}
  for(const child of node.childNodes){const result=center(child);if(result!==null)return result;}return null;
}

const formulaWidths = new WeakMap();
function align(row, force = false) {
  row.querySelectorAll('.math-source').forEach(el => {
    const width = el.parentElement.clientWidth;
    if (!width || (!force && formulaWidths.get(el) === width)) return;
    window.fitConversationMath(el);
    formulaWidths.set(el, width);
  });
  const value = center(row.querySelector('.message'));
  if (value !== null) row.querySelector('.check').style.top = (value - row.getBoundingClientRect().top - 12) + 'px';
}
const resize = new ResizeObserver(entries => entries.forEach(entry => align(entry.target)));
window.beginSelection = (language, scale) => {
  resize.disconnect();
  byId.clear();
  list.replaceChildren();
  document.documentElement.lang = language;
  document.documentElement.style.setProperty('--body-size', 17 * scale + 'px');
};
window.appendSelectionRow = row => {
  const section = document.createElement('section');
  section.className = 'selection-row';
  section.dataset.id = row.id;
  section.setAttribute('role','checkbox');
  section.setAttribute('aria-disabled',String(!row.eligible));
  section.setAttribute('aria-checked','false');
  section.tabIndex = row.eligible ? 0 : -1;
  const check = document.createElement('span');
  check.className = 'check';
  check.setAttribute('aria-hidden','true');
  const message = document.createElement('div');
  message.className = 'message ' + (row.user ? 'question' : 'answer');
  renderBlocks(message,row);
  section.append(check,message);
  list.append(section);
  resize.observe(section);
  byId.set(row.id,section);
};
function toggle(event) {
  const row = event.target.closest('.selection-row');
  if (!row) return;
  event.preventDefault();
  if (row.getAttribute('aria-disabled') === 'false') window.selectionBridge.toggle(row.dataset.id);
}
list.addEventListener('click',toggle);
list.addEventListener('keydown',event => { if (event.key === ' ' || event.key === 'Enter') toggle(event); });
window.updateSelection = (ids, initial) => {
  const selected = new Set(ids);
  byId.forEach((row,id) => row.setAttribute('aria-checked',String(selected.has(id))));
  if (initial) document.fonts.ready.then(() => {
    byId.forEach(row => align(row, true));
    list.querySelector('[aria-checked="true"]')?.scrollIntoView({block:'start'});
  });
};
window.setThumbnail = (id, index, data) => {
  const block = byId.get(id)?.querySelector('.message')?.children[index];
  if (!block) return;
  const img = new Image();
  img.className = 'attachment';
  img.alt = block.textContent;
  img.onload = () => {
    block.className = '';
    block.replaceChildren(img);
    align(byId.get(id));
  };
  img.src = data;
};
