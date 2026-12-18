const CSS_IMPORT_PATTERN = /@import\s+(?:url\(\s*)?["']([^"')]+)["']\s*\)?/gi;
const CSS_URL_PATTERN = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;
const JS_MODULE_PATTERNS = [
  /\bimport\s+(?:[^"']*?\s+from\s+)?["']([^"']+)["']/gi,
  /\bexport\s+[^"']*?\s+from\s+["']([^"']+)["']/gi,
  /\bimport\(\s*["']([^"']+)["']\s*\)/gi,
  /\bnew\s+URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/gi,
];
const JS_DOCUMENT_PATTERNS = [
  /\bfetch\(\s*["']([^"']+)["']/gi,
  /\bnew\s+(?:Worker|SharedWorker|Audio)\(\s*["']([^"']+)["']/gi,
];

const HTML_ATTRIBUTE_REFERENCES = [
  { selector: 'a[href]', attribute: 'href' },
  { selector: 'area[href]', attribute: 'href' },
  { selector: 'audio[src]', attribute: 'src' },
  { selector: 'embed[src]', attribute: 'src' },
  { selector: 'iframe[src]', attribute: 'src' },
  { selector: 'img[src]', attribute: 'src' },
  { selector: 'input[src]', attribute: 'src' },
  { selector: 'link[href]', attribute: 'href' },
  { selector: 'object[data]', attribute: 'data' },
  { selector: 'script[src]', attribute: 'src' },
  { selector: 'source[src]', attribute: 'src' },
  { selector: 'track[src]', attribute: 'src' },
  { selector: 'video[poster]', attribute: 'poster' },
  { selector: 'video[src]', attribute: 'src' },
];

const SRCSET_SELECTORS = ['img[srcset]', 'source[srcset]'];

function parseSrcset(value) {
  return value
    .split(',')
    .map(part => part.trim().split(/\s+/, 1)[0])
    .filter(Boolean);
}

function collectPatternReferences(content, patterns) {
  const references = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(content))) {
      if (match[1]) references.push(match[1]);
    }
  }
  return references;
}

function scanCssReferences(content) {
  return collectPatternReferences(content, [CSS_IMPORT_PATTERN, CSS_URL_PATTERN]);
}

function scanJsReferences(content) {
  return collectPatternReferences(content, JS_MODULE_PATTERNS.concat(JS_DOCUMENT_PATTERNS));
}

function scanHtmlReferences($, embeddedOnly) {
  const references = [];

  for (const { selector, attribute } of HTML_ATTRIBUTE_REFERENCES) {
    if (embeddedOnly && (selector === 'a[href]' || selector === 'area[href]')) continue;
    $(selector).each((_, element) => {
      if (embeddedOnly && selector === 'link[href]' && !/\b(?:stylesheet|(?:module)?preload|(?:apple-touch-|mask-)?icon|manifest)\b/i.test($(element).attr('rel') || '')) return;
      const value = $(element).attr(attribute);
      if (value) references.push(value);
    });
  }

  for (const selector of SRCSET_SELECTORS) {
    $(selector).each((_, element) => {
      const value = $(element).attr('srcset');
      if (value) for (const name of parseSrcset(value)) references.push(name);
    });
  }

  $('style').each((_, element) => {
    for (const name of scanCssReferences($(element).html() ?? '')) references.push(name);
  });

  $('[style]').each((_, element) => {
    const value = $(element).attr('style');
    if (value) for (const name of scanCssReferences(value)) references.push(name);
  });

  return references;
}

function scanReferencesForFile(filePath, content, load) {
  if (/\.css$/i.test(filePath)) return scanCssReferences(content);
  if (/\.(?:mjs|cjs|js)$/i.test(filePath)) return scanJsReferences(content);
  if (/\.(?:html?|svg)$/i.test(filePath)) return scanHtmlReferences(load(content), false);
  return [];
}

function scanEmbeddedReferences(filePath, content, load) {
  const documentReferences = [];
  const fileReferences = [];
  if (/\.css$/i.test(filePath)) return { fileReferences: scanCssReferences(content), documentReferences };
  if (/\.m?js$/i.test(filePath)) {
    return { fileReferences: collectPatternReferences(content, JS_MODULE_PATTERNS),
      documentReferences: collectPatternReferences(content, JS_DOCUMENT_PATTERNS) };
  }
  if (/\.(?:html?|svg)$/i.test(filePath)) {
    const $ = load(content);
    const attributes = scanHtmlReferences($, true);
    const inline = [];
    $('script:not([src])').each((_, element) => {
      for (const name of scanJsReferences($(element).html() ?? '')) inline.push(name);
    });
    if (/\.svg$/i.test(filePath)) {
      $('image, use, feImage').each((_, element) => {
        const href = $(element).attr('href') ?? $(element).attr('xlink:href');
        if (href) attributes.push(href);
      });
      return { fileReferences: attributes.concat(inline), documentReferences };
    }
    return { fileReferences, documentReferences: attributes.concat(inline), baseHref: $('base[href]').first().attr('href') };
  }
  return { documentReferences, fileReferences };
}

module.exports = { scanEmbeddedReferences, scanReferencesForFile };
