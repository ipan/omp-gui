import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import * as bridge from './bridge/client';
import { errorText, type AppPreferences, type GuiAction, type GuiEnvelope, type ProfileSelection, type SessionInfo, type SessionOptions } from './bridge/contract';
import FilePane from './features/files/FilePane';
import SessionPane from './features/sessions/SessionPane';
import { createCatalogLoader, discoverCandidateSessions, resumeSessionRequest, type SessionSelection } from './features/sessions/selection';
import ConversationPane from './features/conversation/ConversationPane';
import DialogHost from './features/conversation/DialogHost';
import Modal from './features/conversation/Modal';
import { answerableDialog, beginPrompt, initialConversation, reduceConversation, type ConversationState } from './features/conversation/state';
import { record } from './features/conversation/normalize';
import SettingsDialog from './features/settings/SettingsDialog';
import ApplicationHeader from './features/layout/ApplicationHeader';
const defaults: AppPreferences = { paneWidths: [248, 720, 360], browserMode: 'tree', profile: { name: null, sessionRoot: null }, thinkingVisible: false };
type SwitchRequest = SessionSelection;
export default function App() {
  const [preferences, setPreferences] = useState<AppPreferences>(defaults), [loaded, setLoaded] = useState(false), [loading, setLoading] = useState(false), [catalogError, setCatalogError] = useState('');
  const [catalog, setCatalog] = useState<{ sessions: SessionInfo[]; profile: ProfileSelection | null }>({ sessions: [], profile: null });
  const { sessions, profile: catalogProfile } = catalog;
  const [state, setState] = useState(initialConversation()), stateRef = useRef(state);
  const [selectedProfileRequest, setSelectedProfileRequest] = useState<{ generation: number; profile: ProfileSelection } | null>(null);
  const selectedProfileForSession = selectedProfileRequest?.generation === state.generation ? selectedProfileRequest.profile : null;
  const [loadCatalog] = useState(() => createCatalogLoader(bridge.listSessions));
  const [options, setOptions] = useState<SessionOptions | null>(null), [switching, setSwitching] = useState(false), [confirmSwitch, setConfirmSwitch] = useState<SwitchRequest | null>(null), [pendingFolder, setPendingFolder] = useState<string | null>(null), [settingsOpen, setSettingsOpen] = useState(false), [error, setError] = useState(''), [selectedPath, setSelectedPath] = useState<string | null>(null), [selectionRequest, setSelectionRequest] = useState(0), [controlsBusy, setControlsBusy] = useState(false);
  const requestFileOpen = useCallback((path: string) => { setSelectedPath(path); setSelectionRequest(request => request + 1); }, []);
  const [backendVersion, setBackendVersion] = useState('');
  const [usage, setUsage] = useState<{ generation: number; stats: unknown; error: string } | null>(null), [usageRevision, setUsageRevision] = useState(0);
  const selection = useRef(0), listEpoch = useRef(0), mounted = useRef(true), shell = useRef<HTMLDivElement>(null), preferencesRef = useRef(preferences);
  const lastRequest = useRef<SwitchRequest | null>(null);
  const applyState = useCallback((update: (state: ConversationState) => ConversationState) => { if (!mounted.current) return; const next = update(stateRef.current); stateRef.current = next; setState(next); }, []);
  const reportError = useCallback((e: unknown) => setError(errorText(e)), []);
  useEffect(() => { mounted.current = true; void bridge.readPreferences().then(p => { if (mounted.current) { preferencesRef.current = p; setPreferences(p); } }, reportError).finally(() => { if (mounted.current) setLoaded(true); }); return () => { mounted.current = false; }; }, [reportError]);
  useEffect(() => { let active = true; void bridge.backendVersion().then(version => { if (active) setBackendVersion(version); }, reportError); return () => { active = false; }; }, [reportError]);
  const updatePreferences = useCallback((next: AppPreferences) => { preferencesRef.current = next; setPreferences(next); }, []);
  useEffect(() => { if (!loaded) return; const timer = window.setTimeout(() => { void bridge.writePreferences(preferences).catch(reportError); }, 350); return () => clearTimeout(timer); }, [preferences, loaded, reportError]);
  const refresh = useCallback(async (profile = preferencesRef.current.profile) => { const epoch = ++listEpoch.current; setLoading(true); setCatalogError(''); try { const items = await loadCatalog(profile); if (epoch === listEpoch.current && mounted.current) setCatalog({ sessions: items, profile }); return items; } catch (e) { if (epoch === listEpoch.current) setCatalogError(errorText(e)); throw e; } finally { if (epoch === listEpoch.current && mounted.current) setLoading(false); } }, [loadCatalog]);
  useEffect(() => { if (!loaded) return; void refresh().catch(() => {}); let stop: (() => void) | undefined, active = true, timer: number | undefined; void bridge.subscribeCatalog(() => { clearTimeout(timer); timer = window.setTimeout(() => { void refresh().catch(() => {}); }, 180); }).then(unsubscribe => { if (active) stop = unsubscribe; else unsubscribe(); }, reportError); return () => { active = false; stop?.(); clearTimeout(timer); }; }, [loaded, refresh, reportError]);
  const receive = useCallback((event: GuiEnvelope, request?: SwitchRequest) => {
    if (event.type === 'catalogChanged') { void refresh().catch(() => {}); return; }
    applyState(s => reduceConversation(s, event, { selection: request, retainTranscript: !!request && s.session?.path === request.session.path }));
    const payload = record(event.payload);
    if (event.type === 'backend' && event.generation === stateRef.current.generation && (['agent_end', 'session_settled', 'advisor_cost_changed'].includes(String(payload.type)) || (payload.type === 'message_end' && record(payload.message).role === 'assistant'))) setUsageRevision(value => value + 1);
  }, [applyState, refresh]);
  const select = useCallback(async (request: SwitchRequest, confirmed = false, discoveryProfile = request.profile, activeProfileRequest = request.profile) => {
    const attempt = ++selection.current;
    lastRequest.current = request;
    setSwitching(true); setError('');
    try {
      const token = await bridge.selectSession(request.profile, request.session.path, confirmed, event => { if (event.type === 'connection' && event.generation > stateRef.current.generation && attempt !== selection.current) return; if (event.type === 'connection' && record(event.payload).phase === 'connecting') setSelectedProfileRequest({ generation: event.generation, profile: activeProfileRequest }); receive(event, request); });
      if (mounted.current && attempt === selection.current) { updatePreferences({ ...preferencesRef.current, profile: discoveryProfile }); setSelectedProfileRequest({ generation: token.generation, profile: activeProfileRequest }); setConfirmSwitch(null); void refresh(discoveryProfile).catch(() => {}); }
    } catch (e) { if (record(e).code === 'confirmationRequired') setConfirmSwitch(request); else reportError(e); }
    finally { if (mounted.current && attempt === selection.current) setSwitching(false); }
  }, [receive, refresh, reportError, updatePreferences]);
  const startFolder = useCallback(async (cwd: string, confirmed = false) => {
    const attempt = ++selection.current, profile = preferencesRef.current.profile;
    setSwitching(true); setError(''); setPendingFolder(null); lastRequest.current = null;
    try {
      const token = await bridge.startFolderSession(profile, cwd, confirmed, event => {
        if (event.type === 'connection' && event.generation > stateRef.current.generation && attempt !== selection.current) return;
        if (event.type === 'connection' && record(event.payload).phase === 'connecting') setSelectedProfileRequest({ generation: event.generation, profile });
        receive(event);
      });
      if (mounted.current && attempt === selection.current) {
        lastRequest.current = null;
        setSelectedProfileRequest({ generation: token.generation, profile });
        setConfirmSwitch(null); setPendingFolder(null);
        void refresh(profile).catch(() => {});
      }
    } catch (e) {
      if (record(e).code === 'confirmationRequired') setPendingFolder(cwd);
      else reportError(e);
    } finally {
      if (mounted.current && attempt === selection.current) setSwitching(false);
    }
  }, [receive, refresh, reportError, updatePreferences]);
  const openFolder = useCallback(async () => {
    try {
      const cwd = await bridge.pickFolder();
      if (!cwd) return;
      if (['connecting', 'submitting', 'working', 'background'].includes(stateRef.current.phase)) setPendingFolder(cwd);
      else void startFolder(cwd);
    } catch (e) { reportError(e); }
  }, [reportError, startFolder]);
  useEffect(() => { setSelectedPath(null); setOptions(null); setUsage(null); }, [state.generation]);
  useEffect(() => { const generation = state.generation; if (!generation || state.phase === 'connecting' || state.phase === 'disconnected') return; let active = true; void bridge.sessionOptions(generation).then(next => { if (active && stateRef.current.generation === generation) { setOptions(next); if (next.approval) applyState(s => ({ ...s, metadata: { ...s.metadata, approval: next.approval } })); } }, e => { if (active) reportError(e); }); return () => { active = false; }; }, [state.generation, state.phase === 'connecting', state.phase === 'settled', state.phase === 'disconnected', reportError, applyState]);
  useEffect(() => {
    const generation = state.generation;
    if (!generation || state.phase === 'connecting' || state.phase === 'disconnected') return;
    let active = true;
    const timer = window.setTimeout(() => {
      void bridge.sessionUsage(generation).then(
        stats => { if (active && stateRef.current.generation === generation) setUsage({ generation, stats, error: '' }); },
        cause => { if (active && stateRef.current.generation === generation) setUsage({ generation, stats: null, error: errorText(cause) }); },
      );
    }, 100);
    return () => { active = false; clearTimeout(timer); };
  }, [state.generation, state.session?.id, state.phase === 'connecting', state.phase === 'disconnected', usageRevision]);
  const action = useCallback(async (value: GuiAction) => { const generation = stateRef.current.generation; if (!generation) throw new Error('Select a session first'); await bridge.dispatchAction(generation, value); }, []);
  const send = useCallback(async (text: string) => { const requestId = crypto.randomUUID(), generation = stateRef.current.generation; applyState(s => beginPrompt(s, requestId)); try { await bridge.dispatchAction(generation, { type: 'sendPrompt', requestId, text }); return true; } catch (e) { if (stateRef.current.generation === generation) applyState(s => { const pendingPromptIds = new Set(s.pendingPromptIds); pendingPromptIds.delete(requestId); return { ...s, pendingPromptIds, phase: 'error', error: errorText(e) }; }); return false; } }, [applyState]);
  const answer = useCallback(async (id: string, value: unknown) => { const current = stateRef.current, generation = current.generation; if (!answerableDialog(current, id) && !(current.dialogs.has(id) && record(value).timedOut === true)) throw new Error('This request was cancelled or expired.'); await bridge.dispatchAction(generation, { type: 'answerDialog', requestId: id, answer: value }); if (stateRef.current.generation === generation) applyState(s => { const dialogs = new Map(s.dialogs); dialogs.delete(id); return { ...s, dialogs }; }); }, [applyState]);
  const control = async (value: GuiAction) => { const generation = stateRef.current.generation; setControlsBusy(true); try { await action(value); const next = await bridge.sessionOptions(generation); if (stateRef.current.generation === generation) { setOptions(next); applyState(s => ({ ...s, metadata: { ...s.metadata, ...next.state, ...(next.approval ? { approval: next.approval } : {}) } })); } } catch (e) { reportError(e); } finally { setControlsBusy(false); } };
  const profile = async (next: ProfileSelection) => {
    if (next.name === preferencesRef.current.profile.name && next.sessionRoot === preferencesRef.current.profile.sessionRoot) return;
    const items = await discoverCandidateSessions(next, () => preferencesRef.current.profile, loadCatalog);
    if (items.length && stateRef.current.generation) {
      setSettingsOpen(false);
      await select({ session: items[0], profile: next });
    } else {
      updatePreferences({ ...preferencesRef.current, profile: next });
      await refresh(next);
    }
  };
  useEffect(() => {
    let active = true, stop: (() => void) | undefined;
    void bridge.subscribeSettingsRequests(() => { if (active) setSettingsOpen(true); }).then(unlisten => { if (active) stop = unlisten; else unlisten(); }, reportError);
    return () => { active = false; stop?.(); };
  }, [reportError]);
  const resize = (divider: number, delta: number, initial = preferencesRef.current.paneWidths) => {
    const available = shell.current?.clientWidth ?? initial.reduce((sum, width) => sum + width, 0);
    const left = divider === 0 ? Math.max(200, Math.min(420, initial[0] + delta, available - initial[2] - 420)) : initial[0];
    const right = divider === 1 ? Math.max(270, Math.min(700, initial[2] - delta, available - left - 420)) : initial[2];
    updatePreferences({ ...preferencesRef.current, paneWidths: [left, Math.max(360, available - left - right - 12), right] });
  };
  const startResize = (event: PointerEvent<HTMLDivElement>, divider: number) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); const initial = [...preferencesRef.current.paneWidths] as [number, number, number], start = event.clientX; const element = event.currentTarget; document.body.classList.add('is-resizing'); const move = (e: globalThis.PointerEvent) => resize(divider, e.clientX - start, initial); const end = () => { element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', end); element.removeEventListener('pointercancel', end); document.body.classList.remove('is-resizing'); }; element.addEventListener('pointermove', move); element.addEventListener('pointerup', end); element.addEventListener('pointercancel', end); };
  const resizeKey = (event: KeyboardEvent<HTMLDivElement>, divider: number) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); resize(divider, (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 40 : 10)); } };
  const reconnect = () => {
    const request = resumeSessionRequest(stateRef.current, lastRequest.current);
    if (request) {
      const activeProfileRequest = selectedProfileRequest?.generation === stateRef.current.generation ? selectedProfileRequest.profile : request.profile;
      void select(request, true, preferencesRef.current.profile, activeProfileRequest);
    }
  };
  const activeDialog = [...state.dialogs.values()][0];
  return <div className="app">
    <ApplicationHeader state={state} backendVersion={backendVersion} usage={usage?.generation === state.generation ? usage.stats : null} usageError={usage?.generation === state.generation ? usage.error : ''} />
    {error && <div className="app-error" role="alert"><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError('')}>×</button></div>}
    <main className="three-pane" ref={shell} style={{ gridTemplateColumns: `minmax(200px, ${preferences.paneWidths[0]}px) 6px minmax(360px, 1fr) 6px minmax(270px, ${preferences.paneWidths[2]}px)` }}>
      <SessionPane sessions={sessions} selectedPath={state.session?.path ?? null} selectedSessionId={state.session?.id ?? null} selectedProfileRequest={selectedProfileForSession} sessionsProfile={catalogProfile} profile={preferences.profile} loading={loading || !loaded} switching={switching || pendingFolder !== null} error={catalogError} onSelect={session => void select({ session, profile: preferences.profile })} onRefresh={() => void refresh().catch(() => {})} onOpenFolder={() => void openFolder()} />
      <div className="pane-divider" role="separator" aria-orientation="vertical" aria-label="Resize sessions pane" aria-valuemin={200} aria-valuemax={420} aria-valuenow={preferences.paneWidths[0]} tabIndex={0} onPointerDown={e => startResize(e, 0)} onKeyDown={e => resizeKey(e, 0)} />
      <ConversationPane state={state} options={options} thinkingVisible={preferences.thinkingVisible} onThinkingVisible={value => updatePreferences({ ...preferencesRef.current, thinkingVisible: value })} onSend={send} onStop={() => void action({ type: 'abort' }).catch(reportError)} onModel={(provider, modelId) => void control({ type: 'setModel', provider, modelId })} onThinking={level => void control({ type: 'setThinking', level })} onAutoApprove={enabled => void control({ type: 'setAutoApprove', enabled })} onReconnect={reconnect} onPath={requestFileOpen} onError={reportError} controlsBusy={controlsBusy} />
      <div className="pane-divider" role="separator" aria-orientation="vertical" aria-label="Resize files pane" aria-valuemin={270} aria-valuemax={700} aria-valuenow={preferences.paneWidths[2]} tabIndex={0} onPointerDown={e => startResize(e, 1)} onKeyDown={e => resizeKey(e, 1)} />
      <FilePane generation={state.session && !['connecting', 'disconnected'].includes(state.phase) ? state.generation : null} mode={preferences.browserMode} onModeChange={mode => updatePreferences({ ...preferencesRef.current, browserMode: mode })} selectedPath={selectedPath} selectionRequest={selectionRequest} revision={state.revision} />
    </main>
    {settingsOpen && !activeDialog && !confirmSwitch && !pendingFolder && <SettingsDialog generation={state.generation && state.phase !== 'connecting' && state.phase !== 'disconnected' ? state.generation : null} activeProfile={state.connectionProfile} preferences={preferences} onProfile={profile} onPreferences={updatePreferences} onClose={() => setSettingsOpen(false)} />}
    {confirmSwitch && !activeDialog && <Modal title="Stop active work and switch?" onClose={() => { if (!switching) setConfirmSwitch(null); }}><div className="modal-body"><p>OMP is still working or has background activity. Switching will stop the current run before opening <strong>{confirmSwitch.session.title}</strong>.</p><p className="muted">Cancel leaves the current conversation and its tools running.</p></div><footer className="modal-footer"><button onClick={() => setConfirmSwitch(null)} disabled={switching}>Keep current session</button><button className="danger" disabled={switching} onClick={() => void select(confirmSwitch, true)}>{switching ? 'Stopping & switching…' : 'Stop & switch'}</button></footer></Modal>}
    {pendingFolder && !activeDialog && !confirmSwitch && <Modal title="Stop active work and open folder?" onClose={() => { if (!switching) setPendingFolder(null); }}><div className="modal-body"><p>OMP is still working or has background activity. Opening <strong>{pendingFolder}</strong> will stop the current run.</p><p className="muted">Cancel leaves the current conversation and its tools running.</p></div><footer className="modal-footer"><button onClick={() => setPendingFolder(null)} disabled={switching}>Cancel</button><button className="danger" disabled={switching} onClick={() => void startFolder(pendingFolder, true)}>{switching ? 'Stopping & opening…' : 'Stop & open'}</button></footer></Modal>}
    {activeDialog && <DialogHost key={`${state.generation}:${activeDialog.id}`} dialog={activeDialog} onAnswer={answer} />}
  </div>;
}
