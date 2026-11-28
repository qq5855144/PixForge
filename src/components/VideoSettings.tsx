import { Copy, SlidersHorizontal } from 'lucide-react';
import type { VideoItem } from '@/hooks/useVideoQueue';
import { availableVideoFormats } from '@/video/planning';
import { VIDEO_FORMATS } from '@/video/types';
import type { VideoFormat, VideoOptions, VideoProfile } from '@/video/types';

const PROFILES: { key: VideoProfile; label: string }[] = [
  { key: 'high', label: '高清优先' },
  { key: 'balanced', label: '均衡压缩' },
  { key: 'target', label: '指定体积' },
];

type Props = {
  item: VideoItem;
  disabled: boolean;
  onChange: (options: VideoOptions) => void;
  onApply?: () => void;
};

export default function VideoSettings({ item, disabled, onChange, onApply }: Props) {
  const { info, options } = item;
  if (!info) return null;
  const available = availableVideoFormats(info, options);
  const update = (patch: Partial<VideoOptions>) => onChange({ ...options, ...patch });
  return <fieldset className="setting-card video-settings" disabled={disabled || info.hdr}>
    <legend className="sr-only">视频压缩设置</legend>
    <div className="choice-row video-profiles" aria-label="压缩模式">
      {PROFILES.map(profile => <button key={profile.key} className="mini-button"
        aria-pressed={options.profile === profile.key} onClick={() => {
          if (options.profile !== profile.key) update({ profile: profile.key,
            resolution: profile.key === 'high' ? 'original' : '1080' });
        }}>{profile.label}</button>)}
    </div>
    <div className="video-fields">
      <label>输出格式<select value={options.format}
        onChange={event => update({ format: event.target.value as VideoFormat })}>
        {info.formats.map(format => <option key={format} value={format} disabled={!available.includes(format)}>
          {VIDEO_FORMATS[format].label}{available.includes(format) ? '' : ' · 音频不兼容'}
        </option>)}
      </select></label>
      <label>分辨率<select value={options.resolution}
        onChange={event => update({ resolution: event.target.value as VideoOptions['resolution'] })}>
        <option value="original">保持原分辨率</option>
        {[1080, 720, 480, 360].map(size => <option key={size} value={size}>最高 {size}p</option>)}
      </select></label>
      {options.profile === 'target' && <label>目标体积（MB）<input type="number" inputMode="decimal" min="0.1" max="8192" step="any"
        value={options.targetMB || ''} onChange={event => update({ targetMB: Number(event.target.value) })} /></label>}
    </div>
    {info.hasAudio && <label className="video-audio"><input type="checkbox" checked={options.keepAudio}
      onChange={event => update({ keepAudio: event.target.checked })} />保留原声音</label>}
    <details className="video-details">
      <summary><SlidersHorizontal size={14} />高级参数</summary>
      <div className="video-fields">
        <label>帧率<select value={options.frameRate}
          onChange={event => update({ frameRate: event.target.value as VideoOptions['frameRate'] })}>
          <option value="original">保持原帧率</option>
          {[24, 30, 60].map(rate => <option key={rate} value={rate}>最高 {rate} fps</option>)}
        </select></label>
        {options.profile !== 'target' && <label>视频码率（Mbps）<input type="number" inputMode="decimal" min="0.1" max="100" step="any"
          placeholder="自动" value={options.videoMbps ?? ''}
          onChange={event => update({ videoMbps: event.target.value ? Number(event.target.value) : undefined })} /></label>}
        {info.hasAudio && options.keepAudio && <label>音频码率<select value={options.audioKbps ?? ''}
          onChange={event => update({ audioKbps: Number(event.target.value) || undefined })}>
          <option value="">自动</option>
          {[96, 128, 192].map(rate => <option key={rate} value={rate} disabled={!info.formatsWithAudioEncoding.length}>{rate} kbps</option>)}
        </select></label>}
      </div>
    </details>
    {onApply && <div className="video-setting-actions">
      <button type="button" className="button" onClick={onApply}><Copy size={14} />将参数应用到其他视频</button>
    </div>}
  </fieldset>;
}
