import { readPreviewChunk } from '../../bridge/client';
import type { PreviewInfo } from '../../bridge/contract';

export function decodeText(bytes: Uint8Array): string {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  if (encoding !== 'utf-8' && bytes.length % 2) throw new Error('Incomplete UTF-16 code unit');
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}
export async function readTextPreview(info: PreviewInfo, signal: AbortSignal): Promise<string> {
  if (info.size > 4 * 1024 * 1024) throw new Error('Text exceeds the 4 MiB preview limit');
  const bytes = new Uint8Array(info.size);
  for (let offset = 0; offset < info.size; offset += 256 * 1024) {
    signal.throwIfAborted();
    const chunk = new Uint8Array(await readPreviewChunk(info.id, offset, Math.min(256 * 1024, info.size - offset)));
    signal.throwIfAborted();
    if (chunk.byteLength !== Math.min(256 * 1024, info.size - offset)) throw new Error('The file changed while reading');
    bytes.set(chunk, offset);
  }
  return decodeText(bytes);
}
