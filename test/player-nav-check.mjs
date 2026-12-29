import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { buildPlayerScript } from '../src/platform/episodePlayer.js';

// 가상의 사이트와 작품. 플레이어와 이전화·다음화 버튼 모양만 흉내 낸다
const html = `<!doctype html><body>
<div class="tv-video-player" style="position:relative;width:800px;height:450px">
  <div class="art-video-player" style="position:relative;width:100%;height:100%"><video></video></div>
</div>
<div class="tv-now-playing"><button disabled><small>이전화</small>첫 화</button>
<div><strong>가상 모험 <img src=x onerror=alert(1)></strong><p>1화</p></div>
<button id="next"><small>다음화</small>2화</button></div>
<script>next.onclick = () => history.pushState(null, '', '/content/71/2');</script></body>`;

const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const page = await browser.newPage();
await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
await page.goto('https://anilife98.tv/content/71/1');
const script = buildPlayerScript(false);
const tick = () => page.evaluate(script);
const art = (action) => page.evaluate((a) => {
  const el = document.querySelector('.art-video-player');
  if (a) el.classList.toggle(a);
}, action);

assert.equal(await tick(), 'ready');
const nav = page.locator('.mv-nav');
assert.equal(await nav.locator('span').textContent(), '가상 모험  · 1화', '제목은 글자로만 넣는다');
assert.deepEqual(await nav.locator('button').allTextContents(), ['← 뒤로', '다음화 ›'], '없는 방향은 숨긴다');
assert.ok(await nav.isVisible(), '처음 열면 잠깐 보인다');
assert.ok((await nav.locator('button').first().boundingBox()).height >= 48);

await page.waitForTimeout(4200);
await tick();
assert.ok(!(await nav.isVisible()), '컨트롤이 없으면 숨는다');
await art('art-control-show');
assert.ok(await nav.isVisible(), '컨트롤과 함께 보인다');
await art('art-lock');
assert.ok(!(await nav.isVisible()), '잠금 중에는 숨는다');
await art('art-lock');

await nav.getByText('다음화 ›').click();
await tick();
assert.match(await nav.locator('span').textContent(), /2화$/, '사이트 버튼으로 넘어간다');
assert.equal(await page.locator('.mv-nav').count(), 1);

await nav.getByText('← 뒤로').click();
assert.equal(await tick(), 'close');
assert.equal(await tick(), 'close');
await page.waitForTimeout(6100);
assert.equal(await tick(), 'ready', '닫기를 안 누르면 영상으로 돌아온다');

await browser.close();
console.log('영상 뒤로·이전화·다음화 통과');
