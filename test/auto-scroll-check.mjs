/** 웹툰 자동 스크롤: 정한 속도로 내려가고, 누르면 멈추고, 화 끝은 정주행 설정을 따른다. */
import assert from 'node:assert/strict';
import { chapterUrl, startApp } from './fixtures/app-harness.mjs';

const app = await startApp({ viewport: { width: 600, height: 960 }, pages: 3 });
const { page } = app;
const view = () => page.evaluate(() => {
  const box = document.getElementById('manga-container');
  return {
    top: box.scrollTop,
    bottom: box.scrollTop + box.clientHeight >= box.scrollHeight - 2,
    bar: !document.getElementById('auto-bar').classList.contains('is-hidden'),
    chrome: !document.getElementById('chrome').classList.contains('is-collapsed'),
    speed: document.querySelector('#auto-bar output').textContent,
    title: document.getElementById('manga-title').textContent,
  };
});
const click = (selector) => page.evaluate((s) => document.querySelector(s).click(), selector);
/** 1초 동안 내려간 거리 */
const travel = async () => {
  const from = (await view()).top;
  await page.waitForTimeout(1000);
  return (await view()).top - from;
};
const startScroll = async () => {
  await app.closeModals();
  await click('#btn-more');
  assert.equal(await page.locator('#btn-auto-scroll').isVisible(), true, '웹툰에서는 더보기에 있다');
  await click('#btn-auto-scroll');
  await page.waitForTimeout(300);
};

try {
  await app.importUrl(chapterUrl('comic', 1));
  await click('#btn-more');
  assert.equal(await page.locator('#btn-auto-scroll').isVisible(), false, '한 장 보기에는 없다');

  await app.closeModals();
  await app.importUrl(chapterUrl('webtoon', 1));
  await startScroll();
  assert.ok((await view()).bar);
  const normal = await travel();
  assert.ok(normal > 35 && normal < 80, `속도 3 = 55px/s, 잰 값 ${normal}`);

  // 화면을 누르면 멈추고 도구는 그대로, 막대의 ▶ 로 이어간다
  await page.waitForTimeout(3500); // 도구가 저절로 숨은 뒤
  await app.tap(300, 400);
  assert.equal((await view()).chrome, false, '멈추는 탭은 도구를 여닫지 않는다');
  assert.ok(Math.abs(await travel()) < 2, '누르면 멈춘다');
  await click('#auto-bar [data-auto="toggle"]');
  assert.ok(await travel() > 35, '이어서 내려간다');

  // 읽으면서 속도 바꾸기, 바꾼 값은 기억한다
  for (let i = 0; i < 4; i++) await click('#auto-bar [data-auto="faster"]');
  assert.equal((await view()).speed, '속도 7');
  assert.ok(await travel() > 140);

  // 화 끝: 정주행이 꺼져 있으면 멈춘다
  await page.evaluate(() => {
    const box = document.getElementById('manga-container');
    box.scrollTo({ top: box.scrollHeight - box.clientHeight - 100, behavior: 'instant' });
  });
  await page.waitForTimeout(1500);
  let v = await view();
  assert.deepEqual([v.bottom, v.bar, v.title], [true, false, '테스트 웹툰 1화']);

  // 정주행이 켜져 있으면 다음 화를 붙이고 계속 내려간다
  await click('#btn-autoplay');
  await page.waitForTimeout(1500);
  await startScroll();
  assert.equal((await view()).speed, '속도 7');
  await page.waitForFunction(() => document.querySelectorAll('.manga-strip-page').length > 3);
  await page.evaluate(() => {
    const cut = document.querySelectorAll('.manga-strip-page')[2];
    document.getElementById('manga-container').scrollTo({ top: cut.offsetTop + cut.offsetHeight - 1000, behavior: 'instant' });
  });
  await page.waitForFunction(() => document.getElementById('manga-title').textContent === '테스트 웹툰 2화', null, { timeout: 15000 });
  assert.ok((await view()).bar, '다음 화에서도 계속');

  // 다른 화를 열면 끝난다
  await app.importUrl(chapterUrl('webtoon', 7));
  assert.equal((await view()).bar, false);

  console.log('자동 스크롤 점검 통과');
} finally {
  await app.close();
}
