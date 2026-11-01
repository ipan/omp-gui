import { useEffect, useState } from 'react';
import { listDirectory } from '../../bridge/client';
import { errorText, type FileRef, type TreeEntry, type WorkspaceRoot } from '../../bridge/contract';

type DirectoryProps = { generation: number; directory: FileRef; label: string; revision: number; selected: FileRef | null; onSelect: (file: FileRef, open: boolean) => void; root?: boolean };
function Directory({ generation, directory, label, revision, selected, onSelect, root = false }: DirectoryProps) {
  const [expanded, setExpanded] = useState(false);
  const [entries, setEntries] = useState<TreeEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    setLoading(true); setError(null);
    void listDirectory(generation, directory).then(items => { if (active) setEntries(items); }).catch(cause => { if (active) setError(errorText(cause)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [generation, directory.rootId, directory.relativePath, expanded, revision]);
  return <li role="treeitem" aria-expanded={expanded} className={root ? 'tree-root' : ''}>
    <button className="tree-row directory-row" title={label} onClick={() => setExpanded(value => !value)} onKeyDown={event => { if (event.key === 'ArrowRight') { event.preventDefault(); setExpanded(true); } if (event.key === 'ArrowLeft') { event.preventDefault(); setExpanded(false); } }}>{expanded ? '▾' : '▸'} <span>{label}</span></button>
    {expanded && <ul role="group">
      {loading && <li role="none" className="tree-status">Loading…</li>}
      {error && <li role="none" className="file-error">{error}</li>}
      {!loading && !error && !entries.length && <li role="none" className="tree-status">Empty directory</li>}
      {!error && entries.map(entry => entry.kind === 'directory' ? <Directory key={entry.file.relativePath} generation={generation} directory={entry.file} label={entry.name} revision={revision} selected={selected} onSelect={onSelect} /> : <li key={entry.file.relativePath} role="treeitem" aria-selected={selected?.rootId === entry.file.rootId && selected?.relativePath === entry.file.relativePath}><button className="tree-row file-row" title={entry.file.relativePath} onClick={() => onSelect(entry.file, false)} onDoubleClick={() => onSelect(entry.file, true)}><span aria-hidden="true">{entry.kind === 'symlink' ? '↗' : '·'}</span> <span>{entry.name}</span></button></li>)}
    </ul>}
  </li>;
}
export default function TreeBrowser({ generation, roots, revision, selected, onSelect }: { generation: number; roots: WorkspaceRoot[]; revision: number; selected: FileRef | null; onSelect: (file: FileRef, open: boolean) => void }) {
  return <ul role="tree" aria-label="Workspace files" className="workspace-tree">{roots.map(root => root.available ? <Directory key={root.id} generation={generation} directory={{ rootId: root.id, relativePath: '' }} label={root.path} revision={revision} selected={selected} onSelect={onSelect} root /> : <li role="treeitem" key={root.id} className="unavailable-root"><span>{root.path}</span><small>Unavailable: missing or permission denied</small></li>)}</ul>;
}
