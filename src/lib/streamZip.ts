import { uniqueNames } from '@/image/formats';

type ZipEntry = { name: string; blob: Blob };

export async function streamZip(files: ZipEntry[], write: (data: Uint8Array<ArrayBuffer>) => Promise<void>, progress: (value: number) => void) {
  const { Zip, ZipPassThrough } = await import('fflate');
  const names = uniqueNames(files.map(item => item.name));
  const total = files.reduce((size, file) => size + file.blob.size, 0);
  let written = 0;
  let pending = Promise.resolve();
  const zip = new Zip((error, data) => {
    pending = pending.then(() => {
      if (error) throw error;
      return write(new Uint8Array(data));
    });
  });
  try {
    for (const [index, file] of files.entries()) {
      const entry = new ZipPassThrough(names[index]);
      zip.add(entry);
      await pending;
      const reader = file.blob.stream().getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          entry.push(value);
          await pending;
          written += value.length;
          progress(Math.min(99, Math.round(written * 100 / total)));
        }
        entry.push(new Uint8Array(), true);
        await pending;
      } finally { await reader.cancel(); reader.releaseLock(); }
    }
    zip.end();
    await pending;
    progress(100);
  } finally { zip.terminate(); }
}
