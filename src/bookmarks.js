/**
 * 명장면 책갈피.
 *
 * 서재 데이터와 따로 IndexedDB kv 한 칸에 둔다 — 이전 버전은 이 칸을 모르므로
 * 되돌려도 서재·읽던 위치에 영향이 없다. 작은 그림은 저장할 때 화면에서 떠 둔다
 * (원본 주소는 만료되므로 주소만으로는 나중에 못 그린다).
 */
import { getKv, putKv } from './catalogStore.js';

const KEY = 'bookmarks.v1';
const THUMB_WIDTH = 240;

/** 같은 화의 같은 쪽을 다시 담으면 새 것으로 바꾼다. 최신이 앞 */
export function addBookmark(list, mark) {
  return [mark, ...list.filter((item) => item.id !== mark.id)];
}

export async function loadBookmarks() {
  const saved = await getKv(KEY);
  return Array.isArray(saved) ? saved.filter((mark) => mark?.id && mark.page) : [];
}

export const saveBookmarks = (list) => putKv(KEY, list);

/** 지금 보이는 부분을 작은 JPEG 로. 긴 웹툰 컷은 화면 위끝(offset)부터 3:4 만큼 */
export function makeThumb(img, offset = 0) {
  try {
    const { naturalWidth: width, naturalHeight: height } = img || {};
    if (!width || !height) return '';
    const box = Math.min(height, (width * 4) / 3);
    const top = Math.min(Math.max(0, offset) * height, height - box);
    const canvas = document.createElement('canvas');
    canvas.width = THUMB_WIDTH;
    canvas.height = Math.round((THUMB_WIDTH * box) / width);
    canvas.getContext('2d').drawImage(img, 0, top, width, box, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    return ''; // 다른 출처 그림은 읽을 수 없다 — 쪽 번호만 보여 준다
  }
}
