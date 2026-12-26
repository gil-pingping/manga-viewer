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

  console.log('✓ resume: 다시 불러오기 · 다음 화');
} finally {
  await app.close();
}
