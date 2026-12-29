/**
 * @typedef {Object} Page
 * @property {number} pageNumber
 * @property {string} url
 * @property {string} [name]
 * @property {boolean} [isSpread]
 */

/**
 * @typedef {Object} Chapter
 * @property {string} id
 * @property {string} title
 * @property {string} label
 * @property {Page[]} pages
 * @property {string|null} sourceUrl
 * @property {string|null} prevUrl
 * @property {string|null} nextUrl
 */

/**
 * @typedef {Object} ViewerSettings
 * @property {'auto'|'strip'|'single'|'double'} mode
 * @property {'RTL'|'LTR'} direction
 * @property {'slide'|'fade'|'none'} transition
 * @property {number} brightness
 * @property {'none'|'amoled'|'sepia'|'contrast'|'night'} paper
 */

import { getKv, putKv } from './catalogStore.js';

export const PROGRESS_KEY = 'mangaViewer.progress';
export const SETTINGS_KEY = 'mangaViewer.settings';
export const LAST_CHAPTER_KEY = 'mangaViewer.lastChapterId';
/** 웹툰 컷 안 위치. 읽은 장(progress)의 형식은 그대로 두어 이전 버전이 읽을 수 있다 */
export const OFFSET_KEY = 'mangaViewer.offset';
export const RECENT_CHAPTERS_KEY = 'mangaViewer.recentChapters';
export const CHROME_IDLE_MS = 3200;

let writeTail = Promise.resolve();
let writeFailure = null;
let progressState = null;
let lastChapterIdState = null;
let offsetState = null;

/** IndexedDB 쓰기를 호출 순서대로 직렬화한다. unload 완료 여부에는 기대지 않는다. */
export function queueStateWrite(work) {
  const result = writeTail.then(work);
  writeTail = result
    .catch((error) => {
      writeFailure ||= error;
      console.warn('[상태 저장] 영구 저장 실패', error);
    });
  return result;
}

export async function flushStateWrites() {
  while (true) {
    const pending = writeTail;
    await pending;
    if (pending === writeTail) break;
  }
  if (writeFailure) throw writeFailure;
}

export const defaultSettings = {
  mode: 'auto',
  direction: 'RTL',
  transition: 'slide',
  brightness: 100,
  paper: 'none',
  crop: 'on',
  scrollSpeed: 2,
  autoSkip: 'on',
};

/**
 * 보기 모드도 함께 남긴다.
 *
 * 예전엔 mode 만 일부러 버렸다 — 앞 화에서 고른 모드가 다음 화로 물려 내려가
 * 웹툰이 페이지 넘김으로 뜨는 걸 막으려던 것이다. 그런데 쓰는 쪽에서는 "화를
 * 넘길 때마다 보기 모드가 제멋대로 풀린다"로 보인다. 기본값이 auto 라 고른 적
 * 없는 사람은 그대로 자동 판정을 받고, 직접 고른 사람만 그 선택을 유지한다.
 */
export function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return { ...defaultSettings, ...saved };
  } catch {
    return { ...defaultSettings };
  }
}

export function saveSettings(settings) {
  const persisted = { ...settings };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(persisted));
  } catch {
    /* 사파리 프라이빗 모드 등 대응 */
  }
  return queueStateWrite(() => putKv('settings', persisted));
}

export function readProgress() {
  if (progressState) return { ...progressState };
  try {
    const parsed = JSON.parse(localStorage.getItem(PROGRESS_KEY) || '{}');
    progressState = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    return { ...progressState };
  } catch {
    return progressState ? { ...progressState } : {};
  }
}

export function saveProgress(chapterId, pageNumber) {
  if (!chapterId) return;
  const all = readProgress();
  all[chapterId] = pageNumber;
  progressState = all;
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(all));
  } catch {
    /* 무시 */
  }
  return queueStateWrite(() => putKv('progress', all));
}

function readOffsets() {
  offsetState ||= parsedObject(localValue(OFFSET_KEY)) || {};
  return offsetState;
}

/** 저장할 때의 장과 다르면 그 위치는 낡은 것이다 */
export function readStripOffset(chapterId, pageNumber) {
  const [page, offset] = readOffsets()[chapterId] || [];
  return page === pageNumber && Number.isFinite(offset) ? offset : 0;
}

export function saveStripOffset(chapterId, pageNumber, offset) {
  if (!chapterId) return;
  const all = { ...readOffsets(), [chapterId]: [pageNumber, Math.round(offset * 10000) / 10000] };
  offsetState = all;
  setLocalValue(OFFSET_KEY, JSON.stringify(all));
  return queueStateWrite(() => putKv('stripOffset', all));
}

/** 서재에서 지운 화의 읽은 위치를 버린다 */
export function forgetProgress(chapterIds) {
  const offsets = { ...readOffsets() };
  for (const id of chapterIds || []) delete offsets[id];
  offsetState = offsets;
  setLocalValue(OFFSET_KEY, JSON.stringify(offsets));
  queueStateWrite(() => putKv('stripOffset', offsets));

  const all = readProgress();
  let changed = false;
  for (const id of chapterIds || []) {
    if (Object.hasOwn(all, id)) {
      delete all[id];
      changed = true;
    }
  }
  if (!changed) return Promise.resolve();
  progressState = all;
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(all));
  } catch {
    /* 무시 */
  }
  return queueStateWrite(() => putKv('progress', all));
}

export function readLastChapterId() {
  if (lastChapterIdState) return lastChapterIdState;
  try {
    lastChapterIdState = localStorage.getItem(LAST_CHAPTER_KEY) || null;
    return lastChapterIdState;
  } catch {
    return lastChapterIdState;
  }
}

