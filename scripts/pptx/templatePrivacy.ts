import { slideRefs } from '../../src/renderer/services/office/slides/slidesDeck';
import type { SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { descendants } from '../../src/renderer/services/office/slides/slidesXml';

function properties(pkg: SlidesPackage) {
  const parts = new Set(pkg.parts.filter(p => /^docProps\//i.test(p)));
  for (const rel of pkg.relationships('')) {
    if (!rel.external && /\/(?:core-properties|extended-properties|custom-properties|thumbnail)$/i.test(rel.type)) parts.add(rel.target);
  }
  return parts;
}

export function templatePrivacy(pkg: SlidesPackage) {
  return {
    documentProperties: properties(pkg).size,
    hiddenSlides: slideRefs(pkg).filter(r => r.hidden).length,
    comments: pkg.parts.filter(p => /^ppt\/(?:comments?\/|commentAuthors|threadedComments?\/|persons?\/)/i.test(p)).length,
    customXml: pkg.parts.filter(p => /^customXml\//i.test(p)).length,
    externalLinks: pkg.parts.filter(p => p.endsWith('.rels')).reduce((n, p) => n +
      descendants(pkg.xml(p), 'rel:Relationship').filter(r => r.getAttribute('TargetMode')?.toLowerCase() === 'external').length, 0),
  };
}

/** New template derivatives only. Ordinary edits and the original template are never changed. */
export function stripTemplateProperties(pkg: SlidesPackage) {
  const parts = properties(pkg);
  for (const part of parts) {
    if (!/^docProps\/[^/]+$/i.test(part)) throw new Error('Unexpected metadata location. Rebuild from reviewed template slots.');
  }
  const refs = pkg.relationships('');
  for (const r of refs) {
    if (!r.external && parts.has(r.target)) pkg.unrelate('', r.id);
  }
  for (const part of parts) pkg.delete(part);
  const audit = templatePrivacy(pkg);
  if (Object.values(audit).some(Boolean)) {
    throw new Error('Review the new template draft before publication. Rebuild visible pages and fresh notes. ' + JSON.stringify(audit));
  }
  return parts.size;
}
