/** 책갈피: 한 번에 담고, 서재의 작은 그림을 누르면 그 쪽. 화를 지워도 원본에서 다시 연다. */
import assert from 'node:assert/strict';
import { addBookmark } from '../src/bookmarks.js';
import { chapterUrl, startApp } from './fixtures/app-harness.mjs';

assert.deepEqual(
  addBookmark([{ id: 'a:1' }, { id: 'b:2' }], { id: 'b:2', page: 2 }).map((mark) => mark.id),
  ['b:2', 'a:1'],
  '같은 쪽은 하나만, 새 것이 앞'
);

const app = await startApp({ viewport: { width: 600, height: 960 }, pages: 6 });
const { page } = app;
const click = (selector) => page.evaluate((s) => document.querySelector(s).click(), selector);
const view = () => page.evaluate(() => ({
  title: document.getElementById('manga-title').textContent,
  page: document.getElementById('page-slider').value,
  library: document.getElementById('modal-episodes').classList.contains('is-open'),
  top: document.getElementById('manga-container').scrollTop,
}));
const goTo = async (n) => {
  await page.evaluate((value) => {
    const slider = document.getElementById('page-slider');
    slider.value = String(value);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  }, n);
  await page.waitForTimeout(700);
};
const mark = async () => {
  await app.closeModals();
  await click('#btn-more');
  await click('#btn-bookmark');
  await page.waitForTimeout(300);
};
const openLibrary = async () => {
  await app.closeModals();
  await click('#btn-ep-list');
  await page.waitForSelector('#modal-episodes.is-open');
  // 화 목록은 지금 작품부터 열린다. 책갈피는 한 번 뒤로 간 책장에 있다
  if (await page.locator('#btn-lib-back').isVisible()) await click('#btn-lib-back');
  await page.waitForTimeout(300);
};
const openMark = async (i = 0) => {
  await openLibrary();
  await page.locator('.mark-open').nth(i).click();
  await page.waitForFunction(() => document.getElementById('busy').hidden);
  await page.waitForTimeout(900);
};

try {
  await app.importUrl(chapterUrl('comic', 1));
  await goTo(4);
  await mark();
  await mark(); // 두 번 눌러도 하나

  await openLibrary();
  assert.equal(await page.locator('.mark-card').count(), 1);
  assert.match(await page.locator('.mark-meta').textContent(), /1화 4쪽/);
  assert.ok((await page.locator('img.mark-thumb').getAttribute('src')).startsWith('data:image/jpeg'), '작은 그림');

  // 다른 화를 보다가 눌러도, 앱을 다시 켠 뒤에도 그 쪽
  await app.importUrl(chapterUrl('comic', 7));
  await app.reload();
  await openMark();
  let v = await view();
  assert.deepEqual([v.title, v.page, v.library], ['테스트 만화 1화', '4', false]);

  // 웹툰은 컷 안의 위치까지
  await app.closeModals();
  await app.importUrl(chapterUrl('webtoon', 1));
  await page.evaluate(() => {
    const cut = document.querySelectorAll('.manga-strip-page')[1];
    document.getElementById('manga-container').scrollTo({ top: cut.offsetTop + 700, behavior: 'instant' });
  });
  await page.waitForTimeout(900);
  const saved = (await view()).top;
  await mark();
  await app.importUrl(chapterUrl('comic', 7));
  await openMark();
  v = await view();
  assert.equal(v.title, '테스트 웹툰 1화');
  assert.ok(Math.abs(v.top - saved) < 30, `컷 안 위치 ${saved} → ${v.top}`);

  // 서재에서 화를 지워도 원본 주소에서 다시 연다
  await app.importUrl(chapterUrl('comic', 7));
  await page.evaluate(async () => {
    const { deleteCatalogItem, listCatalogItems } = await import('/src/catalogStore.js');
    for (const item of await listCatalogItems()) {
      if (item.sourceUrl?.includes('/comic/1.')) await deleteCatalogItem(item.id);
    }
  });
  await app.reload();
  await openMark(1);
  v = await view();
  assert.deepEqual([v.title, v.page], ['테스트 만화 1화', '4']);

  // 편집에서 두 번 눌러 지운다
  await openLibrary();
  await click('#btn-shelf-edit');
  const del = page.locator('.mark-card .shelf-ep-del').first();
  await del.click();
  assert.equal(await page.locator('.mark-card').count(), 2, '한 번은 확인');
  await del.click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.mark-card').count(), 1);

  console.log('책갈피 점검 통과');
} finally {
  await app.close();
}
