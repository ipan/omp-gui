import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { listDirectory, listWorkspaceRoots, openUrl } from '../../bridge/client';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { FileRef, SessionOptions, TreeEntry, WorkspaceRoot } from '../../bridge/contract';
import { readable, record, string } from './normalize';
import type { ConversationState } from './state';
import { buildTranscript } from './transcript';
import RuntimeActivity from './RuntimeActivity';
import { groupRuntimeNotices } from './runtimeNotices';
type SlashCandidate = { label: string; insert: string; description?: string };
function slashSuggestions(draft: string, caret: number, commands: ConversationState['availableCommands']): { start: number; end: number; options: SlashCandidate[] } | null {
  const before = draft.slice(0, caret), match = /(?:^|\s)(\/[^\s]*)(?:\s+([^\s]*))?$/.exec(before);
  if (!match) return null;
  const start = match.index! + match[0].lastIndexOf('/'), commandPart = match[1].slice(1);
  const command = commands.find(row => row.name.toLowerCase() === commandPart.toLowerCase() || row.aliases?.some(alias => alias.toLowerCase() === commandPart.toLowerCase()));
  const hasSubcommand = match[2] !== undefined && (match[2] !== '' || command !== undefined);
  if (hasSubcommand && !command) return null;
  let options: SlashCandidate[];
  if (hasSubcommand && command) {
    const subPart = match[2];
    options = (command.subcommands ?? []).filter(sub => sub.name.toLowerCase().startsWith(subPart.toLowerCase())).map(sub => ({ label: `/${command.name} ${sub.name}`, insert: `/${command.name} ${sub.name}`, description: sub.description }));
  } else {
    const query = commandPart.toLowerCase();
    options = commands.filter(row => row.name.toLowerCase().startsWith(query) || row.aliases?.some(alias => alias.toLowerCase().startsWith(query))).map(row => ({ label: `/${row.name}`, insert: `/${row.name}`, description: row.description }));
  }
  const lineEnd = draft.indexOf('\n', start);
  const currentLine = draft.slice(start, lineEnd === -1 ? undefined : lineEnd);
  const token = currentLine.match(hasSubcommand ? /^\/[^\s]*\s+[^\s]*/ : /^\/[^\s]*/)?.[0] ?? match[1];
  return options.length ? { start, end: start + token.length, options } : null;
}
import MessageView, { ToolCard } from './MessageView';
export default function ConversationPane({ state, options, thinkingVisible, onThinkingVisible, onSend, onStop, onModel, onThinking, onAutoApprove, onReconnect, onPath, onError, controlsBusy }: { state: ConversationState; options: SessionOptions | null; thinkingVisible: boolean; onThinkingVisible: (value: boolean) => void; onSend: (text: string) => Promise<boolean>; onStop: () => void; onModel: (provider: string, id: string) => void; onThinking: (level: string) => void; onAutoApprove?: (enabled: boolean) => void; onReconnect: () => void; onPath: (path: string) => void; onError: (error: unknown) => void; controlsBusy: boolean }) {
  const [draft, setDraft] = useState(''), [sending, setSending] = useState(false), [following, setFollowing] = useState(true), [completedOutputExpanded, setCompletedOutputExpanded] = useState(false);
  const [suggestionCaret, setSuggestionCaret] = useState<number | null>(null), [suggestionsDismissed, setSuggestionsDismissed] = useState(false), [activeSuggestion, setActiveSuggestion] = useState(0);
  const scroll = useRef<HTMLDivElement>(null), follow = useRef(true), editor = useRef<HTMLTextAreaElement>(null), suggestionList = useRef<HTMLDivElement>(null);
  const [workspaceOpen, setWorkspaceOpen] = useState(false), [workspaceDismissed, setWorkspaceDismissed] = useState(false), [workspaceRoots, setWorkspaceRoots] = useState<WorkspaceRoot[]>([]), [workspaceRootsLoaded, setWorkspaceRootsLoaded] = useState(false), [workspaceRoot, setWorkspaceRoot] = useState<WorkspaceRoot | null>(null), [workspaceDirectory, setWorkspaceDirectory] = useState<FileRef | null>(null), [workspaceEntries, setWorkspaceEntries] = useState<TreeEntry[]>([]), [workspaceEntriesLoaded, setWorkspaceEntriesLoaded] = useState(false);
  const workspaceRequest = useRef(0);
  const lastWorkspaceGeneration = useRef(state.generation);
  const suggestionState = slashSuggestions(draft, suggestionCaret ?? draft.length, state.availableCommands);
  const suggestions = suggestionsDismissed ? null : suggestionState;
  const workspaceTrigger = /(?:^|\s)@(?:[^\s]*)$/.test(draft.slice(0, suggestionCaret ?? draft.length));
  const dismissWorkspace = () => { workspaceRequest.current++; setWorkspaceDismissed(true); setWorkspaceOpen(false); setWorkspaceRoot(null); setWorkspaceDirectory(null); setWorkspaceEntries([]); setWorkspaceEntriesLoaded(false); };
  const openWorkspace = () => {
    if (!state.generation || !state.session || ['connecting', 'disconnected'].includes(state.phase)) return;
    const generation = state.generation, request = ++workspaceRequest.current;
    setWorkspaceOpen(true); setWorkspaceRoots([]); setWorkspaceRootsLoaded(false); setWorkspaceRoot(null); setWorkspaceDirectory(null); setWorkspaceEntries([]); setWorkspaceEntriesLoaded(false);
    void listWorkspaceRoots(generation).then(roots => {
      if (workspaceRequest.current !== request || generation !== state.generation) return;
      setWorkspaceRoots(roots.filter(root => root.available)); setWorkspaceRootsLoaded(true);
    }).catch(error => { if (workspaceRequest.current === request && generation === state.generation) { dismissWorkspace(); onError(error); } });
  };
  const navigateWorkspace = (root: WorkspaceRoot, directory: FileRef) => {
    const generation = state.generation, request = ++workspaceRequest.current;
    setWorkspaceRoot(root); setWorkspaceDirectory(directory); setWorkspaceEntries([]); setWorkspaceEntriesLoaded(false);
    void listDirectory(generation, directory).then(entries => {
      if (workspaceRequest.current === request && generation === state.generation) { setWorkspaceEntries(entries); setWorkspaceEntriesLoaded(true); }
    }).catch(error => { if (workspaceRequest.current === request && generation === state.generation) { dismissWorkspace(); onError(error); } });
  };
  const selectSuggestion = (candidate: SlashCandidate) => {
    if (!suggestionState) return;
    const value = `${draft.slice(0, suggestionState.start)}${candidate.insert} ${draft.slice(suggestionState.end)}`;
    const caret = suggestionState.start + candidate.insert.length + 1;
    setDraft(value); setSuggestionCaret(caret); setSuggestionsDismissed(true); setActiveSuggestion(0);
    requestAnimationFrame(() => { editor.current?.focus(); editor.current?.setSelectionRange(caret, caret); });
  };
  useEffect(() => { setActiveSuggestion(0); }, [draft, suggestionCaret]);
  useEffect(() => { suggestionList.current?.querySelector<HTMLElement>(`#slash-option-${activeSuggestion}`)?.scrollIntoView?.({ block: 'nearest' }); }, [activeSuggestion, suggestions]);
  const { rows, results } = useMemo(() => buildTranscript([...state.messages.values()], state.tools, thinkingVisible), [state.messages, state.tools, thinkingVisible]);
  const runtimeGroups = useMemo(() => groupRuntimeNotices(state.notices), [state.notices]);
  const attentionNotices = useMemo(() => runtimeGroups.filter(group => group.notice.kind === 'error' || group.notice.url), [runtimeGroups]);
  const attentionKey = useMemo(() => JSON.stringify(attentionNotices.map(({ key, count }) => [key, count])), [attentionNotices]);
  const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => scroll.current, estimateSize: () => 180, overscan: 7, getItemKey: index => rows[index].id });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = item => !follow.current && item.start < (scroll.current?.scrollTop ?? 0);
  useLayoutEffect(() => { setDraft(''); setCompletedOutputExpanded(false); follow.current = true; setFollowing(true); }, [state.generation]);
  useEffect(() => { if (state.editorText !== null) { setDraft(state.editorText); editor.current?.focus(); } }, [state.editorText]);
  useEffect(() => {
    if (lastWorkspaceGeneration.current !== state.generation) {
      lastWorkspaceGeneration.current = state.generation;
      dismissWorkspace();
      return;
    }
    if (state.phase === 'connecting' || state.phase === 'disconnected') { if (workspaceOpen) dismissWorkspace(); return; }
    if (workspaceTrigger && !workspaceDismissed && !workspaceOpen && state.generation && state.session) openWorkspace();
    else if (workspaceOpen && !workspaceTrigger) dismissWorkspace();
  }, [workspaceTrigger, workspaceDismissed, workspaceOpen, state.generation, state.phase]);
  useLayoutEffect(() => { if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [state.messages, state.tools, attentionKey, virtualizer.getTotalSize()]);
  const busy = ['submitting', 'working', 'background'].includes(state.phase);
  const connected = state.generation > 0 && !['connecting', 'disconnected'].includes(state.phase);
  const model = record(state.metadata.model ?? options?.state.model), modelKey = `${string(model.provider)}:${string(model.id)}`;
  const models = (options?.models ?? []).map(record).filter(m => typeof m.id === 'string' && typeof m.provider === 'string');
  const approval = record(state.metadata.approval);
  const approvalReady = typeof approval.enabled === 'boolean' && typeof approval.mode === 'string';
  const submit = async () => { if (!draft.trim() || !connected || busy || sending) return; setSending(true); const sent = await onSend(draft); setSending(false); if (sent) { setDraft(''); follow.current = true; setFollowing(true); } };
  return <section className="conversation-pane" aria-label="Conversation">
    <div className="completed-output-control"><button type="button" aria-pressed={completedOutputExpanded} onClick={() => setCompletedOutputExpanded(expanded => !expanded)}>{completedOutputExpanded ? 'Collapse completed output' : 'Expand completed output'}</button><RuntimeActivity key={state.generation} groups={runtimeGroups} onError={onError} /></div>
    <div className="transcript" ref={scroll} tabIndex={0} aria-label="Conversation history" onScroll={() => { const el = scroll.current!; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90; setFollowing(follow.current); }}>
      {!state.generation && <div className="conversation-empty"><span className="empty-emblem">O</span><h2>A little more room to think.</h2><p>Your OMP conversations, tools, and workspace.<br />Choose a session from the left to pick up where you left off.</p></div>}
      {state.phase === 'connecting' && state.generation > 0 && <div className="empty-state" role="status">Connecting to OMP…<small>Extension questions appear during startup. Existing content is retained while resuming.</small><button onClick={onStop}>Cancel connection</button></div>}
      <div className="virtual-transcript" style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>{virtualizer.getVirtualItems().map(item => {
        const row = rows[item.index];
        const harnessCount = row.kind === 'activity' ? row.items.length - row.toolCount : 0;
        return <div key={item.key} data-index={item.index} ref={virtualizer.measureElement} style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${item.start}px)` }}>
          {row.kind === 'message' ? <MessageView message={row.message} tools={state.tools} results={results} thinkingVisible={thinkingVisible} onPath={onPath} onError={onError} completedOutputExpanded={completedOutputExpanded} /> : <details className="tool-activity" open={completedOutputExpanded}>
            <summary><strong>Tool activity</strong><span>{row.toolCount} {row.toolCount === 1 ? 'tool' : 'tools'}{harnessCount > 0 && ` · ${harnessCount} harness ${harnessCount === 1 ? 'message' : 'messages'}`}{row.runningCount > 0 && ` · ${row.runningCount} running`}{row.failedCount > 0 && ` · ${row.failedCount} failed`}</span></summary>
            <div className="tool-activity-body">{row.items.map((entry, index) => entry.kind === 'tool' ? <ToolCard key={`tool:${entry.tool.id || index}`} tool={entry.tool} onPath={onPath} completedOutputExpanded={completedOutputExpanded} /> : <MessageView key={entry.message.id} message={entry.message} tools={state.tools} results={results} thinkingVisible={thinkingVisible} onPath={onPath} onError={onError} completedOutputExpanded={completedOutputExpanded} />)}</div>
          </details>}
        </div>;
      })}</div>
      {attentionNotices.map(({ key, notice, count }) => <div key={key} className={`notice notice-${notice.kind} runtime-attention`} role={notice.kind === 'error' ? 'alert' : 'status'}><strong>{notice.kind === 'error' ? 'Runtime error' : 'Action requested'}{count > 1 && ` · ×${count}`}</strong><p>{notice.text}</p>{notice.url && <button onClick={() => void openUrl(notice.url!).catch(onError)}>Open requested link ↗</button>}</div>)}
      {Object.entries(state.metadata).filter(([key, value]) => (key.startsWith('setStatus:') || key.startsWith('setWidget:')) && value).map(([key, value]) => <div key={key} className="extension-status">{readable(value, 3000)}</div>)}
      {state.error && <div className="notice notice-error" role="alert"><strong>{state.phase === 'disconnected' ? 'Connection lost' : 'OMP reported an error'}</strong><p>{state.error}</p><small>Your transcript is retained. Prompts are never automatically replayed.</small>{state.phase === 'disconnected' && <button onClick={onReconnect}>Reconnect / resume</button>}</div>}
    </div>
    {!following && <button className="jump-latest" onClick={() => { follow.current = true; setFollowing(true); scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'smooth' }); }}>↓ Latest messages</button>}
    <div className="composer-area"><div className="session-controls"><label><span className="sr-only">Session model</span><select aria-label="Session model" value={models.some(m => `${m.provider}:${m.id}` === modelKey) ? modelKey : ''} disabled={!connected || busy || controlsBusy || !models.length} onChange={e => { const selected = models.find(m => `${m.provider}:${m.id}` === e.target.value); if (selected) onModel(string(selected.provider), string(selected.id)); }}><option value="" disabled>{string(model.name) || string(model.id) || 'Select model'}</option>{models.map(m => <option key={`${m.provider}:${m.id}`} value={`${m.provider}:${m.id}`}>{string(m.name) || string(m.id)} · {string(m.provider)}</option>)}</select></label><label><span className="sr-only">Session thinking level</span><select aria-label="Session thinking level" value={string(state.metadata.thinkingLevel ?? options?.state.thinkingLevel)} disabled={!connected || busy || controlsBusy || !options?.thinkingLevels.length} onChange={e => onThinking(e.target.value)}><option value="" disabled>Thinking</option>{options?.thinkingLevels.map(level => <option key={level} value={level}>{level}</option>)}</select></label><label className="thinking-toggle"><input type="checkbox" checked={thinkingVisible} onChange={e => onThinkingVisible(e.target.checked)} />Show thinking</label><label className="thinking-toggle" title="Only this running session. OMP still enforces explicit tool/user prompts and denies; questions still require your answer."><input type="checkbox" checked={approval.enabled === true} disabled={!connected || controlsBusy || !approvalReady || !onAutoApprove} onChange={e => onAutoApprove?.(e.target.checked)} />Auto approve</label></div>
      <form className="composer" onSubmit={e => { e.preventDefault(); void submit(); }}><div className="composer-input-wrap"><textarea ref={editor} aria-label="Message OMP" aria-autocomplete="list" aria-expanded={!!suggestions || workspaceOpen} aria-controls={suggestions ? 'slash-command-options' : workspaceOpen ? 'workspace-browser' : undefined} aria-activedescendant={suggestions ? `slash-option-${activeSuggestion}` : undefined} placeholder={state.session ? 'Message OMP…' : 'Select a session to start'} value={draft} disabled={!connected} rows={3} onChange={e => { setDraft(e.target.value); setSuggestionCaret(e.target.selectionStart); setSuggestionsDismissed(false); setWorkspaceDismissed(false); }} onClick={e => setSuggestionCaret(e.currentTarget.selectionStart)} onKeyUp={e => setSuggestionCaret(e.currentTarget.selectionStart)} onKeyDown={e => {
        if (e.key === 'Escape' && workspaceOpen) { e.preventDefault(); dismissWorkspace(); return; }
        if (suggestions?.options.length) {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActiveSuggestion(index => (index + (e.key === 'ArrowDown' ? 1 : suggestions.options.length - 1)) % suggestions.options.length); return; }
          if (e.key === 'Escape') { e.preventDefault(); setSuggestionsDismissed(true); return; }
          if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); selectSuggestion(suggestions.options[activeSuggestion] ?? suggestions.options[0]); return; }
        }
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); }
      }} />{workspaceOpen && <div id="workspace-browser" className="workspace-browser" role="region" aria-label="Workspace file browser"><div className="workspace-browser-heading"><strong>{workspaceRoot ? workspaceDirectory?.relativePath || workspaceRoot.path : 'Workspace roots'}</strong><button type="button" aria-label="Dismiss workspace browser" onClick={dismissWorkspace}>×</button></div>{workspaceRoot && <button type="button" className="workspace-browser-item" onClick={() => { const parent = workspaceDirectory?.relativePath.split('/').slice(0, -1).join('/') ?? ''; navigateWorkspace(workspaceRoot, { rootId: workspaceRoot.id, relativePath: parent }); }}>↑ Parent</button>}{!workspaceRoot ? workspaceRootsLoaded ? workspaceRoots.length ? workspaceRoots.map(root => <button type="button" className="workspace-browser-item" key={root.id} onClick={() => navigateWorkspace(root, { rootId: root.id, relativePath: '' })}>{root.path}</button>) : <span className="workspace-browser-empty">No available workspace roots</span> : <span className="workspace-browser-empty">Loading workspace roots…</span> : workspaceEntriesLoaded ? workspaceEntries.length ? workspaceEntries.map(entry => <button type="button" className="workspace-browser-item" key={`${entry.file.rootId}:${entry.file.relativePath}`} onClick={() => { if (entry.kind === 'directory') navigateWorkspace(workspaceRoot, entry.file); else { const relative = entry.file.relativePath.replace(/^\/+/, ''); dismissWorkspace(); onPath(`${workspaceRoot.path.replace(/\/+$/, '')}/${relative}`); } }}>{entry.kind === 'directory' ? '📁 ' : '📄 '}{entry.name}</button>) : <span className="workspace-browser-empty">Empty directory</span> : <span className="workspace-browser-empty">Loading directory…</span>}</div>}{suggestions && <div ref={suggestionList} id="slash-command-options" className="slash-suggestions" role="listbox" aria-label="Slash commands">{suggestions.options.map((candidate, index) => <div key={`${candidate.insert}-${index}`} id={`slash-option-${index}`} role="option" aria-selected={index === activeSuggestion} className={index === activeSuggestion ? 'slash-suggestion active' : 'slash-suggestion'} onMouseDown={e => e.preventDefault()} onClick={() => selectSuggestion(candidate)}><strong>{candidate.label}</strong>{candidate.description && <span>{candidate.description}</span>}</div>)}</div>}</div>
      <div className="composer-bottom"><span>Session-only model &amp; thinking <span className="keyboard-hint">↵ send · ⇧↵ newline</span></span>{busy ? <button type="button" className="stop-button" onClick={onStop}>■ Stop</button> : <button type="submit" className="primary" disabled={!connected || !draft.trim() || sending}>{sending ? 'Sending…' : 'Send ↑'}</button>}</div></form><p className="composer-disclaimer">OMP runs tools in the selected workspace. Review requests before allowing access.</p></div>
  </section>;
}
