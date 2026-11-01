import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../../bridge/client', () => ({ listWorkspaceRoots: vi.fn(), listDirectory: vi.fn(), openUrl: vi.fn() }));
vi.mock('@tanstack/react-virtual', () => ({ useVirtualizer: ({ count }: { count: number }) => ({ getTotalSize: () => count * 180, getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ key: index, index, start: index * 180 })), measureElement: () => {}, shouldAdjustScrollPositionOnItemSizeChange: false }) }));
import { listDirectory, listWorkspaceRoots } from '../../bridge/client';
import ConversationPane from './ConversationPane';
import { initialConversation } from './state';
import type { ConversationState } from './state';
beforeAll(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => vi.clearAllMocks());
let host: HTMLDivElement;
let root: Root;

afterEach(() => {
  if (root) act(() => root.unmount());
  host?.remove();
});

function mount(state: ConversationState, onSend = vi.fn(async () => true), onPath = vi.fn()) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const render = (nextState: ConversationState) => <ConversationPane state={nextState} options={null} thinkingVisible={false} onThinkingVisible={() => {}} onSend={onSend} onStop={() => {}} onModel={() => {}} onThinking={() => {}} onReconnect={() => {}} onPath={onPath} onError={() => {}} controlsBusy={false} />;
  act(() => root.render(render(state)));
  return { onSend, onPath, textarea: host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message OMP"]')!, rerender: (nextState: ConversationState) => act(() => root.render(render(nextState))) };
}

function changeDraft(textarea: HTMLTextAreaElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(textarea, value);
    textarea.setSelectionRange(value.length, value.length);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function readyState(commands: ConversationState['availableCommands']): ConversationState {
  return { ...initialConversation(2), phase: 'ready', session: { path: '/tmp/session.jsonl', id: 'session', cwd: '/tmp/project' }, availableCommands: commands };
}

it('inserts canonical slash command text without sending and submits the edited draft normally', async () => {
  const onSend = vi.fn(async () => true);
  const { textarea } = mount(readyState([{ name: 'review', source: 'builtin', aliases: ['check'], description: 'Review code', input: { hint: 'target' }, subcommands: [] }]), onSend);
  changeDraft(textarea, '/check');
  expect(host.querySelector('[role="listbox"]')).not.toBeNull();
  expect(host.querySelector('[role="option"]')?.textContent).toContain('/review');

  await act(async () => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  expect(textarea.value).toBe('/review ');
  expect(onSend).not.toHaveBeenCalled();

  changeDraft(textarea, '/review please');
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(onSend).toHaveBeenCalledWith('/review please');
});

it('offers subcommands and lets Escape dismiss command suggestions', () => {
  const { textarea } = mount(readyState([{ name: 'review', source: 'builtin', aliases: [], description: 'Review code', input: { hint: 'target' }, subcommands: [{ name: 'status', description: 'Show status', usage: '/review status' }] }]));
  changeDraft(textarea, '/review st');
  const option = host.querySelector('[role="option"]');
  expect(option).not.toBeNull();
  expect(option!.textContent).toContain('status');
  act(() => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(textarea.value).toBe('/review st');
});
it('preserves text after the slash token when completing a command', async () => {
  const { textarea } = mount(readyState([{ name: 'review', source: 'builtin', aliases: ['check'], description: 'Review code', subcommands: [] }]));
  changeDraft(textarea, '/check important text');
  act(() => {
    textarea.setSelectionRange('/check'.length, '/check'.length);
    textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true }));
  });
  expect(host.querySelector('[role="option"]')).not.toBeNull();
  await act(async () => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  expect(textarea.value).toBe('/review  important text');
});

it('submits ordinary text after an unresolved slash prefix when the caret leaves that token', async () => {
  const onSend = vi.fn(async () => true);
  const { textarea } = mount(readyState([{ name: 'review', source: 'builtin', aliases: [], subcommands: [] }]), onSend);
  changeDraft(textarea, '/rev explain');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  await act(async () => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  expect(onSend).toHaveBeenCalledWith('/rev explain');
});
it('browses only expanded workspace directories and opens a selected file in the file pane', async () => {
  const onPath = vi.fn();
  vi.mocked(listWorkspaceRoots).mockResolvedValue([{ id: 'workspace', path: '/tmp/project', available: true }]);
  vi.mocked(listDirectory).mockImplementation(async (_generation, directory) => directory.relativePath === ''
    ? [{ file: { rootId: 'workspace', relativePath: 'src' }, name: 'src', kind: 'directory' }]
    : [{ file: { rootId: 'workspace', relativePath: 'src/main.ts' }, name: 'main.ts', kind: 'file' }]);
  const { textarea } = mount(readyState([]), undefined, onPath);
  changeDraft(textarea, '@');
  await act(async () => { await Promise.resolve(); });
  expect(host.querySelector('[role="region"][aria-label="Workspace file browser"]')).not.toBeNull();
  expect(listWorkspaceRoots).toHaveBeenCalledWith(2);
  expect(listDirectory).not.toHaveBeenCalled();

  const rootButton = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('/tmp/project'))!;
  await act(async () => { rootButton.click(); await Promise.resolve(); });
  expect(listDirectory).toHaveBeenCalledWith(2, { rootId: 'workspace', relativePath: '' });
  expect([...host.querySelectorAll('button')].some(button => button.textContent?.includes('main.ts'))).toBe(false);

  const directoryButton = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('src'))!;
  await act(async () => { directoryButton.click(); await Promise.resolve(); });
  const fileButton = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('main.ts'))!;
  await act(async () => { fileButton.click(); });
  expect(onPath).toHaveBeenCalledWith('/tmp/project/src/main.ts');
  expect(listDirectory).toHaveBeenCalledTimes(2);
});

