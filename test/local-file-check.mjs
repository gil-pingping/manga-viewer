/** 직접 넣은 파일은 앱을 다시 켜도 읽혀야 한다. 같은 파일을 또 넣어도 한 벌이다. */
import assert from 'node:assert/strict';
import { startApp } from './fixtures/app-harness.mjs';

const app = await startApp({ viewport: { width: 800, height: 1280 } });
const { page } = app;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const files = ['1.png', '2.png', '3.png'].map((name) => ({ name, mimeType: 'image/png', buffer: png }));
const open = async () => {
  await page.setInputFiles('#file-input', files);
  await page.waitForFunction(() => document.getElementById('busy').hidden);
  await page.waitForTimeout(600);
};
const loaded = () => page.locator('#manga-container .manga-img:not(.is-loading):not(.is-error)').count();
try {
  await open();
  assert.ok(await loaded() > 0, '처음 열기');

  await app.reload();
  await app.closeModals();
  assert.ok(await loaded() > 0, '다시 켠 뒤에도 보인다');
  assert.equal(await page.locator('#manga-container .manga-img.is-error').count(), 0);

  await open();
  const stored = await page.evaluate(async () => {
    const { listChapters } = await import('/src/library.js');
    return (await listChapters()).map((c) => c.pageCount);
  });
  assert.deepEqual(stored, [3], '같은 파일은 한 벌만');

  console.log('✓ local files: 다시 켠 뒤 읽기 · 중복 없음');
} finally {
  await app.close();
}
