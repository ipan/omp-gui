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

it('charts a numeric assistant table without plotting its total as another category', () => {
  const message: Message = {
    id: 'counts', role: 'assistant', timestamp: null, streaming: false,
    content: [{ type: 'text', text: '| Input type | Files | Purpose |\n| --- | ---: | --- |\n| Security CSV | 22 | Findings |\n| Comparison XLSX | 16 | Reconciliation |\n| **Total** | **38** | |\n\nSupporting both inputs requires classification.' }],
    raw: {},
  };
  const html = renderToStaticMarkup(<MessageView message={message} tools={new Map()} results={new Map()} thinkingVisible={false} onPath={() => {}} onError={() => {}} />);
  const document = new DOMParser().parseFromString(html, 'text/html');
  expect(document.querySelector('table')?.textContent).toContain('Reconciliation');
  expect(document.querySelector('figure.table-chart svg[role="img"]')).not.toBeNull();
  expect(document.querySelectorAll('.table-chart rect.chart-bar')).toHaveLength(2);
  expect(document.querySelector('.table-chart figcaption')?.textContent).toContain('Files');
  expect(document.querySelector('.table-chart')?.textContent).toContain('Total: 38');
  expect(document.body.textContent).toContain('Supporting both inputs requires classification.');
});

it('defers a still-streaming tail table until it is closed or the message ends', () => {
  const table = '| Category | Files |\n| --- | ---: |\n| A | 22 |\n| B | 16 |\n';
  const message: Message = { id: 'stream', role: 'assistant', timestamp: null, streaming: true, content: [{ type: 'text', text: table }], raw: {} };
  const render = (value: Message) => new DOMParser().parseFromString(renderToStaticMarkup(<MessageView message={value} tools={new Map()} results={new Map()} thinkingVisible={false} onPath={() => {}} onError={() => {}} />), 'text/html');
  expect(render(message).querySelector('figure.table-chart')).toBeNull();
  expect(render({ ...message, streaming: false }).querySelector('figure.table-chart')).not.toBeNull();
  expect(render({ ...message, content: [{ type: 'text', text: `${table}\nAfter the table.` }] }).querySelector('figure.table-chart')).not.toBeNull();
});

it('does not turn user tables or fenced table examples into assistant charts', () => {
  const table = '| Category | Files |\n| --- | ---: |\n| A | 22 |\n| B | 16 |';
  for (const [role, text] of [['user', table], ['assistant', `\`\`\`markdown\n${table}\n\`\`\``]]) {
    const message: Message = { id: 'example', role, timestamp: null, streaming: false, content: [{ type: 'text', text }], raw: {} };
    const document = new DOMParser().parseFromString(renderToStaticMarkup(<MessageView message={message} tools={new Map()} results={new Map()} thinkingVisible={false} onPath={() => {}} onError={() => {}} />), 'text/html');
    expect(document.querySelector('figure.table-chart')).toBeNull();
    expect(document.body.textContent).toContain('Category');
  }
});

it('does not enable raw SVG, scripts, automatic images, or event attributes when charts are added', () => {
  const text = '<svg id="injected" onload="alert(1)"><image href="https://evil.test/image.png"/></svg><script>alert(1)</script><img src="https://evil.test/x"><iframe src="https://evil.test"></iframe>\n\n| Category | Files |\n| --- | ---: |\n| &lt;script&gt; | 22 |\n| B | 16 |';
  const message: Message = { id: 'unsafe', role: 'assistant', timestamp: null, streaming: false, content: [{ type: 'text', text }], raw: {} };
  const document = new DOMParser().parseFromString(renderToStaticMarkup(<MessageView message={message} tools={new Map()} results={new Map()} thinkingVisible={false} onPath={() => {}} onError={() => {}} />), 'text/html');
  expect(document.querySelector('figure.table-chart svg')).not.toBeNull();
  expect(document.querySelector('#injected,script,img,image,iframe,foreignObject,style')).toBeNull();
  expect([...document.querySelectorAll('*')].flatMap(node => [...node.attributes]).some(attribute => /^on/i.test(attribute.name))).toBe(false);
});
