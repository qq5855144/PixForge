export const VIDEO_FORMATS = {
  avc: { label: 'MP4 · H.264', extension: 'mp4', mime: 'video/mp4', audio: 'aac' },
  hevc: { label: 'MP4 · HEVC', extension: 'mp4', mime: 'video/mp4', audio: 'aac' },
  vp9: { label: 'WebM · VP9', extension: 'webm', mime: 'video/webm', audio: 'opus' },
} as const;

export type VideoFormat = keyof typeof VIDEO_FORMATS;
export type VideoProfile = 'high' | 'balanced' | 'target';
export type VideoDimensions = 'original' | '1080' | '720';

export interface VideoInfo {
  width: number;
  height: number;
  duration: number;
  firstTimestamp: number;
  frameRate: number;
  hdr: boolean;
  hasAudio: boolean;
  formats: VideoFormat[];
  formatsWithAudio: VideoFormat[];
}

export interface VideoOptions {
  profile: VideoProfile;
  format: VideoFormat;
  resolution: VideoDimensions;
  frameRate: 'original' | '30';
  keepAudio: boolean;
  targetMB: number;
  sampleStart?: number;
}

export interface VideoResult {
  file: File;
  cacheKey?: string;
  width: number;
  height: number;
  duration: number;
  sampleStart?: number;
  targetBytes?: number;
  format: VideoFormat;
}

export type VideoRequest =
  | { kind: 'inspect'; source: File }
  | { kind: 'compress'; source: File; info: VideoInfo; options: VideoOptions }
  | { kind: 'cancel' };

export type VideoResponse =
  | { kind: 'info'; info: VideoInfo }
  | { kind: 'progress'; percent: number; pass: number }
  | { kind: 'result'; result: VideoResult }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string };
