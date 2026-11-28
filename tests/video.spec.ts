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
