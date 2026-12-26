/** 읽던 곳: 같은 화를 다시 불러와도, 앱을 다시 켜도 이어진다. 화를 넘기면 처음부터. */
import assert from 'node:assert/strict';
import { startApp, chapterUrl } from './fixtures/app-harness.mjs';

const app = await startApp({ viewport: { width: 800, height: 1280 } });
const { page } = app;
const indicator = () => page.locator('#page-indicator').textContent();
try {
  await app.importUrl(chapterUrl('comic', 1));
  await app.setMode('single');
  await page.evaluate(() => {
    const slider = document.getElementById('page-slider');
    slider.value = '4';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await app.importUrl(chapterUrl('comic', 1));
  assert.equal(await indicator(), '4 / 6', '같은 주소를 다시 불러와도 읽던 장');

  await page.evaluate(() => document.getElementById('btn-next-ep').click());
  await page.waitForTimeout(800);
  assert.equal(await indicator(), '1 / 6', '다음 화는 처음부터');

  // 긴 컷 중간에서 앱을 다시 켠다
  await app.importUrl(chapterUrl('webtoon', 1));
  await app.setMode('strip');
  await page.waitForFunction(() => document.querySelectorAll('.manga-strip-page.is-loaded').length >= 3);
  const where = () => page.evaluate(() => {
    const top = document.getElementById('manga-container').getBoundingClientRect().top;
    const cut = document.querySelector('.manga-strip-page[data-index="2"]').getBoundingClientRect();
    return Math.round(top - cut.top);
  });
  await page.evaluate(() => {
    const box = document.getElementById('manga-container');
    const cut = box.querySelector('[data-index="2"]');
    box.scrollTo({ top: cut.offsetTop + 1500, behavior: 'instant' });
  });
  await page.waitForTimeout(800);
  const before = await where();
  assert.ok(Math.abs(before - 1500) < 5, `준비: ${before}`);
  await app.reload();
  await app.closeModals();
  await page.waitForTimeout(800);
  const after = await where();
  assert.ok(Math.abs(after - before) < 5, `컷 안 위치 ${before} → ${after}`);

  console.log('✓ resume: 다시 불러오기 · 다음 화 · 웹툰 컷 안 위치');
} finally {
  await app.close();
}
