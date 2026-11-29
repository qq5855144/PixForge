export const VIDEO_FORMATS = {
  avc: { label: 'MP4 · H.264', extension: 'mp4', mime: 'video/mp4', audio: 'aac' },
  hevc: { label: 'MP4 · HEVC', extension: 'mp4', mime: 'video/mp4', audio: 'aac' },
  vp9: { label: 'WebM · VP9', extension: 'webm', mime: 'video/webm', audio: 'opus' },
} as const;

export type VideoFormat = keyof typeof VIDEO_FORMATS;
export type VideoProfile = 'high' | 'balanced' | 'target';
export type VideoDimensions = 'original' | '1080' | '720' | '480' | '360';

export interface VideoInfo {
  width: number;
  height: number;
  duration: number;
  firstTimestamp: number;
  frameRate: number;
  hdr: boolean;
  hasAudio: boolean;
  audioCodec?: string;
  audioBitrate?: number;
  formats: VideoFormat[];
  formatsWithAudio: VideoFormat[];
  formatsWithAudioEncoding: VideoFormat[];
}

export interface VideoOptions {
  profile: VideoProfile;
  format: VideoFormat;
  resolution: VideoDimensions;
  frameRate: 'original' | '24' | '30' | '60';
  keepAudio: boolean;
  audioKbps?: number;
  videoMbps?: number;
  targetMB: number;
}

export interface VideoRange {
  start?: number;
  end?: number;
}

export interface VideoResult {
  file: File;
  cacheKey?: string;
  width: number;
  height: number;
  duration: number;
  frameRate: number;
  hasAudio: boolean;
  sourceStart: number;
  reviewLength: number;
  trial: boolean;
  estimatedFullBytes?: number;
  targetBytes?: number;
  retryWarning?: string;
  format: VideoFormat;
}

export type VideoRequest =
  | { kind: 'inspect'; source: File }
  | { kind: 'compress'; source: File; info: VideoInfo; options: VideoOptions; range: VideoRange; sampleStart?: number };

export type VideoProgress = { percent: number; pass: number; eta?: number };
export type VideoResponse =
  | { kind: 'info'; info: VideoInfo }
  | ({ kind: 'progress' } & VideoProgress)
  | { kind: 'cache'; cacheKey: string }
  | { kind: 'result'; result: VideoResult }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string };

export type VideoWorkerCommand = VideoRequest | { kind: 'cancel' };
