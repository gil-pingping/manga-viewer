/** "크롬에서 열기": 여는 주소, 크롬이 없을 때의 대체, 정주행 중에는 지금 보이는 화. */
import assert from 'node:assert/strict';
import { openInChrome, webUrl } from '../src/platform/openExternal.js';
import { startApp, chapterUrl } from './fixtures/app-harness.mjs';

/** 열기를 시도한 주소를 순서대로 모으는 가짜 창 */
function fakeWindow({ chromeInstalled }) {
  const win = new EventTarget();
  const opened = [];
  win.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  win.location = {
    set href(value) {
      opened.push(value);
      // 크롬이 뜨면 앱 창이 포커스를 잃는다
      if (chromeInstalled && value.startsWith('googlechrome:')) win.dispatchEvent(new Event('blur'));
    },
  };
  // 실제로는 타이머가 나중에 돈다: blur 가 먼저 오도록 한 박자 미룬다
  win.setTimeout = (fn) => queueMicrotask(fn);
  return { win, opened };
}

const source = 'https://manga.example/webtoon/1.html?a=1&b=%ED%99%94';
for (const chromeInstalled of [true, false]) {
  const { win, opened } = fakeWindow({ chromeInstalled });
  assert.equal(openInChrome(source, { native: true, win }), true);
  await Promise.resolve();
  const chrome = `googlechrome://navigate?url=${source}`;
  assert.deepEqual(opened, chromeInstalled ? [chrome] : [chrome, source]);
}
for (const bad of ['javascript:alert(1)', 'blob:https://localhost/x', 'intent://x', '/api/x', '', null]) {
  assert.equal(webUrl(bad), null, String(bad));
  assert.equal(openInChrome(bad, { native: true, win: {} }), false);
}

const app = await startApp({ viewport: { width: 800, height: 1280 }, pages: 3 });
const { page } = app;
try {
  await page.evaluate(() => {
    window.__opened = [];
    window.open = (url) => window.__opened.push(url);
  });
  const button = page.locator('#btn-chrome');
  assert.equal(await button.evaluate((el) => el.classList.contains('is-hidden')), true, '빈 화면에는 버튼이 없다');

  await app.importUrl(chapterUrl('webtoon', 1));
  await app.setMode('strip');
  const press = () => button.evaluate((el) => el.click());
  await press();

  // 정주행으로 다음 화를 붙이고 거기까지 내려간다
  await page.evaluate(() => document.getElementById('btn-autoplay').click());
  await page.waitForFunction(() => document.querySelectorAll('.manga-strip-page').length > 3);
  await page.evaluate(() => {
    const cuts = document.querySelectorAll('.manga-strip-page');
    cuts[4].scrollIntoView({ block: 'start' });
  });
  await page.waitForTimeout(800);
  await press();

  assert.deepEqual(await page.evaluate(() => window.__opened), [chapterUrl('webtoon', 1), chapterUrl('webtoon', 2)]);
  console.log('✓ open in chrome: 크롬 주소 · 크롬 없을 때 · 원본 주소만 · 정주행 중 지금 화');
} finally {
  await app.close();
}
