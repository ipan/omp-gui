import { useEffect, useRef, useState } from 'react';
import { getFileMetadata, grantFileAccess, listWorkspaceRoots, resolveFile } from '../../bridge/client';
import { errorText, type FileMetadata, type FileRef, type WorkspaceRoot } from '../../bridge/contract';
import PreviewPane from '../preview/PreviewPane';
import TreeBrowser from './TreeBrowser';
import RecentBrowser from './RecentBrowser';
import './files.css';

type Props = { generation: number | null; mode: 'tree' | 'recent'; onModeChange: (mode: 'tree' | 'recent') => void; selectedPath?: string | null; selectionRequest?: number; revision?: number };
export default function FilePane({ generation, mode, onModeChange, selectedPath, selectionRequest = 0, revision = 0 }: Props) {
  const [roots, setRoots] = useState<WorkspaceRoot[]>([]);
  const [file, setFile] = useState<FileRef | null>(null);
  const [metadata, setMetadata] = useState<FileMetadata | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const [granting, setGranting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [browserHeight, setBrowserHeight] = useState(35);
  const [previewMode, setPreviewMode] = useState(false);
  const pendingOpen = useRef(false);
  const recentPath = useRef<string | null>(null);
  const selectedRef = useRef<FileRef | null>(null);
  const request = useRef(0);
  const currentGeneration = useRef(generation);
  currentGeneration.current = generation;

  useEffect(() => { request.current++; pendingOpen.current = false; recentPath.current = null; selectedRef.current = null; setRoots([]); setFile(null); setMetadata(null); setError(null); setPendingPath(null); setGranting(false); setPreviewMode(false); }, [generation]);
  useEffect(() => {
    if (generation === null) return;
    let active = true;
    void listWorkspaceRoots(generation).then(items => { if (active) setRoots(items); }).catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [generation, revision, refresh]);
  useEffect(() => {
    if (selectedPath && generation !== null) void selectPath(selectedPath, true);
  }, [selectedPath, selectionRequest]);

  async function showMetadata(selected: FileRef, ticket: number) {
    try {
      const result = await getFileMetadata(generation!, selected);
      if (ticket === request.current && currentGeneration.current === generation) setMetadata(result);
    } catch (cause) {
      if (ticket === request.current && currentGeneration.current === generation) setError(errorText(cause));
    }
  }
  async function selectTreeFile(selected: FileRef, open: boolean) {
    if (generation === null) return;
    const sameSelection = selectedRef.current?.rootId === selected.rootId && selectedRef.current?.relativePath === selected.relativePath;
    const ticket = open && sameSelection ? request.current : ++request.current;
    recentPath.current = null;
    pendingOpen.current = open;
    selectedRef.current = selected;
    setFile(selected); setPendingPath(null); setError(null);
    if (!sameSelection) setMetadata(null);
    if (open) setPreviewMode(true);
    else setPreviewMode(false);
    await showMetadata(selected, ticket);
  }
  async function selectPath(path: string, open: boolean) {
    if (generation === null) return;
    const samePath = recentPath.current === path;
    const ticket = open && samePath ? request.current : ++request.current;
    if (!samePath) { selectedRef.current = null; setMetadata(null); }
    recentPath.current = path;
    pendingOpen.current = open;
    setFile(null); setError(null); setPendingPath(path);
    try {
      const resolved = await resolveFile(generation, path);
      if (ticket !== request.current || currentGeneration.current !== generation) return;
      const sameSelection = selectedRef.current?.rootId === resolved.rootId && selectedRef.current?.relativePath === resolved.relativePath;
      selectedRef.current = resolved;
      setFile(resolved); setPendingPath(null);
      if (!sameSelection) setMetadata(null);
      if (pendingOpen.current) setPreviewMode(true);
      else setPreviewMode(false);
      await showMetadata(resolved, ticket);
    } catch (cause) {
      if (ticket === request.current && currentGeneration.current === generation) { selectedRef.current = null; setMetadata(null); setError(errorText(cause)); }
    }
  }
  async function grant() {
    if (generation === null) return;
    setGranting(true); setError(null);
    try {
      const root = await grantFileAccess(generation);
      if (currentGeneration.current !== generation) return;
      if (root) { setRefresh(value => value + 1); if (pendingPath) await selectPath(pendingPath, pendingOpen.current); }
    } catch (cause) { if (currentGeneration.current === generation) setError(errorText(cause)); }
    finally { if (currentGeneration.current === generation) setGranting(false); }
  }
  return <aside className="file-pane" aria-label="Workspace browser and viewer">
    <header className="file-pane-header"><h2>Files</h2><div role="group" aria-label="Browser mode"><button aria-pressed={mode === 'tree'} onClick={() => onModeChange('tree')}>Tree</button><button aria-pressed={mode === 'recent'} onClick={() => onModeChange('recent')}>Recent</button></div><button disabled={generation === null || granting} onClick={() => void grant()}>{granting ? 'Choosing…' : 'Grant access…'}</button></header>
    {generation === null ? <p className="file-empty">Select a session to browse its workspace.</p> : <>
      {error && <p className="file-error" role="alert">{error}{pendingPath && <span className="pending-path">{pendingPath}</span>}</p>}
      <div className="file-browser" style={{ height: `${browserHeight}%`, display: previewMode ? 'none' : undefined }}>
        {mode === 'tree' ? <TreeBrowser generation={generation} roots={roots} revision={revision + refresh} selected={file} onSelect={(selected, open) => void selectTreeFile(selected, open)} /> : <RecentBrowser generation={generation} revision={revision + refresh} onSelect={(path, open) => void selectPath(path, open)} />}
        {metadata && !pendingPath && !previewMode && <footer className="file-metadata"><strong>{metadata.name}</strong><span>{metadata.size.toLocaleString()} bytes</span>{metadata.modifiedMs > 0 && <time>{new Date(metadata.modifiedMs).toLocaleString()}</time>}</footer>}
      </div>
      {!previewMode && <div className="file-divider"><input type="range" aria-label="File browser height" min={15} max={70} value={browserHeight} onChange={event => setBrowserHeight(Number(event.target.value))} /></div>}
      {previewMode && <button className="file-back" onClick={() => { pendingOpen.current = false; setPreviewMode(false); }}>Back</button>}
      <div className="file-preview" style={{ display: previewMode ? undefined : 'none' }}>
        <PreviewPane generation={generation} file={previewMode ? file : null} revision={revision + refresh} />
      </div>
    </>}
  </aside>;
}
