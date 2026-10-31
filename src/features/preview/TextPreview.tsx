import { useMemo } from 'react';
import hljs from 'highlight.js/lib/common';
import 'highlight.js/styles/github-dark.css';

export default function TextPreview({ text, name }: { text: string; name: string }) {
  const highlighted = useMemo(() => {
    const extension = name.split('.').pop()?.toLowerCase() ?? '';
    const aliases: Record<string,string> = { ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', rs: 'rust', py: 'python', md: 'markdown', htm: 'xml', html: 'xml', sh: 'bash', yml: 'yaml' };
    const language = aliases[extension] ?? extension;
    if (hljs.getLanguage(language)) return hljs.highlight(text, { language, ignoreIllegals: true }).value;
    return null;
  }, [text, name]);
  return <pre className="source-preview" tabIndex={0}><code>{highlighted === null ? text : <span dangerouslySetInnerHTML={{ __html: highlighted }} />}</code></pre>;
}
