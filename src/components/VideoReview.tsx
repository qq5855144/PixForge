import { useEffect, useRef, useState } from 'react';
import { Download, Scissors } from 'lucide-react';
import { formatBytes } from '@/image/formats';
import { videoPlanKey } from '@/hooks/useVideoQueue';
import type { PublishedVideo, ReviewMode, VideoItem } from '@/hooks/useVideoQueue';
import { downloadVideo } from '@/video/download';
import { getVideoRange, secondsLabel } from '@/video/planning';
import { VIDEO_FORMATS } from '@/video/types';

type Props = {
  item: VideoItem;
  disabled: boolean;
  visible: boolean;
  invalidTrialStart: boolean;
  onChange: (patch: Partial<VideoItem>) => void;
};

function optionalSeconds(value: string) {
  return value === '' ? undefined : Number(value);
}

function seek(video: HTMLVideoElement | null, time: number) {
  if (video && Number.isFinite(video.duration)) video.currentTime = Math.min(video.duration, Math.max(0, time));
}

function VideoPlayer({ item, result, visible, onTime }: {
  item: VideoItem; result?: PublishedVideo; visible: boolean; onTime: (time: number) => void;
}) {
  const [side, setSide] = useState<'original' | 'result'>(result ? 'result' : 'original');
  const [originalFailed, setOriginalFailed] = useState(false);
  const [resultFailed, setResultFailed] = useState(false);
  const original = useRef<HTMLVideoElement>(null);
  const converted = useRef<HTMLVideoElement>(null);
  const offset = result?.sourceStart ?? 0;
  const pending = useRef<{ side: typeof side; time: number; play: boolean } | null>(null);
  const showingResult = side === 'result' && !!result;

  useEffect(() => {
    if (!visible) {
      original.current?.pause();
      converted.current?.pause();
      pending.current = null;
    }
  }, [visible]);

  function align() {
    const next = pending.current;
    if (!next) return;
    const video = next.side === 'result' ? converted.current : original.current;
    if (!video || !video.readyState) return;
    pending.current = null;
    seek(video, next.time);
    if (next.play) void video.play().catch(() => {});
  }

  function switchSide(next: typeof side) {
    if (side === next) return;
    const current = showingResult ? converted.current : original.current;
    const end = offset + (result?.reviewLength ?? 0);
    const sourceTime = showingResult ? (current?.currentTime ?? 0) + offset :
      Math.max(offset, Math.min(end, current?.currentTime ?? offset));
    pending.current = { side: next, time: next === 'result' ? sourceTime - offset : sourceTime,
      play: !!current && !current.paused && !current.ended };
    current?.pause();
    setSide(next);
    align();
  }

  return <div className="video-playback">
    {result && <div className="choice-row video-comparison" role="group" aria-label="同时间对比">
      <button className="mini-button" aria-pressed={!showingResult} onClick={() => switchSide('original')}>原片</button>
      <button className="mini-button" aria-pressed={showingResult} onClick={() => switchSide('result')}>压缩版</button>
      <button className="mini-button video-align" onClick={() => {
        seek(original.current, offset);
        seek(converted.current, 0);
        onTime(offset);
      }}>{result.trial ? '定位到试压起点' : '回到片段起点'}</button>
    </div>}
    <div className="video-screen">
      <video ref={original} src={item.sourceUrl} hidden={showingResult || originalFailed}
        controls playsInline preload="metadata" aria-label="原片" onLoadedMetadata={align}
        onError={() => setOriginalFailed(true)}
        onTimeUpdate={event => { if (!showingResult) onTime(event.currentTarget.currentTime); }} />
      {!showingResult && originalFailed && <p className="video-preview-note">当前浏览器无法预览原片，可以直接填写片段时间。</p>}
      {result && <video ref={converted} src={result.url} hidden={!showingResult || resultFailed}
        controls playsInline preload="metadata" aria-label="压缩预览" onLoadedMetadata={align}
        onError={() => setResultFailed(true)}
        onTimeUpdate={event => { if (showingResult) onTime(event.currentTarget.currentTime + offset); }} />}
      {showingResult && resultFailed && <p className="video-preview-note">当前浏览器无法播放此编码，文件可下载。</p>}
    </div>
  </div>;
}

