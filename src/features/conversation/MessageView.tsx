import { useMemo, type MouseEvent } from 'react';
import DOMPurify from 'dompurify';
import { marked, Renderer } from 'marked';
import hljs from 'highlight.js/lib/common';
import { openUrl } from '../../bridge/client';
import { readable, record, string, type Message } from './normalize';
import type { Tool } from './state';
import { isHarnessMessage, resolveToolCall } from './transcript';
import { appendTableCharts } from './tableCharts';
export function ToolCard({ tool, onPath, completedOutputExpanded = false }: { tool: Tool; onPath: (path: string) => void; completedOutputExpanded?: boolean }) {
  const args = record(tool.args), path = string(args.path) || string(args.file_path) || string(args.filePath);
  return <details className={`tool-card tool-${tool.phase}`} open={tool.phase === 'running' || completedOutputExpanded}><summary><span className="tool-symbol">⌘</span><strong>{tool.name}</strong><span className="tool-status">{tool.phase}</span></summary>{path && <button className="path-link" onClick={() => onPath(path)}>{path}</button>}<div className="tool-detail"><span className="eyebrow">Arguments</span><pre>{readable(tool.args)}</pre>{tool.result !== undefined && <><span className="eyebrow">Result</span><pre>{readable(tool.result, 40000)}</pre></>}</div></details>;
}
function Markdown({ text, onPath, onError, charts = false, streaming = false }: { text: string; onPath: (path: string) => void; onError: (error: unknown) => void; charts?: boolean; streaming?: boolean }) {
  const html = useMemo(() => {
    const renderer = new Renderer();
    renderer.code = ({ text: code, lang }) => {
      const language = lang?.split(/\s+/)[0] ?? '';
      if (language && hljs.getLanguage(language) && code.length < 100000) return `<pre><code class="hljs">${hljs.highlight(code, { language, ignoreIllegals: true }).value}</code></pre>`;
      return `<pre><code>${code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></pre>`;
    };
    const tokens = marked.lexer(text);
    if (charts) {
      let lastContent = tokens.length - 1;
      while (lastContent >= 0 && tokens[lastContent].type === 'space') lastContent--;
      const chartTables = new Set(tokens.filter((token, index) => token.type === 'table' && (!streaming || index < lastContent)));
      const table = renderer.table;
      renderer.table = function (token) {
        const html = table.call(this, token);
        return chartTables.has(token) ? html.replace('<table>', '<table data-auto-chart>') : html;
      };
    }
    const policy = { FORBID_TAGS: ['img', 'video', 'audio', 'iframe', 'form', 'input', 'style'], FORBID_ATTR: ['style', 'srcset', 'target'] };
    // Raw transcript content remains HTML-only. Only our fixed chart primitives
    // introduce SVG, with a final sanitization after chart insertion.
    const safe = DOMPurify.sanitize(marked.parser(tokens, { renderer }), { ...policy, USE_PROFILES: { html: true } });
    const rendered = charts ? appendTableCharts(safe) : safe;
    return rendered === safe ? safe : DOMPurify.sanitize(rendered, policy);
  }, [text, charts, streaming]);
  const click = (event: MouseEvent<HTMLDivElement>) => { const anchor = (event.target as Element).closest('a'); if (!anchor) return; event.preventDefault(); const href = anchor.getAttribute('href') ?? ''; if (/^https?:\/\//i.test(href)) void openUrl(href).catch(onError); else if (href.startsWith('file://')) { try { onPath(decodeURIComponent(new URL(href).pathname)); } catch (e) { onError(e); } } else if (href && !/^[a-z][a-z\d+.-]*:/i.test(href) && !href.startsWith('#')) onPath(href); };
  return <div className="markdown" onClick={click} dangerouslySetInnerHTML={{ __html: html }} />;
}
export default function MessageView({ message, tools, results, thinkingVisible, onPath, onError, completedOutputExpanded = false }: { message: Message; tools: Map<string, Tool>; results: Map<string, unknown>; thinkingVisible: boolean; onPath: (path: string) => void; onError: (error: unknown) => void; completedOutputExpanded?: boolean }) {
  const raw = record(message.raw);
  if ((message.role === 'custom' || message.role === 'hookMessage') && raw.display === false) return null;
  if (message.role === 'toolResult') { const result = record(message.raw); return <ToolCard tool={{ id: string(result.toolCallId), name: string(result.toolName) || 'Recorded tool result', args: undefined, result: result.content ?? result, phase: result.isError === true ? 'failed' : 'completed' }} onPath={onPath} completedOutputExpanded={completedOutputExpanded} />; }
  const content = <article className={`message message-${message.role}`} aria-label={`${message.role} message`}><header className="message-header"><span className="avatar">{message.role === 'user' ? 'Y' : message.role === 'assistant' ? 'O' : '·'}</span><strong>{message.role === 'user' ? 'You' : message.role === 'assistant' ? 'OMP' : message.role}</strong>{message.timestamp && <time dateTime={new Date(message.timestamp).toISOString()}>{new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>}{message.streaming && <span className="stream-dot" aria-label="Streaming" />}</header><div className="message-body">{message.content.map((block, index) => {
    const value = record(block), type = string(value.type);
    if (type === 'text') return <Markdown key={index} text={string(value.text)} onPath={onPath} onError={onError} charts={message.role === 'assistant'} streaming={message.streaming} />;
    if (type === 'thinking') return thinkingVisible ? <details key={index} className="thinking"><summary>Thinking</summary><Markdown text={string(value.thinking)} onPath={onPath} onError={onError} /></details> : null;
    if (type === 'toolCall') {
      const id = string(value.id), tool = resolveToolCall(block, message, tools, results);
      return <ToolCard key={id || index} tool={tool} onPath={onPath} completedOutputExpanded={completedOutputExpanded} />;
    }
    if (type === 'image') return <div key={index} className="unsupported-block">Image attachment · {string(value.mimeType) || 'image'} (not displayed in this transcript)</div>;
    return <details key={index} className="unknown-block" open={completedOutputExpanded}><summary>{type || 'Structured content'}</summary><pre>{readable(block)}</pre></details>;
  })}{string(record(message.raw).errorMessage) && <p className="error" role="alert">{string(record(message.raw).errorMessage)}</p>}</div></article>;
  return isHarnessMessage(message) ? <details className="harness-output" open={completedOutputExpanded}><summary>Harness output · {string(raw.customType) || message.role}</summary>{content}</details> : content;
}
