// Consume comments and strings as tokens so URLs inside them are not dependencies.
// Quoted paths can contain spaces, commas and closing parentheses.
const CSS_REFERENCE_PATTERN = /\/\*[\s\S]*?(?:\*\/|$)|(@import\s+|url\(\s*)?("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')|url\(\s*([^\s"')]+)\s*\)/gi;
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
  // HTML collects a URL up to whitespace. Internal commas belong to the
  // URL (including data URLs); only trailing commas end a descriptorless URL.
  const urls = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /[\t\n\f\r ,]/.test(value[i])) i++;
    const start = i;
    while (i < value.length && !/[\t\n\f\r ]/.test(value[i])) i++;
    let end = i;
    while (end > start && value[end - 1] === ',') end--;
    if (end > start) urls.push(value.slice(start, end));
    if (end === i) {
      while (i < value.length && value[i] !== ',') i++;
    }
  }
  return urls;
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
  const references = [];
  for (const match of content.matchAll(CSS_REFERENCE_PATTERN)) {
    // A quoted string is a resource only when preceded by @import or url(.
    const url = match[1] ? match[2].slice(1, -1) : match[3];
    if (url) references.push(url);
  }
  return references;
}

function scanJsReferences(content) {
  return collectPatternReferences(content, JS_MODULE_PATTERNS.concat(JS_DOCUMENT_PATTERNS));
}

function scanHtmlReferences($, embeddedOnly, keepVisual = () => true) {
  const references = [];
  const addVisuals = names => {
    for (const name of names) if (keepVisual(name)) references.push(name);
  };
  let hasInlineStyles = false;
  const addStyles = value => {
    if (!value?.trim()) return;
    hasInlineStyles = true;
    addVisuals(scanCssReferences(value));
  };

  for (const { selector, attribute } of HTML_ATTRIBUTE_REFERENCES) {
    if (embeddedOnly && (selector === 'a[href]' || selector === 'area[href]')) continue;
    $(selector).each((_, element) => {
      if (embeddedOnly && selector === 'link[href]' && !/\b(?:stylesheet|(?:module)?preload|(?:apple-touch-|mask-)?icon|manifest)\b/i.test($(element).attr('rel') || '')) return;
      const value = $(element).attr(attribute);
      if (!value) return;
      const visual = selector === 'img[src]' || selector === 'video[poster]' ||
        (selector === 'link[href]' && (/\b(?:stylesheet|icon)\b/i.test($(element).attr('rel') || '') ||
          /^(?:font|image|style)$/i.test($(element).attr('as') || '')));
      if (!visual || keepVisual(value)) references.push(value);
    });
  }

  for (const selector of SRCSET_SELECTORS) {
    $(selector).each((_, element) => {
      const value = $(element).attr('srcset');
      if (value) addVisuals(parseSrcset(value));
    });
  }

  $('style').each((_, element) => addStyles($(element).html()));
  $('[style]').each((_, element) => addStyles($(element).attr('style')));

  return { references, hasInlineStyles };
}

function scanReferencesForFile(filePath, content, load) {
  if (/\.css$/i.test(filePath)) return scanCssReferences(content);
  if (/\.(?:mjs|cjs|js)$/i.test(filePath)) return scanJsReferences(content);
  if (/\.(?:html?|svg)$/i.test(filePath)) return scanHtmlReferences(load(content), false).references;
  return [];
}

function scanEmbeddedReferences(filePath, content, load) {
  const documentReferences = [];
  const fileReferences = [];
  // Remote previews are offline. Classify visual URLs by their use, since
  // hosted font stylesheets and image endpoints often have no extension.
  const externalVisuals = [];
  const keepVisual = value => {
    if (!/^(?:https?:)?\/\//i.test(value.trim())) return true;
    externalVisuals.push(value);
    return false;
  };
  if (/\.css$/i.test(filePath)) return { fileReferences: scanCssReferences(content).filter(keepVisual), documentReferences, externalVisuals };
  if (/\.m?js$/i.test(filePath)) {
    return { fileReferences: collectPatternReferences(content, JS_MODULE_PATTERNS),
      documentReferences: collectPatternReferences(content, JS_DOCUMENT_PATTERNS) };
  }
  if (/\.(?:html?|svg)$/i.test(filePath)) {
    const $ = load(content);
    const { references: attributes, hasInlineStyles } = scanHtmlReferences($, true, keepVisual);
    const inline = [];
    $('script:not([src])').each((_, element) => {
      for (const name of scanJsReferences($(element).html() ?? '')) inline.push(name);
    });
    if (/\.svg$/i.test(filePath)) {
      $('image, use, feImage').each((_, element) => {
        const href = $(element).attr('href') ?? $(element).attr('xlink:href');
        if (href && keepVisual(href)) attributes.push(href);
      });
      return { fileReferences: attributes.concat(inline), documentReferences, externalVisuals };
    }
    return { fileReferences, documentReferences: attributes.concat(inline), externalVisuals, hasInlineStyles, baseHref: $('base[href]').first().attr('href') };
  }
  return { documentReferences, fileReferences };
}

module.exports = { scanEmbeddedReferences, scanReferencesForFile };
