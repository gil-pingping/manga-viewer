/**
 * anilifeNN.tv 회차를 서재에 남기는 규칙. 작품은 사이트의 작품 번호로 알아본다 —
 * 주소 끝 숫자(anilife01)는 바뀌어도 같은 작품이다.
 */
import { parseAnilifeTvEpisodeUrl } from '../collect/anilifeCollector.js';

const withTitle = (item) => ({
  ...item,
  title: `${item.workTitle || `애니 ${item.tvWork}`} ${item.episodeNumber}화`,
});

/** 주소만으로 아는 것을 담은 서재 항목. 같은 작품의 저장분이 있으면 제목·표지를 물려받는다 */
export function tvEpisodeItem(chapters, url, now = Date.now()) {
  const href = parseAnilifeTvEpisodeUrl(url);
  if (!href) return null;
  const [, work, episode] = new URL(href).pathname.split('/').filter(Boolean);
  const id = `anime-tv-${work}-${episode}`;
  const old = chapters.find((c) => c.id === id);
  const known = chapters.find((c) => c.tvWork === work && c.workTitle);
  return withTitle({
    ...old,
    id,
    kind: 'anime',
    type: 'anime',
    tvWork: work,
    episodeNumber: Number(episode),
    label: `${episode}화`,
    sourceUrl: href,
    workTitle: old?.workTitle || known?.workTitle || null,
    coverUrl: old?.coverUrl || known?.coverUrl || null,
    pages: [],
    openedAt: now,
  });
}

/** 사이트의 작품 정보를 그 작품의 저장분에 채운다. 그새 지운 항목은 되살리지 않는다 */
export function fillTvWork(chapters, work, detail) {
  const title = typeof detail?.title === 'string' ? detail.title.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  const cover = typeof detail?.image === 'string' && /^https:\/\//.test(detail.image) ? detail.image : null;
  if (!title && !cover) return [];
  return chapters
    .filter((c) => c.tvWork === work)
    .map((c) => withTitle({ ...c, workTitle: title || c.workTitle, coverUrl: cover || c.coverUrl }));
}

/** 아는 것만으로 먼저 저장하고 제목·표지는 뒤에 채운다. 못 가져와도 저장은 남는다 */
export async function rememberTvEpisode(url, { list, save, fetchWork, now }) {
  const item = tvEpisodeItem(list(), url, now);
  if (!item) return;
  await save([item]);
  if (item.workTitle && item.coverUrl) return;
  const detail = await fetchWork(item.sourceUrl, item.tvWork).catch(() => null);
  const filled = fillTvWork(list(), item.tvWork, detail);
  if (filled.length) await save(filled);
}