export default function VideoReview({ item, disabled, visible, invalidTrialStart, onChange }: Props) {
  const playhead = useRef(0);
  const { info } = item;
  if (!info) return null;
  const choice = item.review ?? (item.full ? 'full' : 'trial');
  const result = item[choice];
  const clip = getVideoRange(info.duration, item.range);
  const rounded = (seconds: number) => Number(seconds.toFixed(3));
  const current = () => rounded(Math.min(info.duration, playhead.current));
  const stale = result && result.settingsKey !== videoPlanKey(item, choice);
  const targetStatus = result?.targetBytes === undefined || result.trial ? undefined :
    result.file.size > result.targetBytes ? `超过 ${formatBytes(result.targetBytes)} 目标` : `已达 ${formatBytes(result.targetBytes)} 目标`;
  const wholeVideo = clip?.start === 0 && clip.end === info.duration;
  const reduction = result && !result.trial && wholeVideo && !stale
    ? Math.round((1 - result.file.size / item.file.size) * 100) : undefined;
  const metadata = result && `${result.width} × ${result.height} · ${secondsLabel(result.duration, 1)}${result.frameRate ? ` · ${Number(result.frameRate.toFixed(1))} fps` : ''} · ${result.hasAudio ? '有声' : '静音'}`;
  const select = (review: ReviewMode) => onChange({ review });

  return <section className="setting-card video-review" aria-label="视频对比">
    {item.trial && item.full && <div className="choice-row" role="group" aria-label="查看导出">
      <button className="mini-button" aria-pressed={choice === 'trial'} onClick={() => select('trial')}>试压结果</button>
      <button className="mini-button" aria-pressed={choice === 'full'} onClick={() => select('full')}>完整结果</button>
    </div>}
    {result && <div className="video-result-meta">
      <div>
        <strong>{formatBytes(result.file.size)} · {VIDEO_FORMATS[result.format].label}</strong>
        <small>{metadata}</small>
      </div>
      <button className="button" onClick={() => downloadVideo(result.file, result.url)}>
        <Download size={15} />{result.trial ? '下载试压片段' : '下载压缩视频'}
      </button>
      <ul className="video-result-notes">
        {stale && <li>参数已更改，当前显示上次的结果</li>}
        {result.estimatedFullBytes !== undefined && !stale &&
          <li>按本段试压估算，整个导出片段约 {formatBytes(result.estimatedFullBytes)}</li>}
        {targetStatus && <li data-warning={result.file.size > result.targetBytes! || undefined}>{targetStatus}</li>}
        {reduction !== undefined && <li>{reduction >= 0 ? `体积减少 ${reduction}%` : `体积增加 ${-reduction}%`}</li>}
        {result.retryWarning && <li>{result.retryWarning}</li>}
      </ul>
    </div>}
    <VideoPlayer key={result?.url ?? item.sourceUrl} item={item} result={result} visible={visible}
      onTime={time => { playhead.current = time; }} />
    {!info.hdr && <fieldset className="video-range" disabled={disabled}>
      <legend className="sr-only">片段范围</legend>
      <div className="video-trial-controls">
        <label className="video-trial-start">试压起点（秒）
        <input type="number" inputMode="decimal" min={clip?.start ?? 0} max={clip?.end ?? info.duration} step="any"
          placeholder={String(rounded(clip?.start ?? 0))} value={item.sampleStart ?? ''}
          aria-invalid={invalidTrialStart || undefined} aria-describedby={invalidTrialStart ? 'video-trial-error' : undefined}
          onChange={event => onChange({ sampleStart: optionalSeconds(event.target.value) })} />
        </label>
        <button className="mini-button" type="button" onClick={() => onChange({ sampleStart: Math.max(clip?.start ?? 0,
          Math.min(current(), rounded(Math.max(0, (clip?.end ?? info.duration) - 0.1)))) })}>取当前画面</button>
      </div>
      {invalidTrialStart && <p id="video-trial-error" className="file-error video-trial-error">试压起点须在截取范围内。</p>}
      <details className="video-details">
        <summary><Scissors size={14} />截取片段{clip && !wholeVideo && <span>{secondsLabel(clip.duration, 1)}</span>}</summary>
        <div className="video-fields">
          <div className="video-marker">
            <label>片段起点（秒）<input type="number" inputMode="decimal" min="0" max={rounded(info.duration)} step="any"
              placeholder="0" value={item.range.start ?? ''}
              onChange={event => onChange({ range: { ...item.range, start: optionalSeconds(event.target.value) } })} /></label>
            <button type="button" className="mini-button" onClick={() => onChange({ range: { ...item.range, start: current() } })}>取当前为起点</button>
          </div>
          <div className="video-marker">
            <label>片段终点（秒）<input type="number" inputMode="decimal" min="0" max={rounded(info.duration)} step="any"
              placeholder={String(rounded(info.duration))} value={item.range.end ?? ''}
              onChange={event => onChange({ range: { ...item.range, end: optionalSeconds(event.target.value) } })} /></label>
            <button type="button" className="mini-button" onClick={() => onChange({ range: { ...item.range, end: current() } })}>取当前为终点</button>
          </div>
        </div>
        <button type="button" className="mini-button" disabled={!Object.keys(item.range).length}
          onClick={() => onChange({ range: {}, sampleStart: undefined })}>恢复全片</button>
      </details>
    </fieldset>}
  </section>;
}
