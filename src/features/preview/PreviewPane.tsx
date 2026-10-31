import { lazy, Suspense, useEffect, useState } from 'react';
import { closePreview, openExternal, openPreview } from '../../bridge/client';
import { errorText, type FileRef, type PreviewInfo } from '../../bridge/contract';
import TextPreview from './TextPreview';
import MarkupPreview from './MarkupPreview';
import { readTextPreview } from './text';

const PdfPreview = lazy(() => import('./PdfPreview'));

type Loaded = { info: PreviewInfo; text: string | null };
export default function PreviewPane({ generation, file, revision = 0 }: { generation: number; file: FileRef | null; revision?: number }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [externalError, setExternalError] = useState<string | null>(null);
  const [source, setSource] = useState(false);
  const [updated, setUpdated] = useState(false);
  useEffect(() => { setSource(false); setUpdated(false); }, [generation, file?.rootId, file?.relativePath]);
  useEffect(() => { if (revision) setUpdated(true); }, [revision]);
  useEffect(() => {
    const abort = new AbortController();
    let id: string | null = null;
    setLoaded(null); setError(null); setExternalError(null);
    if (!file) { setLoading(false); return; }
    setLoading(true);
    void (async () => {
      const info = await openPreview(generation, file);
      id = info.id;
      if (abort.signal.aborted) { await closePreview(id); return; }
      const text = ['text','markdown','html'].includes(info.kind) ? await readTextPreview(info, abort.signal) : null;
      if (!abort.signal.aborted) setLoaded({ info, text });
    })().catch(cause => { if (!abort.signal.aborted) setError(errorText(cause)); if (id) void closePreview(id).catch(() => {}); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => { abort.abort(); if (id) void closePreview(id).catch(() => {}); };
  }, [generation, file?.rootId, file?.relativePath, revision]);

  async function external() {
    if (!file) return;
    setExternalError(null);
    try { await openExternal(generation, file); } catch (cause) { setExternalError(errorText(cause)); }
  }
  const markup = loaded?.info.kind === 'html' || loaded?.info.kind === 'markdown';
  return <section className="preview-pane" aria-label="File viewer">
    <header className="preview-heading"><strong title={file?.relativePath}>{loaded?.info.name ?? (file?.relativePath.split('/').pop() || 'Preview')}</strong>{updated && <small title="Refreshed after workspace activity">Updated</small>}{file && <button title="Open a validated read-only snapshot, never the mutable workspace original. Scripts and executables are refused." onClick={() => void external()}>Open read-only copy ↗</button>}</header>
    {loaded && <div className="preview-metadata">{loaded.info.mime} · {loaded.info.size.toLocaleString()} bytes{loaded.info.modifiedMs > 0 && ` · ${new Date(loaded.info.modifiedMs).toLocaleString()}`}</div>}
    {markup && <div className="preview-toolbar" aria-label="Document mode"><button aria-pressed={!source} onClick={() => setSource(false)}>Rendered</button><button aria-pressed={source} onClick={() => setSource(true)}>Source</button></div>}
    {externalError && <p className="file-error" role="alert">{externalError}</p>}
    {error && <p className="file-error" role="alert">{error}</p>}
    {loading && <p role="status" className="file-empty">Loading file…</p>}
    {!file && <p className="file-empty">Select a file in Tree or Recent to preview it.</p>}
    {loaded && <div className="preview-body">
      {loaded.info.kind === 'pdf' && <Suspense fallback={<p className="file-empty" role="status">Loading PDF viewer…</p>}><PdfPreview key={loaded.info.id} info={loaded.info} /></Suspense>}
      {loaded.info.kind === 'external' && <div className="file-empty"><h3>Open a read-only Office copy</h3><p>Word, PowerPoint, and Excel files are not rendered inside OMP GUI. This action opens a private read-only copy in the associated application, not the workspace original. Changes to the copy do not update the workspace file.</p></div>}
      {loaded.info.kind === 'binary' && <p className="file-empty">Binary file: no embedded text preview is available. Only validated passive document formats can be opened as read-only copies; scripts, executables, and launchers are refused.</p>}
      {loaded.text !== null && <>
        <div className="preview-surface" hidden={markup && !source}><TextPreview text={loaded.text} name={loaded.info.name} /></div>
        {markup && <div className="preview-surface" hidden={source}><MarkupPreview source={loaded.text} kind={loaded.info.kind as 'html' | 'markdown'} assetBase={loaded.info.assetBase} /></div>}
      </>}
    </div>}
  </section>;
}
