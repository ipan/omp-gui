import { useEffect, useRef, useState } from 'react';
import { TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';
import type { PreviewInfo } from '../../bridge/contract';
import { errorText } from '../../bridge/contract';
import { createPdfSource } from './pdf';
import { findPdfTextMatches, highlightPdfText } from './search';

type Match = { page: number; offset: number };
export default function PdfPreview({ info }: { info: PreviewInfo }) {
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Match[]>([]);
  const [matchIndex, setMatchIndex] = useState(-1);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const pageContainer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    let encrypted = false;
    setDocument(null); setPage(1); setError(null); setQuery(''); setMatches([]); setMatchIndex(-1);
    const source = createPdfSource(info, cause => { if (active) setError(errorText(cause)); });
    source.loadingTask.onPassword = () => {
      encrypted = true;
      if (active) setError('Encrypted PDF: this document requires a password. Open it externally to unlock it.');
      void source.destroy();
    };
    void source.loadingTask.promise.then(pdf => {
      if (active) setDocument(pdf);
    }).catch(cause => { if (active && !encrypted) setError(`Malformed or unavailable PDF: ${errorText(cause)}`); });
    return () => { active = false; void source.destroy(); };
  }, [info.id]);

  useEffect(() => {
    if (!document) return;
    let active = true;
    let render: RenderTask | undefined;
    let textLayer: TextLayer | undefined;
    setRendering(true);
    void (async () => {
      const pdfPage = await document.getPage(page);
      if (!active || !canvas.current || !layer.current || !pageContainer.current) return;
      const viewport = pdfPage.getViewport({ scale: zoom });
      const ratio = window.devicePixelRatio || 1;
      const target = canvas.current;
      const context = target.getContext('2d');
      if (!context) throw new Error('Canvas rendering is unavailable');
      target.width = Math.floor(viewport.width * ratio); target.height = Math.floor(viewport.height * ratio);
      target.style.width = `${viewport.width}px`; target.style.height = `${viewport.height}px`;
      pageContainer.current.style.width = `${viewport.width}px`; pageContainer.current.style.height = `${viewport.height}px`;
      layer.current.replaceChildren();
      layer.current.style.setProperty('--scale-factor', String(viewport.scale));
      layer.current.style.setProperty('--total-scale-factor', String(viewport.scale));
      render = pdfPage.render({ canvas: target, canvasContext: context, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
      await render.promise;
      if (!active) return;
      const text = await pdfPage.getTextContent();
      if (!active || !layer.current) return;
      textLayer = new TextLayer({ textContentSource: text, container: layer.current, viewport });
      await textLayer.render();
      if (!active) return;
      const selected = matches[matchIndex];
      const highlighted = highlightPdfText(textLayer.textDivs, textLayer.textContentItemsStr, query, selected?.page === page ? selected.offset : undefined);
      highlighted?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    })().catch(cause => { if (active && !(cause instanceof Error && cause.name === 'RenderingCancelledException')) setError(errorText(cause)); }).finally(() => { if (active) setRendering(false); });
    return () => { active = false; render?.cancel(); textLayer?.cancel(); };
  }, [document, page, zoom, query, matchIndex, matches]);

  useEffect(() => {
    if (!document || !query.trim()) { setMatches([]); setMatchIndex(-1); setSearching(false); return; }
    let active = true;
    const timer = window.setTimeout(() => {
      setSearching(true);
      void (async () => {
        const found: Match[] = [];
        for (let number = 1; number <= document.numPages && active; number++) {
          const pdfPage = await document.getPage(number);
          const content = await pdfPage.getTextContent();
          if (!active) return;
          const items = content.items.flatMap(item => 'str' in item ? [item.str] : []);
          for (const offset of findPdfTextMatches(items, query)) found.push({ page: number, offset });
        }
        if (active) { setMatches(found); setMatchIndex(found.length ? 0 : -1); if (found.length) setPage(found[0].page); }
      })().catch(cause => { if (active) setError(errorText(cause)); }).finally(() => { if (active) setSearching(false); });
    }, 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [document, query]);

  function moveMatch(direction: number) {
    if (!matches.length) return;
    const next = (matchIndex + direction + matches.length) % matches.length;
    setMatchIndex(next); setPage(matches[next].page);
  }
  return <div className="pdf-preview">
    <div className="preview-toolbar" aria-label="PDF controls">
      <button disabled={!document || page <= 1} onClick={() => setPage(value => value - 1)} aria-label="Previous page">‹</button>
      <label>Page <input type="number" min={1} max={document?.numPages ?? 1} value={page} onChange={event => { const value = Number(event.target.value); if (document && value >= 1 && value <= document.numPages) setPage(value); }} /></label>
      <span>of {document?.numPages ?? '…'}</span>
      <button disabled={!document || page >= document.numPages} onClick={() => setPage(value => value + 1)} aria-label="Next page">›</button>
      <button aria-label="Zoom out" disabled={zoom <= 0.25} onClick={() => setZoom(value => Math.max(0.25, value - 0.25))}>−</button>
      <output>{Math.round(zoom * 100)}%</output>
      <button aria-label="Zoom in" disabled={zoom >= 4} onClick={() => setZoom(value => Math.min(4, value + 0.25))}>+</button>
    </div>
    <div className="preview-toolbar"><input aria-label="Find PDF text" placeholder="Find embedded text…" value={query} onChange={event => setQuery(event.target.value)} /><button disabled={!matches.length} onClick={() => moveMatch(-1)} aria-label="Previous match">↑</button><button disabled={!matches.length} onClick={() => moveMatch(1)} aria-label="Next match">↓</button><output aria-live="polite">{searching ? 'Searching…' : query ? `${matchIndex + 1}/${matches.length}` : ''}</output></div>
    {error && <p className="file-error" role="alert">{error}</p>}
    {!document && !error && <p role="status">Loading PDF…</p>}
    <div className="pdf-scroll" aria-busy={rendering}><div ref={pageContainer} className="pdf-page"><canvas ref={canvas} /><div ref={layer} className="textLayer" /></div></div>
    <p className="preview-note">Search and selection use embedded text. Scanned pages without a text layer require OCR in another application.</p>
  </div>;
}
