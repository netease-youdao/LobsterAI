/* Export-only renderer. Never mounted in the live conversation. */
(() => {
  'use strict';
  const root = document.getElementById('capture');
  const config = window.shareConfiguration;
  let revision = 0, ready = false, failure = null, stableRevision = -1;
  const sources = new Map();
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const bounded = (promise, ms) => Promise.race([promise, delay(ms).then(() => { throw Error('timeout'); })]);
  const height = () => Math.ceil(root.getBoundingClientRect().height);
  const mutation = new MutationObserver(() => { revision++; });
  mutation.observe(root, { subtree:true, childList:true, characterData:true });
  const resize = new ResizeObserver(() => { revision++; });
  resize.observe(root);

  function fallback(element) {
    element.textContent = sources.get(element);
    element.classList.add('math-fallback');
    element.dataset.mathState = 'fallback';
    element.style.fontSize = '';
  }
  function manifestMatches() {
    const actual = [...root.querySelectorAll('[data-share-block]')].map(el => el.dataset.shareBlock);
    return actual.length === config.blocks.length && actual.every((id, i) => id === config.blocks[i]);
  }
  function fits() {
    // KaTeX's accessibility MathML is intentionally visually clipped.
    return [...root.querySelectorAll('[data-share-block],table,pre,img,.math-source')].every(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= -1 && rect.right <= (config.viewportWidth || 540) + 1 && el.scrollWidth <= el.clientWidth + 2;
    });
  }
  async function settle() {
    let previous = '', same = 0;
    for (let i = 0; i < 100; i++) {
      await frame(); await delay(40);
      const signature = revision + ':' + height();
      same = signature === previous ? same + 1 : 0;
      previous = signature;
      if (same >= 4) { await frame(); await frame(); return; }
    }
    throw Error('unstable');
  }
  function expandTables() {
    root.querySelectorAll('table').forEach(table => {
      const rows = [...table.rows];
      const columns = Math.max(0, ...rows.map(row => row.cells.length));
      if (columns <= 4) return;
      // Repeat the row identifier, retaining every remaining source cell once.
      const fragment = document.createDocumentFragment();
      for (let start = 1; start < columns; start += 3) {
        const copy = document.createElement('table');
        rows.forEach(row => {
          const tr = document.createElement('tr');
          [0, ...Array.from({length:Math.min(3,columns-start)}, (_,i)=>start+i)].forEach(index => {
            if (row.cells[index]) tr.appendChild(row.cells[index].cloneNode(true));
          });
          copy.appendChild(tr);
        });
        fragment.appendChild(copy);
      }
      table.replaceWith(fragment);
    });
  }
  async function prepare() {
    if (!manifestMatches()) throw Error('manifest');
    root.querySelectorAll('details').forEach(el => { el.open = true; });
    expandTables();
    const formulas = [...root.querySelectorAll('.math-source')];
    for (let i = 0; i < formulas.length; i++) {
      const el = formulas[i]; sources.set(el, el.textContent);
      try {
        if (el.textContent.length > 12000 || !window.katex) throw Error('formula');
        katex.render(el.textContent, el, {displayMode:el.dataset.display === 'true', throwOnError:true,
          strict:'ignore', trust:false, maxExpand:500, maxSize:30, output:'htmlAndMathml'});
        el.dataset.mathState = 'rendered';
      } catch (_) { fallback(el); }
      if (i % 8 === 7) await delay(0);
    }
    // Force a layout so newly inserted KaTeX faces start loading before fonts.ready.
    root.getBoundingClientRect();
    let fontsOK = true;
    try {
      await bounded(document.fonts.ready, 8000);
      fontsOK = [...document.fonts].every(face => face.status !== 'error');
    } catch (_) { fontsOK = false; }
    if (!fontsOK) {
      // One retry for local resource readiness; syntax errors have already fallen back.
      try { await bounded(Promise.all([...document.fonts].filter(f=>f.status==='error').map(f=>f.load())), 2000);
        await bounded(document.fonts.ready, 2000);
        fontsOK = [...document.fonts].every(f=>f.status!=='error' && f.status!=='loading');
      } catch (_) { fontsOK = false; }
      if (!fontsOK) formulas.forEach(fallback);
    }
    await bounded(Promise.all([...root.querySelectorAll('img')].map(async img => {
      img.loading = 'eager';
      if (!/^(file:|data:image\/)/.test(img.src)) throw Error('image');
      await img.decode();
      if (!img.naturalWidth || !img.naturalHeight) throw Error('image');
    })), 15000);
    formulas.forEach(el => {
      if (el.dataset.mathState !== 'rendered') return;
      window.fitConversationMath(el);
    });
    await settle();
    if (!manifestMatches() || !fits() || !height()) throw Error('layout');
    stableRevision = revision; ready = true;
  }
  window.conversationShare = {
    state() { return {jobID:config.jobID, prepared:ready, ready:ready && revision===stableRevision,
      error:failure, revision, height:height(), blocks:root.querySelectorAll('[data-share-block]').length}; },
    async position(y) {
      if (!ready || revision !== stableRevision) throw Error('changed');
      root.style.transform = `translateY(-${y}px)`;
      await frame(); await frame();
      if (revision !== stableRevision) throw Error('changed');
      return {revision, height:height()};
    }
  };
  prepare().catch(error => { failure = error.message || 'render'; });
})();
