/** 같은 만화인데 "다른 작품" 으로 막히던 판정. 주소의 작품 번호와 나뉜 회차("17-1화"). */
import assert from 'node:assert/strict';
import { isSameSeries } from '../src/core/chapterNav.js';
import { groupChaptersBySeries, parseSeriesAndEpisode } from '../src/core/series.js';
import { startApp, chapterUrl } from './fixtures/app-harness.mjs';

const base = 'https://newtoki1.org/manhwa/34911';
const full = '어느 만화는 제목이 아주 길어서';
const chapters = [
  ['16', `${base}/1769249`], ['17-1', `${base}/1771012`],
  ['17-2', `${base}/1773474`], ['18-1', `${base}/1778828`],
].map(([number, url]) => ({ id: number, sourceUrl: url, title: `${full} 어느 만화는 …아주 길어서 ${number}화` }));

for (const a of chapters) {
  assert.equal(parseSeriesAndEpisode(a.title).seriesTitle, full, a.id);
  for (const b of chapters) {
    assert.ok(isSameSeries(a.title, b.title, a.sourceUrl, b.sourceUrl), `${a.id} → ${b.id}`);
    assert.ok(isSameSeries(a.title, b.title), `주소 없이도 ${a.id} → ${b.id}`);
  }
}
assert.deepEqual(
  chapters.map((c) => parseSeriesAndEpisode(c.title).episodeNum),
  [16, 17.01, 17.02, 18.01],
  '나뉜 회차는 순서대로'
);

// 작품 번호가 같으면 제목 표기가 달라도 같은 만화, 다르면 제목이 같아도 다른 만화
assert.ok(isSameSeries('가 1화', '나 2화', `${base}/1`, 'https://newtoki2.org/manhwa/34911/9'));
assert.ok(!isSameSeries('가 1화', '가 2화', `${base}/1`, 'https://newtoki1.org/manhwa/34912/9'));
// 번호가 없거나 짧은 주소는 제목으로 판정한다
assert.ok(!isSameSeries('가 1화', '나 2화', 'https://x.test/manhwa/2/1', 'https://x.test/manhwa/2/2'));
assert.ok(!isSameSeries('헬퍼 2 42화', '호박장군 41화', 'https://w.test/view?toon=184&num=42', 'https://w.test/view?toon=185&num=42'));

const groups = groupChaptersBySeries([
  ...chapters,
  { id: 'renamed', title: '표기가 바뀐 제목 19화', sourceUrl: `${base}/1780000` },
]);
assert.equal(groups.length, 1, '서재에서 한 작품으로');

// 판정이 틀렸을 때: 이유를 보여주고 그대로 열 수 있어야 한다
const app = await startApp({ pages: 3 });
const { page } = app;
try {
  await page.context().route('**/api/fetch-page*', (route) => {
    const target = new URL(route.request().url()).searchParams.get('url');
    if (target !== chapterUrl('comic', 2)) return route.fallback();
    const images = [1, 2].map((i) => `<img src="https://cdn.mock.test/comic/9/${i}.jpg" width="800" height="1200">`);
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<title>전혀 다른 만화 7화</title><div id="bo_v_con">${images.join('')}</div><p>${'본문 '.repeat(60)}</p>`,
    });
  });
  await app.importUrl(chapterUrl('comic', 1));
  await page.evaluate(() => document.getElementById('btn-next-ep').click());
  const force = page.locator('.toast-action');
  await force.waitFor();
  assert.equal(await page.locator('#manga-title').textContent(), '테스트 만화 1화', '묻기 전에는 넘기지 않는다');

  // 버튼을 두고 다른 만화로 가면 따라오지 않는다
  await app.importUrl(chapterUrl('webtoon', 1));
  assert.equal(await force.isVisible(), false, '앞 만화의 "그래도 다음 화 열기" 가 남으면 안 된다');

  await app.importUrl(chapterUrl('comic', 1));
  await page.evaluate(() => document.getElementById('btn-next-ep').click());
  await page.locator('.toast.show .toast-action').waitFor();
  await force.click();
  await page.waitForFunction(() => document.getElementById('manga-title').textContent === '전혀 다른 만화 7화');
  console.log('✓ series jump: 나뉜 회차 · 작품 번호 · 서재 묶기 · 그래도 열기');
} finally {
  await app.close();
}
