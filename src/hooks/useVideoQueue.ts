import { useEffect, useRef, useState } from 'react';
import { removeVideoCache } from '@/video/cache';
import { runVideoTask } from '@/video/client';
import { adaptVideoOptions, DEFAULT_VIDEO_OPTIONS, getVideoRange, validateVideoPlan } from '@/video/planning';
import type { VideoInfo, VideoOptions, VideoProgress, VideoRange, VideoResult } from '@/video/types';

export type ReviewMode = 'trial' | 'full';
export type PublishedVideo = VideoResult & { url: string; settingsKey: string };
export interface VideoItem {
  id: string;
  file: File;
  sourceUrl: string;
  info?: VideoInfo;
  options: VideoOptions;
  range: VideoRange;
  sampleStart?: number;
  trial?: PublishedVideo;
  full?: PublishedVideo;
  review?: ReviewMode;
  error?: string;
}

type Job = ReviewMode | 'inspect';
interface Activity {
  job: Job;
  id: string;
  index: number;
  total: number;
  progress?: VideoProgress;
  stopping?: boolean;
}

export function videoPlanKey(item: VideoItem, review: ReviewMode) {
  const { options, range } = item;
  return JSON.stringify([options.profile, options.format, options.resolution, options.frameRate, options.keepAudio,
    options.keepAudio ? options.audioKbps : undefined, options.profile === 'target' ? options.targetMB : options.videoMbps,
    range.start, range.end, review === 'trial' ? item.sampleStart : undefined]);
}

function releaseResult(result?: PublishedVideo) {
  if (!result) return;
  URL.revokeObjectURL(result.url);
  void removeVideoCache(result.cacheKey);
}

function releaseItem(item: VideoItem) {
  URL.revokeObjectURL(item.sourceUrl);
  releaseResult(item.trial);
  releaseResult(item.full);
}

export function useVideoQueue() {
  const [items, setItems] = useState<VideoItem[]>([]);
  const [selectedId, select] = useState<string>();
  const [activity, setActivity] = useState<Activity>();
  const [notice, setNotice] = useState('');
  const queue = useRef<VideoItem[]>([]);
  const running = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      running.current?.abort();
      queue.current.forEach(releaseItem);
      queue.current = [];
    };
  }, []);

  function commit(next: VideoItem[]) {
    queue.current = next;
    if (mounted.current) setItems(next);
  }

  function edit(id: string, change: Partial<VideoItem>) {
    commit(queue.current.map(item => item.id === id ? { ...item, ...change } : item));
  }

  async function run(candidates: VideoItem[], job: Job) {
    if (running.current || !candidates.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    running.current = controller;
    setNotice('');
    let done = 0;
    let errors = 0;
    for (const [index, item] of candidates.entries()) {
      if (signal.aborted) break;
      const current = { job, id: item.id, index: index + 1, total: candidates.length };
      setActivity(current);
      edit(item.id, { error: undefined });
      try {
        if (job === 'inspect') {
          if (!item.file.size) throw new Error('此文件为空。');
          const response = await runVideoTask({ kind: 'inspect', source: item.file }, signal);
          if (response.kind === 'info' && !signal.aborted) {
            edit(item.id, { info: response.info, options: adaptVideoOptions(response.info, item.options) });
          }
        } else if (item.info) {
          const clip = getVideoRange(item.info.duration, item.range);
          const response = await runVideoTask({
            kind: 'compress', source: item.file, info: item.info, options: item.options,
            range: item.range, sampleStart: job === 'trial' ? item.sampleStart ?? clip?.start ?? 0 : undefined,
          }, signal, progress => setActivity({ ...current, progress }));
          if (response.kind === 'result') {
            if (signal.aborted) {
              void removeVideoCache(response.result.cacheKey);
              break;
            }
            releaseResult(item[job]);
            edit(item.id, {
              [job]: { ...response.result, url: URL.createObjectURL(response.result.file), settingsKey: videoPlanKey(item, job) },
              review: job,
            });
          }
        }
        if (!signal.aborted) done++;
      } catch (error) {
        if (signal.aborted) break;
        errors++;
        edit(item.id, { error: error instanceof Error ? error.message : '视频处理失败。' });
      }
    }
    running.current = null;
    if (!mounted.current) return;
    setActivity(undefined);
    if (signal.aborted) setNotice(job === 'inspect' ? '已取消读取，剩余视频可重新读取。' : '已取消，已完成的导出可继续下载。');
    else if (job === 'full') setNotice(`已完成 ${done} 项${errors ? ` · ${errors} 项失败` : ''}`);
    else if (job === 'inspect') setNotice(`已读取 ${done} 个视频${errors ? ` · ${errors} 个读取失败` : ''}`);
    else if (done) setNotice('试压片段已就绪');
  }

  function add(files: File[]) {
    if (running.current || !files.length) return;
    const next = files.map(file => ({
      id: crypto.randomUUID(), file, sourceUrl: URL.createObjectURL(file), options: DEFAULT_VIDEO_OPTIONS, range: {},
    }));
    commit([...queue.current, ...next]);
    select(next[0].id);
    void run(next, 'inspect');
  }

  function remove(id: string) {
    if (running.current) return;
    const index = queue.current.findIndex(item => item.id === id);
    const item = queue.current[index];
    if (!item) return;
    const next = queue.current.filter(entry => entry.id !== id);
    commit(next);
    if (selectedId === id) select(next[Math.min(index, next.length - 1)]?.id);
    releaseItem(item);
    setNotice('');
  }

  function updateOptions(item: VideoItem, options: VideoOptions) {
    if (item.info) edit(item.id, { options: adaptVideoOptions(item.info, options), error: undefined });
  }

  function applyOptions(item: VideoItem) {
    const others = queue.current.filter(entry => entry.id !== item.id && entry.info && !entry.info.hdr);
    if (running.current || !others.length) return;
    const ids = new Set(others.map(entry => entry.id));
    commit(queue.current.map(entry => ids.has(entry.id) && entry.info ? {
      ...entry, options: adaptVideoOptions(entry.info, item.options), error: undefined,
    } : entry));
    setNotice(`已将压缩参数应用到 ${others.length} 个视频`);
  }

  function cancel() {
    if (!running.current || running.current.signal.aborted) return;
    setActivity(current => current ? { ...current, stopping: true } : undefined);
    running.current.abort();
  }

  const selected = items.find(item => item.id === selectedId);
  const pending = items.filter(item => item.info && !validateVideoPlan(item.info, item.options, item.range) &&
    (!item.full || item.error || item.full.settingsKey !== videoPlanKey(item, 'full')));
  return { items, selected, activity, notice, pending, select, edit, add, remove, run, cancel, updateOptions, applyOptions };
}
