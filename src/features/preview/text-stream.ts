import type { TextContent } from 'pdfjs-dist/types/src/display/api';

/** WebKit can expose getReader() without ReadableStream async iteration. */
export async function readPdfTextItems(stream: ReadableStream<TextContent>, signal?: AbortSignal): Promise<string[]> {
  if (signal?.aborted) {
    void stream.cancel(new Error('PDF text read cancelled')).catch(() => {});
    throw new DOMException('PDF text read cancelled', 'AbortError');
  }
  const reader = stream.getReader();
  // Cancellation can race with an errored stream; the active read reports its
  // own errors. A replaced query must not keep parsing an unused page.
  const cancel = () => { void reader.cancel(new Error('PDF text read cancelled')).catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  const items: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (signal?.aborted) throw new DOMException('PDF text read cancelled', 'AbortError');
      if (done) return items;
      for (const item of value.items) if ('str' in item) items.push(item.str);
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}
