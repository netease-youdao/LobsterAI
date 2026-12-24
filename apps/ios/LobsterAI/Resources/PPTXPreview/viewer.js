'use strict';

function reportFailure() {
  window.webkit.messageHandlers.officeFailed.postMessage(null);
}

async function renderPresentation() {
  const response = await fetch('deck.pptx');
  const viewer = await PPTX.PptxViewer.open(await response.arrayBuffer(), document.querySelector('main'), {
    zipLimits: PPTX.RECOMMENDED_ZIP_LIMITS,
    externalMedia: 'block',
    pdfjs: false,
    lazyMedia: true,
    listOptions: { windowed: true },
    onSlideError: reportFailure,
  });
  if (!viewer.slideCount) reportFailure();
}

renderPresentation().catch(reportFailure);
