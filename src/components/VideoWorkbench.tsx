import { useEffect, useRef, useState } from 'react';
import { Download, Film, Play, Square, Upload } from 'lucide-react';
import { formatBytes } from '@/image/formats';
import { removeVideoCache } from '@/video/cache';
import { VIDEO_FORMATS } from '@/video/types';
import type { VideoFormat, VideoInfo, VideoOptions, VideoProfile, VideoRequest, VideoResponse, VideoResult } from '@/video/types';
import '@/video/video.css';

type PickedVideo = { file: File; url: string };
type PublishedVideo = VideoResult & { url: string };
type ActiveTask = { worker: Worker; cancelling?: number };

const FIRST_OPTIONS: VideoOptions = {
  profile: 'high', format: 'avc', resolution: 'original', frameRate: 'original', keepAudio: true, targetMB: 50,
};

const PROFILES: { key: VideoProfile; label: string }[] = [
  { key: 'high', label: '高清优先' },
  { key: 'balanced', label: '均衡压缩' },
  { key: 'target', label: '指定体积' },
];

function durationLabel(seconds: number) {
  const whole = Math.floor(seconds);
  if (whole < 60) return `${seconds.toFixed(1)} 秒`;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function download(result: PublishedVideo) {
  const link = document.createElement('a');
  link.href = result.url;
  link.download = result.file.name;
  link.click();
}

export default function VideoWorkbench() {
  const [source, setSource] = useState<PickedVideo>();
  const [info, setInfo] = useState<VideoInfo>();
  const [options, setOptions] = useState<VideoOptions>(FIRST_OPTIONS);
  const [sampleStart, setSampleStart] = useState(0);
  const [active, setActive] = useState<'inspect' | 'trial' | 'full' | 'cancelling'>();
  const [progress, setProgress] = useState({ percent: 0, pass: 1 });
  const [result, setResult] = useState<PublishedVideo>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const task = useRef<ActiveTask | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const originalVideo = useRef<HTMLVideoElement>(null);
  const convertedVideo = useRef<HTMLVideoElement>(null);
  const supported = typeof Worker === 'function' && typeof VideoEncoder === 'function' && typeof VideoDecoder === 'function';
  const availableFormats = info ? (options.keepAudio ? info.formatsWithAudio : info.formats) : [];
  const validTarget = options.profile !== 'target' ||
    (Number.isFinite(options.targetMB) && options.targetMB >= 0.1 && options.targetMB <= 8192);
  const canRun = Boolean(source && info && !info.hdr && !active && validTarget && availableFormats.includes(options.format));

  useEffect(() => () => {
    if (source) URL.revokeObjectURL(source.url);
  }, [source]);

  useEffect(() => () => {
    if (!result) return;
    URL.revokeObjectURL(result.url);
    void removeVideoCache(result.cacheKey);
  }, [result]);

  useEffect(() => () => {
    const current = task.current;
    if (!current) return;
    task.current = null;
    window.clearTimeout(current.cancelling);
    // Let the worker release partial output before detaching the page.
    current.worker.onmessage = (event: MessageEvent<VideoResponse>) => {
      if (event.data.kind === 'progress') return;
      if (event.data.kind === 'result') void removeVideoCache(event.data.result.cacheKey);
      current.worker.terminate();
    };
    current.worker.onerror = () => current.worker.terminate();
    current.worker.postMessage({ kind: 'cancel' } satisfies VideoRequest);
    window.setTimeout(() => current.worker.terminate(), 8_000);
  }, []);

  function start(request: Exclude<VideoRequest, { kind: 'cancel' }>, kind: 'inspect' | 'trial' | 'full') {
    if (task.current) return;
    setError('');
    setNotice('');
    setProgress({ percent: 0, pass: 1 });
    let worker: Worker;
    try { worker = new Worker(new URL('../video/video.worker.ts', import.meta.url), { type: 'module' }); }
    catch { setError('无法启动本地视频处理，请刷新后重试'); return; }
    const running: ActiveTask = { worker };
    task.current = running;
    setActive(kind);

    const finish = () => {
      window.clearTimeout(running.cancelling);
      worker.terminate();
      task.current = null;
      setActive(undefined);
    };
    worker.onmessage = (event: MessageEvent<VideoResponse>) => {
      const { data } = event;
      if (data.kind === 'progress') {
        if (!running.cancelling) setProgress(data);
        return;
      }
      if (running.cancelling) {
        if (data.kind === 'result') void removeVideoCache(data.result.cacheKey);
        finish();
        setNotice('已取消压缩');
        return;
      }
      finish();
      if (data.kind === 'info') {
        setInfo(data.info);
        const formats = data.info.formatsWithAudio.length ? data.info.formatsWithAudio : data.info.formats;
        setOptions({ ...FIRST_OPTIONS, format: formats[0] });
        setSampleStart(0);
      } else if (data.kind === 'result') {
        setResult({ ...data.result, url: URL.createObjectURL(data.result.file) });
      } else if (data.kind === 'cancelled') setNotice('已取消压缩');
      else if (data.kind === 'error') setError(data.message);
    };
    worker.onerror = () => {
      finish();
      setError('视频处理进程意外结束，请尝试降低分辨率后重试');
    };
    worker.postMessage(request);
  }

  function selectFile(file?: File) {
    if (!file || task.current || !supported) return;
    if (!file.size) { setError('请选择非空的视频文件'); return; }
    setInfo(undefined);
    setResult(undefined);
    setPreviewError(false);
    setSource({ file, url: URL.createObjectURL(file) });
    start({ kind: 'inspect', source: file }, 'inspect');
  }

  function startCompression(trial: boolean) {
    if (!source || !info || !canRun) return;
    start({ kind: 'compress', source: source.file, info, options: {
      ...options, sampleStart: trial ? sampleStart : undefined,
    } }, trial ? 'trial' : 'full');
  }

  function cancel() {
    const running = task.current;
    if (!running || running.cancelling) return;
    setActive('cancelling');
    running.worker.postMessage({ kind: 'cancel' } satisfies VideoRequest);
    running.cancelling = window.setTimeout(() => {
      running.worker.terminate();
      task.current = null;
      setActive(undefined);
      setNotice('已取消压缩');
    }, 8_000);
  }

  function setAudio(keepAudio: boolean) {
    const permitted = keepAudio ? info?.formatsWithAudio : info?.formats;
    setOptions(old => ({
      ...old, keepAudio,
      format: permitted?.length && !permitted.includes(old.format) ? permitted[0] : old.format,
    }));
  }

  const hasTrial = result?.sampleStart !== undefined;
  const reduction = result && source && !hasTrial ? Math.round((1 - result.file.size / source.file.size) * 100) : undefined;
  const overTarget = result?.targetBytes !== undefined && result.file.size > result.targetBytes;
  return (
    <>
      <main className="workspace video-workspace" data-empty={!source || undefined}>
        <section className="upload-zone" aria-label="导入视频" data-dragging={dragging || undefined}
          onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true); } }}
          onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false); }}
          onDrop={event => { event.preventDefault(); setDragging(false); selectFile(event.dataTransfer.files[0]); }}>
          <input ref={input} type="file" accept="video/*,.mp4,.mov,.m4v,.webm,.mkv" aria-label="视频文件"
            hidden onChange={event => { selectFile(event.target.files?.[0]); event.target.value = ''; }} />
          {source ? <div className="import-strip">
            <button className="import-add video-source-name" onClick={() => input.current?.click()} disabled={!!active} title="更换视频">
              <span className="import-icon"><Film size={19} /></span>
              <span><strong>{source.file.name}</strong>
                <small>{info ? `${info.width} × ${info.height} · ${durationLabel(info.duration)}${info.frameRate ? ` · 约 ${Number(info.frameRate.toFixed(1))} fps` : ''} · ` : ''}{formatBytes(source.file.size)}</small></span>
            </button>
            <button className="icon-button" onClick={() => input.current?.click()} disabled={!!active} aria-label="更换视频"><Upload size={17} /></button>
          </div> : <div className="empty-queue">
            <span className="import-icon"><Film size={23} /></span>
            <h1>视频压缩</h1>
            <p>{supported ? '选择或拖入视频，文件在浏览器本地处理。' : '这个浏览器缺少 WebCodecs 视频编码能力，请使用支持的视频浏览器。'}</p>
            <div className="empty-actions">
              <button className="primary" onClick={() => input.current?.click()} disabled={!supported}>选择视频</button>
            </div>
            {error && <p className="file-error" role="alert">{error}</p>}
          </div>}
        </section>

        {info && <fieldset className="setting-card video-settings" disabled={!!active || info.hdr}>
          <legend className="sr-only">视频压缩设置</legend>
          <div className="choice-row video-profiles" aria-label="压缩模式">
            {PROFILES.map(item => <button key={item.key} className="mini-button"
              aria-pressed={options.profile === item.key} onClick={() => setOptions(old => ({
                ...old, profile: item.key, resolution: item.key === 'high' ? 'original' : '1080',
              }))}>{item.label}</button>)}
          </div>
          <div className="video-fields">
            <label>输出格式<select value={options.format}
              onChange={event => setOptions(old => ({ ...old, format: event.target.value as VideoFormat }))}>
              {info.formats.map(format => <option key={format} value={format} disabled={!availableFormats.includes(format)}>
                {VIDEO_FORMATS[format].label}{availableFormats.includes(format) ? '' : ' · 音频不兼容'}
              </option>)}
            </select></label>
            <label>分辨率<select value={options.resolution}
              onChange={event => setOptions(old => ({ ...old, resolution: event.target.value as VideoOptions['resolution'] }))}>
              <option value="original">保持原分辨率</option><option value="1080">最高 1080p</option><option value="720">最高 720p</option>
            </select></label>
            <label>帧率<select value={options.frameRate}
              onChange={event => setOptions(old => ({ ...old, frameRate: event.target.value as VideoOptions['frameRate'] }))}>
              <option value="original">保持原帧率</option><option value="30">最高 30 fps</option>
            </select></label>
            {options.profile === 'target' && <label>目标体积（MB）<input type="number" inputMode="decimal" min="0.1" max="8192" step="0.1"
              value={options.targetMB || ''} onChange={event => setOptions(old => ({ ...old, targetMB: Number(event.target.value) }))} /></label>}
          </div>
          {info.hasAudio && <label className="video-audio"><input type="checkbox" checked={options.keepAudio}
            onChange={event => setAudio(event.target.checked)} />保留原声音</label>}
          {info.hasAudio && options.keepAudio && !availableFormats.length &&
            <p className="file-error">当前浏览器无法在可用的输出格式中保留这段音频。你可以换用支持的浏览器，或关闭音频。</p>}
        </fieldset>}

        {info?.hdr && <p className="setting-card file-error" role="alert">检测到 HDR 视频。当前网页版支持 SDR 视频。</p>}

        {source && info && <section className="setting-card video-review" aria-label="视频对比">
          <div className={`video-pair${result ? ' has-result' : ''}`}>
            <figure>
              <figcaption>原片 · {formatBytes(source.file.size)}</figcaption>
              {previewError ? <p className="video-preview-note">浏览器无法直接预览原片，可以继续压缩。</p> :
                <video ref={originalVideo} src={source.url} controls playsInline preload="metadata" aria-label="原片"
                  onError={() => setPreviewError(true)} />}
            </figure>
            {result && <figure>
              <figcaption>{hasTrial ? '试压片段' : '压缩结果'} · {formatBytes(result.file.size)}</figcaption>
              <video key={result.url} ref={convertedVideo} src={result.url} controls playsInline preload="metadata" aria-label="压缩预览" />
            </figure>}
          </div>
          {result ? <div className="video-result-meta">
            <span>{result.width} × {result.height} · {durationLabel(result.duration)} · {VIDEO_FORMATS[result.format].label}</span>
            {hasTrial ? <button className="button" onClick={() => {
              if (originalVideo.current?.readyState) originalVideo.current.currentTime = result.sampleStart || 0;
              if (convertedVideo.current?.readyState) convertedVideo.current.currentTime = 0;
            }}>定位到试压起点</button> : <strong data-warning={overTarget || undefined}>
              {overTarget ? `超过 ${formatBytes(result.targetBytes!)} 目标` :
                reduction !== undefined && reduction < 0 ? `体积增加 ${-reduction}%` : `体积减少 ${reduction ?? 0}%`}
            </strong>}
            <button className="icon-button" onClick={() => download(result)} aria-label={hasTrial ? '下载试压片段' : '下载压缩视频'}
              title={hasTrial ? '下载试压片段' : '下载压缩视频'}><Download size={18} /></button>
          </div> : null}
          {!info.hdr && <label className="video-trial-start">试压起点（秒）<input type="number" inputMode="decimal" min="0" step="0.1"
            max={Math.max(0, info.duration - 1)} value={sampleStart} disabled={!!active}
            onChange={event => setSampleStart(Math.min(Math.max(0, Number(event.target.value)), Math.max(0, info.duration - 1)))} /></label>}
        </section>}
      </main>
      {source && <footer className="workspace-dock video-dock">
        <div className="action-bar"><div className="action-inner">
          <div className="action-info" aria-live="polite">
            {error ? <span className="file-error" role="alert">{error}</span> : active === 'inspect' ? '正在读取视频…' :
              active === 'cancelling' ? '正在取消…' : active ? <div className="progress-info">
                <span>{active === 'trial' ? '正在试压' : progress.pass === 2 ? '正在调整码率重试' : '正在压缩'} · {progress.percent}%</span>
                <progress max="100" value={progress.percent} />
              </div> : notice || (overTarget ? '可降低分辨率后再试' : result ? '已生成结果' : '')}
          </div>
          <div className="action-buttons">
            {active && active !== 'inspect' ? <button className="button" onClick={cancel} disabled={active === 'cancelling'}><Square size={15} />取消</button> :
              info && !info.hdr && <>
                <button className="button" disabled={!canRun} onClick={() => startCompression(true)} title="试压最多 8 秒"><Play size={15} />试压片段</button>
                <button className="primary" disabled={!canRun} onClick={() => startCompression(false)}>开始压缩</button>
              </>}
          </div>
        </div></div>
      </footer>}
    </>
  );
}
