import {
  MATROSKA, MP4, QTFF, WEBM, AppendOnlyStreamTarget, BlobSource, Conversion, Input,
  Mp4OutputFormat, Output, Quality, StreamTarget, UnsupportedInputFormatError, WebMOutputFormat, canEncodeAudio, canEncodeVideo,
} from 'mediabunny';
import type { InputAudioTrack, InputVideoTrack, StreamTargetChunk, Target } from 'mediabunny';
import { baseName } from '@/image/formats';
import { pruneVideoCache, removeVideoCache, videoCache } from './cache';
import { VIDEO_FORMATS } from './types';
import { getVideoRange, MiB, MIN_VIDEO_BITRATE, plannedAudioBitrate, targetVideoBitrate, TRIAL_SECONDS, validateVideoPlan } from './planning';
import type { VideoFormat, VideoInfo, VideoOptions, VideoRequest, VideoResponse, VideoResult, VideoWorkerCommand } from './types';

const MEMORY_OUTPUT_LIMIT = 128 * MiB;

interface Spool {
  target: Target;
  cacheKey?: string;
  finish: () => Promise<File>;
  discard: () => Promise<void>;
}

let cancelled = false;
let conversion: Conversion | undefined;

function send(message: VideoResponse) {
  self.postMessage(message);
}

function checkCanceled() {
  if (cancelled) throw new DOMException('已取消压缩', 'AbortError');
}

function mediaInput(source: File) {
  return new Input({ formats: [MP4, QTFF, WEBM, MATROSKA], source: new BlobSource(source) });
}

async function getTrackInfo(input: Input, video: InputVideoTrack, audio?: InputAudioTrack | null) {
  const tracks = audio ? [video, audio] : [video];
  const [width, height, first, metadataEnd] = await Promise.all([
    video.getDisplayWidth(), video.getDisplayHeight(), input.getFirstTimestamp(tracks),
    input.getDurationFromMetadata(tracks),
  ]);
  const firstTimestamp = Math.max(0, first);
  const end = metadataEnd ?? await input.computeDuration(tracks);
  const duration = end - firstTimestamp;
  if (!width || !height || !Number.isFinite(duration) || duration <= 0) {
    throw new Error('无法读取视频尺寸或时长');
  }
  return { width, height, firstTimestamp, duration };
}

function dimensionsFor(info: { width: number; height: number }, selection: VideoOptions['resolution']) {
  const short = Math.min(info.width, info.height);
  const long = Math.max(info.width, info.height);
  const limit = Number(selection);
  const ratio = selection === 'original' ? 1 : Math.min(1, limit / short, Math.round(limit * 16 / 9) / long);
  return { width: Math.max(2, Math.floor(info.width * ratio / 2) * 2),
    height: Math.max(2, Math.floor(info.height * ratio / 2) * 2) };
}

async function inspect(source: File) {
  if (typeof VideoEncoder !== 'function' || typeof VideoDecoder !== 'function' || typeof OffscreenCanvas !== 'function') {
    throw new Error('此浏览器缺少视频编码能力。请在 HTTPS 页面用支持 WebCodecs 的浏览器打开。');
  }
  const input = mediaInput(source);
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error('文件中没有可处理的视频轨道');
    if (!await video.canDecode()) throw new Error('当前浏览器无法解码此视频的编码');
    const audio = await input.getPrimaryAudioTrack();
    const [trackInfo, stats, hdr, audioCodec, canDecodeAudio, audioChannels, audioStats] = await Promise.all([
      getTrackInfo(input, video, audio), video.computePacketStats(80), video.hasHighDynamicRange(),
      audio?.getCodec(), audio?.canDecode(), audio?.getNumberOfChannels(), audio?.computePacketStats(150).catch(() => undefined),
    ]);
    const formats = Object.keys(VIDEO_FORMATS) as VideoFormat[];
    const small = dimensionsFor(trackInfo, '720');
    const available = await Promise.all(formats.map(async format => {
      const targetAudio = VIDEO_FORMATS[format].audio;
      const videoOK = await canEncodeVideo(format, { ...small, quality: new Quality('medium') }).catch(() => false);
      const audioEncoding = !!(canDecodeAudio &&
        await canEncodeAudio(targetAudio, { numberOfChannels: Math.min(2, audioChannels || 2), sampleRate: 48000, quality: new Quality(128_000) }).catch(() => false));
      return { format, videoOK, audioEncoding, audioOK: !audio || audioCodec === targetAudio || audioEncoding };
    }));
    if (!available.some(item => item.videoOK)) throw new Error('此浏览器没有可用的 MP4 或 WebM 视频编码器');
    const info: VideoInfo = {
      ...trackInfo, frameRate: Number.isFinite(stats.averagePacketRate) ? stats.averagePacketRate : 0, hdr, hasAudio: !!audio,
      audioCodec: audioCodec || undefined,
      audioBitrate: audioStats?.averageBitrate && Number.isFinite(audioStats.averageBitrate) ? audioStats.averageBitrate : undefined,
      formats: available.filter(item => item.videoOK).map(item => item.format),
      formatsWithAudio: available.filter(item => item.videoOK && item.audioOK).map(item => item.format),
      formatsWithAudioEncoding: available.filter(item => item.videoOK && item.audioEncoding).map(item => item.format),
    };
    return info;
  } finally { input.dispose(); }
}

