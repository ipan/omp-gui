import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import MessageView from './MessageView';
import type { Message } from './normalize';
import type { Tool } from './state';

it('retains freeform edit arguments when execution progress omits them', () => {
  const message: Message = { id: 'message', role: 'assistant', timestamp: 0, content: [{ type: 'toolCall', id: 'edit-call', name: 'edit', arguments: { input: '*** Begin Patch\n[sample.txt#ABCD]\nPUT 1.=1:\n+updated fixture\n*** End Patch' } }], raw: {}, streaming: false };
  const tools = new Map<string, Tool>([['edit-call', { id: 'edit-call', name: 'edit', args: undefined, phase: 'running' }]]);
  const html = renderToStaticMarkup(<MessageView message={message} tools={tools} results={new Map()} thinkingVisible={false} onPath={() => {}} onError={() => {}} />);
  expect(html).toContain('sample.txt#ABCD');
  expect(html).toContain('+updated fixture');
});
