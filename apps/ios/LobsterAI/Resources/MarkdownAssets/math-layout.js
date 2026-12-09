/* Shared formula fitting for selection and exported images. Keep KaTeX groups intact. */
(() => {
  'use strict';
  window.fitConversationMath = function (el) {
    if (!el.getClientRects().length) return;
    el.classList.remove('math-wrap');
    el.style.fontSize = '';
    const math = el.querySelector('.katex');
    const style = getComputedStyle(el);
    const available = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (math && available > 0 && math.getBoundingClientRect().width > available + 1) {
      const fontSize = parseFloat(style.fontSize);
      const ratio = available / math.getBoundingClientRect().width;
      // A small reduction avoids an orphaned final symbol on a second line.
      if (ratio >= 0.8) {
        el.style.fontSize = `${fontSize * ratio * 0.98}px`;
        return;
      }
      // KaTeX already groups indivisible terms and supplies legal line-break points.
      // Let those groups wrap without rewriting the TeX or losing its MathML.
      el.classList.add('math-wrap');
      const html = math.querySelector('.katex-html');
      const widest = Math.max(...[...html.children].map(child => child.getBoundingClientRect().width));
      // Matrices, fractions and other indivisible groups still need to fit as a unit.
      // Width alone must never replace a successfully rendered formula with source text.
      if (widest > available) {
        el.style.fontSize = `${fontSize * available / widest * 0.98}px`;
      }
    }
  };
})();
