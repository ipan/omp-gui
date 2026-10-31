import { describe, expect, it } from 'vitest';
import { readPdfTextItems } from './text-stream';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';

function chunk(text: string): TextContent {
  return { items: [{ str: text, dir: 'ltr', width: 30, height: 12, transform: [1,0,0,1,0,0], fontName: 'fixture-font', hasEOL: false }], styles: {}, lang: 'en' };
}

describe('PDF text streams', () => {
  it('reads ordered text when the browser stream has no async iterator', async () => {
    const stream = new ReadableStream<TextContent>({ start(controller) { controller.enqueue(chunk('light')); controller.enqueue(chunk('house')); controller.close(); } });
    Object.defineProperty(stream, Symbol.asyncIterator, { value: undefined });
    expect(await readPdfTextItems(stream)).toEqual(['light','house']);
  });

  it('cancels an outstanding page read when the query is replaced', async () => {
    let reason: unknown;
    const stream = new ReadableStream<TextContent>({ start(controller) { controller.enqueue(chunk('first')); }, cancel(value) { reason = value; if (!(value instanceof Error)) throw new Error('PDF.js requires an Error cancellation reason'); } });
    const controller = new AbortController();
    const result = readPdfTextItems(stream, controller.signal);
    await Promise.resolve();
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(reason).toBeInstanceOf(Error);
    expect(stream.locked).toBe(false);
  });

  it('cancels with a valid reason when the query was replaced before acquiring its reader', async () => {
    let reason: unknown;
    const stream = new ReadableStream<TextContent>({ cancel(value) { reason = value; if (!(value instanceof Error)) throw new Error('PDF.js requires an Error cancellation reason'); } });
    const controller = new AbortController();
    controller.abort();
    await expect(readPdfTextItems(stream, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(reason).toBeInstanceOf(Error);
    expect(stream.locked).toBe(false);
  });
});