it('does not open the workspace browser without an active session', () => {
  const { textarea } = mount({ ...readyState([]), session: null });
  changeDraft(textarea, '@');
  expect(host.querySelector('[role="region"][aria-label="Workspace file browser"]')).toBeNull();
  expect(listWorkspaceRoots).not.toHaveBeenCalled();
});
it('closes and resets the workspace browser when the active generation changes', async () => {
  vi.mocked(listWorkspaceRoots).mockResolvedValue([]);
  const { textarea, rerender } = mount(readyState([]));
  changeDraft(textarea, '@');
  await act(async () => { await Promise.resolve(); });
  expect(host.querySelector('[role="region"][aria-label="Workspace file browser"]')).not.toBeNull();

  rerender({ ...readyState([]), generation: 3 });
  expect(host.querySelector('[role="region"][aria-label="Workspace file browser"]')).toBeNull();
  expect(textarea.value).toBe('');
  changeDraft(textarea, '@');
  await act(async () => { await Promise.resolve(); });
  expect(listWorkspaceRoots).toHaveBeenCalledWith(3);
});
it('closes workspace browsing when the session becomes disconnected', async () => {
  vi.mocked(listWorkspaceRoots).mockResolvedValue([{ id: 'workspace', path: '/tmp/project', available: true }]);
  const state = readyState([]);
  const { textarea, rerender } = mount(state);
  changeDraft(textarea, '@');
  await act(async () => { await Promise.resolve(); });
  expect(host.querySelector('[role="region"][aria-label="Workspace file browser"]')).not.toBeNull();

  rerender({ ...state, phase: 'disconnected' });
  expect(host.querySelector('[role="region"][aria-label="Workspace file browser"]')).toBeNull();
});

