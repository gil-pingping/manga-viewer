/** 두 장 보기 짝 맞추기: 한 번 눌러 한 장 밀고, 작품마다 기억한다. */
import assert from 'node:assert/strict';
import { resolveVisiblePages } from '../src/core/layout.js';
import { chapterUrl, startApp } from './fixtures/app-harness.mjs';

const pages = [1, 2, 3, 4, 5, 6].map((pageNumber) => ({ pageNumber, isSpread: pageNumber === 4 }));
const shown = (index, shift) => resolveVisiblePages({ pages, index, mode: 'double', direction: 'LTR', shift })
  .map((v) => v.page.pageNumber);
assert.deepEqual([0, 1, 2].map((i) => shown(i, 0)), [[1], [2, 3], [2, 3]]);
assert.deepEqual([0, 1, 2].map((i) => shown(i, 1)), [[1, 2], [1, 2], [3]], '밀면 첫 장부터 짝, 양면 그림 옆은 홀로');
assert.deepEqual([shown(3, 1), shown(4, 1), shown(5, 1)], [[4], [5, 6], [5, 6]]);

const app = await startApp({ viewport: { width: 960, height: 600 }, pages: 6 });
const { page } = app;
const click = (selector) => page.evaluate((s) => document.querySelector(s).click(), selector);
const visible = () => page.evaluate(() =>
  [...document.querySelectorAll('.manga-page-wrapper')].map((w) => Number(w.dataset.page)).sort());
const openMenu = async () => {
  await app.closeModals();
  await click('#btn-more');
};
const shift = async () => {
  await openMenu();
  await click('#btn-pair-shift');
  await page.waitForTimeout(400);
};

try {
  await app.importUrl(chapterUrl('comic', 1));
  await app.setMode('single');
  await openMenu();
  assert.equal(await page.locator('#btn-pair-shift').isVisible(), false, '한 장 보기에는 없다');

  await app.closeModals();
  await app.setMode('double');
  assert.deepEqual(await visible(), [1]);
  await shift();
  assert.deepEqual(await visible(), [1, 2]);

  // 앱을 다시 켜도, 같은 작품의 다른 화에도
  await app.reload();
  await app.importUrl(chapterUrl('comic', 5));
  assert.deepEqual(await visible(), [1, 2]);
  // 다른 작품은 그대로
  await app.importUrl(chapterUrl('webtoon', 1));
  await app.setMode('double');
  assert.deepEqual(await visible(), [1]);

  // 다시 누르면 원래대로
  await app.importUrl(chapterUrl('comic', 5));
  await shift();
  assert.deepEqual(await visible(), [1]);

  console.log('짝 맞추기 점검 통과');
} finally {
  await app.close();
}
