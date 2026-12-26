/**
 * 서재·작품 화면에 보이는 "어디까지 봤는지".
 * 저장 형식은 건드리지 않고 읽은 위치({화 id: 쪽})와 마지막 화 id 로만 계산한다.
 */

export function chapterStatus(chapter, progress) {
  const page = progress[chapter.id];
  if (!page) return 'unread';
  const total = chapter.pages?.length || 0;
  return total > 0 && page >= total ? 'done' : 'reading';
}

/**
 * chapters 는 회차 순이어야 한다.
 * 이어 볼 화: 마지막으로 연 화 → 없으면 가장 뒤에서 읽은 화(다 읽었으면 그다음) → 첫 화.
 */
export function seriesProgress(chapters, progress, lastId) {
  let furthest = -1;
  let done = 0;
  chapters.forEach((chapter, index) => {
    const status = chapterStatus(chapter, progress);
    if (status !== 'unread') furthest = index;
    if (status === 'done') done++;
  });

  let resume = chapters.find((chapter) => chapter.id === lastId);
  if (!resume && furthest >= 0) {
    resume = chapterStatus(chapters[furthest], progress) === 'done'
      ? chapters[furthest + 1] || chapters[furthest]
      : chapters[furthest];
  }

  return {
    resume: resume || chapters[0] || null,
    started: furthest >= 0 || chapters.some((chapter) => chapter.id === lastId),
    done,
    total: chapters.length,
  };
}
