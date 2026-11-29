import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { BlobSource, Input, WEBM } from 'mediabunny';

const fixture = fileURLToPath(new URL('./fixtures/video-sample.webm', import.meta.url));

test('compresses video locally with audio, trial comparison and a target size', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 700 });
  await page.goto('/');
  await page.getByRole('link', { name: '视频压缩' }).click();
  await expect(page).toHaveURL(/#video$/);
  await page.getByLabel('视频文件').setInputFiles(fixture);
  const format = page.getByLabel('输出格式');
  await expect(format).toBeVisible();
  await format.selectOption('vp9');
  await page.getByLabel('试压起点（秒）').fill('1');
  await page.getByRole('button', { name: '试压片段', exact: true }).click();
  await expect(page.getByRole('button', { name: '下载试压片段' })).toBeVisible();
  await expect(page.getByLabel('压缩预览')).toBeVisible();
  await page.getByRole('button', { name: '定位到试压起点' }).click();

  await page.getByRole('button', { name: '指定体积', exact: true }).click();
  await page.getByLabel('目标体积（MB）').fill('0.1');
  await page.getByRole('button', { name: '开始压缩' }).click();
  const output = page.getByRole('button', { name: '下载压缩视频' });
  await expect(output).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  const [download] = await Promise.all([page.waitForEvent('download'), output.click()]);
  expect(download.suggestedFilename()).toBe('video-sample_compressed.webm');
  const bytes = await readFile(await download.path());
  expect(bytes.length).toBeLessThanOrEqual(Math.floor(0.1 * 1024 ** 2));
  const input = new Input({ formats: [WEBM], source: new BlobSource(new Blob([new Uint8Array(bytes)])) });
  try {
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    expect(await video?.getCodec()).toBe('vp9');
    expect(await audio?.getCodec()).toBe('opus');
    expect(await video?.getDisplayWidth()).toBe(160);
    expect(await input.computeDuration()).toBeGreaterThan(2.9);
  } finally { input.dispose(); }
});

test('trims a clip, keeps its trial, and aligns playback with the source', async ({ page }) => {
  await page.goto('/#video');
  await page.getByLabel('视频文件').setInputFiles(fixture);
  await page.getByLabel('输出格式').selectOption('vp9');
  await page.getByText('截取片段', { exact: true }).click();
  await page.getByLabel('片段起点（秒）').fill('0.5');
  await page.getByLabel('片段终点（秒）').fill('0.4');
  const compress = page.getByRole('button', { name: '开始压缩', exact: true });
  await expect(compress).toBeDisabled();
  await page.getByLabel('片段终点（秒）').fill('2.5');
  const start = page.getByLabel('试压起点（秒）');
  const preview = page.getByRole('button', { name: '试压片段', exact: true });
  await start.fill('3');
  await expect(preview).toBeDisabled();
  await expect(compress).toBeEnabled();
  await start.fill('1');
  await preview.click();
  await expect(page.getByRole('button', { name: '下载试压片段' })).toBeVisible();
  await compress.click();
  const output = page.getByRole('button', { name: '下载压缩视频' });
  await expect(output).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), output.click()]);
  const bytes = new Uint8Array(await readFile(await download.path()));
  const input = new Input({ formats: [WEBM], source: new BlobSource(new Blob([bytes])) });
  try {
    expect(await input.computeDuration()).toBeGreaterThan(1.9);
    expect(await input.computeDuration()).toBeLessThan(2.15);
    expect(await (await input.getPrimaryAudioTrack())?.getCodec()).toBe('opus');
  } finally { input.dispose(); }

  const results = page.getByRole('group', { name: '查看导出' });
  await results.getByRole('button', { name: '试压结果' }).click();
  await expect(page.getByRole('button', { name: '下载试压片段' })).toBeVisible();
  const converted = page.getByLabel('压缩预览');
  await expect.poll(() => converted.evaluate(video => (video as HTMLVideoElement).readyState)).toBeGreaterThan(0);
  await converted.evaluate(video => { (video as HTMLVideoElement).currentTime = 0.25; });
  await page.getByRole('button', { name: '原片', exact: true }).click();
  const original = page.getByLabel('原片', { exact: true });
  await expect.poll(() => original.evaluate(video => (video as HTMLVideoElement).currentTime)).toBeCloseTo(1.25, 1);
  await page.getByRole('link', { name: '图片工具' }).click();
  await page.getByRole('link', { name: '视频压缩' }).click();
  await expect(page.getByRole('button', { name: '下载试压片段' })).toBeVisible();
  await expect(results.getByRole('button', { name: '完整结果' })).toBeVisible();
});

test('processes a mixed queue and downloads distinct, playable ZIP entries', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined }));
  await page.goto('/#video');
  const first = { name: '同名.webm', mimeType: 'video/webm', buffer: await readFile(fixture) };
  const invalid = { name: '损坏.webm', mimeType: 'video/webm', buffer: Buffer.from('broken fixture') };
  await page.getByLabel('视频文件').setInputFiles([first, invalid, first]);
  await expect(page.getByText('已读取 2 个视频 · 1 个读取失败')).toBeVisible();
  await page.getByLabel('输出格式').selectOption('vp9');
  await page.getByRole('button', { name: '将参数应用到其他视频' }).click();
  await page.getByRole('button', { name: '批量压缩 2' }).click();
  const exportButton = page.getByRole('button', { name: '下载全部' });
  await expect(exportButton).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
  const { unzipSync } = await import('fflate');
  const entries = Object.entries(unzipSync(new Uint8Array(await readFile(await download.path()))));
  expect(entries).toHaveLength(2);
  for (const [name, bytes] of entries) {
    expect(name).toMatch(/\.webm$/);
    const input = new Input({ formats: [WEBM], source: new BlobSource(new Blob([new Uint8Array(bytes)])) });
    try { expect(await (await input.getPrimaryVideoTrack())?.getCodec()).toBe('vp9'); }
    finally { input.dispose(); }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole('button', { name: /^损坏\.webm/ }).click();
  await expect(page.getByRole('alert')).toContainText('无法读取');
  await expect(page.getByRole('button', { name: '重新读取' })).toBeEnabled();
});
