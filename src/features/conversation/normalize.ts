export const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const string = (value: unknown): string => typeof value === 'string' ? value : '';
export const readable = (value: unknown, limit = 16000): string => {
  let text: string;
  try { text = typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value); } catch { text = String(value); }
  return text.length > limit ? `${text.slice(0, limit)}\n… (${text.length.toLocaleString()} characters; truncated)` : text;
};
export type Message = { id: string; role: string; content: unknown[]; raw: unknown; timestamp: number | null; streaming: boolean };
export function normalizeMessage(value: unknown, id = ''): Message {
  const item = record(value);
  return { id, role: string(item.role) || 'unknown', content: Array.isArray(item.content) ? item.content : typeof item.content === 'string' ? [{ type: 'text', text: item.content }] : [value], raw: value, timestamp: typeof item.timestamp === 'number' ? item.timestamp : null, streaming: false };
}
export function messageIdentity(value: unknown): string {
  const item = record(value);
  if (typeof item.id === 'string') return `id:${item.id}`;
  if (typeof item.toolCallId === 'string') return `tool:${item.toolCallId}`;
  return `${string(item.role)}:${String(item.timestamp ?? '')}:${JSON.stringify(item.content)}`;
}
export function sameMessageSlot(a: unknown, b: unknown): boolean {
  const x = record(a), y = record(b);
  if (x.id !== undefined || y.id !== undefined) return x.id !== undefined && x.id === y.id;
  if (x.toolCallId !== undefined || y.toolCallId !== undefined) return x.toolCallId !== undefined && x.toolCallId === y.toolCallId;
  return x.role === y.role && x.timestamp !== undefined && x.timestamp === y.timestamp;
}
