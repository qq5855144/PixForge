const DIRECTORY = 'pixforge-video-v1';
const CACHE_AGE = 24 * 60 * 60 * 1000;

// Only the app's own temporary output directory is accessed here.
export async function videoCache(create: boolean) {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIRECTORY, { create });
}

export async function removeVideoCache(key?: string) {
  if (!key) return;
  try { await (await videoCache(false)).removeEntry(key); }
  catch { /* The browser may have already evicted the temporary file. */ }
}

export async function pruneVideoCache(directory: FileSystemDirectoryHandle) {
  // FileSystemDirectoryHandle implements async iteration at runtime.
  const entries = directory as FileSystemDirectoryHandle & AsyncIterable<[string, FileSystemHandle]>;
  if (typeof entries[Symbol.asyncIterator] !== 'function') return;
  for await (const [key, entry] of entries) {
    if (entry.kind !== 'file' || !/^\d+-[a-f0-9-]+$/.test(key)) continue;
    if (Date.now() - Number(key.split('-')[0]) > CACHE_AGE) {
      await directory.removeEntry(key).catch(() => {});
    }
  }
}
