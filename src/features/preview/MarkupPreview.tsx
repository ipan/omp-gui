import { useMemo, useState } from 'react';
import { openUrl } from '../../bridge/client';
import { errorText } from '../../bridge/contract';
import { buildPreviewDocument, collectPreviewLinks, previewAssetUrls } from './html';

export default function MarkupPreview({ source, kind, assetBase }: { source: string; kind: 'markdown' | 'html'; assetBase?: string }) {
  const [error, setError] = useState<string | null>(null);
  const document = useMemo(() => buildPreviewDocument(source, kind, assetBase ? previewAssetUrls(source, kind, assetBase) : new Map()), [source, kind, assetBase]);
  const links = useMemo(() => collectPreviewLinks(source, kind), [source, kind]);
  return <div className="markup-preview">
    <iframe title="Isolated document preview" sandbox="" referrerPolicy="no-referrer" srcDoc={document} />
    {links.length > 0 && <details className="preview-links"><summary>External links ({links.length})</summary><p>Links open in your browser only when selected here.</p>{links.map(link => <button key={link.url} title={link.url} onClick={() => { setError(null); void openUrl(link.url).catch(e => setError(errorText(e))); }}>{link.label} ↗</button>)}</details>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
