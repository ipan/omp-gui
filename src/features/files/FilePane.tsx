import { useEffect, useRef, useState } from 'react';
import { grantFileAccess, listWorkspaceRoots, resolveFile } from '../../bridge/client';
import { errorText, type FileRef, type WorkspaceRoot } from '../../bridge/contract';
import PreviewPane from '../preview/PreviewPane';
import TreeBrowser from './TreeBrowser';
import RecentBrowser from './RecentBrowser';
import './files.css';

type Props = { generation: number | null; mode: 'tree' | 'recent'; onModeChange: (mode: 'tree' | 'recent') => void; selectedPath?: string | null; revision?: number };
export default function FilePane({ generation, mode, onModeChange, selectedPath, revision = 0 }: Props) {
  const [roots, setRoots] = useState<WorkspaceRoot[]>([]);
  const [file, setFile] = useState<FileRef | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const [granting, setGranting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [browserHeight, setBrowserHeight] = useState(35);
  const request = useRef(0);
  const currentGeneration = useRef(generation);
  currentGeneration.current = generation;
  useEffect(() => { request.current++; setRoots([]); setFile(null); setError(null); setPendingPath(null); setGranting(false); }, [generation]);
  useEffect(() => {
    if (generation === null) return;
    let active = true;
    void listWorkspaceRoots(generation).then(items => { if (active) setRoots(items); }).catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [generation, revision, refresh]);
  useEffect(() => {
    if (selectedPath && generation !== null) void selectPath(selectedPath);
    // Path clicks come from the conversation; generation changes reset the file instead of reopening it.
  }, [selectedPath]);

  async function selectPath(path: string) {
    if (generation === null) return;
    const ticket = ++request.current;
    setFile(null); setError(null); setPendingPath(path);
    try {
      const resolved = await resolveFile(generation, path);
      if (ticket === request.current && currentGeneration.current === generation) { setFile(resolved); setPendingPath(null); }
    } catch (cause) { if (ticket === request.current && currentGeneration.current === generation) setError(errorText(cause)); }
  }
  async function grant() {
    if (generation === null) return;
    setGranting(true); setError(null);
    try {
      const root = await grantFileAccess(generation);
      if (currentGeneration.current !== generation) return;
      if (root) { setRefresh(value => value + 1); if (pendingPath) await selectPath(pendingPath); }
    } catch (cause) { if (currentGeneration.current === generation) setError(errorText(cause)); }
    finally { if (currentGeneration.current === generation) setGranting(false); }
  }
  return <aside className="file-pane" aria-label="Workspace browser and viewer">
    <header className="file-pane-header"><h2>Files</h2><div role="group" aria-label="Browser mode"><button aria-pressed={mode === 'tree'} onClick={() => onModeChange('tree')}>Tree</button><button aria-pressed={mode === 'recent'} onClick={() => onModeChange('recent')}>Recent</button></div><button disabled={generation === null || granting} onClick={() => void grant()}>{granting ? 'Choosing…' : 'Grant access…'}</button></header>
    {generation === null ? <p className="file-empty">Select a session to browse its workspace.</p> : <>
      <div className="file-browser" style={{ height: `${browserHeight}%` }}>
        {error && <p className="file-error" role="alert">{error}{pendingPath && <span className="pending-path">{pendingPath}</span>}</p>}
        {mode === 'tree' ? <TreeBrowser generation={generation} roots={roots} revision={revision + refresh} selected={file} onSelect={selected => { request.current++; setFile(selected); setPendingPath(null); setError(null); }} /> : <RecentBrowser generation={generation} revision={revision + refresh} onSelect={path => void selectPath(path)} />}
      </div>
      <div className="file-divider"><input type="range" aria-label="File browser height" min={15} max={70} value={browserHeight} onChange={event => setBrowserHeight(Number(event.target.value))} /></div>
      <PreviewPane generation={generation} file={file} revision={revision + refresh} />
    </>}
  </aside>;
}