async function createSpool(name: string, mime: string): Promise<Spool> {
  let key: string | undefined;
  try {
    const directory = await videoCache(true);
    await pruneVideoCache(directory).catch(() => {});
    key = `${Date.now()}-${crypto.randomUUID()}`;
    send({ kind: 'cache', cacheKey: key });
    const handle = await directory.getFileHandle(key, { create: true });
    const file = await handle.createWritable();
    const target = new StreamTarget(new WritableStream<StreamTargetChunk>({
      write: chunk => file.write(chunk),
      close: () => file.close(),
      abort: () => file.abort(),
    }), { chunked: true, chunkSize: 2 * MiB });
    return {
      target, cacheKey: key,
      finish: async () => new File([await handle.getFile()], name, { type: mime }),
      discard: async () => {
        await file.abort().catch(() => {});
        await removeVideoCache(key);
      },
    };
  } catch {
    await removeVideoCache(key);
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let bytes = 0;
    const target = new AppendOnlyStreamTarget(new WritableStream<Uint8Array<ArrayBuffer>>({
      write(chunk) {
        bytes += chunk.byteLength;
        if (bytes > MEMORY_OUTPUT_LIMIT) {
          throw new Error('浏览器临时存储不可用，内存导出上限为 128 MB。请降低目标体积或分辨率。');
        }
        chunks.push(chunk);
      },
    }));
    return {
      target, finish: async () => new File(chunks, name, { type: mime }),
      discard: async () => { chunks.length = 0; },
    };
  }
}

async function resultTrackInfo(file: File, keepAudio: boolean) {
  const input = mediaInput(file);
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error('导出的视频缺少视频轨道');
    const audio = await input.getPrimaryAudioTrack();
    if (keepAudio && !audio) throw new Error('导出文件中缺少音频轨道');
    const [metadata, stats] = await Promise.all([
      getTrackInfo(input, video, audio), video.computePacketStats(80).catch(() => undefined),
    ]);
    return { width: metadata.width, height: metadata.height, duration: metadata.duration, hasAudio: !!audio,
      frameRate: stats && Number.isFinite(stats.averagePacketRate) ? stats.averagePacketRate : 0 };
  } finally { input.dispose(); }
}

