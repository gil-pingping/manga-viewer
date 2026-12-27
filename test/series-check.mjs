import assert from 'node:assert/strict';
import { parseSeriesAndEpisode, groupChaptersBySeries } from '../src/core/series.js';

console.log('=== 시리즈 파싱 및 그룹핑 테스트 ===');

// 1. 회차 파싱 테스트
const p1 = parseSeriesAndEpisode('돌주먹맨 215화');
assert.equal(p1.seriesTitle, '돌주먹맨');
assert.equal(p1.episodeNum, 215);

const p2 = parseSeriesAndEpisode('[별바다] 1080화 - 선장의 신기술');
assert.equal(p2.seriesTitle, '별바다');
assert.equal(p2.episodeNum, 1080);

const p3 = parseSeriesAndEpisode('구름소년 5화');
assert.equal(p3.seriesTitle, '구름소년');
assert.equal(p3.episodeNum, 5);

console.log('✔ 단일 회차 제목 파싱 성공');

// 1-1. 묶음 회차 (뉴토키 실측: "나의 초록섬 아카데미아 1~5화" → "6~10화")
const r1 = parseSeriesAndEpisode('나의 초록섬 아카데미아 1~5화');
assert.equal(r1.seriesTitle, '나의 초록섬 아카데미아');
assert.equal(r1.episodeNum, 1);
assert.equal(r1.episodeLabel, '1~5화');

const r2 = parseSeriesAndEpisode('나의 초록섬 아카데미아 6 ~ 10화');
assert.equal(r2.seriesTitle, '나의 초록섬 아카데미아');
assert.equal(r2.episodeNum, 6);
assert.equal(r2.episodeLabel, '6~10화');

assert.equal(parseSeriesAndEpisode('나의 초록섬 아카데미아 11-15화').seriesTitle, '나의 초록섬 아카데미아');

// 띄어 쓴 하이픈은 범위가 아니다
const r3 = parseSeriesAndEpisode('시즌2 - 3화');
assert.equal(r3.episodeNum, 3);
assert.equal(r3.episodeLabel, '3화');

// 끝이 시작보다 작으면 범위가 아니다
assert.equal(parseSeriesAndEpisode('작품 10~3화').episodeNum, 3);

console.log('✔ 묶음 회차(N~M화) 제목 파싱 성공');

// 1-2. 뉴토키 실측: 11화부터 제목에 작품명이 말줄임으로 한 번 더 붙는다
assert.equal(
  parseSeriesAndEpisode('나의 초록섬 아카데미아 나의 초록섬 아카데…미아 11~15화 - 마나토끼 미리보기').seriesTitle,
  '나의 초록섬 아카데미아'
);
assert.equal(parseSeriesAndEpisode('등대지기 등대지기 3화').seriesTitle, '등대지기');
// 반복이 아니면 건드리지 않는다
assert.equal(parseSeriesAndEpisode('등대지기 2 : 푸른항로 7화').seriesTitle, '등대지기 2');
assert.equal(parseSeriesAndEpisode('나 홀로 텃밭 레벨업 12화').seriesTitle, '나 홀로 텃밭 레벨업');
console.log('✔ 반복·말줄임 작품명 접기 성공');

// 2. 그룹핑 및 자연어 순서 정렬 테스트
const chapters = [
  { id: '1', title: '돌주먹맨 215화', pages: [{ url: 'http://img/opm215_1.jpg' }] },
  { id: '2', title: '돌주먹맨 2화', pages: [{ url: 'http://img/opm2_1.jpg' }] },
  { id: '3', title: '돌주먹맨 1화', pages: [{ url: 'http://img/opm1_1.jpg' }] },
  { id: '4', title: '별바다 1080화', pages: [{ url: 'http://img/op1080_1.jpg' }] },
  { id: '5', title: '별바다 2화', pages: [{ url: 'http://img/op2_1.jpg' }] },
];

const groups = groupChaptersBySeries(chapters);

// 2개 시리즈 그룹 생성 확인
assert.equal(groups.length, 2);

const opmGroup = groups.find((g) => g.seriesTitle === '돌주먹맨');
assert.ok(opmGroup);
assert.equal(opmGroup.chapters.length, 3);
// 자연 순서 정렬 확인 (1화 -> 2화 -> 215화)
assert.equal(opmGroup.chapters[0].parsedEpisodeNum, 1);
assert.equal(opmGroup.chapters[1].parsedEpisodeNum, 2);
assert.equal(opmGroup.chapters[2].parsedEpisodeNum, 215);

console.log('✔ 돌주먹맨 / 별바다 시리즈별 그룹핑 및 회차 자연어 순서 정렬 성공!');

// 3. 대표 coverUrl 추출 및 설정 테스트
const chaptersWithCover = [
  { id: '10', title: '별바다 1화', coverUrl: 'http://img/starsea_cover.jpg', pages: [{ url: 'http://img/op1_1.jpg' }] }
];
const groupsWithCover = groupChaptersBySeries(chaptersWithCover);
assert.equal(groupsWithCover[0].coverUrl, 'http://img/starsea_cover.jpg');
console.log('✔ 대표 표지 이미지(coverUrl) 그룹핑 및 설정 성공!');