export function saveLastChapterId(id) {
  if (!id) return;
  lastChapterIdState = id;
  try {
    localStorage.setItem(LAST_CHAPTER_KEY, id);
  } catch {
    /* 무시 */
  }
  return queueStateWrite(() => putKv('lastChapterId', id));
}

export function readRecentChapters() {
  try {
    const raw = localStorage.getItem(RECENT_CHAPTERS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return parsed.filter((c) => !c.isDemo && !c.id?.startsWith('demo-'));
  } catch {
    return [];
  }
}

/** migration은 손실을 숨기면 안 된다. 접근/JSON/type 오류를 호출자에게 전파한다. */
export function readRecentChaptersForMigration() {
  const raw = localStorage.getItem(RECENT_CHAPTERS_KEY);
  if (raw == null) return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new TypeError('legacy recent chapters가 배열이 아닙니다.');
  return parsed.filter((c) => c && !c.isDemo && !c.id?.startsWith('demo-'));
}

export function saveRecentChapters(chapters) {
  try {
    // 최근 수집 및 열람한 챕터 최대 30개 보관 (데모 제외)
    const filtered = (chapters || [])
      .filter((c) => !c.isDemo && !c.id?.startsWith('demo-'))
      .slice(0, 30)
      .map((c) => ({
        id: c.id,
        title: c.title,
        label: c.label,
        pages: c.pages,
        coverUrl: c.coverUrl || null,
        sourceUrl: c.sourceUrl || null,
        prevUrl: c.prevUrl || null,
        nextUrl: c.nextUrl || null,
        kind: c.kind || 'comic',
        type: c.type || null,
        episodeNumber: c.episodeNumber || null,
        episodeTitle: c.episodeTitle || null,
        savedAt: c.savedAt || Date.now(),
      }));
    try {
      localStorage.setItem(RECENT_CHAPTERS_KEY, JSON.stringify(filtered));
    } catch {
      // 용량 초과 시 줄여서 재시도
      const reduced = filtered.slice(0, 10);
      try {
        localStorage.setItem(RECENT_CHAPTERS_KEY, JSON.stringify(reduced));
      } catch {
        // 그래도 안 되면 포기
        localStorage.removeItem(RECENT_CHAPTERS_KEY);
      }
    }

  } catch {
    /* 무시 */
  }
}

function localValue(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function setLocalValue(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* IndexedDB가 복구 원본이므로 localStorage 실패는 치명적이지 않다. */
  }
}

function parsedObject(raw) {
  if (raw == null) return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * IndexedDB kv 가 복구 원본이다. localStorage 는 kv 가 없을 때만 쓴다.
 *
 * 왜 뒤집었나 (2026-09-10 태블릿 실측): 앱 프로세스가 죽은 뒤 다시 켜면 localStorage 가
 * 한 달 전 스냅샷(8월 11일 회차)으로 돌아와 있었다 — WebView 가 디스크에 쓰지 못한 채
 * 메모리에서만 살았던 것. 같은 순간 IndexedDB 는 그날 읽은 화까지 다 갖고 있었다.
 * 그동안 "새로고침하면 처음부터" 로 보였던 게 이것이다. 두 값은 항상 같은 순서로
 * 쓰이므로(localStorage → kv) kv 가 있으면 그게 최신이거나 같다.
 */
export async function restoreStateFromKv(state) {
  const [kvSettings, kvProgress, kvLastChapterId, kvOffsets] = await Promise.all([
    getKv('settings'),
    getKv('progress'),
    getKv('lastChapterId'),
    getKv('stripOffset'),
  ]);
  if (kvOffsets && typeof kvOffsets === 'object') offsetState = { ...kvOffsets };

  const localSettings = parsedObject(localValue(SETTINGS_KEY));
  if (kvSettings && typeof kvSettings === 'object') {
    state.settings = { ...defaultSettings, ...kvSettings };
    setLocalValue(SETTINGS_KEY, JSON.stringify(kvSettings));
  } else if (localSettings) {
    // mode 도 그대로 복구한다 — 예전엔 여기서 지워서 앱을 켤 때마다 auto 로 풀렸다
    state.settings = { ...defaultSettings, ...localSettings };
    await putKv('settings', localSettings);
  } else {
    const settings = { ...state.settings };
    setLocalValue(SETTINGS_KEY, JSON.stringify(settings));
    await putKv('settings', settings);
  }

  const localProgress = parsedObject(localValue(PROGRESS_KEY));
  if (kvProgress && typeof kvProgress === 'object') {
    progressState = { ...kvProgress };
    setLocalValue(PROGRESS_KEY, JSON.stringify(kvProgress));
  } else if (localProgress) {
    progressState = localProgress;
    await putKv('progress', localProgress);
  } else {
    progressState = {};
    setLocalValue(PROGRESS_KEY, '{}');
    await putKv('progress', {});
  }

  const localLastChapterId = localValue(LAST_CHAPTER_KEY);
  if (typeof kvLastChapterId === 'string' && kvLastChapterId) {
    lastChapterIdState = kvLastChapterId;
    setLocalValue(LAST_CHAPTER_KEY, kvLastChapterId);
  } else if (localLastChapterId) {
    lastChapterIdState = localLastChapterId;
    await putKv('lastChapterId', localLastChapterId);
  } else {
    lastChapterIdState = null;
  }
}

export function createInitialState() {
  return {
    /** @type {Chapter[]} */
    chapters: [],
    currentId: null,
    currentShelfTab: 'comic',
    isShelfEditMode: false,
    settings: loadSettings(),
    chromeVisible: true,
    saved: new Map(),
    objectUrls: [],
  };
}
