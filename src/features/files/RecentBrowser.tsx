import { useEffect, useState } from 'react';
import { getRecentFiles } from '../../bridge/client';
import { errorText, type RecentFile } from '../../bridge/contract';

export default function RecentBrowser({ generation, revision, onSelect }: { generation: number; revision: number; onSelect: (path: string, open: boolean) => void }) {
  const [files, setFiles] = useState<RecentFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(null);
    void getRecentFiles(generation).then(items => { if (active) setFiles(items); }).catch(cause => { if (active) setError(errorText(cause)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [generation, revision]);
  return <div className="recent-browser">
    <p className="recent-note">Successful file operations on this session’s active branch. Older or compacted history may omit activity; viewer-only opens are not included.</p>
    {loading && <p role="status">Loading activity…</p>}
    {error && <p className="file-error" role="alert">{error}</p>}
    {!loading && !error && !files.length && <p className="file-empty">No recorded file activity on this branch.</p>}
    <ul>{files.map(file => <li key={file.path}><button className="recent-row" disabled={file.status === 'missing'} title={file.path} onClick={() => onSelect(file.path, false)} onDoubleClick={() => onSelect(file.path, true)}><strong>{file.path.split('/').pop()}</strong><span className="recent-path">{file.path}</span><span className="recent-badges">{file.operations.map(operation => <small key={operation} className={`operation-${operation}`}>{operation}</small>)}{file.status !== 'available' && <small>{file.status === 'missing' ? 'Missing' : 'Access required'}</small>}</span><time>{file.latestTime > 0 ? new Date(file.latestTime).toLocaleString() : 'Time unavailable'}</time></button></li>)}</ul>
  </div>;
}
