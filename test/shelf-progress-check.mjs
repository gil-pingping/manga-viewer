import assert from 'node:assert/strict';
import { chapterStatus, seriesProgress } from '../src/core/shelfProgress.js';

const pages = Array.from({ length: 10 }, () => ({}));
const chapters = ['a', 'b', 'c', 'd'].map((id) => ({ id, pages }));

assert.equal(chapterStatus(chapters[0], {}), 'unread');
assert.equal(chapterStatus(chapters[0], { a: 3 }), 'reading');
assert.equal(chapterStatus(chapters[0], { a: 10 }), 'done');
// 쪽 목록이 없는 항목(애니)은 "다 읽음" 으로 치지 않는다
assert.equal(chapterStatus({ id: 'x', pages: [] }, { x: 1 }), 'reading');

const none = seriesProgress(chapters, {}, 'zzz');
assert.equal(none.resume.id, 'a');
assert.equal(none.started, false);

assert.equal(seriesProgress(chapters, { a: 10, b: 4 }, null).resume.id, 'b');
assert.equal(seriesProgress(chapters, { a: 10, b: 10 }, null).resume.id, 'c', '다 읽었으면 다음 화');
assert.equal(seriesProgress(chapters, { d: 10 }, null).resume.id, 'd', '마지막 화를 다 읽으면 그대로');
const last = seriesProgress(chapters, { a: 10, b: 10, c: 2 }, 'a');
assert.equal(last.resume.id, 'a', '마지막으로 연 화가 먼저다');
assert.equal(last.done, 2);
assert.equal(last.total, 4);

console.log('✓ shelf progress');
