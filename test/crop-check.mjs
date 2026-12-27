/** 여백 자르기: 확실할 때만 자르고, 원본·세로 스크롤은 그대로, 끌 수 있어야 한다. */
import assert from 'node:assert/strict';
import { contentInsets } from '../src/core/crop.js';
import { chapterUrl, startApp } from './fixtures/app-harness.mjs';

const W = 100;
const H = 150;
/** background 위에 [x0,y0,x1,y1] 검은(또는 흰) 상자를 그린 픽셀 */
function pixels(background, ...boxes) {
  const rgba = new Uint8ClampedArray(W * H * 4).fill(background);
  for (const [x0, y0, x1, y1, value = 255 - background] of boxes) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) rgba.fill(value, (y * W + x) * 4, (y * W + x) * 4 + 4);
  }
  return rgba;
}
const insets = (rgba) => contentInsets(rgba, W, H);

const framed = insets(pixels(255, [10, 15, 90, 135]));
for (const side of ['top', 'right', 'bottom', 'left']) assert.ok(framed[side] > 0.08 && framed[side] < 0.1, side);
assert.ok(insets(pixels(0, [10, 15, 90, 135])), '검은 여백도 자른다');
assert.equal(insets(pixels(255, [0, 0, W, H])), null, '꽉 찬 그림');
assert.equal(insets(pixels(255, [0, 0, 50, 50, 0])), null, '귀퉁이까지 그림');
assert.equal(insets(pixels(128, [10, 15, 90, 135, 0])), null, '흰색·검은색이 아닌 바탕');
assert.equal(insets(pixels(255, [40, 60, 60, 90])), null, '너무 많이 잘리면 그대로');
assert.equal(insets(pixels(255)), null, '빈 쪽');
const numbered = insets(pixels(255, [10, 15, 90, 135], [48, 144, 53, 148]));
assert.ok(numbered.bottom < 0.02, '아래 쪽번호는 잘라내지 않는다');

const app = await startApp({ viewport: { width: 600, height: 960 }, pages: 3 });
const { page } = app;
try {
  await page.context().route('**/api/proxy-image*', (route) => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200"><rect width="800" height="1200" fill="#fff"/><rect x="100" y="100" width="600" height="1000" fill="#333"/></svg>',
  }));
  const view = () => page.evaluate(() => {
    const img = document.querySelector('#manga-container img.manga-img');
    return {
      mode: document.getElementById('manga-container').className,
      crop: getComputedStyle(img).objectViewBox,
      ratio: img.offsetWidth / img.offsetHeight,
      natural: [img.naturalWidth, img.naturalHeight],
    };
  });
  const choose = async (selector) => {
    await page.evaluate((s) => document.querySelector(s).click(), selector);
    await app.closeModals();
    await page.waitForTimeout(400);
  };

  await app.importUrl(chapterUrl('comic', 1));
  await page.waitForFunction(() => document.querySelector('img.manga-img')?.style.getPropertyValue('--crop'));
  let v = await view();
  assert.match(v.crop, /^inset\(/);
  assert.ok(Math.abs(v.ratio - 0.6) < 0.03, `잘린 그림 비율 ${v.ratio}`);
  assert.deepEqual(v.natural, [800, 1200], '원본은 그대로');

  await choose('#crop-group [data-crop="off"]');
  v = await view();
  assert.equal(v.crop, 'none');
  assert.ok(Math.abs(v.ratio - 2 / 3) < 0.01, '끄면 원래 모양');
  await app.reload();
  assert.equal(await page.evaluate(() => document.getElementById('app').classList.contains('no-crop')), true, '끈 것은 기억한다');
  await choose('#crop-group [data-crop="on"]');

  await choose('#mode-group [data-mode="strip"]');
  assert.equal((await view()).crop, 'none', '세로 스크롤은 안 자른다');

  console.log('여백 자르기 점검 통과');
} finally {
  await app.close();
}
