export function findPdfTextMatches(items: string[], query: string): number[] {
  const needle = query.trim();
  if (!needle) return [];
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...items.join(' ').matchAll(new RegExp(escaped, 'giu'))].map(match => match.index);
}

export function highlightPdfText(spans: HTMLElement[], items: string[], query: string, selectedOffset: number | undefined): HTMLElement | null {
  const offsets = findPdfTextMatches(items, query);
  const length = query.trim().length;
  let cursor = 0;
  let selected: HTMLElement | null = null;
  for (const [index, span] of spans.entries()) {
    const value = items[index] ?? span.textContent ?? '';
    span.replaceChildren();
    let localCursor = 0;
    for (const offset of offsets) {
      const begin = Math.max(0, offset - cursor);
      const end = Math.min(value.length, offset + length - cursor);
      if (begin >= end) continue;
      span.appendChild(document.createTextNode(value.slice(localCursor, begin)));
      const mark = document.createElement('mark'); mark.textContent = value.slice(begin, end);
      if (offset === selectedOffset) { mark.dataset.active = ''; selected ??= mark; }
      span.appendChild(mark); localCursor = end;
    }
    span.appendChild(document.createTextNode(value.slice(localCursor)));
    cursor += value.length + 1;
  }
  return selected;
}
