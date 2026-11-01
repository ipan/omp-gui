import { useMemo, useState } from 'react';
import type { ProfileSelection, SessionInfo } from '../../bridge/contract';
export default function SessionPane({ sessions, selectedPath, profile, loading, switching, error, onSelect, onRefresh, onSettings, onOpenFolder }: { sessions: SessionInfo[]; selectedPath: string | null; profile: ProfileSelection; loading: boolean; switching: boolean; error: string; onSelect: (session: SessionInfo) => void; onRefresh: () => void; onSettings: () => void; onOpenFolder: () => void }) {
  const [query, setQuery] = useState(''), [project, setProject] = useState('');
  const projects = useMemo(() => [...new Set(sessions.map(s => s.cwd))].sort(), [sessions]);
  const selectedProject = projects.includes(project) ? project : '';
  const filtered = useMemo(() => sessions.filter(s => (!selectedProject || s.cwd === selectedProject) && `${s.title} ${s.cwd} ${s.status ?? ''}`.toLowerCase().includes(query.toLowerCase())).sort((a, b) => b.modifiedMs - a.modifiedMs), [sessions, query, selectedProject]);
  return <aside className="session-pane" aria-label="Sessions">
    <div className="brand"><span className="brand-mark">O</span><span>omp<span className="brand-subtitle">DESKTOP</span></span><button className="icon-button" onClick={onSettings} aria-label="Open settings" title="Settings (⌘,)">⚙</button></div>
    <div className="session-section-label"><span className="eyebrow">CONVERSATIONS</span><div><button className="icon-button" onClick={onRefresh} disabled={loading || switching} aria-label="Refresh sessions">↻</button><button className="open-folder-button" onClick={onOpenFolder} disabled={switching}>Open Folder…</button></div></div>
    <div className="session-filters">
      <label className="search-field"><span aria-hidden="true">⌕</span><input type="search" aria-label="Search sessions" placeholder="Search sessions" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <label className="project-filter"><span className="sr-only">Filter by project</span><select aria-label="Filter by project" value={projects.includes(project) ? project : ''} onChange={e => setProject(e.target.value)}><option value="">All projects · {projects.length}</option>{projects.map(path => <option value={path} key={path}>{path}</option>)}</select></label>
    </div>
    {error && <div className="notice notice-error" role="alert">{error}<button onClick={onRefresh}>Try again</button></div>}
    <nav className="session-list" aria-label="Session list" aria-busy={loading}>
      {loading && !sessions.length && <p className="empty-state">Discovering sessions…</p>}
      {!loading && !filtered.length && <p className="empty-state">{sessions.length ? 'No matching conversations.' : 'No sessions found.'}<small>{sessions.length ? 'Try another search or project.' : 'Sessions created in OMP appear automatically. Check your profile or session root in Settings.'}</small></p>}
      {filtered.map(session => <button className={`session-row ${session.path === selectedPath ? 'is-selected' : ''}`} aria-current={session.path === selectedPath ? 'page' : undefined} disabled={switching} key={session.path} title={`${session.cwd}\n${session.path}${session.problem ? `\n${session.problem}` : ''}`} onClick={() => onSelect(session)}>
        <span className="session-title">{session.title || 'Untitled session'}</span>
        <span className="session-project">{session.cwd.split('/').filter(Boolean).at(-1) || session.cwd || 'Unavailable project'}</span>
        <span className="session-meta"><time dateTime={new Date(session.modifiedMs).toISOString()}>{new Date(session.modifiedMs).toLocaleDateString([], { month: 'short', day: 'numeric' })}</time>{session.status && <span title="Recorded status; not a live process indicator">{session.status}</span>}{session.problem && <span className="session-problem">⚠ metadata</span>}</span>
      </button>)}
    </nav>
    <footer className="session-footer"><span className="profile-indicator" /><div><strong>{profile.name || 'Environment / default'}</strong><small title={profile.sessionRoot || 'OMP profile session roots'}>{profile.sessionRoot || 'Automatic session discovery'}</small></div><span className="session-count">{sessions.length}</span></footer>
  </aside>;
}
