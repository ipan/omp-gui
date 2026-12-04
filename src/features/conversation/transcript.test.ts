import { expect, it } from 'vitest';
import { normalizeMessage } from './normalize';
import { buildTranscript } from './transcript';
import type { Tool } from './state';

it('combines calls across assistant messages and standalone results without duplicating observed tools', () => {
  const messages = [
    normalizeMessage({ role: 'user', content: 'Inspect the files' }, 'user'),
    normalizeMessage({ role: 'assistant', content: [{ type: 'text', text: 'Checking files' }, { type: 'toolCall', id: 'read', name: 'read', arguments: { path: 'one.txt' } }] }, 'mixed'),
    normalizeMessage({ role: 'toolResult', toolCallId: 'read', toolName: 'read', content: 'read contents' }, 'read-result'),
    normalizeMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'glob', name: 'glob' }] }, 'tools-only'),
    normalizeMessage({ role: 'toolResult', toolCallId: 'orphan', toolName: 'eval', content: 'failed details', isError: true }, 'orphan-result'),
    normalizeMessage({ role: 'assistant', content: 'Final answer' }, 'final'),
  ];
  const tools = new Map<string, Tool>([
    ['glob', { id: 'glob', name: 'glob', args: {}, phase: 'running' }],
    ['orphan', { id: 'orphan', name: 'eval', args: {}, phase: 'failed' }],
    ['detached', { id: 'detached', name: 'write', args: {}, phase: 'completed' }],
  ]);
  const { rows } = buildTranscript(messages, tools, false);
  expect(rows.filter(row => row.kind === 'message').map(row => row.message.content)).toEqual([
    [{ type: 'text', text: 'Inspect the files' }], [{ type: 'text', text: 'Checking files' }], [{ type: 'text', text: 'Final answer' }],
  ]);
  const groups = rows.filter(row => row.kind === 'activity');
  expect(groups).toHaveLength(1);
  expect(groups[0].items.filter(item => item.kind === 'tool').map(item => item.tool.id)).toEqual(['read', 'glob', 'orphan', 'detached']);
  expect(groups[0].runningCount).toBe(1);
  expect(groups[0].failedCount).toBe(1);
  expect(groups[0].items[0]).toMatchObject({ kind: 'tool', tool: { result: 'read contents', phase: 'completed' } });
});

it('starts a new group only for a real user request, not a synthetic reminder', () => {
  const messages = [
    normalizeMessage({ role: 'user', content: 'First request' }, 'first'),
    normalizeMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'one', name: 'read' }] }, 'tool-one'),
    normalizeMessage({ role: 'user', synthetic: true, attribution: 'agent', content: 'Runtime reminder' }, 'reminder'),
    normalizeMessage({ role: 'custom', customType: 'async-result', content: 'Background result' }, 'async'),
    normalizeMessage({ role: 'user', synthetic: true, attribution: 'user', content: 'Second request' }, 'second'),
    normalizeMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'two', name: 'glob' }] }, 'tool-two'),
  ];
  const groups = buildTranscript(messages, new Map(), false).rows.filter(row => row.kind === 'activity');
  expect(groups).toHaveLength(2);
  expect(groups[0].items.map(item => item.kind === 'tool' ? item.tool.id : item.message.id)).toEqual(['one', 'reminder', 'async']);
  expect(groups[1].items.map(item => item.kind === 'tool' ? item.tool.id : item.message.id)).toEqual(['two']);
});

it('omits hidden hook output and empty assistant shells but retains errors and requested thinking', () => {
  const messages = [
    normalizeMessage({ role: 'hookMessage', display: false, content: 'Hidden payload' }, 'hidden'),
    normalizeMessage({ role: 'assistant', content: [{ type: 'text', text: '  ' }] }, 'empty'),
    normalizeMessage({ role: 'assistant', content: [{ type: 'thinking', thinking: 'Reasoning' }] }, 'thinking'),
    normalizeMessage({ role: 'assistant', content: [], errorMessage: 'Provider failed' }, 'error'),
  ];
  expect(buildTranscript(messages, new Map(), false).rows.map(row => row.id)).toEqual(['error']);
  expect(buildTranscript(messages, new Map(), true).rows.map(row => row.id)).toEqual(['thinking', 'error']);
});
