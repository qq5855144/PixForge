import {
  MATROSKA, MP4, QTFF, WEBM, AppendOnlyStreamTarget, BlobSource, Conversion, Input,
  Mp4OutputFormat, Output, Quality, StreamTarget, UnsupportedInputFormatError, WebMOutputFormat, canEncodeAudio, canEncodeVideo,
} from 'mediabunny';
import type { InputAudioTrack, InputVideoTrack, StreamTargetChunk, Target } from 'mediabunny';
import { baseName } from '@/image/formats';
import { pruneVideoCache, removeVideoCache, videoCache } from './cache';
import { VIDEO_FORMATS } from './types';
import type { VideoFormat, VideoInfo, VideoOptions, VideoRequest, VideoResponse, VideoResult } from './types';

const MiB = 1024 ** 2;
const MEMORY_OUTPUT_LIMIT = 128 * MiB;
const TRIAL_SECONDS = 8;
const MIN_VIDEO_BITRATE = 80_000;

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
    const [trackInfo, stats, hdr, audioCodec, canDecodeAudio, audioChannels] = await Promise.all([
      getTrackInfo(input, video, audio), video.computePacketStats(80), video.hasHighDynamicRange(),
      audio?.getCodec(), audio?.canDecode(), audio?.getNumberOfChannels(),
    ]);
    const formats = Object.keys(VIDEO_FORMATS) as VideoFormat[];
    const small = dimensionsFor(trackInfo, '720');
    const available = await Promise.all(formats.map(async format => {
      const targetAudio = VIDEO_FORMATS[format].audio;
      const videoOK = await canEncodeVideo(format, { ...small, quality: new Quality('medium') }).catch(() => false);
      const audioOK = !audio || audioCodec === targetAudio || !!(canDecodeAudio &&
        await canEncodeAudio(targetAudio, { numberOfChannels: Math.min(2, audioChannels || 2), sampleRate: 48000, quality: new Quality(128_000) }).catch(() => false));
      return { format, videoOK, audioOK };
    }));
    if (!available.some(item => item.videoOK)) throw new Error('此浏览器没有可用的 MP4 或 WebM 视频编码器');
    const info: VideoInfo = {
      ...trackInfo, frameRate: Number.isFinite(stats.averagePacketRate) ? stats.averagePacketRate : 0, hdr, hasAudio: !!audio,
      formats: available.filter(item => item.videoOK).map(item => item.format),
      formatsWithAudio: available.filter(item => item.videoOK && item.audioOK).map(item => item.format),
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

function targetBitrate(targetBytes: number, duration: number, audioBitrate: number) {
  const bitrate = Math.floor(0.95 * 8 * targetBytes / duration - audioBitrate);
  if (bitrate < MIN_VIDEO_BITRATE) {
    throw new Error('目标体积过小，请提高目标大小，或关闭音频以腾出空间。');
  }
  return bitrate;
}

async function compress(source: File, info: VideoInfo, options: VideoOptions): Promise<VideoResult> {
  if (info.hdr) throw new Error('检测到 HDR 视频。网页压缩目前支持 SDR，请选择一段 SDR 视频。');
  const format = VIDEO_FORMATS[options.format];
  const trial = options.sampleStart !== undefined;
  const sampleStart = trial ? Math.min(Math.max(0, options.sampleStart || 0), Math.max(0, info.duration - 1)) : undefined;
  const name = `${baseName(source.name)}_${trial ? 'sample' : 'compressed'}.${format.extension}`;
  const targetBytes = options.profile === 'target' ? Math.floor(options.targetMB * MiB) : undefined;
  const input = mediaInput(source);
  try {
    const video = await input.getPrimaryVideoTrack();
    const audio = options.keepAudio ? await input.getPrimaryAudioTrack() : undefined;
    if (!video) throw new Error('文件中没有可处理的视频轨道');
    const copyAudio = audio && (await audio.getCodec()) === format.audio;
    let audioBitrate = audio ? 128_000 : 0;
    if (copyAudio && targetBytes) {
      const stats = await audio.computePacketStats(150);
      if (Number.isFinite(stats.averageBitrate)) audioBitrate = Math.max(8_000, stats.averageBitrate);
    }
    let bitrate = targetBytes ? targetBitrate(targetBytes, info.duration, audioBitrate) : undefined;
    let size = dimensionsFor(info, options.resolution);
    const frameRate = options.frameRate === '30' ? Math.min(30, Number(info.frameRate.toFixed(2)) || 30) : undefined;
    const channels = audio && !copyAudio ? Math.min(2, await audio.getNumberOfChannels()) : undefined;
    const trim = sampleStart === undefined ? undefined : {
      start: info.firstTimestamp + sampleStart,
      end: info.firstTimestamp + Math.min(info.duration, sampleStart + TRIAL_SECONDS),
    };

    for (let pass = 1; pass <= 2; pass++) {
      checkCanceled();
      const quality = bitrate !== undefined ? new Quality({ bitrate, bitrateMode: 'variable' })
        : new Quality(options.profile === 'balanced' ? 'medium' : 'high');
      if (!await canEncodeVideo(options.format, { ...size, quality, frameRate: frameRate || info.frameRate || undefined })) {
        throw new Error('当前设备无法用所选格式和分辨率编码。请降低分辨率，或换一种格式。');
      }
      checkCanceled();
      const spool = await createSpool(name, format.mime);
      let keep = false;
      try {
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
          throw new Error('当前组合无法保留音频。请选择另一种输出格式，或关闭音频。');
        }
        let previous = -1;
        conversion.onProgress = fraction => {
          const percent = Math.min(99, Math.floor(fraction * 100));
          if (percent !== previous) {
            previous = percent;
            send({ kind: 'progress', percent, pass });
          }
        };
        await conversion.execute();
        checkCanceled();
        const file = await spool.finish();
        const retry = !trial && targetBytes && bitrate !== undefined && pass === 1 && file.size > targetBytes;
        if (retry && bitrate !== undefined && targetBytes !== undefined) {
          const audioBytes = audioBitrate * info.duration / 8;
          const proportion = Math.max(0.25, (targetBytes - audioBytes) / Math.max(1, file.size - audioBytes));
          bitrate = Math.max(MIN_VIDEO_BITRATE, Math.floor(bitrate * Math.min(0.9, 0.9 * proportion)));
          if (options.resolution !== 'original' && proportion < 0.9) {
            // A lower pixel count gives the encoder room to meet a tight budget.
            const scale = Math.max(0.5, Math.sqrt(proportion) * 0.88);
            size = { width: Math.max(2, Math.floor(size.width * scale / 2) * 2),
              height: Math.max(2, Math.floor(size.height * scale / 2) * 2) };
          }
          continue;
        }
        const written = mediaInput(file);
        let outputInfo;
        try {
          const resultTrack = await written.getPrimaryVideoTrack();
          if (!resultTrack) throw new Error('导出的视频缺少视频轨道');
          const resultAudio = await written.getPrimaryAudioTrack();
          if (audio && !resultAudio) throw new Error('导出文件中缺少音频轨道');
          outputInfo = await getTrackInfo(written, resultTrack, resultAudio);
        } finally { written.dispose(); }
        checkCanceled();
        keep = true;
        return { file, cacheKey: spool.cacheKey, width: outputInfo.width, height: outputInfo.height,
          duration: outputInfo.duration, sampleStart, targetBytes: trial ? undefined : targetBytes, format: options.format };
      } finally {
        if (!keep) {
          if (conversion && conversion.state !== 'done') await conversion.cancel().catch(() => {});
          await spool.discard();
        }
        conversion = undefined;
      }
    }
    throw new Error('视频压缩失败');
  } finally { input.dispose(); }
}

self.addEventListener('message', async (event: MessageEvent<VideoRequest>) => {
  const task = event.data;
  if (task.kind === 'cancel') {
    cancelled = true;
    await conversion?.cancel().catch(() => {});
    return;
  }
  try {
    if (task.kind === 'inspect') send({ kind: 'info', info: await inspect(task.source) });
    else send({ kind: 'result', result: await compress(task.source, task.info, task.options) });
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
