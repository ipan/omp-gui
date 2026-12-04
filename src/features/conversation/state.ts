import type { GuiEnvelope, ProfileSelection, SessionRef } from '../../bridge/contract';
import type { SessionSelection } from '../sessions/selection';
import { messageIdentity, normalizeMessage, readable, record, sameMessageSlot, string, type Message } from './normalize';
export type Phase = 'connecting' | 'ready' | 'submitting' | 'working' | 'background' | 'settled' | 'interrupted' | 'error' | 'disconnected';
export type Tool = { id: string; name: string; phase: 'running' | 'completed' | 'failed' | 'interrupted'; args: unknown; result?: unknown };
export type AskQuestion = { id: string; question: string; header?: string; options: { label: string; description?: string; preview?: string }[]; multi: boolean; recommended?: number };
export type Dialog = { id: string; method: 'confirm' | 'select' | 'input' | 'editor' | 'ask'; title: string; message: string; options: string[]; optionDetails: string[]; questions: AskQuestion[]; prefill: string; secret: boolean; expiresAt: number | null };
export type Notice = { id: string; text: string; kind: 'info' | 'warning' | 'error'; url?: string; source?: string; receivedAt?: number };
export type AvailableSlashCommand = { name: string; source: 'builtin' | 'skill' | 'extension' | 'custom' | 'mcp_prompt' | 'file'; aliases?: string[]; description?: string; input?: { hint?: string }; subcommands?: { name: string; description?: string; usage?: string }[] };
export type ConversationState = { generation: number; sequence: number; phase: Phase; session: SessionRef | null; requestedSession: SessionRef | null; connectionProfile: ProfileSelection | null; messages: Map<string, Message>; streamIds: Map<string, string>; tools: Map<string, Tool>; dialogs: Map<string, Dialog>; pendingPromptIds: Set<string>; error: string | null; notices: Notice[]; metadata: Record<string, unknown>; editorText: string | null; revision: number; availableCommands: AvailableSlashCommand[] };
export const initialConversation = (generation = 0): ConversationState => ({ generation, sequence: -1, phase: 'connecting', session: null, requestedSession: null, connectionProfile: null, messages: new Map(), streamIds: new Map(), tools: new Map(), dialogs: new Map(), pendingPromptIds: new Set(), error: null, notices: [], metadata: {}, editorText: null, revision: 0, availableCommands: [] });
export const beginPrompt = (state: ConversationState, id: string): ConversationState => ({ ...state, phase: 'submitting', error: null, pendingPromptIds: new Set([...state.pendingPromptIds, id]) });
export const answerableDialog = (state: ConversationState, id: string, now = Date.now()): boolean => { const dialog = state.dialogs.get(id); return !!dialog && (dialog.expiresAt === null || dialog.expiresAt > now); };
export function parseDialog(value: unknown, now = Date.now()): Dialog | null {
  const p = record(value), method = p.method;
  if (typeof p.id !== 'string' || !['confirm', 'select', 'input', 'editor', 'ask'].includes(String(method))) return null;
  if (method === 'select' && (!Array.isArray(p.options) || !p.options.every(x => typeof x === 'string'))) return null;
  if (method === 'ask' && (!Array.isArray(p.questions) || !p.questions.every(q => { const r = record(q); return typeof r.id === 'string' && typeof r.question === 'string' && Array.isArray(r.options) && r.options.every(o => typeof record(o).label === 'string'); }))) return null;
  return { id: p.id, method: method as Dialog['method'], title: string(p.title) || (method === 'ask' ? 'OMP has a question' : 'OMP request'), message: string(p.message), options: Array.isArray(p.options) ? p.options as string[] : [], optionDetails: Array.isArray(p.optionDetails) ? p.optionDetails.map(x => string(record(x).description)) : [], questions: Array.isArray(p.questions) ? p.questions.map(q => { const r = record(q); return { id: string(r.id), question: string(r.question), header: string(r.header), options: (r.options as unknown[]).map(o => { const v = record(o); return { label: string(v.label), description: string(v.description), preview: string(v.preview) }; }), multi: r.multi === true, recommended: typeof r.recommended === 'number' ? r.recommended : undefined }; }) : [], prefill: p.secret === true ? '' : string(p.prefill), secret: p.secret === true, expiresAt: typeof p.timeout === 'number' && p.timeout > 0 ? now + p.timeout : null };
}
function interruptTools(tools: Map<string, Tool>) { return new Map([...tools].map(([id, tool]) => [id, tool.phase === 'running' ? { ...tool, phase: 'interrupted' as const } : tool])); }
function stopStreaming(messages: Map<string, Message>) { return new Map([...messages].map(([id, message]) => [id, message.streaming ? { ...message, streaming: false } : message])); }
function applyMetadata(state: ConversationState, raw: unknown): ConversationState {
  const metadata = { ...state.metadata, ...record(raw) };
  const before = state.session ?? state.requestedSession;
  const hasAuthoritativeIdentity = typeof metadata.sessionFile === 'string' && typeof metadata.sessionId === 'string';
  const session = before && (state.session || hasAuthoritativeIdentity) ? { ...before, path: string(metadata.sessionFile) || before.path, id: string(metadata.sessionId) || before.id, cwd: string(metadata.cwd) || before.cwd } : state.session;
  const identityChanged = before && session && (before.path !== session.path || before.id !== session.id);
  const noticeId = session ? `identity:${session.path}` : '';
  const notices = identityChanged && session && !state.notices.some(notice => notice.id === noticeId) ? [...state.notices, { id: noticeId, kind: 'warning' as const, source: 'session-persistence', receivedAt: Date.now(), text: `OMP changed the active journal to ${session.path}. This may be a sibling session created because another process owns the original journal.` }].slice(-30) : state.notices;
  let phase = state.phase;
  if (!['error', 'disconnected', 'interrupted'].includes(phase)) {
    if (metadata.isStreaming === true || metadata.isCompacting === true) phase = 'working';
    else if (metadata.hasPendingAsyncWork === true || Number(metadata.queuedMessageCount) > 0) phase = 'background';
    else if (metadata.isSettled === true) phase = 'settled';
  }
  return { ...state, metadata, session, phase, notices };
}
function upsertMessage(state: ConversationState, raw: unknown, transportId: string, streaming: boolean): ConversationState {
  const messages = new Map(state.messages), streamIds = new Map(state.streamIds);
  const identity = messageIdentity(raw);
  let id = transportId ? streamIds.get(transportId) : undefined;
  if (!id) {
    // A transport ID belongs to exactly one live message. Only an unclaimed,
    // unambiguous historical identity may be adopted by a new live stream.
    const boundIds = new Set(streamIds.values());
    const historical = [...messages].filter(([key, message]) => !boundIds.has(key) && messageIdentity(message.raw) === identity);
    if (historical.length === 1) id = historical[0][0];
  }
  if (!id) id = transportId ? `stream:${transportId}` : `message:${identity}`;
  if (transportId) streamIds.set(transportId, id);
  messages.set(id, { ...normalizeMessage(raw, id), streaming });
  return { ...state, messages, streamIds };
}
export function reduceConversation(previous: ConversationState, envelope: GuiEnvelope, transition: { retainTranscript?: boolean; selection?: SessionSelection } = {}): ConversationState {
  if (envelope.type === 'catalogChanged') return previous;
  if (envelope.type === 'connection' && envelope.generation > previous.generation) {
    const retained = transition.retainTranscript ? { session: previous.session, messages: stopStreaming(previous.messages), tools: interruptTools(previous.tools), notices: previous.notices } : {};
    previous = {
      ...initialConversation(envelope.generation), ...retained,
      requestedSession: transition.selection?.session ?? (transition.retainTranscript ? previous.requestedSession : null),
      connectionProfile: transition.selection?.profile ?? (transition.retainTranscript ? previous.connectionProfile : null),
    };
  }
  if (envelope.generation !== previous.generation || envelope.sequence <= previous.sequence) return previous;
  let state = { ...previous, sequence: envelope.sequence };
  const p = record(envelope.payload), type = string(p.type);
  if (envelope.type === 'connection') {
    const session = record(p.session), profile = record(p.profile);
    state = { ...state, phase: p.phase === 'ready' ? 'ready' : 'connecting' };
    if ((profile.name === null || typeof profile.name === 'string') && (profile.sessionRoot === null || typeof profile.sessionRoot === 'string')) state.connectionProfile = { name: profile.name, sessionRoot: profile.sessionRoot };
    if (typeof session.path === 'string' && typeof session.id === 'string' && typeof session.cwd === 'string') {
      if (!state.session && !state.requestedSession) state.session = { path: session.path, id: session.id, cwd: session.cwd };
      state = applyMetadata(state, { ...record(p.state), sessionFile: session.path, sessionId: session.id, cwd: session.cwd });
    } else if (p.state) state = applyMetadata(state, p.state);
    return state;
  }
  if (envelope.type === 'workspaceChanged') return { ...state, revision: state.revision + 1 };
  if (envelope.type === 'disconnected') return { ...state, phase: 'disconnected', error: string(p.message) || string(p.error) || 'The OMP connection closed. Your transcript has been retained.', dialogs: new Map(), pendingPromptIds: new Set(), tools: interruptTools(state.tools), messages: stopStreaming(state.messages) };
  if (type === 'history' && Array.isArray(p.messages)) {
    const old = state;
    state = { ...state, messages: new Map(), streamIds: new Map() };
    const used = new Set<string>();
    for (const raw of p.messages) {
      const identity = messageIdentity(raw);
      const exact = [...old.messages].find(([id, m]) => !used.has(id) && messageIdentity(m.raw) === identity);
      const slots = [...old.messages].filter(([id, m]) => !used.has(id) && m.streaming && sameMessageSlot(m.raw, raw));
      const match = exact ?? (slots.length === 1 ? slots[0] : undefined);
      if (match) { used.add(match[0]); state.messages.set(match[0], { ...normalizeMessage(raw, match[0]), streaming: false }); }
      else {
        let id = `message:${identity}`, occurrence = 1;
        while (state.messages.has(id)) id = `message:${identity}:${occurrence++}`;
        state.messages.set(id, normalizeMessage(raw, id));
      }
    }
    for (const [id, message] of old.messages) if (message.streaming && !used.has(id)) state.messages.set(id, message);
    for (const [transport, id] of old.streamIds) if (state.messages.has(id)) state.streamIds.set(transport, id);
    const activeTools = new Set([...state.messages.values()].flatMap(message => message.content.map(record).filter(block => block.type === 'toolCall').map(block => string(block.id))));
    state.tools = new Map([...state.tools].filter(([id, tool]) => activeTools.has(id) || tool.phase === 'running'));
    return p.state ? applyMetadata(state, p.state) : state;
  }
  if (type === 'state') return applyMetadata(state, p.state);
  if (type === 'message_start' || type === 'message_update' || type === 'message_end') {
    if (p.message) state = upsertMessage(state, p.message, string(p.messageId), type !== 'message_end');
    return state;
  }
  if (type.startsWith('tool_execution_')) {
    const id = string(p.toolCallId);
    if (!id) return state;
    const tools = new Map(state.tools), before = tools.get(id);
    tools.set(id, { id, name: string(p.toolName) || before?.name || 'Tool', args: p.args ?? before?.args, result: p.result ?? p.partialResult ?? before?.result, phase: type === 'tool_execution_end' ? p.isError === true ? 'failed' : 'completed' : 'running' });
    return { ...state, tools, revision: state.revision + (type === 'tool_execution_end' ? 1 : 0) };
  }
  if (type === 'extension_ui_request') {
    const dialogs = new Map(state.dialogs);
    if (p.method === 'cancel') { dialogs.delete(string(p.targetId)); return { ...state, dialogs }; }
    const dialog = parseDialog(p);
    if (dialog) { dialogs.set(dialog.id, dialog); return { ...state, dialogs }; }
    if (p.method === 'set_editor_text') return { ...state, editorText: string(p.text) };
    if (p.method === 'setTitle') return { ...state, metadata: { ...state.metadata, sessionName: string(p.title) } };
    if (p.method === 'setStatus' || p.method === 'setWidget') return { ...state, metadata: { ...state.metadata, [`${String(p.method)}:${String(p.statusKey ?? p.widgetKey)}`]: p.statusText ?? p.widgetLines } };
    if (p.method === 'notify' || p.method === 'open_url') {
      const notice: Notice = { id: string(p.id) || String(envelope.sequence), source: p.method === 'open_url' ? 'open_url' : 'extension', receivedAt: Date.now(), text: string(p.message) || string(p.instructions) || 'OMP requests that you open this link.', kind: p.notifyType === 'error' ? 'error' : p.notifyType === 'warning' ? 'warning' : 'info', url: p.method === 'open_url' ? string(p.launchUrl) || string(p.url) : undefined };
      return { ...state, notices: [...state.notices, notice].slice(-30) };
    }
    return { ...state, notices: [...state.notices, { id: String(envelope.sequence), source: 'extension_ui_request', receivedAt: Date.now(), text: `Unsupported extension UI: ${readable(p, 2000)}`, kind: 'warning' as const }].slice(-30) };
  }
  if (type === 'response' && p.command === 'prompt') {
    const id = string(p.id);
    if (!state.pendingPromptIds.has(id)) return state;
    if (p.success === false) { const pendingPromptIds = new Set(state.pendingPromptIds); pendingPromptIds.delete(id); return { ...state, pendingPromptIds, phase: 'error', error: string(p.error) || 'Prompt rejected' }; }
    if (p.success === true && record(p.data).agentInvoked === false) {
      const pendingPromptIds = new Set(state.pendingPromptIds); pendingPromptIds.delete(id);
      return { ...state, pendingPromptIds, phase: ['submitting', 'working'].includes(state.phase) ? 'background' : state.phase };
    }
    return { ...state, phase: state.phase === 'submitting' ? 'working' : state.phase };
  }
  if (type === 'prompt_result') {
    const id = string(p.id);
    if (!state.pendingPromptIds.has(id)) return state;
    const pendingPromptIds = new Set(state.pendingPromptIds); pendingPromptIds.delete(id);
    return { ...state, pendingPromptIds, phase: p.status === 'error' ? 'error' : p.status === 'aborted' ? 'interrupted' : p.sessionSettled === true ? 'settled' : 'background', error: p.status === 'error' ? string(record(p.error).message) || 'OMP could not complete the prompt' : state.error, tools: p.status === 'aborted' || p.status === 'error' ? interruptTools(state.tools) : state.tools, messages: p.status === 'aborted' || p.status === 'error' ? stopStreaming(state.messages) : state.messages };
  }
  if (type === 'agent_start') return { ...state, phase: 'working' };
  if (type === 'agent_end') return { ...state, phase: ['error', 'interrupted'].includes(state.phase) ? state.phase : 'background' };
  if (type === 'session_settled') return { ...state, phase: ['error', 'interrupted'].includes(state.phase) ? state.phase : 'settled', revision: state.revision + 1 };
  if (type === 'error') return { ...state, phase: 'error', error: string(p.message) || string(p.error) || readable(p), tools: interruptTools(state.tools), messages: stopStreaming(state.messages) };
  if (type === 'available_commands_update') return { ...state, availableCommands: Array.isArray(p.commands) ? p.commands as AvailableSlashCommand[] : [] };
  if (type === 'approval_status') {
    if (typeof p.enabled !== 'boolean' || !['always-ask', 'always-ask-cached', 'write', 'yolo'].includes(string(p.mode))) return state;
    return { ...state, metadata: { ...state.metadata, approval: { enabled: p.enabled, mode: p.mode } } };
  }
  if (type === 'extension_error' || type === 'rpc_frame_error') {
    const detail = string(p.error) || readable(p, 4000);
    let text: string;
    if (type === 'extension_error') {
      const context = [string(p.extensionPath), string(p.event)].filter(Boolean).join(' · ');
      text = `Extension failure${context ? ` (${context})` : ''}.\n${detail}`;
    } else {
      text = `OMP dropped a ${string(p.originalType) || 'runtime'} event. Transcript or progress updates may be incomplete.\n${detail}`;
    }
    const notice: Notice = { id: `frame:${envelope.sequence}`, source: type, receivedAt: Date.now(), kind: 'error', text };
    return { ...state, notices: [...state.notices, notice].slice(-30) };
  }
  if (type === 'notice') {
    const notice: Notice = { id: `frame:${envelope.sequence}`, source: string(p.source) || 'notice', receivedAt: Date.now(), text: string(p.message), kind: p.level === 'error' ? 'error' : p.level === 'warning' ? 'warning' : 'info' };
    return { ...state, notices: [...state.notices, notice].slice(-30) };
  }
  if (['ready', 'turn_start', 'turn_end', 'queue_update', 'advisor_cost_changed'].includes(type)) return state;
  return { ...state, notices: [...state.notices, { id: `frame:${envelope.sequence}`, source: type || 'unknown', receivedAt: Date.now(), text: readable(p, 4000), kind: 'info' as const }].slice(-30) };
}