async function compress(task: Extract<VideoRequest, { kind: 'compress' }>): Promise<VideoResult> {
  const { source, info, options, range } = task;
  const reason = validateVideoPlan(info, options, range);
  if (reason) throw new Error(reason);
  const clip = getVideoRange(info.duration, range)!;
  const format = VIDEO_FORMATS[options.format];
  const trial = task.sampleStart !== undefined;
  const sourceStart = trial ? Math.min(Math.max(clip.start, task.sampleStart ?? 0), Math.max(clip.start, clip.end - 0.1)) : clip.start;
  const sourceEnd = trial ? Math.min(clip.end, sourceStart + TRIAL_SECONDS) : clip.end;
  const reviewLength = sourceEnd - sourceStart;
  const trimmed = clip.start > 0 || clip.end < info.duration;
  const name = `${baseName(source.name)}_${trial ? 'sample' : 'compressed'}.${format.extension}`;
  const targetBytes = options.profile === 'target' ? Math.floor(options.targetMB * MiB) : undefined;
  const input = mediaInput(source);
  let best: VideoResult | undefined;
  let publish = false;

  try {
    const video = await input.getPrimaryVideoTrack();
    const audio = options.keepAudio ? await input.getPrimaryAudioTrack() : undefined;
    if (!video) throw new Error('文件中没有可处理的视频轨道');
    const copyAudio = audio && options.audioKbps === undefined && (await audio.getCodec()) === format.audio;
    const audioBitrate = plannedAudioBitrate(info, options);
    let bitrate = targetBytes ? targetVideoBitrate(targetBytes, clip.duration, audioBitrate) :
      options.videoMbps === undefined ? undefined : Math.round(options.videoMbps * 1e6);
    let size = dimensionsFor(info, options.resolution);
    const maxFrameRate = Number(options.frameRate);
    const frameRate = Number.isFinite(maxFrameRate) ? Math.min(maxFrameRate, Number(info.frameRate.toFixed(2)) || maxFrameRate) : undefined;
    const channels = audio && !copyAudio ? Math.max(1, Math.min(2, await audio.getNumberOfChannels())) : undefined;
    const trim = trial || trimmed ? {
      start: info.firstTimestamp + sourceStart, end: info.firstTimestamp + sourceEnd,
    } : undefined;

    for (let pass = 1; pass <= 2; pass++) {
      checkCanceled();
      let spool: Spool | undefined;
      let keep = false;
      try {
        const quality = bitrate !== undefined ? new Quality({ bitrate, bitrateMode: 'variable' })
          : new Quality(options.profile === 'balanced' ? 'medium' : 'high');
        if (!await canEncodeVideo(options.format, { ...size, quality, frameRate: frameRate || info.frameRate || undefined })) {
          throw new Error('当前设备无法用所选格式和分辨率编码。请调低分辨率或帧率，或换一种格式。');
        }
        checkCanceled();
        spool = await createSpool(name, format.mime);
        checkCanceled();
        const output = new Output({
          target: spool.target,
          format: options.format === 'vp9' ? new WebMOutputFormat({ appendOnly: !spool.cacheKey }) :
            new Mp4OutputFormat({ fastStart: spool.cacheKey ? false : 'fragmented' }),
        });
        conversion = await Conversion.init({
          input, output, tracks: 'primary', trim, tags: {}, showWarnings: false,
          video: { ...size, fit: 'contain', codec: options.format, quality, frameRate, forceTranscode: true },
          audio: audio ? copyAudio ? { codec: format.audio } : {
            codec: format.audio, quality: new Quality(audioBitrate), numberOfChannels: channels, sampleRate: 48000,
          } : { discard: true },
        });
        checkCanceled();
        if (!conversion.isValid || !conversion.utilizedTracks.includes(video)) {
          throw new Error('无法用所选设置编码视频，请更换格式或降低分辨率。');
        }
        if (audio && !conversion.utilizedTracks.includes(audio)) {
          throw new Error('当前组合无法保留音频。请更换输出格式或音频设置。');
        }
        const started = performance.now();
        let previous = -1;
        send({ kind: 'progress', percent: 0, pass });
        conversion.onProgress = fraction => {
          const percent = Math.min(99, Math.floor(fraction * 100));
          if (percent === previous) return;
          previous = percent;
          const elapsed = (performance.now() - started) / 1000;
          const eta = fraction >= 0.08 && elapsed >= 2 ? Math.ceil(elapsed * (1 - fraction) / fraction) : undefined;
          send({ kind: 'progress', percent, pass, eta });
        };
        await conversion.execute();
        checkCanceled();
        const file = await spool.finish();
        const measured = await resultTrackInfo(file, !!audio);
        checkCanceled();

        if (!best || file.size < best.file.size) {
          await removeVideoCache(best?.cacheKey);
          best = { file, cacheKey: spool.cacheKey, ...measured, sourceStart, reviewLength, trial, format: options.format,
            targetBytes,
            estimatedFullBytes: trial ? Math.round(file.size * clip.duration / Math.max(0.01, measured.duration)) : undefined };
          keep = true;
        }

        const needsRetry = !trial && targetBytes && bitrate !== undefined && pass === 1 && file.size > targetBytes;
        // Keeping two large memory-only results can exceed the browser memory budget.
        if (!needsRetry || (!spool.cacheKey && file.size > MEMORY_OUTPUT_LIMIT / 2)) break;
        if (bitrate !== undefined && targetBytes !== undefined) {
          const audioBytes = audioBitrate * clip.duration / 8;
          const proportion = Math.max(0.25, (targetBytes - audioBytes) / Math.max(1, file.size - audioBytes));
          const next = Math.max(MIN_VIDEO_BITRATE, Math.floor(bitrate * Math.min(0.9, 0.9 * proportion)));
          if (options.resolution !== 'original' && proportion < 0.9) {
            const scale = Math.max(0.5, Math.sqrt(proportion) * 0.88);
            size = { width: Math.max(2, Math.floor(size.width * scale / 2) * 2),
              height: Math.max(2, Math.floor(size.height * scale / 2) * 2) };
          } else if (next === bitrate) break;
          bitrate = next;
        }
      } catch (error) {
        if (!best || cancelled) throw error;
        best.retryWarning = '重试中断，已保留上一轮可播放结果。';
        break;
      } finally {
        if (!keep) {
          if (conversion && conversion.state !== 'done') await conversion.cancel().catch(() => {});
          await spool?.discard();
        }
        conversion = undefined;
      }
    }

    checkCanceled();
    if (!best) throw new Error('视频压缩失败');
    publish = true;
    return best;
  } finally {
    input.dispose();
    if (!publish) await removeVideoCache(best?.cacheKey);
  }
}

self.addEventListener('message', async (event: MessageEvent<VideoWorkerCommand>) => {
  const task = event.data;
  if (task.kind === 'cancel') {
    cancelled = true;
    await conversion?.cancel().catch(() => {});
    return;
  }
  try {
    if (task.kind === 'inspect') {
      const info = await inspect(task.source);
      checkCanceled();
      send({ kind: 'info', info });
    } else send({ kind: 'result', result: await compress(task) });
  } catch (error) {
    if (cancelled) send({ kind: 'cancelled' });
    else {
      const msg = error instanceof Error ? error.message : '无法完成此操作';
      const message = error instanceof UnsupportedInputFormatError ? '无法读取此文件。请使用 MP4、MOV、WebM 或 MKV 视频。' :
        error instanceof DOMException && error.name === 'QuotaExceededError' ? '浏览器临时存储空间不足，请降低目标体积或清理空间后重试。' : msg;
      send({ kind: 'error', message });
    }
  }
});
