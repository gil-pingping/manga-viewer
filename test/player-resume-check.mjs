/** 서재 "이어보기"의 회차 이동과, 0초에서 멈춘 영상의 새로 불러오기. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { buildPlayerScript } from '../src/platform/episodePlayer.js';

// 가상의 사이트. video 의 상태는 저장소의 값으로 흉내 낸다 (새로 불러와도 남는다)
const html = `<!doctype html><body>
<div class="tv-video-player" style="position:relative;width:800px;height:450px"><video></video></div>
<script>
const v = document.querySelector('video');
const fake = (name, value) => Object.defineProperty(v, name, { configurable: true, get: () => value() });
window.state = { ready: Number(localStorage.getItem('test-ready') || 0), paused: false, time: 0 };
fake('readyState', () => state.ready);
fake('paused', () => state.paused);
fake('currentTime', () => state.time);
</script></body>`;

const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const context = await browser.newContext();
await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
const page = await context.newPage();
await page.clock.install();
let loads = 0;
page.on('load', () => loads++);

const script = buildPlayerScript(false, { openId: 1 });
const tick = async (code = script) => {
  const state = await page.evaluate(code);
  await page.waitForLoadState();
  return state;
};
/** ms 동안 0.5초마다 도는 것을 흉내 낸다 */
const run = async (ms, code = script) => {
  for (let t = 0; t < ms; t += 1000) {
    await page.clock.fastForward(1000);
    await tick(code);
  }
};

await page.goto('https://anilife98.tv/content/71/2');
loads = 0;
await tick();
await run(8000);
assert.equal(loads, 0, '10초 전에는 기다린다');
await run(4000);
assert.equal(loads, 1, '멈춰 있으면 새로 불러온다');
await run(14000);
assert.equal(loads, 2);
await run(30000);
assert.equal(loads, 2, '한 화에 최대 2번');
assert.match(await page.locator('[role=status]').textContent(), /다시 열어/);
await page.evaluate(() => { state.ready = 4; });
await tick();
assert.equal(await page.locator('[role=status]').count(), 0, '시작하면 안내를 지운다');

// 받는 양이 늘면 느려도 기다린다
const slow = buildPlayerScript(false, { openId: 2 });
await page.reload();
loads = 0;
await page.evaluate(() => {
  state.end = 0;
  const v = document.querySelector('video');
  Object.defineProperty(v, 'buffered', { get: () => ({ length: 1, end: () => state.end }) });
});
await tick(slow);
for (let i = 0; i < 6; i++) {
  await run(6000, slow);
  await page.evaluate(() => { state.end += 1; });
}
assert.equal(loads, 0, '버퍼가 늘면 기다린다');

// 직접 멈춘 것은 건드리지 않는다
const held = buildPlayerScript(false, { openId: 3 });
await page.reload();
loads = 0;
await tick(held);
await page.locator('video').dispatchEvent('pointerdown');
await page.evaluate(() => { state.paused = true; });
await tick(held);
await run(30000, held);
assert.equal(loads, 0, '사용자가 멈춘 영상은 그대로');

// 본 회차를 적고, "이어보기"로 연 때만 옮긴다
await page.evaluate(() => { state.ready = 4; state.paused = false; state.time = 30; localStorage.setItem('test-ready', '4'); });
await tick();
assert.equal(await page.evaluate(() => localStorage.getItem('mv-last:71')), '2');
await page.goto('https://anilife98.tv/content/71/1');
await tick(buildPlayerScript(false, { openId: 4 }));
assert.match(page.url(), /71\/1$/, '고른 회차는 옮기지 않는다');
const resume = buildPlayerScript(false, { resume: true, openId: 5 });
assert.equal(await tick(resume), 'wait');
await page.waitForURL(/71\/2$/);
assert.equal(await tick(resume), 'ready');
await page.evaluate(() => history.pushState(null, '', '/content/71/1'));
assert.equal(await tick(resume), 'ready');
assert.match(page.url(), /71\/1$/, '화면 안에서 고른 회차로 다시 끌고 가지 않는다');

await browser.close();
console.log('이어보기 이동과 멈춘 영상 새로 불러오기 통과');
