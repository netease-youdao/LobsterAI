import { getDocxExpectedPageCount, repaginateDocx, waitForDocxLayout } from '../components/artifacts/renderers/office/word/docxPagination';
import { sanitizePptxForPreview } from './pptxPreviewSanitizer';
import { renderPptxFirstSlide, waitForPptxSlideLayout, waitForPptxSlideReady } from './pptxThumbnailRenderer';

const root = document.getElementById('pages')!;
const maxSide = 1500;
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
let selectPage: ((index: number) => Promise<HTMLElement>) | undefined;

async function prepare(extension: string, encoded: string): Promise<number> {
  const input = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  if (extension === '.pdf') {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).href;
    const task = pdfjs.getDocument({ data: input, isEvalSupported: false, enableXfa: false, useWorkerFetch: false,
      disableAutoFetch: true, disableRange: true, disableStream: true, useSystemFonts: true, maxImageSize: 16_000_000 });
    task.onPassword = () => { void task.destroy(); };
    const pdf = await task.promise;
    selectPage = async index => {
      const page = await pdf.getPage(index + 1);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(maxSide / size.width, maxSide / size.height, 2) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      canvas.dataset.widthPoints = String(size.width); canvas.dataset.heightPoints = String(size.height);
      await page.render({ viewport, canvasContext: canvas.getContext('2d')!, background: '#fff', annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
      page.cleanup();
      root.replaceChildren(canvas);
      return canvas;
    };
    return pdf.numPages;
  }
  if (extension === '.docx') {
    const { renderAsync } = await import('docx-preview');
    const doc = await renderAsync(input.buffer, root, undefined, { className: 'docx-preview', inWrapper: true, breakPages: true,
      ignoreLastRenderedPageBreak: false, renderHeaders: true, renderFooters: true, renderFootnotes: true,
      renderEndnotes: true, renderAltChunks: false, useBase64URL: true });
    await waitForDocxLayout(root);
    repaginateDocx(root, { expectedPageCount: getDocxExpectedPageCount(doc), preserveSourcePages: true });
    const pages = Array.from(root.querySelectorAll<HTMLElement>('section.docx-preview'));
    selectPage = async index => pages[index];
    return pages.length;
  }
  if (extension === '.pptx') {
    const pptx = await import('pptx-preview');
    const normalized = await sanitizePptxForPreview(input.buffer);
    const { previewer, slideCount } = await renderPptxFirstSlide(pptx, root, normalized, 1200);
    selectPage = async index => {
      previewer.renderSingleSlide(index);
      const slide = previewer.wrapper.querySelector<HTMLElement>(`.pptx-preview-slide-wrapper-${index}`) || previewer.wrapper.firstElementChild as HTMLElement;
      await waitForPptxSlideReady(slide);
      await waitForPptxSlideLayout(slide);
      return slide;
    };
    return slideCount;
  }
  throw new Error('Unsupported document');
}

async function show(index: number) {
  if (!selectPage) throw new Error('Missing document');
  root.style.transform = 'none';
  const page = await selectPage(index);
  await document.fonts.ready;
  const rect = page.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1 || rect.width > 16384 || rect.height > 16384) throw new Error('Invalid page dimensions');
  const scale = Math.min(maxSide / rect.width, maxSide / rect.height, 1.5);
  root.style.transform = `scale(${scale}) translate(${-rect.x}px, ${-rect.y}px)`;
  await frame(); await frame();
  return { width: Math.ceil(rect.width * scale), height: Math.ceil(rect.height * scale),
    widthPoints: Number(page.dataset.widthPoints) || rect.width * 0.75, heightPoints: Number(page.dataset.heightPoints) || rect.height * 0.75 };
}

Object.assign(window, { prepareRemoteDocument: prepare, showRemoteDocumentPage: show });
