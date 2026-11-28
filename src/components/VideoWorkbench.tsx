import { useRef, useState } from 'react';
import { Download, Film, Play, Plus, Square, X } from 'lucide-react';
import { formatBytes } from '@/image/formats';
import { useVideoQueue, videoPlanKey } from '@/hooks/useVideoQueue';
import type { VideoItem } from '@/hooks/useVideoQueue';
import { downloadVideoArchive } from '@/video/download';
import { getVideoRange, secondsLabel, validateVideoPlan } from '@/video/planning';
import VideoReview from './VideoReview';
import VideoSettings from './VideoSettings';
import '@/video/video.css';

function itemStatus(item: VideoItem) {
  if (item.error) return { label: item.info ? '处理失败' : '读取失败', problem: true };
  if (item.info?.hdr) return { label: 'HDR', problem: true };
  if (item.full) return { label: item.full.settingsKey === videoPlanKey(item, 'full') ? '已压缩' : '参数已修改' };
  if (item.trial) return { label: '已试压' };
  return { label: item.info ? '待压缩' : '待读取' };
}

function describeSource(item: VideoItem) {
  const info = item.info;
  if (!info) return formatBytes(item.file.size);
  const fps = info.frameRate ? ` · ${Number(info.frameRate.toFixed(1))} fps` : '';
  return `${info.width} × ${info.height} · ${secondsLabel(info.duration, 1)}${fps} · ${formatBytes(item.file.size)}`;
}

