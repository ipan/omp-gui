import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { closePreview, readPreviewChunk } from '../../bridge/client';
import type { PreviewInfo } from '../../bridge/contract';

GlobalWorkerOptions.workerSrc = workerUrl;

export function createPdfSource(info: PreviewInfo, onError?: (error: unknown) => void) {
  let destroyed = false;
  class RangeTransport extends PDFDataRangeTransport {
    requestDataRange(begin: number, end: number): void {
      void (async () => {
        for (let offset = begin; offset < end && !destroyed; offset += 64 * 1024) {
          const length = Math.min(64 * 1024, end - offset);
          const bytes = new Uint8Array(await readPreviewChunk(info.id, offset, length));
          if (destroyed) return;
          if (bytes.byteLength !== length) throw new Error('The PDF changed while reading');
          this.onDataRange(offset, bytes);
        }
      })().catch(error => { if (!destroyed) { onError?.(error); void destroy(); } });
    }
    abort(): void { destroyed = true; }
  }
  const range = new RangeTransport(info.size, new Uint8Array(), false);
  const loadingTask = getDocument({ range, length: info.size, rangeChunkSize: 64 * 1024, disableStream: true, disableAutoFetch: true, useWorkerFetch: false, enableXfa: false, useSystemFonts: true, stopAtErrors: true });
  let disposal: Promise<void> | null = null;
  function destroy(): Promise<void> {
    if (!disposal) {
      destroyed = true;
      disposal = loadingTask.destroy().catch(() => {}).then(() => closePreview(info.id)).catch(() => {});
    }
    return disposal;
  }
  return { loadingTask, destroy };
}