it('keeps a dismissed picker closed through metadata refreshes', async () => {
  vi.mocked(listWorkspaceRoots).mockResolvedValue([{ id: 'workspace', path: '/tmp/project', available: true }]);
  const state = readyState([]);
  const { textarea, rerender } = mount(state);
  changeDraft(textarea, '@');
  await act(async () => { await Promise.resolve(); });
  expect(host.querySelector('[role="region"][aria-label="Workspace file browser"]')).not.toBeNull();

  act(() => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  rerender({ ...state, session: { ...state.session! }, metadata: { refreshed: true } });
  await act(async () => { await Promise.resolve(); });
  expect(host.querySelector('[role="region"][aria-label="Workspace file browser"]')).toBeNull();
  expect(listWorkspaceRoots).toHaveBeenCalledTimes(1);

  changeDraft(textarea, '');
  changeDraft(textarea, '@');
  await act(async () => { await Promise.resolve(); });
  expect(listWorkspaceRoots).toHaveBeenCalledTimes(2);
});

it('shows a completed empty state when no workspace roots are available', async () => {
  vi.mocked(listWorkspaceRoots).mockResolvedValue([{ id: 'unavailable', path: '/tmp/missing', available: false }]);
  const { textarea } = mount(readyState([]));
  changeDraft(textarea, '@');
  await act(async () => { await Promise.resolve(); });
  const picker = host.querySelector('[aria-label="Workspace file browser"]')!;
  expect(picker.textContent).toContain('No available workspace roots');
  expect(picker.textContent).not.toContain('Loading workspace roots');
});

it('shows a completed empty state for an empty directory', async () => {
  vi.mocked(listWorkspaceRoots).mockResolvedValue([{ id: 'workspace', path: '/tmp/project', available: true }]);
  vi.mocked(listDirectory).mockResolvedValue([]);
  const { textarea } = mount(readyState([]));
  changeDraft(textarea, '@');
  await act(async () => { await Promise.resolve(); });
  const rootButton = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('/tmp/project'))!;
  await act(async () => { rootButton.click(); await Promise.resolve(); });
  const picker = host.querySelector('[aria-label="Workspace file browser"]')!;
  expect(picker.textContent).toContain('Empty directory');
  expect(picker.textContent).not.toContain('Loading directory');
});
it('collapses and expands completed tool output globally without hiding the final answer', () => {
  const assistant = { id: 'assistant', role: 'assistant', timestamp: 1, content: [{ type: 'text', text: 'Final answer remains visible' }, { type: 'toolCall', id: 'attached', name: 'read', arguments: { target: 'attached-args' } }], raw: {}, streaming: false };
  const toolResult = { id: 'result', role: 'toolResult', timestamp: 2, content: [], raw: { toolCallId: 'attached', toolName: 'read', content: 'attached-result' }, streaming: false };
  const tools = new Map([
    ['attached', { id: 'attached', name: 'read', phase: 'completed' as const, args: { target: 'attached-args' } }],
    ['detached-completed', { id: 'detached-completed', name: 'write', phase: 'completed' as const, args: { target: 'completed-args' }, result: 'completed-result' }],
    ['failed', { id: 'failed', name: 'write', phase: 'failed' as const, args: { target: 'failed-args' }, result: 'failed-result' }],
    ['interrupted', { id: 'interrupted', name: 'read', phase: 'interrupted' as const, args: { target: 'interrupted-args' } }],
    ['running', { id: 'running', name: 'read', phase: 'running' as const, args: { target: 'running-args' } }],
  ]);
  const state = { ...readyState([]), messages: new Map([['assistant', assistant], ['result', toolResult]]), tools };
  const { rerender } = mount(state);
  expect(host.textContent).toContain('Final answer remains visible');

  const toggle = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Expand completed output')!;
  expect(toggle).toBeDefined();
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  const details = [...host.querySelectorAll<HTMLDetailsElement>('details.tool-card')];
  expect(details).toHaveLength(5);
  expect(details.filter(card => !card.classList.contains('tool-running')).every(card => !card.open)).toBe(true);
  expect(details.find(card => card.classList.contains('tool-running'))?.open).toBe(true);

  act(() => toggle.click());
  const expanded = [...host.querySelectorAll<HTMLDetailsElement>('details.tool-card')];
  expect([...host.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Collapse completed output' && button.getAttribute('aria-pressed') === 'true')).toBe(true);
  expect(expanded.every(card => card.open)).toBe(true);
  expect(host.textContent).toContain('Final answer remains visible');

  rerender({ ...state, generation: 3 });
  expect([...host.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Expand completed output' && button.getAttribute('aria-pressed') === 'false')).toBe(true);
  expect([...host.querySelectorAll<HTMLDetailsElement>('details.tool-card')].filter(card => !card.classList.contains('tool-running')).every(card => !card.open)).toBe(true);
  expect(host.textContent).toContain('Final answer remains visible');
});
it('preserves later paragraphs when completing a subcommand token', async () => {
  const { textarea } = mount(readyState([{ name: 'review', source: 'builtin', aliases: [], subcommands: [{ name: 'status', description: 'Show status' }] }]));
  const draft = '/review \nKeep this paragraph';
  changeDraft(textarea, draft);
  act(() => {
    const caret = '/review '.length;
    textarea.setSelectionRange(caret, caret);
    textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true }));
  });
  expect(host.querySelector('[role="option"]')?.textContent).toContain('status');
  await act(async () => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  expect(textarea.value).toBe('/review status \nKeep this paragraph');
});
