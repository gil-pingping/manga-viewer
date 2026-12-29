/** 애니라이프 회차의 서재 저장: 저장됨, 다시 열 주소, 중복 없음, 한 작품 한 칸, 제목을 못 가져와도 저장. */
import assert from 'node:assert/strict';
import { parseAnilifeTvEpisodeUrl } from '../src/collect/anilifeCollector.js';
import { groupChaptersBySeries } from '../src/core/series.js';
import { rememberTvEpisode } from '../src/core/tvShelf.js';

let shelf = [];
const save = async (items) => {
  const ids = new Set(items.map((item) => item.id));
  shelf = [...items, ...shelf.filter((item) => !ids.has(item.id))];
};
const offline = async () => { throw new Error('연결 없음'); };
let asked = 0;
const found = async () => { asked++; return { title: ' 가상  모험 100화의 기적 ', image: 'https://img.example/p.webp' }; };
const remember = (url, fetchWork, now) => rememberTvEpisode(url, { list: () => shelf, save, fetchWork, now });

await remember('https://anilife98.tv/content/71/2', offline, 1);
assert.equal(shelf.length, 1, '제목을 못 가져와도 저장한다');
assert.equal(shelf[0].title, '애니 71 2화');
assert.equal(shelf[0].kind, 'anime');
assert.deepEqual(shelf[0].pages, []);
assert.equal(parseAnilifeTvEpisodeUrl(shelf[0].sourceUrl), shelf[0].sourceUrl, '다시 열 수 있다');

await remember('https://anilife98.tv/content/71/3', found, 2);
assert.equal(shelf.length, 2);
assert.ok(shelf.every((item) => item.workTitle === '가상 모험 100화의 기적' && item.coverUrl), '앞 저장분도 채운다');

// 사이트 주소 숫자가 바뀌어도 같은 작품·같은 회차
await remember('https://anilife99.tv/content/71/3', found, 3);
assert.equal(shelf.length, 2, '중복 없음');
assert.equal(asked, 1, '이미 아는 작품은 다시 묻지 않는다');
assert.equal(shelf.find((item) => item.episodeNumber === 3).openedAt, 3);
assert.match(shelf.find((item) => item.episodeNumber === 3).sourceUrl, /anilife99/);

const groups = groupChaptersBySeries(shelf);
assert.equal(groups.length, 1, '한 작품은 한 칸');
assert.equal(groups[0].seriesTitle, '가상 모험 100화의 기적', '제목 속 숫자를 회차로 읽지 않는다');
assert.deepEqual(groups[0].chapters.map((c) => c.parsedEpisodeLabel), ['2화', '3화']);

// 채우는 사이에 지운 항목은 되살리지 않는다
shelf = [];
await rememberTvEpisode('https://anilife98.tv/content/72/1', {
  list: () => shelf,
  save,
  fetchWork: async () => { shelf = []; return { title: '가상 여행' }; },
});
assert.equal(shelf.length, 0);

console.log('애니 서재 저장 통과');
