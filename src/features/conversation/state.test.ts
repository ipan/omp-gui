import { describe, expect, it } from 'vitest';
import type { GuiEnvelope } from '../../bridge/contract';
import { initialConversation, reduceConversation, beginPrompt, answerableDialog, type ConversationState } from './state';
const event = (payload: unknown, sequence = 1, generation = 2): GuiEnvelope => ({ generation, sequence, type: 'backend', payload });
it('presents runtime notices as readable warnings instead of raw wire JSON', () => {
  const state = reduceConversation(initialConversation(2), event({ type: 'notice', level: 'warning', source: 'session-persistence', message: 'The journal is open in another process.' }));
  expect(state.notices[0]).toMatchObject({ kind: 'warning', text: 'The journal is open in another process.' });
});

it('does not create transcript notices for advisor cost bookkeeping', () => {
  const state = reduceConversation(initialConversation(2), event({ type: 'advisor_cost_changed' }));
  expect(state.notices).toEqual([]);
  expect(state.phase).toBe('connecting');
});

it.each([
  { type: 'extension_error', extensionPath: '/extensions/review.ts', event: 'tool_call', error: 'Extension hook rejected the operation' },
  { type: 'rpc_frame_error', originalType: 'message_update', error: 'Serialized event exceeds the frame limit' },
  { type: 'rpc_frame_error', error: 'Unidentified oversized event was dropped' },
])('retains $type as an attention-worthy failure without inventing a session abort', payload => {
  const previous: ConversationState = { ...initialConversation(2), phase: 'working' };
  const state = reduceConversation(previous, event(payload));
  expect(state.notices[0]?.kind).toBe('error');
  expect(state.notices[0]?.text).toContain(payload.error);
  if ('extensionPath' in payload) {
    expect(state.notices[0]?.text).toContain(payload.extensionPath);
    expect(state.notices[0]?.text).toContain(payload.event);
  }
  if ('originalType' in payload) expect(state.notices[0]?.text).toContain(payload.originalType);
  expect(state.phase).toBe('working');
  expect(state.messages).toBe(previous.messages);
  expect(state.tools).toBe(previous.tools);
});