export default function VideoWorkbench({ visible }: { visible: boolean }) {
  const queue = useVideoQueue();
  const { items, selected, activity, pending } = queue;
  const [dragging, setDragging] = useState(false);
  const [archiveProgress, setArchiveProgress] = useState<number>();
  const [archiveNotice, setArchiveNotice] = useState('');
  const [archiveError, setArchiveError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const archiving = useRef(false);
  const supported = typeof Worker === 'function' && typeof VideoEncoder === 'function' &&
    typeof VideoDecoder === 'function' && typeof OffscreenCanvas === 'function';
  const locked = Boolean(activity) || archiveProgress !== undefined;
  const info = selected?.info;
  const planError = info && selected ? validateVideoPlan(info, selected.options, selected.range) : undefined;
  const clip = info && selected ? getVideoRange(info.duration, selected.range) : undefined;
  const trialStart = selected?.sampleStart;
  const invalidTrialStart = !!(clip && trialStart !== undefined &&
    (!Number.isFinite(trialStart) || trialStart < clip.start || trialStart >= clip.end));
  const unread = items.filter(item => !item.info && !item.error);
  const completed = items.flatMap(item => item.full ? [item.full.file] : []);
  const canApply = !!info && items.some(item => item.id !== selected?.id && item.info && !item.info.hdr);

  function clearArchiveNotice() { setArchiveNotice(''); setArchiveError(''); }

  function add(files: FileList | null) {
    if (!files?.length || locked || !supported) return;
    clearArchiveNotice();
    queue.add(Array.from(files));
  }

  async function archive() {
    if (archiving.current || locked) return;
    archiving.current = true;
    clearArchiveNotice();
    setArchiveProgress(0);
    try {
      if (await downloadVideoArchive(completed, setArchiveProgress)) setArchiveNotice('已导出全部压缩结果');
    } catch (error) {
      setArchiveError(error instanceof Error ? error.message : '无法打包下载，请逐个下载。');
    } finally {
      archiving.current = false;
      setArchiveProgress(undefined);
    }
  }

  function run(files: VideoItem[], job: 'inspect' | 'trial' | 'full') {
    clearArchiveNotice();
    void queue.run(files, job);
  }

  return <>
    <main className="workspace video-workspace" data-empty={!items.length || undefined}>
      <section className="upload-zone" aria-label="导入视频" data-dragging={dragging || undefined}
        onDragEnter={event => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          dragDepth.current++;
          if (!locked) setDragging(true);
        }}
        onDragOver={event => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = locked ? 'none' : 'copy';
        }}
        onDragLeave={event => {
          if (event.dataTransfer.types.includes('Files') && --dragDepth.current <= 0) {
            dragDepth.current = 0;
            setDragging(false);
          }
        }}
        onDrop={event => {
          event.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          add(event.dataTransfer.files);
        }}>
        <input ref={input} type="file" multiple accept="video/*,.mp4,.mov,.m4v,.webm,.mkv" aria-label="视频文件"
          hidden onChange={event => { add(event.target.files); event.target.value = ''; }} />
        {items.length ? <div className="import-strip">
          <button className="import-add" onClick={() => input.current?.click()} disabled={locked}>
            <span className="import-icon"><Plus size={19} /></span>继续添加视频
          </button>
          <span className="video-import-count">{items.length} 个视频</span>
        </div> : <div className="empty-queue">
          <span className="import-icon"><Film size={23} /></span>
          <h1>视频压缩</h1>
          <p>{supported ? '选择或拖入视频，文件在浏览器本地处理。' : '此浏览器缺少本地视频编码能力。请试用新版 Chrome 或 Edge。'}</p>
          <div className="empty-actions">
            <button className="primary" onClick={() => input.current?.click()} disabled={!supported}>选择视频</button>
          </div>
        </div>}
      </section>
      {items.length > 0 && <section className="queue-panel video-queue" aria-label="视频队列">
        <ul>
          {items.map(item => {
            const status = activity?.id === item.id
              ? { label: activity.job === 'inspect' ? '读取中' : activity.job === 'trial' ? '试压中' : '压缩中', problem: false }
              : itemStatus(item);
            return <li key={item.id} className="video-queue-row" data-selected={selected?.id === item.id || undefined}>
              <button className="video-queue-select" aria-pressed={selected?.id === item.id} onClick={() => queue.select(item.id)}>
                <Film size={17} />
                <span><strong>{item.file.name}</strong><small>{describeSource(item)}</small></span>
                <small className="video-item-status" data-problem={status.problem || undefined}>{status.label}</small>
              </button>
              <button className="icon-button video-remove" aria-label={`移除 ${item.file.name}`} disabled={locked}
                onClick={() => { clearArchiveNotice(); queue.remove(item.id); }}><X size={16} /></button>
            </li>;
          })}
        </ul>
      </section>}
      {selected?.error && <p className="setting-card video-message file-error" role="alert">{selected.error}</p>}
      {selected && info && <div className="video-editor-grid">
        <div className="video-configuration">
          <VideoSettings key={selected.id} item={selected} disabled={locked}
            onChange={options => queue.updateOptions(selected, options)} onApply={canApply ? () => queue.applyOptions(selected) : undefined} />
          {planError && <p className="setting-card video-message file-error" role="status">{planError}</p>}
        </div>
        <VideoReview key={selected.id} item={selected} disabled={locked} visible={visible} invalidTrialStart={invalidTrialStart}
          onChange={patch => queue.edit(selected.id, patch.range ? { ...patch, error: undefined } : patch)} />
      </div>}
    </main>
    {items.length > 0 && <footer className="workspace-dock video-dock">
      <div className="action-bar"><div className="action-inner">
        <div className="action-info" aria-live="polite">
          {activity ? activity.stopping ? '正在取消…' : <div className="progress-info">
            <span>
              {activity.job === 'inspect' ? '正在读取视频' : activity.job === 'trial' ? '正在试压' :
                activity.progress?.pass === 2 ? '正在调整码率重试' : '正在压缩'}
              {activity.total > 1 && ` ${activity.index} / ${activity.total}`}
              {activity.progress && ` · ${activity.progress.percent}%`}
              {activity.progress?.eta ? ` · 约剩 ${secondsLabel(activity.progress.eta)}` : ''}
            </span>
            <progress max={100} value={activity.progress?.percent} />
          </div> : archiveProgress !== undefined ? <div className="progress-info">
            <span>{archiveProgress ? `正在打包 · ${archiveProgress}%` : '正在准备下载…'}</span>
            <progress max={100} value={archiveProgress} />
          </div> : archiveError ? <span className="file-error" role="alert">{archiveError}</span> :
            <span>{archiveNotice || queue.notice}</span>}
        </div>
        <div className="action-buttons">
          {activity ? <button className="button" disabled={activity.stopping} onClick={queue.cancel}><Square size={15} />取消</button> : <>
            {completed.length > 1 && <button className="button" disabled={locked} onClick={() => void archive()}>
              <Download size={15} />下载全部
            </button>}
            {selected && !info && <button className="button" disabled={locked}
              onClick={() => run(unread.includes(selected) ? unread : [selected], 'inspect')}>重新读取</button>}
            {selected && info && !info.hdr && <>
              <button className="button" disabled={locked || !!planError || invalidTrialStart} onClick={() => run([selected], 'trial')}
                title="试压最多 8 秒"><Play size={15} />试压片段</button>
              <button className={items.length > 1 && pending.length > 1 ? 'button' : 'primary'}
                disabled={locked || !!planError} onClick={() => run([selected], 'full')}>
                {selected.error ? '重试压缩' : '开始压缩'}
              </button>
            </>}
            {items.length > 1 && <button className="primary" disabled={locked || !pending.length} onClick={() => run(pending, 'full')}>
              批量压缩{pending.length ? ` ${pending.length}` : ''}
            </button>}
          </>}
        </div>
      </div></div>
    </footer>}
  </>;
}
