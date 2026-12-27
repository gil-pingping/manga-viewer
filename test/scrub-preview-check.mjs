/**
 * 쪽 이동 막대 미리보기: 잡고 있는 동안만 뜨고, 지금 화의 그 쪽만 보여 준다.
 * (태블릿에서 다른 만화의 "4p" 미리보기가 계속 떠 있던 것)
 */
import assert from 'node:assert/strict';
import { chapterUrl, startApp } from './fixtures/app-harness.mjs';

const app = await startApp();
const { page } = app;

const state = () => page.evaluate(() => {
  const img = document.getElementById('slider-preview-img');
  return {
    shown: document.getElementById('slider-preview').classList.contains('show'),
    src: decodeURIComponent(img.getAttribute('src') || ''),
    num: document.getElementById('slider-preview-num').textContent,
    value: document.getElementById('page-slider').value,
  };
});

try {
  await app.importUrl(chapterUrl('comic', 1));
  await app.importUrl(chapterUrl('comic', 7)); // 두 번째 화
  await app.importUrl(chapterUrl('comic', 1));
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });

  /** 도구를 띄우고 막대를 잡은 채 왼쪽 끝에서 ratio 까지 민다 */
  const drag = async (ratio) => {
    await page.evaluate(() => {
      document.querySelectorAll('.modal.is-open').forEach((m) => m.classList.remove('is-open'));
      document.getElementById('toast').classList.remove('show');
    });
    if (await page.evaluate(() => document.querySelector('.is-collapsed #page-slider') !== null)) {
      await app.tap(400, 640);
      await page.waitForTimeout(400);
    }
    const box = await page.locator('#page-slider').boundingBox();
    const y = box.y + box.height / 2;
    await touch('touchStart', [{ x: box.x + 13, y }]);
    await touch('touchMove', [{ x: box.x + box.width * ratio, y }]);
    await page.waitForTimeout(400);
  };
  const release = async (type = 'touchEnd') => {
    await touch(type, []);
    await page.waitForTimeout(300);
  };

  // 움직이는 동안: 지금 화의 그 쪽
  await drag(0.6);
  let s = await state();
  assert.ok(s.shown, '막대를 움직이는 동안 미리보기가 떠야 한다');
  assert.equal(s.num, `${s.value}p`);
  assert.match(s.src, new RegExp(`/comic/1/${s.value}\\.jpg`));

  // 손을 떼면 사라진다
  await release();
  assert.equal((await state()).shown, false, '손을 떼면 사라져야 한다');

  // 터치가 취소돼도 사라진다
  await drag(0.5);
  await release('touchCancel');
  s = await state();
  assert.equal(s.shown, false, '터치가 취소되면 사라져야 한다');
  assert.equal(s.src, '');

  // 잡은 채로 다른 화를 열면 사라지고, 다시 움직이면 새 화의 그림이다
  await drag(0.7);
  await app.importUrl(chapterUrl('comic', 7));
  s = await state();
  assert.equal(s.shown, false, '화가 바뀌면 사라져야 한다');
  assert.equal(s.src, '', '이전 화의 그림이 남으면 안 된다');
  await release();
  await drag(0.8);
  s = await state();
  assert.match(s.src, new RegExp(`/comic/7/${s.value}\\.jpg`), '새 화의 그림이어야 한다');
  await release();

  // 서재를 열거나 앱을 벗어나도 사라진다
  await drag(0.6);
  await page.evaluate(() => document.getElementById('btn-ep-list').click());
  assert.equal((await state()).shown, false, '서재를 열면 사라져야 한다');
  await release();
  await drag(0.6);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal((await state()).shown, false, '앱을 벗어나면 사라져야 한다');
  await release();

  // 늦게 도착한 앞 그림은 버리고, 그림이 아직 없으면 번호만 보여 준다
  const late = await page.evaluate(async () => {
    const { createScrubPreview } = await import('/src/ui/scrubPreview.js');
    const make = (tag) => document.body.appendChild(document.createElement(tag));
    const [slider, box, img, num] = [make('input'), make('div'), make('img'), make('span')];
    slider.type = 'range';
    slider.min = '1';
    slider.max = '9';
    const waiting = {};
    const pages = [1, 2, 3].map((n) => ({ url: `p${n}`, n }));
    const preview = createScrubPreview({
      slider, box, img, num, delay: 0,
      pageAt: (n) => pages[n - 1],
      resolve: (p) => new Promise((done) => { waiting[p.n] = () => done({ url: `data:,${p.url}` }); }),
    });
    const tick = () => new Promise((r) => setTimeout(r, 20));
    const snap = () => [box.classList.contains('show'), num.textContent, img.getAttribute('src')];
    const move = async (value) => {
      slider.value = String(value);
      slider.dispatchEvent(new Event('input'));
      await tick();
    };
    slider.value = '1';
    slider.dispatchEvent(new PointerEvent('pointerdown'));
    await tick();
    waiting[1](); await tick();
    const first = snap();
    await move(2);
    const loading = snap();
    await move(3);
    waiting[3](); await tick();
    waiting[2](); await tick();
    const afterLate = snap();
    await move(1);
    preview.end();
    waiting[1](); await tick();
    const afterEnd = snap();
    [slider, box, img, num].forEach((el) => el.remove());
    return { first, loading, afterLate, afterEnd };
  });
  assert.deepEqual(late.first, [true, '1p', 'data:,p1']);
  assert.deepEqual(late.loading, [true, '2p', null], '그림이 오기 전에는 번호만');
  assert.deepEqual(late.afterLate, [true, '3p', 'data:,p3'], '늦게 온 2쪽 그림이 덮으면 안 된다');
  assert.deepEqual(late.afterEnd, [false, '', null], '닫은 뒤에 온 그림은 버린다');

  console.log('쪽 미리보기 점검 통과');
} finally {
  await app.close();
}
