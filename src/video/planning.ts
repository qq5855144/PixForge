import { VIDEO_FORMATS } from './types';
import type { VideoInfo, VideoOptions, VideoRange } from './types';

export const MiB = 1024 ** 2;
export const TRIAL_SECONDS = 8;
export const MIN_VIDEO_BITRATE = 80_000;
export const DEFAULT_VIDEO_OPTIONS: VideoOptions = {
  profile: 'high', format: 'avc', resolution: 'original', frameRate: 'original', keepAudio: true, targetMB: 50,
};

export function getVideoRange(duration: number, range: VideoRange) {
  const start = range.start ?? 0;
  const end = range.end ?? duration;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > duration + 0.015 || end <= start) return;
  const boundedEnd = Math.min(end, duration);
  if (boundedEnd <= start) return;
  return { start, end: boundedEnd, duration: boundedEnd - start };
}

export function availableVideoFormats(info: VideoInfo, options: VideoOptions) {
  if (!info.hasAudio || !options.keepAudio) return info.formats;
  return options.audioKbps === undefined ? info.formatsWithAudio : info.formatsWithAudioEncoding;
}

export function adaptVideoOptions(info: VideoInfo, options: VideoOptions): VideoOptions {
  const available = availableVideoFormats(info, options);
  const format = available.includes(options.format) ? options.format : available[0] || info.formats[0];
  return { ...options, format };
}

export function plannedAudioBitrate(info: VideoInfo, options: VideoOptions) {
  if (!info.hasAudio || !options.keepAudio) return 0;
  if (options.audioKbps !== undefined) return options.audioKbps * 1000;
  if (info.audioCodec === VIDEO_FORMATS[options.format].audio && info.audioBitrate) return info.audioBitrate;
  return 128_000;
}

export function targetVideoBitrate(bytes: number, duration: number, audioBitrate: number) {
  return Math.floor(0.95 * 8 * bytes / duration - audioBitrate);
}

export function validateVideoPlan(info: VideoInfo, options: VideoOptions, range: VideoRange) {
  const clip = getVideoRange(info.duration, range);
  if (info.hdr) return '检测到 HDR 视频。当前网页版支持 SDR。';
  if (!clip) return '请检查片段起止时间，终点须在视频时长内并晚于起点。';
  if (!availableVideoFormats(info, options).includes(options.format)) return '请选择与当前音频设置兼容的输出格式。';
  if (options.profile !== 'target' && options.videoMbps !== undefined &&
    (!Number.isFinite(options.videoMbps) || options.videoMbps < 0.1 || options.videoMbps > 100)) {
    return '视频码率请输入 0.1 至 100 Mbps。';
  }
  if (options.profile === 'target') {
    if (!Number.isFinite(options.targetMB) || options.targetMB < 0.1 || options.targetMB > 8192) {
      return '目标体积请输入 0.1 至 8192 MB。';
    }
    if (targetVideoBitrate(options.targetMB * MiB, clip.duration, plannedAudioBitrate(info, options)) < MIN_VIDEO_BITRATE) {
      return '目标体积太小。可提高目标大小、缩短片段，或降低音频码率。';
    }
  }
}

export function secondsLabel(seconds: number, precision = 0) {
  if (seconds < 60) return `${seconds.toFixed(precision)} 秒`;
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const remainder = String(whole % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${remainder}` : `${minutes}:${remainder}`;
}