describe('conversation lifecycle', () => {
  it('rejects stale generations and duplicate sequence frames', () => {
    const working = { ...initialConversation(2), phase: 'working' as const };
    expect(reduceConversation(working, event({ type: 'session_settled' }, 99, 1))).toBe(working);
    const next = reduceConversation(working, event({ type: 'agent_end' }, 3));
    expect(reduceConversation(next, event({ type: 'session_settled' }, 2))).toBe(next);
  });
  it('distinguishes admission, yield, prompt outcome, and global settlement', () => {
    let state = beginPrompt(initialConversation(2), 'p1');
    state = reduceConversation(state, event({ type: 'response', command: 'prompt', id: 'p1', success: true }, 1));
    expect(state.phase).not.toBe('settled');
    state = reduceConversation(state, event({ type: 'agent_end' }, 2));
    expect(state.phase).toBe('background');
    state = reduceConversation(state, event({ type: 'prompt_result', id: 'foreign', status: 'completed', sessionSettled: true }, 3));
    expect(state.phase).toBe('background');
    state = reduceConversation(state, event({ type: 'prompt_result', id: 'p1', status: 'completed', sessionSettled: false }, 4));
    expect(state.phase).toBe('background');
    state = reduceConversation(state, event({ type: 'session_settled' }, 5));
    expect(state.phase).toBe('settled');
  });
  it('completes locally handled input on its own acknowledgement, then waits for authoritative settlement', () => {
    let state = beginPrompt(initialConversation(2), 'local');
    state = reduceConversation(state, event({ type: 'response', command: 'prompt', id: 'foreign', success: true, data: { agentInvoked: false } }, 1));
    expect(state.pendingPromptIds.has('local')).toBe(true);
    state = reduceConversation(state, event({ type: 'response', command: 'prompt', id: 'local', success: true, data: { agentInvoked: false } }, 2));
    expect(state.pendingPromptIds.size).toBe(0);
    expect(state.phase).toBe('background');
    state = reduceConversation(state, event({ type: 'state', state: { isSettled: true } }, 3));
    expect(state.phase).toBe('settled');
  });
  it('upserts streamed final messages into history despite transport-only IDs', () => {
    const message = { role: 'assistant', timestamp: 42, content: [{ type: 'text', text: 'hello' }] };
    let state = reduceConversation(initialConversation(2), event({ type: 'message_start', messageId: 'rpc:7', message }, 1));
    state = reduceConversation(state, event({ type: 'message_end', messageId: 'rpc:7', message }, 2));
    state = reduceConversation(state, event({ type: 'history', messages: [message], state: { isSettled: true } }, 3));
    expect(state.messages.size).toBe(1);
    expect([...state.messages.values()][0].raw).toEqual(message);
  });
  it('does not merge different messages sharing a timestamp', () => {
    const messages = [{ role: 'user', timestamp: 42, content: 'first' }, { role: 'user', timestamp: 42, content: 'second' }];
    const state = reduceConversation(initialConversation(2), event({ type: 'history', messages }));
    expect(state.messages.size).toBe(2);
  });
  it('removes cancelled dialogs and refuses late or expired answers', () => {
    let state = reduceConversation(initialConversation(2), event({ type: 'extension_ui_request', method: 'confirm', id: 'd1', title: 'Allow?', message: 'Read file', timeout: 10 }));
    const dialog = state.dialogs.get('d1')!;
    expect(answerableDialog(state, 'd1', dialog.expiresAt! + 1)).toBe(false);
    state = reduceConversation(state, event({ type: 'extension_ui_request', method: 'cancel', id: 'cancel1', targetId: 'd1' }, 2));
    expect(answerableDialog(state, 'd1')).toBe(false);
  });
  it('retains partial transcript and marks running tools interrupted on disconnect', () => {
    let state = reduceConversation(initialConversation(2), event({ type: 'message_update', messageId: 'm1', message: { role: 'assistant', timestamp: 5, content: [{ type: 'text', text: 'partial' }] } }, 1));
    state = reduceConversation(state, event({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'read', args: { path: 'a.ts' } }, 2));
    state = reduceConversation(state, { ...event({ message: 'pipe closed' }, 3), type: 'disconnected' });
    expect(state.messages.size).toBe(1);
    expect(state.tools.get('t1')?.phase).toBe('interrupted');
    expect([...state.messages.values()][0].streaming).toBe(false);
    expect(state.phase).toBe('disconnected');
  });
  it('accepts startup dialogs immediately after a connection envelope', () => {
    let state = reduceConversation(initialConversation(1), { ...event({ phase: 'connecting' }, 1, 3), type: 'connection' });
    state = reduceConversation(state, event({ type: 'extension_ui_request', id: 'start', method: 'input', title: 'Startup' }, 2, 3));
    expect(state.generation).toBe(3);
    expect(state.phase).toBe('connecting');
    expect(state.dialogs.has('start')).toBe(true);
  });
  it('keeps stream identity when history closes an unfinished snapshot', () => {
    let state = reduceConversation(initialConversation(2), event({ type: 'message_update', messageId: 'm1', message: { role: 'assistant', timestamp: 9, content: 'part' } }, 1));
    const id = [...state.messages.keys()][0];
    state = reduceConversation(state, event({ type: 'history', messages: [{ role: 'assistant', timestamp: 9, content: 'partial finished' }] }, 2));
    expect([...state.messages.keys()]).toEqual([id]);
  });
  it('preserves repeated identical historical records as distinct messages', () => {
    const message = { role: 'user', timestamp: 8, content: 'again' };
    const state = reduceConversation(initialConversation(2), event({ type: 'history', messages: [message, message] }));
    expect(state.messages.size).toBe(2);
  });
  it('does not forget prompt correlation if global settlement precedes its result', () => {
    let state = beginPrompt(initialConversation(2), 'p1');
    state = reduceConversation(state, event({ type: 'session_settled' }, 1));
    state = reduceConversation(state, event({ type: 'prompt_result', id: 'p1', status: 'error', error: { message: 'provider failed' }, sessionSettled: true }, 2));
    expect(state.error).toBe('provider failed');
    expect(state.phase).toBe('error');
  });
  it('updates authoritative sibling identity and discloses it', () => {
    let state = reduceConversation(initialConversation(2), { ...event({ phase: 'ready', session: { path: '/old', id: 'old', cwd: '/project' } }, 1), type: 'connection' });
    state = reduceConversation(state, event({ type: 'state', state: { sessionFile: '/sibling', sessionId: 'new' } }, 2));
    expect(state.session?.path).toBe('/sibling');
    expect(state.notices.some(n => n.text.includes('/sibling'))).toBe(true);
  });
  it('keeps partial content on an aborted prompt and stops its streaming indicator', () => {
    let state = beginPrompt(initialConversation(2), 'p1');
    state = reduceConversation(state, event({ type: 'message_update', messageId: 'm1', message: { role: 'assistant', timestamp: 2, content: 'partial answer' } }, 1));
    state = reduceConversation(state, event({ type: 'prompt_result', id: 'p1', status: 'aborted', sessionSettled: true }, 2));
    expect(state.phase).toBe('interrupted');
    expect([...state.messages.values()][0].raw).toEqual({ role: 'assistant', timestamp: 2, content: 'partial answer' });
    expect([...state.messages.values()][0].streaming).toBe(false);
  });
  it('retains the visible transcript while explicitly resuming a failed connection', () => {
    let state = reduceConversation(initialConversation(2), event({ type: 'message_end', messageId: 'm1', message: { role: 'assistant', timestamp: 3, content: 'Keep this answer' } }, 1));
    state = reduceConversation(state, { ...event({ phase: 'connecting' }, 1, 3), type: 'connection' }, { retainTranscript: true });
    expect(state.generation).toBe(3);
    expect(state.messages.size).toBe(1);
    expect(state.phase).toBe('connecting');
    expect(state.pendingPromptIds.size).toBe(0);
  });
  it('keeps two live tool results with the same timestamp and different transport/tool identities', () => {
    const first = { role: 'toolResult', timestamp: 12, toolCallId: 'tool-a', content: 'first result' };
    const second = { role: 'toolResult', timestamp: 12, toolCallId: 'tool-b', content: 'second result' };
    let state = reduceConversation(initialConversation(2), event({ type: 'message_start', messageId: 'rpc-a', message: first }, 1));
    state = reduceConversation(state, event({ type: 'message_end', messageId: 'rpc-a', message: first }, 2));
    state = reduceConversation(state, event({ type: 'message_start', messageId: 'rpc-b', message: second }, 3));
    state = reduceConversation(state, event({ type: 'message_end', messageId: 'rpc-b', message: second }, 4));
    expect([...state.messages.values()].map(message => message.raw)).toEqual([first, second]);
    expect(state.streamIds.get('rpc-a')).not.toBe(state.streamIds.get('rpc-b'));
  });
  it('does not coalesce distinct live assistant starts with identical empty snapshots', () => {
    const message = { role: 'assistant', timestamp: 14, content: [] };
    let state = reduceConversation(initialConversation(2), event({ type: 'message_start', messageId: 'rpc-a', message }, 1));
    state = reduceConversation(state, event({ type: 'message_start', messageId: 'rpc-b', message }, 2));
    expect(state.messages.size).toBe(2);
  });
  it('retains separate live results when a history snapshot arrives during both streams', () => {
    const first = { role: 'toolResult', timestamp: 16, toolCallId: 'tool-a', content: 'a' };
    const second = { role: 'toolResult', timestamp: 16, toolCallId: 'tool-b', content: 'b' };
    let state = reduceConversation(initialConversation(2), event({ type: 'message_start', messageId: 'rpc-a', message: first }, 1));
    state = reduceConversation(state, event({ type: 'message_start', messageId: 'rpc-b', message: second }, 2));
    state = reduceConversation(state, event({ type: 'history', messages: [first] }, 3));
    expect([...state.messages.values()].map(message => message.raw)).toEqual([first, second]);
  });
  it('discloses initial sibling creation between requested selection and authoritative ready', () => {
    const selection = { session: { path: '/original', id: 'original', cwd: '/project' }, profile: { name: 'profile-a', sessionRoot: null } };
    let state = reduceConversation(initialConversation(1), { ...event({ phase: 'connecting' }, 1, 2), type: 'connection' }, { selection });
    expect(state.session).toBeNull();
    state = reduceConversation(state, event({ type: 'history', messages: [], state: { sessionFile: '/sibling', sessionId: 'sibling' } }, 2));
    state = reduceConversation(state, { ...event({ phase: 'ready', session: { path: '/sibling', id: 'sibling', cwd: '/project' } }, 3), type: 'connection' });
    expect(state.session?.path).toBe('/sibling');
    expect(state.notices.filter(notice => notice.text.includes('/sibling'))).toHaveLength(1);
  });
  it('discloses initial sibling creation when ready arrives without preceding state', () => {
    const selection = { session: { path: '/original', id: 'original', cwd: '/project' }, profile: { name: 'profile-a', sessionRoot: null } };
    let state = reduceConversation(initialConversation(1), { ...event({ phase: 'connecting' }, 1, 2), type: 'connection' }, { selection });
    state = reduceConversation(state, { ...event({ phase: 'ready', session: { path: '/sibling', id: 'sibling', cwd: '/project' } }, 2), type: 'connection' });
    expect(state.session?.id).toBe('sibling');
    expect(state.notices.some(notice => notice.text.includes('/sibling'))).toBe(true);
  });
  it('stores the canonical ready profile independently of the discovery candidate', () => {
    const requested = { session: { path: '/journal-a', id: 'a', cwd: '/project' }, profile: { name: null, sessionRoot: null } };
    let state = reduceConversation(initialConversation(1), { ...event({ phase: 'connecting' }, 1, 2), type: 'connection' }, { selection: requested });
    state = reduceConversation(state, { ...event({ phase: 'ready', session: requested.session, profile: { name: 'effective-a', sessionRoot: '/sessions-a' } }, 2), type: 'connection' });
    state = reduceConversation(state, { ...event({ message: 'closed' }, 3), type: 'disconnected' });
    expect(state.connectionProfile).toEqual({ name: 'effective-a', sessionRoot: '/sessions-a' });
  });
  it('retains an unrepresented live assistant when same-timestamp history covers another message', () => {
    const first = { role: 'assistant', timestamp: 17, content: 'first answer' };
    const second = { role: 'assistant', timestamp: 17, content: 'second partial answer' };
    let state = reduceConversation(initialConversation(2), event({ type: 'message_start', messageId: 'rpc-a', message: first }, 1));
    state = reduceConversation(state, event({ type: 'message_start', messageId: 'rpc-b', message: second }, 2));
    state = reduceConversation(state, event({ type: 'history', messages: [first] }, 3));
    expect([...state.messages.values()].map(message => message.raw)).toEqual([first, second]);
  });
  it('stores command catalog updates and clears them on a new generation', () => {
    const commands = [{ name: 'review', source: 'builtin', aliases: ['check'], description: 'Review code', input: { hint: 'target' }, subcommands: [{ name: 'status', description: 'Current status', usage: '/review status' }] }];
    let state = reduceConversation(initialConversation(2), event({ type: 'available_commands_update', commands }, 1));
    expect(state.availableCommands).toEqual(commands);
    state = reduceConversation(state, { ...event({ phase: 'connecting' }, 1, 3), type: 'connection' });
    expect(state.availableCommands).toEqual([]);
  });
  it('marks the conversation and running tools failed on a backend error', () => {
    let state: ConversationState = { ...initialConversation(2), phase: 'working', tools: new Map([['tool', { id: 'tool', name: 'read', args: {}, phase: 'running' }]]) };
    state = reduceConversation(state, event({ type: 'error', message: 'Backend failed' }, 1));
    expect(state.phase).toBe('error');
    expect(state.error).toBe('Backend failed');
    expect(state.tools.get('tool')?.phase).toBe('interrupted');
  });
});
