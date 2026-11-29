import { removeVideoCache } from './cache';
import type { VideoProgress, VideoRequest, VideoResponse, VideoWorkerCommand } from './types';

type Success = Extract<VideoResponse, { kind: 'info' | 'result' }>;

export function runVideoTask(request: VideoRequest, signal: AbortSignal, onProgress?: (progress: VideoProgress) => void) {
  return new Promise<Success>((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('./video.worker.ts', import.meta.url), { type: 'module' });
    const cacheKeys = new Set<string>();
    let settled = false;
    let timeout: number | undefined;

    function finish(value?: Success, error?: unknown) {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      worker.terminate();
      const keep = !signal.aborted && value?.kind === 'result' ? value.result.cacheKey : undefined;
      for (const key of cacheKeys) {
        if (key !== keep) void removeVideoCache(key);
      }
      if (signal.aborted) reject(signal.reason);
      else if (value) resolve(value);
      else reject(error);
    }

    function cancel() {
      worker.postMessage({ kind: 'cancel' } satisfies VideoWorkerCommand);
      timeout = window.setTimeout(() => finish(), 3_000);
    }

    worker.onmessage = ({ data }: MessageEvent<VideoResponse>) => {
      if (data.kind === 'cache') cacheKeys.add(data.cacheKey);
      else if (data.kind === 'progress') {
        if (!signal.aborted) onProgress?.(data);
      } else if (data.kind === 'result' || data.kind === 'info') finish(data);
      else finish(undefined, new Error(data.kind === 'error' ? data.message : '已取消处理'));
    };
    worker.onerror = () => finish(undefined, new Error('视频处理进程意外结束，请降低分辨率后重试。'));
    worker.onmessageerror = () => finish(undefined, new Error('浏览器无法读取视频处理结果。'));
    signal.addEventListener('abort', cancel, { once: true });
    try { worker.postMessage(request); }
    catch (error) { finish(undefined, error); }
  });
}
