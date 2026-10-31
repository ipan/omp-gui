import DOMPurify from 'dompurify';
import { marked } from 'marked';

const rasterExtension = /\.(?:png|jpe?g|gif|webp|avif)(?:[?#].*)?$/i;
const passiveStyles: Record<string, true> = {
  color: true, 'background-color': true, 'font-family': true, 'font-size': true, 'font-weight': true, 'font-style': true,
  'text-align': true, 'text-decoration': true, 'line-height': true, 'letter-spacing': true, 'white-space': true, 'overflow-wrap': true,
  'word-break': true, border: true, 'border-width': true, 'border-color': true, 'border-style': true, 'border-radius': true,
  padding: true, 'padding-top': true, 'padding-right': true, 'padding-bottom': true, 'padding-left': true,
  margin: true, 'margin-top': true, 'margin-right': true, 'margin-bottom': true, 'margin-left': true,
  width: true, height: true, 'max-width': true, 'max-height': true, 'min-width': true, 'min-height': true,
  display: true, 'list-style-type': true, 'border-collapse': true, 'vertical-align': true,
};
export function localAssetUrl(path: string, base: string): string | null {
  if (!rasterExtension.test(path) || /^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith('/') || path.includes('\\') || path.includes('\0') || /[?#]/.test(path)) return null;
  try {
    const decoded = decodeURIComponent(path);
    if (decoded.startsWith('/') || decoded.includes('\\') || decoded.includes('\0') || /^[a-z][a-z\d+.-]*:/i.test(decoded)) return null;
    const root = new URL(base);
    if (root.protocol !== 'previewasset:' || root.hostname !== 'localhost') return null;
    // Encode the whole relative path so URL dot-segment normalization cannot erase the token.
    return `${base}${encodeURIComponent(decoded)}`;
  } catch { return null; }
}

function sourceDocument(source: string, kind: 'markdown' | 'html'): HTMLTemplateElement {
  const html = kind === 'markdown' ? marked.parse(source, { async: false }) : source;
  // Template contents are inert, including image/frame loads, before sanitization.
  const template = document.createElement('template');
  template.innerHTML = html;
  return template;
}

export function collectPreviewLinks(source: string, kind: 'markdown' | 'html'): Array<{ label: string; url: string }> {
  const links: Array<{ label: string; url: string }> = [];
  for (const anchor of sourceDocument(source, kind).content.querySelectorAll('a[href]')) {
    try {
      const url = new URL(anchor.getAttribute('href') ?? '');
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
      if (!links.some(link => link.url === url.href)) links.push({ label: anchor.textContent?.trim() || url.hostname, url: url.href });
    } catch { /* Local document navigation is intentionally not active. */ }
  }
  return links;
}

export function previewAssetUrls(source: string, kind: 'markdown' | 'html', base: string): Map<string, string> {
  const assets = new Map<string, string>();
  for (const image of sourceDocument(source, kind).content.querySelectorAll('img[src]')) {
    const src = image.getAttribute('src') ?? '';
    const url = localAssetUrl(src, base);
    if (url) assets.set(src, url);
  }
  return assets;
}

export function buildPreviewDocument(source: string, kind: 'markdown' | 'html', assetUrls: Map<string, string>): string {
  const parsed = sourceDocument(source, kind);
  const doc = DOMPurify.sanitize(parsed.content, {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['script','style','iframe','frame','frameset','object','embed','form','input','button','textarea','select','option','meta','base','link','video','audio','source','track','svg','math','template'],
    FORBID_ATTR: ['srcset','autofocus','formaction','action','srcdoc','ping','target','download','background'],
    ALLOW_DATA_ATTR: false,
  });
  const imageSources = new Map([...doc.querySelectorAll('img')].map(image => [image, image.getAttribute('src') ?? '']));
  for (const element of doc.querySelectorAll('*')) {
    if (element instanceof HTMLElement && element.hasAttribute('style')) {
      const safe: string[] = [];
      for (let index = 0; index < element.style.length; index++) {
        const property = element.style.item(index);
        const value = element.style.getPropertyValue(property);
        if (Object.hasOwn(passiveStyles, property) && !/(?:url|expression|var|image-set)\s*\(|@|\\/i.test(value)) safe.push(`${property}:${value}`);
      }
      element.removeAttribute('style');
      if (safe.length) element.setAttribute('style', safe.join(';'));
    }
    for (const attribute of [...element.attributes]) {
      if (attribute.name.startsWith('on') || ['href','src','xlink:href'].includes(attribute.name)) element.removeAttribute(attribute.name);
    }
  }
  for (const image of doc.querySelectorAll('img')) {
    const brokered = assetUrls.get(imageSources.get(image) ?? '');
    if (!brokered) continue;
    try {
      const url = new URL(brokered);
      if (url.protocol === 'previewasset:' && url.hostname === 'localhost' && rasterExtension.test(url.pathname) && !url.search && !url.hash) image.setAttribute('src', url.href);
    } catch { /* No fallback to ambient or network URLs. */ }
  }
  parsed.content.replaceChildren(doc);
  const csp = "default-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; media-src 'none'; font-src 'none'; form-action 'none'; base-uri 'none'; img-src previewasset:; style-src 'unsafe-inline'";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style data-preview-style>body{font:15px/1.65 system-ui,sans-serif;color:#e3e7ee;background:#171c24;padding:20px;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre,code{font-family:ui-monospace,monospace}pre{overflow:auto;background:#11151c;padding:12px}a{color:#9bc6ff}table{border-collapse:collapse}td,th{border:1px solid #455064;padding:6px}blockquote{border-left:3px solid #607087;margin-left:0;padding-left:16px}</style></head><body>${parsed.innerHTML}</body></html>`;
}
