import { streamZip } from '@/lib/streamZip';
import { removeVideoCache, videoCache } from './cache';
import { MiB } from './planning';

export function downloadVideo(file: File, existingUrl?: string, cacheKey?: string) {
  const url = existingUrl ?? URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  try { link.click(); }
  finally {
    link.remove();
    if (!existingUrl) window.setTimeout(() => {
      URL.revokeObjectURL(url);
      void removeVideoCache(cacheKey);
    }, 60_000);
  }
}

export async function downloadVideoArchive(files: File[], progress: (value: number) => void) {
  const name = 'PixForge-视频.zip';
  const mime = 'application/zip';
  const entries = files.map(blob => ({ blob, name: blob.name }));
  // Account for the headers and UTF-8 names before using the ZIP32 writer.
  const size = files.reduce((total, file) => total + file.size + 128 + 2 * new TextEncoder().encode(file.name).length, 0);
  if (size >= 0xFFFFFFFF || files.length >= 65535) throw new Error('ZIP 超过 4 GB 或文件数量上限，请逐个下载。');

  const picker = (window as Window & {
    showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
  }).showSaveFilePicker;
  let key: string | undefined;
  let handle: FileSystemFileHandle | undefined;
  if (picker && window.self === window.top) {
    try { handle = await picker.call(window, { suggestedName: name }); }
    catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return false;
      if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
    }
  }
  if (!handle) {
    try {
      const directory = await videoCache(true);
      key = `${Date.now()}-${crypto.randomUUID()}`;
      handle = await directory.getFileHandle(key, { create: true });
    } catch {
      if (size > 128 * MiB) throw new Error('临时存储不可用，超过 128 MB 的结果请逐个下载。');
      const chunks: BlobPart[] = [];
      await streamZip(entries, async chunk => { chunks.push(chunk); }, progress);
      downloadVideo(new File(chunks, name, { type: mime }));
      return true;
    }
  }

  try {
    const writer = await handle.createWritable();
    try {
      await streamZip(entries, data => writer.write(data), progress);
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
    if (key) {
      downloadVideo(new File([await handle.getFile()], name, { type: mime }), undefined, key);
      key = undefined;
    }
    return true;
  } finally {
    void removeVideoCache(key);
  }
}
