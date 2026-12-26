/** 실제 앱(vite dev) + 가짜 만화 사이트(요청 가로채기) + 터치 입력. 화면 테스트가 같이 쓴다. */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SITE = 'https://manga.mock.test';

export const chapterUrl = (kind, n) => `${SITE}/${kind}/${n}.html`;

const size = (kind) => (kind === 'webtoon' ? [800, 2400] : [800, 1200]);

function pageHtml(kind, n, pages) {
  const name = kind === 'webtoon' ? '테스트 웹툰' : '테스트 만화';
  const images = Array.from({ length: pages }, (_, i) =>
    `<img src="https://cdn.mock.test/${kind}/${n}/${i + 1}.jpg" width="${size(kind)[0]}" height="${size(kind)[1]}">`);
  return `<!doctype html><html><head><title>${name} ${n}화</title></head><body>
<a href="${chapterUrl(kind, n + 1)}">다음화</a>
<div id="bo_v_con">${images.join('')}</div><p>${'본문 '.repeat(60)}</p></body></html>`;
}

export async function startApp({ viewport = { width: 800, height: 1280 }, pages = 6 } = {}) {
  const vite = await createServer({ root, logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  const page = await context.newPage();

  const app = {
    page,
    failImages: false,
    async close() {
      await browser.close();
      await vite.close();
    },
  };

  await context.route('**/api/fetch-page*', (route) => {
    const target = new URL(route.request().url()).searchParams.get('url');
    const match = target.match(/\/(webtoon|comic)\/(\d+)\.html$/);
    if (!match) return route.fulfill({ status: 404, body: 'none' });
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: pageHtml(match[1], Number(match[2]), pages) });
  });
  await context.route('**/api/proxy-image*', (route) => {
    if (app.failImages) return route.fulfill({ status: 502, body: 'x' });
    const target = new URL(route.request().url()).searchParams.get('url');
    const [w, h] = size(target.includes('/webtoon/') ? 'webtoon' : 'comic');
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#ddd"/></svg>`,
    });
  });

  await page.goto(vite.resolvedUrls.local[0]);
  const booted = () => page.waitForFunction(() => document.getElementById('ota-tag').textContent !== 'OTA...');
  await booted();

  const cdp = await context.newCDPSession(page);
  const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });

  Object.assign(app, {
    async reload() {
      await page.reload();
      await booted();
      await page.waitForTimeout(600);
    },
    closeModals: () => page.evaluate(() =>
      document.querySelectorAll('.modal.is-open').forEach((m) => m.classList.remove('is-open'))),
    async importUrl(url) {
      await app.closeModals();
      await page.evaluate((value) => {
        document.getElementById('raw-input').value = value;
        document.getElementById('btn-submit-url').click();
      }, url);
      await page.waitForFunction(() => document.getElementById('busy').hidden);
      await page.waitForTimeout(600);
    },
    async setMode(mode) {
      await page.evaluate((value) => document.querySelector(`#mode-group [data-mode="${value}"]`).click(), mode);
      await app.closeModals();
    },
    async tap(x, y) {
      await touch('touchStart', [{ x, y }]);
      await touch('touchEnd', []);
      await page.waitForTimeout(80);
    },
    async swipe(x1, y1, x2, y2) {
      await touch('touchStart', [{ x: x1, y: y1 }]);
      for (let i = 1; i <= 6; i++) {
        await touch('touchMove', [{ x: x1 + ((x2 - x1) * i) / 6, y: y1 + ((y2 - y1) * i) / 6 }]);
      }
      await touch('touchEnd', []);
      await page.waitForTimeout(350);
    },
    async pinch(x, y, from, to) {
      const points = (d) => [{ x: x - d / 2, y, id: 0 }, { x: x + d / 2, y, id: 1 }];
      await touch('touchStart', points(from));
      for (let i = 1; i <= 6; i++) await touch('touchMove', points(from + ((to - from) * i) / 6));
      await touch('touchEnd', []);
      await page.waitForTimeout(350);
    },
  });

  return app;
}
