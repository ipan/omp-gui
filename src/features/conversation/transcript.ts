import { record, string, type Message } from './normalize';
import type { Tool } from './state';

type ActivityItem = { kind: 'tool'; tool: Tool } | { kind: 'message'; message: Message };
export type TranscriptRow = { kind: 'message'; id: string; message: Message } | { kind: 'activity'; id: string; items: ActivityItem[]; toolCount: number; runningCount: number; failedCount: number };

export function isHarnessMessage(message: Message): boolean {
  const raw = record(message.raw);
  return !['user', 'assistant', 'toolResult'].includes(message.role) || (message.role === 'user' && raw.synthetic === true && raw.attribution !== 'user' && raw.userInitiated !== true);
}

export function resolveToolCall(block: unknown, message: Message, tools: ReadonlyMap<string, Tool>, results: ReadonlyMap<string, unknown>): Tool {
  const value = record(block), id = string(value.id), result = record(results.get(id)), observed = tools.get(id);
  return observed
    ? observed.args === undefined ? { ...observed, args: value.arguments } : observed
    : { id, name: string(value.name) || 'Tool', args: value.arguments, phase: results.has(id) ? result.isError === true ? 'failed' : 'completed' : message.streaming ? 'running' : 'interrupted', result: result.content };
}

export function buildTranscript(messages: readonly Message[], tools: ReadonlyMap<string, Tool>, thinkingVisible: boolean) {
  const results = new Map(messages.filter(message => message.role === 'toolResult').map(message => [string(record(message.raw).toolCallId), message.raw]));
  const referenced = new Set(messages.flatMap(message => message.content.filter(block => record(block).type === 'toolCall').map(block => string(record(block).id))));
  const represented = new Set<string>();
  const rows: TranscriptRow[] = [];
  let turn = 'history';
  let activity: Extract<TranscriptRow, { kind: 'activity' }> | null = null;
  const group = () => {
    if (!activity) {
      activity = { kind: 'activity', id: `activity:${turn}`, items: [], toolCount: 0, runningCount: 0, failedCount: 0 };
      rows.push(activity);
    }
    return activity;
  };
  const addTool = (tool: Tool) => {
    if (tool.id && represented.has(tool.id)) return;
    if (tool.id) represented.add(tool.id);
    const row = group();
    row.items.push({ kind: 'tool', tool });
    row.toolCount++;
    if (tool.phase === 'running') row.runningCount++;
    if (tool.phase === 'failed') row.failedCount++;
  };
  for (const message of messages) {
    const raw = record(message.raw);
    if ((message.role === 'custom' || message.role === 'hookMessage') && raw.display === false) continue;
    if (message.role === 'toolResult') {
      const id = string(raw.toolCallId);
      if (!referenced.has(id)) addTool({ id, name: string(raw.toolName) || 'Recorded tool result', args: tools.get(id)?.args, result: raw.content ?? raw, phase: raw.isError === true ? 'failed' : 'completed' });
      continue;
    }
    if (isHarnessMessage(message)) {
      group().items.push({ kind: 'message', message });
      continue;
    }
    if (message.role === 'user') { turn = message.id; activity = null; }
    const content = message.content.filter(block => record(block).type !== 'toolCall');
    const visible = content.some(block => {
      const value = record(block);
      return value.type === 'thinking' ? thinkingVisible : value.type !== 'text' || string(value.text).trim() !== '';
    });
    if (visible || string(raw.errorMessage)) rows.push({ kind: 'message', id: message.id, message: content.length === message.content.length ? message : { ...message, content } });
    for (const block of message.content) if (record(block).type === 'toolCall') addTool(resolveToolCall(block, message, tools, results));
  }
  for (const tool of tools.values()) if (!represented.has(tool.id)) addTool(tool);
  return { rows, results };
}
