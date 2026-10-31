// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildPreviewDocument, collectPreviewLinks, localAssetUrl } from './html';
import { decodeText } from './text';

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
describe('untrusted preview isolation', () => {
  it('preserves passive inline presentation while dropping CSS fetches and active properties', () => {
    const doc = parse(buildPreviewDocument('<p style="color: red; font-weight: bold; background: url(https://evil.test/x); position: fixed">Styled</p>', 'html', new Map()));
    const style = doc.querySelector('p')?.style;
    expect(style?.color).toBe('red'); expect(style?.fontWeight).toBe('bold');
    expect(style?.background).toBe(''); expect(style?.position).toBe('');
  });
  it('removes execution, automatic navigation, forms, frames and CSS network capabilities', () => {
    const doc = parse(buildPreviewDocument('<base href="https://evil.test"><meta http-equiv="refresh" content="0;url=https://evil.test"><script>alert(1)</script><iframe srcdoc="x"></iframe><form action="https://evil.test"><input autofocus></form><img src="https://evil.test/x" onerror="alert(1)"><div style="background:url(https://evil.test)">safe</div><style>@import "https://evil.test";</style>', 'html', new Map()));
    expect(doc.querySelector('script,base,iframe,form,input,[onerror],[autofocus],[style],style:not([data-preview-style])')).toBeNull();
    expect(doc.querySelector('meta[http-equiv="refresh"]')).toBeNull();
    expect(doc.querySelector('img')?.hasAttribute('src')).toBe(false);
    expect(doc.body.textContent).toContain('safe');
  });
  it('allows only brokered local images, never arbitrary caller URLs or active SVG', () => {
    const doc = parse(buildPreviewDocument('<img src="images/a.png"><img src="x.svg"><a href="https://example.org">example</a>', 'html', new Map([['images/a.png','previewasset://localhost/token/images/a.png'],['x.svg','https://evil.test/x.svg']])));
    expect(doc.images[0].getAttribute('src')).toBe('previewasset://localhost/token/images/a.png');
    expect(doc.images[1].hasAttribute('src')).toBe(false);
    expect(doc.querySelector('a')?.hasAttribute('href')).toBe(false);
    expect(collectPreviewLinks('<a href="javascript:alert(1)">bad</a><a href="https://example.org">ok</a>', 'html')).toEqual([{label:'ok',url:'https://example.org/'}]);
  });
  it('renders Markdown without granting raw HTML extra permissions', () => {
    const doc = parse(buildPreviewDocument('# Heading\n\n<script>bad()</script>\n\n![local](picture.png)', 'markdown', new Map([['picture.png','previewasset://localhost/token/picture.png']])));
    expect(doc.querySelector('h1')?.textContent).toBe('Heading'); expect(doc.querySelector('script')).toBeNull();
    expect(doc.images[0].getAttribute('src')).toContain('previewasset:');
  });
  it('resolves only relative image paths against the preview token', () => {
    expect(localAssetUrl('a b.png','previewasset://localhost/token/')).toBe('previewasset://localhost/token/a%20b.png');
    expect(localAssetUrl('a%20b.png','previewasset://localhost/token/')).toBe('previewasset://localhost/token/a%20b.png');
    expect(localAssetUrl('%2Fetc%2Fsecret.png','previewasset://localhost/token/')).toBeNull();
    expect(localAssetUrl('../shared/a.png','previewasset://localhost/token/')).toBe('previewasset://localhost/token/..%2Fshared%2Fa.png');
    for (const path of ['/etc/passwd','https://evil.test/x','data:image/png,x','x.svg','a\\b.png']) expect(localAssetUrl(path,'previewasset://localhost/token/')).toBeNull();
  });
});
describe('text encoding', () => {
  it('decodes BOM UTF16 in both byte orders without replacement', () => {
    expect(decodeText(new Uint8Array([0xff,0xfe,72,0,105,0]))).toBe('Hi');
    expect(decodeText(new Uint8Array([0xfe,0xff,0,72,0,105]))).toBe('Hi');
    expect(() => decodeText(new Uint8Array([0xff,0xfe,72]))).toThrow();
    expect(() => decodeText(new Uint8Array([0xff,0xfd]))).toThrow();
  });
});
