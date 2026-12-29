import { UrlHarvester } from './src/urlHarvester.js';
import {
  isAnilifeUrl,
  parseAnilifePage,
  parseAnilifeTvEpisodeUrl,
  parseAnilifeWatchId,
} from './src/collect/anilifeCollector.js';
import { buildAnilifePlayback, decryptAnilifeMedia } from './src/collect/anilifeMedia.js';
import { AnimePlayer } from './src/ui/animePlayer.js';
import { createScrubPreview } from './src/ui/scrubPreview.js';
import { createAutoScroll } from './src/ui/autoScroll.js';
import { addBookmark, loadBookmarks, makeThumb, saveBookmarks } from './src/bookmarks.js';
import { ReaderEngine } from './src/readerEngine.js';
import {
  findChapter,
  hasAdjacent as canGoAdjacent,
  resolveAdjacent,
  findAdjacentPrefetch,
  isSameSeries,
  upsertChapter,
} from './src/core/chapterNav.js';
import { chapterStatus, seriesProgress } from './src/core/shelfProgress.js';
import { groupChaptersBySeries, parseSeriesAndEpisode } from './src/core/series.js';
import { updateChapterDomain } from './src/core/linkManager.js';
import { tapZone } from './src/core/layout.js';
import { openInChrome, webUrl } from './src/platform/openExternal.js';
import { openEpisodePlayer } from './src/platform/episodePlayer.js';
import { rememberTvEpisode } from './src/core/tvShelf.js';
import { preloadChapterImages } from './src/core/cacheManager.js';
import * as library from './src/library.js';
import {
  deleteCatalogItems,
  getKv,
  putKv,
  listCatalogItems,
  mergeLegacyCatalog,
  putCatalogItem,
  putCatalogItems,
  writeMigrationV1,
} from './src/catalogStore.js';
import {
  isNativeApp,
  fetchAnilifeMediaEnvelope,
  fetchAnilifeStreamResource,
  fetchPageDocument,
  resolvePageImageUrl,
  fetchPageImage,
  fetchTvWork,
} from './src/platform/nativeHttp.js';
import {
  confirmBundleReady,
  finishStartupAndApplyUpdate,
  getCurrentBundleId,
} from './src/platform/liveUpdate.js';
import { loadDeviceKey, registerDevice } from './src/platform/deviceKey.js';
import { createImageWarmup } from './src/platform/imageWarmup.js';
import { APP_VERSION, BUILD_TIME } from './src/version.js';
import {
  createInitialState,
  saveSettings as persistSettings,
  saveProgress as persistProgress,
  readProgress,
  saveLastChapterId,
  readLastChapterId,
  saveRecentChapters,
  readRecentChaptersForMigration,
  restoreStateFromKv,
  forgetProgress,
  queueStateWrite,
  flushStateWrites,
  readStripOffset,
  saveStripOffset,
  CHROME_IDLE_MS,
} from './src/state.js';

/* ==================================================================== */
/* 상태                                                                  */
/* ==================================================================== */

const state = createInitialState();

function catalogItem(item, touch = false) {
  const now = Date.now();
  return {
    ...item,
    kind: item.kind || 'comic',
    pages: item.pages || [],
    coverUrl: item.coverUrl || null,
    sourceUrl: item.sourceUrl || null,
    prevUrl: item.prevUrl || null,
    nextUrl: item.nextUrl || null,
    savedAt: item.savedAt || now,
    updatedAt: touch ? now : (item.updatedAt || item.savedAt || now),
  };
}

function persistCatalogItem(item) {
  if (!item?.id) return Promise.resolve();
  return queueStateWrite(() => putCatalogItem(catalogItem(item, true)));
}

function persistCatalogItems(items) {
  const records = items
    .filter((item) => item?.id)
    .map((item) => catalogItem(item, true));
  return records.length > 0
    ? queueStateWrite(() => putCatalogItems(records))
    : Promise.resolve();
}

// 9494f8b 리팩토링 때 실수로 지워졌던 선언들 — 없으면 strict mode에서
// initEngine()의 `engine = ...` 대입이 ReferenceError로 부팅을 즉사시킨다.
// APK 의 loggingBehavior=production 은 "항상 로그" 다 — 네이티브 호출마다 요청·응답 전문을
// console.dir 로 찍는다 (이미지 base64 본문 포함). 콘솔 버퍼가 수십 MB 로 부풀어 태블릿이 느려진다.
// 브릿지 로그만 끈다. APK 를 다시 빌드할 때 capacitor.config.json 도 'none' 으로 바꿀 것.
if (window.Capacitor) {
  window.Capacitor.isLoggingEnabled = false;
  window.Capacitor.DEBUG = false;
}

let engine = null;
let chromeTimer = null;
let toastTimer = null;
let nextChapterPrefetch = null;
let bingeEnabled = false;
let bingeGeneration = 0;
let bingeTailId = null;
let bingePromise = null;
let chapterNavigationBusy = false;
let animePlayer = null;
let animePlaySequence = 0;
/** 다음 화 첫 컷 미리 받기 (한 장·두 장 모드 화 경계의 로딩을 없앤다) */
const imageWarmup = createImageWarmup(resolvePageImageUrl);
/** 이 화까지 남은 장수가 이 이하면 다음 화 첫 컷을 받아둔다 */
const WARM_NEXT_WITHIN_PAGES = 6;
const WARM_NEXT_PAGE_COUNT = 4;
let warmedForChapterId = null;
/** 서재에서 지울 때마다 오른다. 그 전에 시작한 미리 받기 결과는 버린다 */
let catalogEpoch = 0;
/** 서재에서 열어둔 작품 (null = 책장). 편집·삭제 뒤 다시 그려도 같은 화면에 머문다 */
let shelfSeries = null;

function saveSettings() {
  persistSettings(state.settings);
}

function saveProgress(chapterId, pageNumber) {
  persistProgress(chapterId, pageNumber);
}

/* ==================================================================== */
/* DOM                                                                   */
/* ==================================================================== */

const $ = (id) => document.getElementById(id);

const el = {
  viewport: $('manga-container'),
  chrome: $('chrome'),
  title: $('manga-title'),
  chapter: $('chapter-badge'),
  indicator: $('page-indicator'),
  slider: $('page-slider'),
  sliderPreview: $('slider-preview'),
  sliderPreviewImg: $('slider-preview-img'),
  sliderPreviewNum: $('slider-preview-num'),
  toast: $('toast'),
  busy: $('busy'),
  busyText: $('busy-text'),

  tapLeft: $('tap-left'),
  tapCenter: $('tap-center'),
  tapRight: $('tap-right'),

  btnEpList: $('btn-ep-list'),
  btnImport: $('btn-import'),
  btnReload: $('btn-reload'),
  btnSettings: $('btn-settings'),
  btnChrome: $('btn-chrome'),

  btnPrevEp: $('btn-prev-ep'),
  btnNextEp: $('btn-next-ep'),
  btnPrevPage: $('btn-prev-page'),
  btnNextPage: $('btn-next-page'),
  btnAutoplay: $('btn-autoplay'),
  autoplayLabel: $('autoplay-label'),
  btnZoomReset: $('btn-zoom-reset'),
  btnFullscreen: $('btn-fullscreen'),
  btnMore: $('btn-more'),
  btnAutoScroll: $('btn-auto-scroll'),
  btnBookmark: $('btn-bookmark'),
  btnPairShift: $('btn-pair-shift'),
  autoBar: $('auto-bar'),
  btnMoreSave1: $('btn-more-save1'),
  btnMoreSave10: $('btn-more-save10'),
  btnLibBack: $('btn-lib-back'),
  btnLibImport: $('btn-lib-import'),
  btnLibSettings: $('btn-lib-settings'),
  libScroll: $('lib-scroll'),
  seriesTools: $('series-tools'),

  modalImport: $('modal-import'),
  modalEpisodes: $('modal-episodes'),
  modalSettings: $('modal-settings'),
  modalLinkManage: $('modal-link-manage'),
  modalMore: $('modal-more'),

  epList: $('episode-list'),
  btnShelfEdit: $('btn-shelf-edit'),
  tabComicShelf: $('tab-comic-shelf'),
  tabAnimeShelf: $('tab-anime-shelf'),
  libUsage: $('lib-usage'),
  btnManageLinks: $('btn-manage-links'),
  btnApplyLinkFix: $('btn-apply-link-fix'),
  oldDomainInput: $('old-domain-input'),
  newDomainInput: $('new-domain-input'),
  btnSave1: $('btn-save-1'),
  btnSave10: $('btn-save-10'),
  rawInput: $('raw-input'),
  btnSubmitUrl: $('btn-submit-url'),

  dropZone: $('drop-zone'),
  fileInput: $('file-input'),

  modeGroup: $('mode-group'),
  paperGroup: $('paper-group'),
  dirGroup: $('dir-group'),
  cropGroup: $('crop-group'),
  skipGroup: $('skip-group'),
  brightness: $('filter-brightness'),
  brightnessOut: $('brightness-out'),
  transition: $('setting-transition'),
};

/* ==================================================================== */
/* 알림 · 로딩                                                           */
/* ==================================================================== */

/** 작품이 다르다고 멈춘 이동. 판정이 틀렸을 때를 위해 그대로 여는 길을 둔다 */
function toastSeriesJump(err) {
  toast(err.message, {
    error: true,
    duration: 20000,
    action: {
      label: '그래도 다음 화 열기',
      run: async () => {
        const chapter = await storeHarvestedChapter(err.harvested, 'import');
        await openChapter(chapter.id, 1);
      },
    },
  });
}

function toast(text, { error = false, duration, action } = {}) {
  clearTimeout(toastTimer);
  el.toast.textContent = text;
  el.toast.classList.toggle('has-action', !!action);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn toast-action';
    button.textContent = action.label;
    button.addEventListener('click', () => {
      el.toast.classList.remove('show', 'has-action');
      action.run();
    });
    el.toast.append(button);
  }
  el.toast.classList.toggle('is-error', error);
  el.toast.classList.add('show');
  toastTimer = setTimeout(
    () => el.toast.classList.remove('show'),
    duration ?? (error ? 7000 : 2600)
  );
}

function setBusy(on, text = '불러오는 중…') {
  el.busyText.textContent = text;
  el.busy.hidden = !on;
}

/* ==================================================================== */
/* 챕터                                                                  */
/* ==================================================================== */

/* 목록 탐색 판단은 core/chapterNav 에 있다 (순수 함수라 테스트된다) */
function currentChapter() {
  return findChapter(state.chapters, state.currentId);
}

/** 지금 화면에 보이는 화의 원본 주소. 정주행 중엔 처음 연 화와 다를 수 있다 */
function visibleSourceUrl() {
  const id = engine?.getPageInfo().chapterId || state.currentId;
  return findChapter(state.chapters, id)?.sourceUrl;
}

const isLocalFile = (chapter) => !!chapter?.pages?.[0]?.url?.startsWith('local:');

/** 예전 버전이 blob 주소만 남긴 파일 화. 바이트가 없어 열 수 없다 (목록에서 지우지는 않는다) */
let deadImports = new Set();

function isAnimeItem(item) {
  return item?.kind === 'anime' || item?.type === 'anime';
}

function initAnimePlayer() {
  if (animePlayer) return animePlayer;
  const move = (target) => playAnimeEpisode(target.id);
  animePlayer = new AnimePlayer({
    loadResource: isNativeApp() ? fetchAnilifeStreamResource : null,
    onPrev: move,
    onNext: move,
    onClose: () => {
      animePlaySequence++;
      setBusy(false);
      state.currentShelfTab = 'anime';
      renderEpisodeList();
      openModal(el.modalEpisodes);
    },
    onError: (error) => toast(error.message, { error: true, duration: 10000 }),
  });
  return animePlayer;
}

async function playAnimeEpisode(id) {
  const sequence = ++animePlaySequence;
  const isCurrentRequest = () => sequence === animePlaySequence;
  try {
    setBusy(true, '영상 주소 준비 중…');
    const response = await fetchAnilifeMediaEnvelope(id);
    if (!isCurrentRequest()) return;
    if (!response.ok) throw new Error(`애니 재생 정보를 받지 못했습니다 (${response.status}).`);
    const rawMedia = await response.text();
    if (!isCurrentRequest()) return;
    const playback = buildAnilifePlayback(await decryptAnilifeMedia(rawMedia), id);
    if (!isCurrentRequest()) return;
    const item = catalogItem({
      id: `anime-${id}`,
      kind: 'anime',
      type: 'anime',
      title: `${playback.seriesTitle} ${playback.episodeNumber}화`,
      label: `${playback.episodeNumber}화`,
      episodeNumber: playback.episodeNumber,
      episodeTitle: playback.episodeTitle,
      coverUrl: playback.posterUrl || null,
      sourceUrl: playback.sourceUrl,
      pages: [],
    }, true);
    await persistCatalogItem(item);
    if (!isCurrentRequest()) return;
    state.chapters = [item, ...state.chapters.filter((chapter) => chapter.id !== item.id)];
    saveRecentChapters(state.chapters);
    closeAllModals();
    hideChrome();
    initAnimePlayer().load(playback);
  } catch (error) {
    if (isCurrentRequest()) {
      toast(`애니 재생 실패: ${error.message}`, { error: true, duration: 10000 });
    }
  } finally {
    if (isCurrentRequest()) setBusy(false);
  }
}

/** 회차 저장분을 맨 앞에 넣고 열린 서재를 다시 그린다 */
async function saveTvItems(items) {
  const records = items.map((item) => catalogItem(item, true));
  const ids = new Set(records.map((item) => item.id));
  state.chapters = [...records, ...state.chapters.filter((chapter) => !ids.has(chapter.id))];
  saveRecentChapters(state.chapters);
  if (el.modalEpisodes.classList.contains('is-open')) renderEpisodeList();
  await persistCatalogItems(records);
}

/** 앱 안 영상 화면을 열고 서재에 남긴다. 저장과 제목·표지는 영상을 기다리게 하지 않는다. 열었으면 true */
async function openTvEpisode(url, { resume = false } = {}) {
  if (!isNativeApp()) {
    toast('애니 회차 영상은 태블릿 앱에서만 볼 수 있어요.', { error: true });
    return false;
  }
  try {
    await openEpisodePlayer(url, { autoSkip: state.settings.autoSkip !== 'off', resume });
  } catch (error) {
    toast(error.message, { error: true, duration: 10000 });
    return false;
  }
  rememberTvEpisode(url, { list: () => state.chapters, save: saveTvItems, fetchWork: fetchTvWork })
    .catch(() => toast('서재에 저장하지 못했습니다.', { error: true }));
  return true;
}

function openAnimeEpisode(item, options) {
  if (parseAnilifeTvEpisodeUrl(item.sourceUrl)) {
    openTvEpisode(item.sourceUrl, options);
    return;
  }
  const id = isAnimeItem(item) ? parseAnilifeWatchId(item.sourceUrl) : null;
  if (!id) {
    toast('애니 재생 주소가 올바르지 않습니다.', { error: true });
    return;
  }
  playAnimeEpisode(id);
}

function openCatalogItem(item) {
  if (isAnimeItem(item)) openAnimeEpisode(item);
  else openChapter(item.id);
}

/** 불러온 게 없을 때. 빈 컷 프레임을 그리면 고장으로 보이니 아예 안 그린다 */
function showEmptyState() {
  leaveChapter();
  state.currentId = null;
  nextChapterPrefetch = null;
  engine?.clear();
  revokeObjectUrls();
  document.getElementById('app').classList.add('is-empty');

  el.title.textContent = '만화 뷰어';
  el.chapter.textContent = '';
  el.indicator.textContent = '– / –';
  el.slider.max = '1';
  el.slider.value = '1';
  el.slider.disabled = true;

  [el.btnPrevPage, el.btnNextPage, el.btnPrevEp, el.btnNextEp, el.btnAutoplay].forEach((b) => {
    b.disabled = true;
  });
}

/** 앞 챕터가 쓰던 blob 주소를 놓아준다 */
function revokeObjectUrls() {
  state.objectUrls.forEach((u) => URL.revokeObjectURL(u));
  state.objectUrls = [];
}

/**
 * 챕터를 연다.
 *
 * 서재에 저장돼 있으면 이미지 바이트를 꺼내 blob 주소로 갈아끼운다. 그래야
 * 프록시(=맥북 서버)가 죽어 있어도 읽힌다. 태블릿 단독 사용의 핵심 지점이 여기다.
 * 한 장이라도 빠진 부분 저장이면 resolveOffline 이 null 을 주고 온라인 경로를 쓴다.
 */
let openToken = 0;
let scrubPreview = null;
let autoScroll = null;
let bookmarks = [];
/** 작품별 두 장 짝 맞춤: { 작품 제목: 1 } */
let pairShifts = {};
const PAIR_SHIFT_KEY = 'pairShift.v1';

/** 위쪽 제목 옆 화 표시. 주소로 연 화의 기본 이름 "불러옴" 은 알려주는 게 없고 제목 자리만 먹는다 */
function chapterBadge(label) {
  return label && label !== '불러옴' ? label : '';
}

/** 다른 화로 넘어갈 때 앞 화에 딸린 것을 치운다: 막대 미리보기, 버튼이 달린 알림 */
function leaveChapter() {
  scrubPreview?.end();
  autoScroll?.stop();
  if (el.toast.classList.contains('has-action')) {
    clearTimeout(toastTimer);
    el.toast.classList.remove('show', 'has-action');
  }
}

async function openChapter(chapterId, pageNumber, offset) {
  if (deadImports.has(chapterId)) {
    toast('예전에 직접 넣은 파일은 남아 있지 않습니다. 파일을 다시 열어 주세요.', { error: true });
    return;
  }
  const chapter = state.chapters.find((c) => c.id === chapterId);
  if (!chapter) return;

  /**
   * 서재 조회에 await 가 있어서 두 화를 연달아 누르면 호출이 겹친다.
   * 늦게 시작한 쪽이 먼저 시작한 쪽의 blob 주소를 놓아버리면 빈 컷이 되고,
   * 그건 "고장난 앱"으로 보인다. 마지막 호출만 화면을 만지게 한다.
   */
  const token = ++openToken;

  /**
   * 엔진에 넘길 판. chapter.pages 는 절대 덮지 않는다 — 그 주소가 서재의 키다.
   * blob 주소로 갈아끼워 저장해버리면 두 번째로 열 때 조회가 빗나간다.
   */
  let offline = null;

  // 로컬 파일·데이터 URL 은 프록시를 안 타므로 서재를 볼 필요가 없다
  const proxied = (chapter.pages || []).some((p) => p.url?.startsWith('/api/'));
  if (isLocalFile(chapter) || (proxied && state.saved.has(chapter.id))) {
    try {
      offline = await library.resolveOffline(chapter);
    } catch (err) {
      console.warn('[서재] 저장된 이미지를 꺼내지 못했습니다', err);
    }
  }

  // 기다리는 동안 다른 화를 눌렀으면 이 호출은 물러난다. 자기가 만든 주소만 치운다
  if (token !== openToken) {
    offline?.forEach((u) => URL.revokeObjectURL(u));
    return;
  }

  // 이긴 호출만 화면 상태를 만진다. 앞 챕터 주소를 놓아주는 것도 여기서
  leaveChapter();
  revokeObjectUrls();
  let forEngine = chapter;
  if (offline) {
    state.objectUrls = offline;
    forEngine = { ...chapter, pages: offline.map((url, i) => ({ ...chapter.pages[i], url })) };
  }

  document.getElementById('app').classList.remove('is-empty');
  el.slider.disabled = false;
  [el.btnPrevPage, el.btnNextPage, el.btnAutoplay].forEach((b) => {
    b.disabled = false;
  });

  state.currentId = chapter.id;
  saveLastChapterId(chapter.id);
  saveRecentChapters(state.chapters);

  el.title.textContent = chapter.title || '만화 뷰어';
  el.chapter.textContent = chapterBadge(chapter.label);

  // currentId 를 먼저 세운 뒤에 판정해야 hasAdjacent 가 올바른 위치를 본다
  el.btnPrevEp.disabled = !hasAdjacent(-1);
  el.btnNextEp.disabled = !hasAdjacent(1);

  const startAt = pageNumber ?? readProgress()[chapter.id] ?? 1;
  bingeGeneration++;
  bingePromise = null;
  bingeTailId = chapter.id;
  // 다음 화 미리 받기를 먼저 건다. loadChapter 가 동기적으로 onPageChange 를 부르고 정주행이
  // 그 안에서 미리 받기를 찾는다 — 뒤에 걸면 같은 화를 두 번 수집하고 한쪽이 거절당한다.
  prefetchNextChapter(chapter);
  warmedForChapterId = null; // 다시 연 화도 끝 근처에서 다음 화를 다시 받아둔다
  engine.pairShift = pairShifts[currentSeriesTitle()] ? 1 : 0; // loadChapter 가 바로 그린다
  // 화를 넘겨 여는 것(pageNumber 지정)은 그 장 맨 위부터
  engine.loadChapter(forEngine, startAt, offset ?? (pageNumber == null ? readStripOffset(chapter.id, startAt) : 0));
  preloadBrowserImages(forEngine);
  if (bingeEnabled) ensureBingeAhead();
}

/**
 * 웹판 전용 이미지 예열. APK 는 컷을 네이티브 HTTP 로 받으므로 `/api/proxy-image`
 * 주소를 <img> 로 부르면 받아줄 서버가 없어 헛요청만 된다 — 그쪽은 imageWarmup 이 맡는다.
 */
function preloadBrowserImages(chapter) {
  if (!isNativeApp()) preloadChapterImages(chapter);
}

/** 다음 화 HTML/컷 목록만 조용히 미리 수집하여 다음 화 전환 속도를 극대화한다. */
function prefetchNextChapter(chapter) {
  if (!chapter?.nextUrl) {
    nextChapterPrefetch = null;
    return;
  }
  if (
    nextChapterPrefetch?.sourceId === chapter.id &&
    nextChapterPrefetch.url === chapter.nextUrl
  ) return;

  // 받는 사이에 서재에서 지웠으면 결과를 버린다 — 지운 작품이 미리 받기로 되살아나면 안 된다
  const epoch = catalogEpoch;
  const promise = UrlHarvester.fetchFromUrl(chapter.nextUrl, { silentRenderedFallback: true })
    .then((harvested) => harvested?.pages?.length && epoch === catalogEpoch
      ? storeHarvestedChapter(harvested, 'prefetch', chapter)
      : null)
    .then((stored) => {
      // 컷 목록이 늦게 왔는데 이미 화 끝 근처면 지금 첫 컷을 받는다
      const info = engine?.getPageInfo();
      if (stored && info?.chapterId === chapter.id && warmedForChapterId === chapter.id) {
        warmedForChapterId = null;
        warmNextChapter(chapter.id, info);
      }
      return stored;
    })
    .catch((err) => {
      console.debug('[다음 화 미리 받기] 클릭할 때 다시 시도합니다.', err.message);
      return null;
    });
  nextChapterPrefetch = { sourceId: chapter.id, url: chapter.nextUrl, promise };
}

/**
 * 화 끝이 가까우면 다음 화 첫 컷을 미리 받는다.
 *
 * 컷 목록(미리 받기)만으로는 부족하다 — 한 장·두 장 모드는 다음 화를 새로 열 때 첫 컷을
 * 그제서야 네이티브로 받아서 화 경계마다 로딩이 보였다. 세로 스크롤 정주행은 다음 화를
 * 아래에 붙여 미리 받으므로 원래 매끄러웠다. 담아둔 화는 바이트가 기기에 있어 건너뛴다.
 */
async function warmNextChapter(ownerId, info) {
  if (!ownerId || info.totalPages - info.currentPageNum > WARM_NEXT_WITHIN_PAGES) return;
  if (warmedForChapterId === ownerId) return;
  warmedForChapterId = ownerId;

  const move = resolveAdjacent(state.chapters, ownerId, 1);
  let next = move.kind === 'open' ? move.chapter : null;
  if (move.kind === 'fetch') {
    const prepared = findAdjacentPrefetch(nextChapterPrefetch, ownerId, 1, move.url);
    next = prepared ? await prepared.catch(() => null) : null;
  }
  // 기다리는 사이 다른 화로 옮겼으면 이 예측은 버린다
  if (!next?.pages?.length || warmedForChapterId !== ownerId || isAnimeItem(next)) return;
  if (state.saved.has(next.id)) return;
  imageWarmup.warm(next.pages.slice(0, WARM_NEXT_PAGE_COUNT));
}

/**
 * 사이트가 알려준 전 회차 목록. 작품 이름으로 찾는다.
 *
 * 일부러 저장하지 않는다. 두 가지 이유가 있다:
 *  1. 새 화를 불러오려면 어차피 네트워크가 필요하다 — 온라인이면 같은 작품의
 *     아무 화를 열 때 목록이 공짜로 다시 채워진다.
 *  2. 챕터 레코드에 실으면 `saveRecentChapters` 의 필드 화이트리스트에서
 *     조용히 사라지고(v1.5.x 가 물린 함정), 회차 수백 개가 챕터마다 중복돼
 *     localStorage 용량을 넘긴다.
 */
const seriesEpisodeLinks = new Map();

function rememberEpisodeLinks(harvested, chapter) {
  const links = harvested?.episodeLinks;
  if (!Array.isArray(links) || links.length === 0) return;
  const { seriesTitle } = parseSeriesAndEpisode(chapter.title || '');
  seriesEpisodeLinks.set(seriesTitle, links);
}

/** 회차 목록에서 아직 안 불러온 화를 눌렀을 때 */
async function loadEpisodeUrl(url) {
  try {
    setBusy(true, '회차 불러오는 중…');
    const harvested = await UrlHarvester.fetchFromUrl(url);
    await addChapter(harvested, 'import');
    toast(`${harvested.pages.length}장 불러왔습니다.`);
  } catch (err) {
    toast(err.message + formatDiagnosis(err.diagnosis), { error: true, duration: 20000 });
  } finally {
    setBusy(false);
  }
}

/**
 * 지금 보는 화를 원본 주소에서 통째로 다시 수집한다.
 *
 * 왜 필요한가: 뉴토키류는 컷 주소에 서명이 붙어 시간이 지나면 만료된다.
 * 만료된 화는 컷이 군데군데 안 뜨는데, 저장된 주소로는 복구가 안 된다 —
 * 원본 페이지에서 새 서명 주소를 받아와야 한다. 읽던 페이지는 유지한다.
 */
/**
 * 컷이 계속 실패하면 스스로 원본에서 다시 수집한다.
 *
 * 왜 필요한가: 컷 주소에는 서명이 붙어 시간이 지나면 만료된다. 앱을 껐다 켜면
 * WebView 캐시도 비어 있어 담아두지 않은 화는 전부 "이미지 실패 · 다시 시도" 로 뜬다.
 * 그 버튼은 같은 만료 주소를 다시 요청하므로 눌러도 안 된다 — 새 서명을 받아야 한다.
 *
 * 서재에 담아둔 화는 이 길로 오지 않는다 (바이트가 기기에 있어 실패하지 않는다).
 */
const imageFailures = new Map();
const autoReloaded = new Set();
const IMAGE_FAILURES_BEFORE_RELOAD = 3;

function autoReloadChapter(chapterId) {
  if (autoReloaded.has(chapterId) || chapterNavigationBusy) return;
  const chapter = state.chapters.find((c) => c.id === chapterId);
  if (!chapter?.sourceUrl) return; // 로컬 파일·데모는 되받을 원본이 없다
  autoReloaded.add(chapterId); // 한 화에 한 번만 — 실패가 네트워크 탓이면 반복해도 같다
  toast('컷 주소가 만료된 것 같습니다. 원본에서 다시 받아옵니다…');
  // 사용자가 부른 게 아니므로 무음으로 — 관문을 만나도 수집 화면이 갑자기 덮으면 안 된다
  reloadCurrentChapter({ silent: true }).catch((err) => console.warn('[자동 재수집] 실패', err));
}

async function reloadCurrentChapter({ silent = false } = {}) {
  const chapter = state.chapters.find((c) => c.id === state.currentId);
  if (!chapter) {
    toast('열려 있는 화가 없습니다.', { error: true });
    return;
  }
  if (!chapter.sourceUrl) {
    toast('원본 주소가 없는 화라 다시 수집할 수 없습니다 (로컬 파일 등).', { error: true });
    return;
  }

  const keepPage = engine?.getPageInfo()?.currentPageNum ?? 1;
  const keepOffset = engine?.getStripOffset() ?? 0;
  try {
    setBusy(true, '이 화를 다시 수집하는 중…');
    const harvested = await UrlHarvester.fetchFromUrl(chapter.sourceUrl, {
      silentRenderedFallback: silent,
    });
    const { chapters, chapter: updated } = upsertChapter(state.chapters, harvested, `reload-${Date.now()}`);
    state.chapters = chapters;
    rememberEpisodeLinks(harvested, updated);
    saveRecentChapters(chapters);
    await persistCatalogItem(updated);
    await openChapter(updated.id, Math.min(keepPage, harvested.pages.length), keepOffset);
    toast(`이미지 ${harvested.pages.length}장을 새로 받아왔습니다.`);
  } catch (err) {
    toast(err.message + formatDiagnosis(err.diagnosis), { error: true, duration: 20000 });
  } finally {
    setBusy(false);
  }
}

/**
 * 새로 수집한 챕터를 목록 맨 앞에 넣고 바로 연다.
 * 같은 출처를 다시 불러오면 새로 만들지 않고 갱신한다.
 *
 * `from` 은 "이 화에서 인접 이동으로 왔다" 는 뜻이다. 인접 이동 경로
 * (다음/이전 화 버튼·미리 받기·정주행)만 넘기고, 주소 붙여넣기나 회차 목록
 * 클릭은 넘기지 않는다 — 그쪽은 다른 작품을 여는 게 정상이다.
 */
async function storeHarvestedChapter(harvested, idPrefix, from = null) {
  /**
   * 인접 화 주소가 다른 작품으로 이어지면 열지도, 저장하지도 않는다.
   * 실측: `?toon=10&num=7`(등대지기 2 : 푸른항로 7화) 의 다음화 링크를 못 읽어
   * 주소 추측으로 내려갔고, toon(작품 id)이 11 로 올라가 수박대장 6화가
   * "다음 화"로 열렸다. 조용히 다른 작품을 보여주는 게 최악이다.
   */
  if (from && !isSameSeries(harvested?.title, from.title, harvested?.targetUrl, from.sourceUrl)) {
    const other = parseSeriesAndEpisode(harvested?.title || '').seriesTitle;
    const err = new Error(
      `사이트가 준 인접 화 링크가 다른 작품("${other}")으로 이어집니다.\n`
      + '같은 만화가 맞으면 아래 버튼을 눌러 주세요.'
    );
    err.seriesJump = true; // 정주행은 이 실패만 사용자에게 알린다
    err.harvested = harvested;
    throw err;
  }

  const { chapters, chapter } = upsertChapter(
    state.chapters,
    harvested,
    `${idPrefix}-${Date.now()}`
  );
  state.chapters = chapters;
  rememberEpisodeLinks(harvested, chapter);
  saveRecentChapters(chapters);
  await persistCatalogItem(chapter);
  return chapter;
}

async function addChapter(harvested, idPrefix, from = null) {
  const chapter = await storeHarvestedChapter(harvested, idPrefix, from);

  // 보기 모드는 건드리지 않는다. 한 번 고른 모드는 다시 바꾸기 전까지 유지된다
  // (고른 적 없으면 기본값 auto 라 화마다 자동 판정을 받는다).
  // 이전·다음 화 이동(from)은 처음부터, 주소나 목록으로 다시 불러온 화는 읽던 곳부터
  await openChapter(chapter.id, from ? 1 : undefined);
  return chapter;
}

function updateBingeButton() {
  el.btnAutoplay.classList.toggle('is-active', bingeEnabled);
  document.getElementById('app').classList.toggle('is-binge', bingeEnabled);
  el.btnAutoplay.setAttribute('aria-pressed', String(bingeEnabled));
  el.autoplayLabel.textContent = bingeEnabled ? '정주행 끄기' : '정주행';
  el.btnAutoplay
    .querySelector('use')
    .setAttribute('href', bingeEnabled ? '#i-pause' : '#i-play');
}

/**
 * 정주행은 어느 보기 모드에서나 켤 수 있다.
 *
 * 이어지는 방식만 모드에 따라 다르다. 세로 스크롤은 다음 화를 아래에 붙여 끊김 없이
 * 잇고, 페이지 넘김은 붙일 자리가 없으니 마지막 장에서 바로 다음 화를 연다.
 * 예전엔 세로 스크롤에서만 켜졌고 모드를 바꾸면 저 혼자 꺼졌다.
 */
async function toggleBingeMode() {
  if (!bingeEnabled) {
    const info = engine?.getPageInfo();
    if (!info?.chapterId) return;

    bingeEnabled = true;
    bingeGeneration++;
    bingePromise = null;
    bingeTailId = info.chapterId;
    updateBingeButton();
    prefetchNextChapter(state.chapters.find((chapter) => chapter.id === info.chapterId));
    ensureBingeAhead();
    toast('정주행 시작');
    return;
  }

  stopBinge();
  toast('정주행 종료');
}

function stopBinge() {
  bingeEnabled = false;
  bingeGeneration++;
  bingePromise = null;
  bingeTailId = null;
  updateBingeButton();
}

async function canLoadFirstPage(chapter) {
  if (!navigator.onLine || !chapter?.pages?.[0]) return false;
  const controller = new AbortController();
  let timer;
  let resolved = null;
  const resolving = resolvePageImageUrl(chapter.pages[0]);
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, 5000);
  });
  try {
    resolved = await Promise.race([resolving, timeout]);
    if (!resolved) {
      resolving
        .then((late) => {
          if (late?.owned) URL.revokeObjectURL(late.url);
        })
        .catch(() => {});
      return false;
    }
    const response = await fetch(resolved.url, {
      cache: 'no-store',
      signal: controller.signal,
    });
    const contentType = response.headers.get('content-type')?.toLowerCase() || '';
    return response.ok && !contentType.includes('text/html');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (resolved?.owned) URL.revokeObjectURL(resolved.url);
  }
}

/**
 * 다음 화를 미리 받아 지금 화 아래에 붙인다 — 세로 스크롤 전용이다.
 *
 * 페이지 넘김에는 붙일 자리가 없다. 그 모드의 정주행은 마지막 장에서 다음 화를 여는
 * 것으로 이어지고(onEpisodeEnd), 다음 화는 openChapter 가 이미 미리 받아둔다.
 */
function ensureBingeAhead() {
  if (
    !bingeEnabled
    || !bingeTailId
    || !el.viewport.classList.contains('mode-strip')
  ) return Promise.resolve(null);
  if (bingePromise) return bingePromise;

  const generation = bingeGeneration;
  const tailId = bingeTailId;
  const task = (async () => {
    const tail = state.chapters.find((chapter) => chapter.id === tailId);
    const move = resolveAdjacent(state.chapters, tailId, 1);
    if (!tail || move.kind === 'none') return null;

    let next = move.kind === 'open' ? move.chapter : null;
    if (!next) {
      const prepared = findAdjacentPrefetch(nextChapterPrefetch, tailId, 1, move.url);
      next = prepared ? await prepared : null;
      if (!next) {
        const harvested = await UrlHarvester.fetchFromUrl(move.url, {
          silentRenderedFallback: true,
        });
        if (!harvested?.pages?.length) return null;
        if (!bingeEnabled || generation !== bingeGeneration || tailId !== bingeTailId) return null;
        next = await storeHarvestedChapter(harvested, 'binge', tail);
      }
    }

    if (!bingeEnabled || generation !== bingeGeneration || tailId !== bingeTailId) return null;

    let offline = null;
    const proxied = (next.pages || []).some((page) => page.url?.startsWith('/api/'));
    if (isLocalFile(next) || (proxied && state.saved.has(next.id) && !(await canLoadFirstPage(next)))) {
      try {
        offline = await library.resolveOffline(next);
      } catch (err) {
        console.warn('[정주행] 저장된 다음 화를 꺼내지 못했습니다', err);
      }
    }

    if (!bingeEnabled || generation !== bingeGeneration || tailId !== bingeTailId) {
      offline?.forEach((url) => URL.revokeObjectURL(url));
      return null;
    }

    const forEngine = offline
      ? { ...next, pages: offline.map((url, i) => ({ ...next.pages[i], url })) }
      : next;
    if (!engine.appendChapter(forEngine)) {
      offline?.forEach((url) => URL.revokeObjectURL(url));
      return null;
    }

    if (offline) state.objectUrls.push(...offline);
    preloadBrowserImages(forEngine);

    // Offline Blob URLs retain backing bytes until revoked. Keep one seamless
    // handoff only; normal next-episode navigation then releases prior URLs.
    if (offline) {
      stopBinge();
      toast('오프라인 정주행은 메모리 보호를 위해 다음 1화까지만 이어집니다.');
      return next;
    }

    bingeTailId = next.id;
    prefetchNextChapter(next);
    return next;
  })().catch((err) => {
    // 작품이 바뀌는 링크는 조용히 넘기면 정주행이 이유 없이 멈춘 것으로 보인다
    if (err.seriesJump && generation === bingeGeneration) toastSeriesJump(err);
    console.debug('[정주행] 다음 화는 경계에서 다시 시도합니다.', err.message);
    return null;
  });

  bingePromise = task;
  task.finally(() => {
    if (bingePromise === task) bingePromise = null;
  });
  return task;
}

function hasAdjacent(delta) {
  return canGoAdjacent(state.chapters, state.currentId, delta);
}

/**
 * 인접 화로 이동.
 * 사이트의 이전/다음 링크가 있으면 그게 진짜 인접 화다 — 서버가 받아온다.
 * 없으면 이미 불러둔 챕터 중에서 찾는다.
 */
async function goChapter(delta) {
  if (chapterNavigationBusy) return;
  chapterNavigationBusy = true;
  let busy = false;
  const startedFrom = state.currentId;
  try {
    const move = resolveAdjacent(state.chapters, state.currentId, delta);
    if (move.kind === 'none') {
      toast(delta > 0 ? '다음 화가 없습니다.' : '이전 화가 없습니다.');
      return;
    }

    if (move.kind === 'open') {
      // 다음/이전 화 버튼은 1쪽부터. 예전에 훑은 화의 저장 위치로 열리면 "다음 화가 중간부터 시작" 으로 보였다
      await openChapter(move.chapter.id, 1);
      return;
    }

    // kind === 'fetch' — 사이트가 준 인접 화 주소를 서버가 받아온다
    busy = true;
    setBusy(true, delta > 0 ? '다음 화 불러오는 중…' : '이전 화 불러오는 중…');
    const prepared = findAdjacentPrefetch(nextChapterPrefetch, state.currentId, delta, move.url);
    const prefetched = prepared ? await prepared : null;
    if (prefetched) {
      await openChapter(prefetched.id, 1);
      toast(`${prefetched.pages.length}장 불러왔습니다.`);
      return;
    }

    const from = currentChapter();
    const harvested = await UrlHarvester.fetchFromUrl(move.url);
    await addChapter(harvested, 'import', from);
    toast(`${harvested.pages.length}장 불러왔습니다.`);
  } catch (err) {
    if (err.seriesJump) {
      if (state.currentId === startedFrom) toastSeriesJump(err);
    } else toast(err.message + formatDiagnosis(err.diagnosis), { error: true, duration: 20000 });
  } finally {
    if (busy) setBusy(false);
    chapterNavigationBusy = false;
  }
}

/* ==================================================================== */
/* 서재 (오프라인 저장)                                                   */
/* ==================================================================== */

/**
 * 서재에 담기 = 이미지 바이트를 태블릿에 내려받기.
 *
 * 왜 지금 받아둬야 하나: 이미지 호스트가 Referer 를 본다(실측 403/200).
 * 브라우저는 다른 오리진의 Referer 를 위조할 수 없으므로 프록시가 필수다.
 * 담아두면 그 뒤로는 프록시가 없어도 읽힌다 — 태블릿 단독 사용의 답.
 */
async function refreshSaved() {
  try {
    const rows = await library.listChapters();
    state.saved = new Map(rows.map((r) => [r.id, r]));
  } catch (err) {
    console.warn('[서재] 목록을 읽지 못했습니다', err);
  }
}

/** 담을 수 없는 챕터(로컬 파일·붙여넣기)는 버튼을 내린다 */
function canSave(chapter) {
  return !!chapter && (chapter.pages || []).some((p) => p.url?.startsWith('/api/'));
}

async function saveOne(chapter, prefix = '') {
  await library.saveChapter(chapter, {
    onProgress: (i, total) => setBusy(true, `${prefix}${i}/${total}장 담는 중…`),
  });
  await persistCatalogItem(chapter);
}

/**
 * 지금 화부터 다음 화 방향으로 연달아 담는다.
 *
 * 회차 목록 페이지를 긁지 않는다 — 사이트마다 목록이 JS 데이터로만 있거나
 * 구조가 달라서 범용 규칙이 안 선다(네이버는 헤드리스로도 회차 링크가 2개뿐이었다).
 * 대신 이미 검증된 "다음 화 주소"를 그대로 따라간다. 번호가 매겨진 사이트면 다 된다.
 */
async function batchSave(count, from = currentChapter()) {
  let chapter = from;
  if (!canSave(chapter)) {
    toast('이 챕터는 담을 수 없습니다 (불러온 만화만 담깁니다).', { error: true });
    return;
  }

  let done = 0;
  let stopReason = null;

  try {
    for (let n = 0; n < count; n++) {
      await saveOne(chapter, `${done + 1}/${count}화 · `);
      done++;

      if (n === count - 1) break;

      if (!chapter.nextUrl) {
        stopReason = '다음 화 주소가 없어 여기서 멈췄습니다.';
        break;
      }

      setBusy(true, `${done + 1}/${count}화 불러오는 중…`);
      const harvested = await UrlHarvester.fetchFromUrl(chapter.nextUrl);
      // 다음 화 주소가 다른 작품으로 튀면(실측: toon +1) 남의 작품을 서재에 담게 된다
      if (!isSameSeries(harvested?.title, chapter.title, harvested?.targetUrl, chapter.sourceUrl)) {
        stopReason = '다음 화 링크가 다른 작품으로 이어져 여기서 멈췄습니다. 회차 목록에서 담아 주세요.';
        break;
      }
      const next = upsertChapter(state.chapters, harvested, `import-${Date.now()}-${n}`);
      state.chapters = next.chapters;
      chapter = next.chapter;
      await persistCatalogItem(chapter);
    }
  } catch (err) {
    stopReason = err.message;
  } finally {
    await refreshSaved();
    setBusy(false);
  }

  const bytes = [...state.saved.values()].reduce((sum, r) => sum + (r.bytes || 0), 0);
  const head = done > 0 ? `${done}화 담았습니다 (서재 ${library.formatBytes(bytes)}).` : '담지 못했습니다.';
  toast(stopReason ? `${head}\n${stopReason}` : head, {
    error: Boolean(stopReason) || done === 0,
    duration: stopReason ? 8000 : 3000,
  });

  if (el.modalEpisodes.classList.contains('is-open')) renderEpisodeList();
}

/* ==================================================================== */
/* 엔진                                                                  */
/* ==================================================================== */

function saveReadingOffset(info) {
  if (info?.chapterId) saveStripOffset(info.chapterId, info.currentPageNum, engine.getStripOffset());
}

function initEngine() {
  engine = new ReaderEngine({
    container: el.viewport,
    mode: state.settings.mode,
    direction: state.settings.direction,
    transitionType: state.settings.transition,
    resolvePageUrl: (page) => imageWarmup.resolve(page),
    onPositionChange: saveReadingOffset,

    onPageChange: (info) => {
      const ownerId = info.chapterId || state.currentId;
      if (ownerId && ownerId !== state.currentId) {
        scrubPreview?.end();
        const chapter = state.chapters.find((item) => item.id === ownerId);
        state.currentId = ownerId;
        el.title.textContent = info.title || chapter?.title || '만화 뷰어';
        el.chapter.textContent = chapterBadge(info.label || chapter?.label);
        el.btnPrevEp.disabled = !hasAdjacent(-1);
        el.btnNextEp.disabled = !hasAdjacent(1);
      }

      el.slider.max = String(Math.max(1, info.totalPages));
      el.slider.value = String(info.currentPageNum);
      el.indicator.textContent = `${info.currentPageNum} / ${info.totalPages}`;
      // 파일로 넣은 화는 열 원본 주소가 없다
      el.btnChrome.classList.toggle('is-hidden', !webUrl(visibleSourceUrl()));
      if (ownerId) {
        saveProgress(ownerId, info.currentPageNum);
        saveLastChapterId(ownerId);
      }

      if (bingeEnabled && ownerId === bingeTailId) ensureBingeAhead();
      warmNextChapter(ownerId, info);
    },

    onZoomChange: (zoomed) => {
      el.btnZoomReset.classList.toggle('is-hidden', !zoomed);
    },

    onImageFailure: (chapterId) => {
      if (!chapterId || chapterId !== state.currentId) return;
      const failures = (imageFailures.get(chapterId) || 0) + 1;
      imageFailures.set(chapterId, failures);
      if (failures >= IMAGE_FAILURES_BEFORE_RELOAD) autoReloadChapter(chapterId);
    },

    onEpisodeEnd: () => {
      if (bingeEnabled) {
        const move = resolveAdjacent(state.chapters, bingeTailId, 1);
        if (move.kind === 'none') {
          toast('마지막 화입니다.');
          return;
        }
        // 세로 스크롤은 아래에 붙여 잇는다. 페이지 넘김은 붙일 자리가 없으니 바로
        // 다음 화를 연다 — 안내 문구 없이 넘어가는 게 정주행이다.
        if (el.viewport.classList.contains('mode-strip')) ensureBingeAhead();
        else goChapter(1);
        return;
      }

      if (hasAdjacent(1)) {
        toast('다음 화로 이동합니다…');
        goChapter(1);
      } else {
        toast('마지막 화입니다.');
      }
    },
  });
}

/* ==================================================================== */
/* 컨트롤 바 자동 숨김                                                   */
/* ==================================================================== */

// 'is-collapsed' 를 쓴다. 'is-hidden' 은 display:none 유틸리티라서
// 그 이름을 쓰면 바가 사라지고 슬라이드 전환이 돌지 않는다.
function showChrome(autoHide = true) {
  state.chromeVisible = true;
  el.chrome.classList.remove('is-collapsed');
  clearTimeout(chromeTimer);
  if (autoHide) chromeTimer = setTimeout(hideChrome, CHROME_IDLE_MS);
}

function hideChrome() {
  scrubPreview?.end();
  state.chromeVisible = false;
  el.chrome.classList.add('is-collapsed');
  clearTimeout(chromeTimer);
}

function toggleChrome() {
  state.chromeVisible ? hideChrome() : showChrome();
}

/* ==================================================================== */
/* 모달                                                                  */
/* ==================================================================== */

function openModal(modal) {
  scrubPreview?.end();
  autoScroll?.pause();
  modal.classList.add('is-open');
  // 옆 시트는 만화를 보면서 고치는 창이라 위아래 도구를 치운다
  if (modal.classList.contains('modal-side')) hideChrome();
  else showChrome(false);
}

function closeModal(modal) {
  modal.classList.remove('is-open');
  showChrome();
}

function closeAllModals() {
  document.querySelectorAll('.modal.is-open').forEach((m) => m.classList.remove('is-open'));
}

/** 보던 화가 속한 작품 이름. 없으면 null(책장) */
function currentSeriesTitle() {
  const comics = state.chapters.filter((chapter) => !isAnimeItem(chapter));
  const group = groupChaptersBySeries(comics).find((g) => g.chapters.some((c) => c.id === state.currentId));
  return group?.seriesTitle ?? null;
}

function openLibrary(series) {
  renderEpisodeList(series);
  openModal(el.modalEpisodes);
}

/**
 * 안드로이드 뒤로가기(MainActivity)가 부른다. 열린 창 → 애니 플레이어 → 읽기 화면에서
 * 작품 화면 → 서재 순으로 한 단계씩 물러난다. 더 물러날 곳이 없으면 false — 앱이 뒤로 간다.
 */
window.mvBack = () => {
  const sheet = [...document.querySelectorAll('.modal.is-open:not(.screen)')].pop();
  if (sheet) {
    closeModal(sheet);
    return true;
  }
  const playerBack = document.querySelector('.anime-player-overlay:not([hidden]) .anime-back-btn');
  if (playerBack) {
    playerBack.click();
    return true;
  }
  if (el.modalEpisodes.classList.contains('is-open')) {
    if (state.isShelfEditMode) {
      state.isShelfEditMode = false;
      renderEpisodeList();
    } else if (shelfSeries) {
      renderEpisodeList(null);
    } else {
      return false;
    }
    return true;
  }
  if (document.getElementById('app').classList.contains('is-empty')) return false;
  openLibrary(currentSeriesTitle());
  return true;
};

/**
 * 서재에서 화들을 지운다 — 목록·오프라인 바이트·읽은 위치를 한 번에.
 *
 * 예전엔 지우는 길이 둘이었다: 책장 카드는 목록+바이트를 지우고, 회차 줄의 ✕ 는
 * 바이트만 지워서 화는 목록에 그대로 남았다. 읽던 화를 지워도 화면엔 계속 떠 있었다.
 * 이제 모든 삭제가 여기를 지난다.
 *
 * 목록 삭제가 실패하면 아무것도 바꾸지 않고 던진다. 바이트 삭제 실패는 목록이
 * 이미 지워졌으므로 되돌리지 않고 알려만 준다 (다음 저장 때 고아 바이트로 정리된다).
 */
async function removeChapters(ids) {
  const idSet = new Set(ids);
  if (idSet.size === 0) return { offlineFailed: false };

  await queueStateWrite(() => deleteCatalogItems([...idSet]));

  catalogEpoch++;
  nextChapterPrefetch = null;
  warmedForChapterId = null;
  imageWarmup.clear();
  state.chapters = state.chapters.filter((chapter) => !idSet.has(chapter.id));
  saveRecentChapters(state.chapters);
  forgetProgress([...idSet]);

  let offlineFailed = false;
  for (const id of idSet) {
    if (!state.saved.has(id)) continue;
    try {
      await library.deleteChapter(id);
      state.saved.delete(id);
    } catch (error) {
      offlineFailed = true;
      console.warn(`[서재] ${id} 오프라인 파일 삭제 실패`, error);
    }
  }

  // 정주행이 지운 화에 붙어 있으면 끊는다 — 지운 화 다음을 계속 받아오면 안 된다
  if (bingeEnabled && idSet.has(bingeTailId)) stopBinge();

  // 읽던 화를 지웠으면 남은 화 중 가장 최근 것으로, 없으면 빈 화면으로
  if (idSet.has(state.currentId)) {
    if (bingeEnabled) stopBinge();
    const fallback = state.chapters.find((chapter) => !isAnimeItem(chapter));
    if (fallback) await openChapter(fallback.id);
    else showEmptyState();
  }

  return { offlineFailed };
}

/** 지우고 결과를 알린다. 성공하면 true */
async function deleteFromShelf(ids, name) {
  try {
    const { offlineFailed } = await removeChapters(ids);
    toast(
      offlineFailed
        ? `삭제했습니다 — ${name}\n일부 오프라인 파일은 지우지 못했습니다.`
        : `삭제했습니다 — ${name}`,
      { error: offlineFailed }
    );
    return true;
  } catch (error) {
    toast(`삭제 실패: ${error.message}`, { error: true });
    return false;
  }
}

/**
 * 두 번 눌러야 실행되는 삭제 버튼. 첫 탭은 "한 번 더" 로 바뀌고 3초 뒤 풀린다.
 * 태블릿에서 confirm() 대화상자보다 덜 거슬리면서 스치는 터치로 지워지는 걸 막는다.
 */
function makeDeleteButton(className, label, onConfirm) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  let timer = null;
  button.addEventListener('click', async (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (!button.classList.contains('is-armed')) {
      button.classList.add('is-armed');
      button.textContent = '한 번 더 누르면 삭제';
      timer = setTimeout(() => {
        button.classList.remove('is-armed');
        button.textContent = label;
      }, 3000);
      return;
    }
    clearTimeout(timer);
    button.disabled = true;
    await onConfirm();
    button.disabled = false;
  });
  return button;
}

/** 서재 아래의 저장 현황과, 작품 화면의 담기 버튼을 현황에 맞춘다 */
function renderLibraryBar() {
  const rows = [...state.saved.values()];
  const bytes = rows.reduce((sum, r) => sum + (r.bytes || 0), 0);

  el.libUsage.textContent =
    rows.length === 0
      ? '담아 둔 화 없음'
      : `담아 둔 화 ${rows.length}화 · ${library.formatBytes(bytes)}`;

  /**
   * 앱 껍데기 오프라인은 서비스워커가 필요하고, 그건 secure context 전용이다.
   * LAN 주소로 붙었으면 담아둔 화는 읽히지만 앱을 여는 순간엔 서버가 필요하다.
   * 조용히 다르게 동작하면 "왜 어제는 됐는데" 가 되므로 화면에 적어둔다.
   */
  const note = el.libUsage.nextElementSibling;
  if (note) {
    note.textContent = window.isSecureContext
      ? '담아두면 서버 없이 이 태블릿에서만 읽힙니다.'
      : '담아둔 화는 읽힙니다. 앱을 여는 것까지 서버 없이 하려면 localhost 나 https 로 접속해야 합니다.';
  }
}

/* ---- 표지 ---------------------------------------------------------- */

/** 작품별로 한 번 구한 표지 주소. 다시 그릴 때 또 받지 않는다 */
const coverCache = new Map();
let coverObserver = null;
const COVER_COLORS = ['#8f2f22', '#1f5a57', '#8a6414', '#4a3670', '#2f5d2f', '#7a2e52', '#2d4a75', '#6b4226'];

function coverColor(title) {
  let hash = 0;
  for (const ch of title) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return COVER_COLORS[hash % COVER_COLORS.length];
}

/**
 * 표지 한 장의 주소. 순서가 곧 우선순위다. 이미 가진 것만 쓴다.
 *   1) 수집해 둔 대표 표지  2) 서재에 담아둔 첫 컷(네트워크 없어도 보인다)
 */
async function loadCoverUrl(group, anime) {
  const referer = group.chapters.find((c) => c.sourceUrl)?.sourceUrl || '';
  const raw = group.coverUrl || group.coverPage?.originalUrl || group.coverPage?.url || '';
  const known = raw && !raw.startsWith('local:') ? raw : '';
  let fallback = '';

  if (known) {
    if (anime && /^https?:\/\//i.test(known) && !isNativeApp()) {
      return `/api/proxy-image?url=${encodeURIComponent(known)}&ref=${encodeURIComponent(referer)}`;
    }
    // 로컬 정적 파일 주소면 그대로. /api/ 는 중계 주소라 실패할 수 있으니 아래에서 받아 본다
    if (!known.startsWith('/api/') && /^(blob:|data:|\.\/|\/|[a-zA-Z0-9_\-]+\.(jpg|png|webp|svg))/i.test(known)) {
      return known.startsWith('./') ? known.slice(2) : known;
    }
    // Native App / Web 공통으로 이미지 바이트를 Blob으로 로드하여 403 차단 우회
    const page = { url: known, originalUrl: known, refererUrl: referer || 'https://newtoki1.org/' };
    const response = await fetchPageImage(page).catch(() => null);
    if (response?.ok && response?.blob) return URL.createObjectURL(response.blob);
    fallback = known;
  }

  // 담아 둔 화가 있으면 그 화의 첫 컷. 1화만 보면 뒤 화만 담은 작품은 오프라인에서 표지를 잃는다
  const withPages = group.chapters.filter((c) => c.pages?.[0]?.url);
  const savedKey = (withPages.find((c) => state.saved.has(c.id)) || withPages[0])?.pages[0].url;
  return (savedKey && (await library.pageBlobUrl(savedKey))) || fallback;
}

function coverImage(url, group, onReady) {
  const img = document.createElement('img');
  img.className = 'shelf-cover';
  img.alt = '';
  img.decoding = 'async';
  img.onload = () => onReady?.(img);
  img.onerror = () => {
    console.warn('표지 로딩 실패:', group.seriesTitle);
    coverCache.delete(group.seriesTitle);
    img.remove(); // 깨진 그림 대신 제목 표지를 남긴다
  };
  img.src = url;
  return img;
}

async function fillCover(wrapper, group, anime, onReady) {
  let url = coverCache.get(group.seriesTitle);
  if (!url) {
    url = await loadCoverUrl(group, anime);
    if (!url) return;
    coverCache.set(group.seriesTitle, url);
  }
  wrapper.querySelector('.shelf-cover')?.remove();
  wrapper.append(coverImage(url, group, onReady));
}

/** 표지 틀. 화면 가까이 왔을 때만 그림을 받는다 (작품이 100개를 넘어도 버티게) */
function createCover(group, { anime = false, lazy = false, onReady, tag = 'div' } = {}) {
  const wrapper = document.createElement(tag);
  wrapper.className = 'shelf-cover-wrapper';
  wrapper.style.setProperty('--cover', coverColor(group.seriesTitle));

  const placeholder = document.createElement('span');
  placeholder.className = 'shelf-cover-placeholder';
  placeholder.setAttribute('aria-hidden', 'true');
  const name = document.createElement('span');
  name.className = 'shelf-placeholder-title';
  name.textContent = group.seriesTitle;
  placeholder.append(name);
  wrapper.append(placeholder);

  const load = () =>
    fillCover(wrapper, group, anime, onReady).catch((error) => console.warn('표지 로드 실패:', error));
  if (coverCache.has(group.seriesTitle) || !lazy) load();
  else wrapper.loadCover = load;
  return wrapper;
}

/** 편집 모드의 표지 새로고침: 원본 페이지를 다시 열어 표지 주소를 받는다 */
async function refreshCover(group) {
  const referer = group.chapters.find((c) => c.sourceUrl)?.sourceUrl;
  const fetched = await UrlHarvester.fetchFromUrl(referer, { silentRenderedFallback: true });
  if (!fetched?.coverUrl) throw new Error('원본 페이지에서 표지를 찾지 못했습니다.');
  const ids = new Set(group.chapters.map((c) => c.id));
  for (const chapter of state.chapters) {
    if (ids.has(chapter.id)) chapter.coverUrl = fetched.coverUrl;
  }
  saveRecentChapters(state.chapters);
  await persistCatalogItems(state.chapters.filter((chapter) => ids.has(chapter.id)));
  coverCache.delete(group.seriesTitle);
}

/** 표지의 색을 아주 작게 줄여 배경으로 편다. 흐림 효과 없이 색만 가져온다 */
function washFrom(img, target) {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 5;
    canvas.height = 7;
    canvas.getContext('2d').drawImage(img, 0, 0, 5, 7);
    target.style.setProperty('--wash', `url(${canvas.toDataURL()})`);
  } catch {
    /* 다른 출처 그림은 색을 읽지 못한다 — 바탕색 그대로 */
  }
}

/* ---- 화면 전환 ----------------------------------------------------- */

/** 누른 표지가 다음 화면의 자리로 이어진다. 움직임 줄이기면 그냥 바꾼다 */
function withCoverTransition(from, to, update) {
  if (!from || !document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  from.style.viewTransitionName = 'cover';
  const transition = document.startViewTransition(() => {
    from.style.viewTransitionName = '';
    update();
    const target = to();
    if (target) target.style.viewTransitionName = 'cover';
  });
  transition.finished.finally(() => {
    const target = to();
    if (target) target.style.viewTransitionName = '';
  });
}

/** 서재에서 화 하나를 읽기 시작한다 */
function readChapter(chapter, from) {
  if (isAnimeItem(chapter)) {
    openCatalogItem(chapter); // 플레이어가 뜨면 서재를 닫고, 플레이어를 닫으면 다시 연다
    return;
  }
  withCoverTransition(from, () => el.viewport, () => {
    closeModal(el.modalEpisodes);
    if (state.currentId !== chapter.id) openCatalogItem(chapter);
  });
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'ico');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function meter(ratio) {
  const bar = element('span', 'meter');
  const fill = document.createElement('i');
  fill.style.width = `${Math.round(Math.min(1, ratio) * 100)}%`;
  bar.append(fill);
  return bar;
}

/** 이어 볼 화가 몇 쪽까지 갔는지 */
function pageLabel(chapter, progress) {
  const total = chapter.pages?.length || 0;
  return `${Math.min(progress[chapter.id] || 1, Math.max(total, 1))} / ${total}쪽`;
}

/**
 * 서재를 그린다. 인자를 주면 그 작품(null = 책장)으로 옮기고, 안 주면 보던 화면을 유지한다.
 */
function renderEpisodeList(series) {
  const scrollTop = series === undefined ? el.libScroll.scrollTop : 0;
  if (series !== undefined) shelfSeries = series;
  renderLibraryBar();

  const animeTab = state.currentShelfTab === 'anime';
  el.tabComicShelf.setAttribute('aria-pressed', String(!animeTab));
  el.tabAnimeShelf.setAttribute('aria-pressed', String(animeTab));
  el.tabComicShelf.onclick = () => {
    state.currentShelfTab = 'comic';
    renderEpisodeList(null);
  };
  el.tabAnimeShelf.onclick = () => {
    state.currentShelfTab = 'anime';
    renderEpisodeList(null);
  };

  el.btnShelfEdit.querySelector('span').textContent = state.isShelfEditMode ? '편집 끝' : '편집';
  el.btnShelfEdit.setAttribute('aria-pressed', String(state.isShelfEditMode));
  el.btnShelfEdit.onclick = () => {
    state.isShelfEditMode = !state.isShelfEditMode;
    renderEpisodeList();
  };

  const filteredChapters = state.chapters.filter((chapter) =>
    animeTab ? isAnimeItem(chapter) : !isAnimeItem(chapter)
  );
  const seriesGroups = groupChaptersBySeries(filteredChapters);

  coverObserver?.disconnect();
  coverObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      coverObserver.unobserve(entry.target);
      entry.target.querySelector('.shelf-cover-wrapper')?.loadCover?.();
    }
  }, { root: el.libScroll, rootMargin: '400px' });

  // 작품을 열어둔 상태면 회차 목록. 그 작품이 지워져 사라졌으면 책장으로 돌아간다
  const targetGroup = shelfSeries && seriesGroups.find((g) => g.seriesTitle === shelfSeries);
  if (!targetGroup) shelfSeries = null;
  el.modalEpisodes.classList.toggle('is-series', !!targetGroup);
  el.btnLibBack.hidden = !targetGroup;
  el.seriesTools.hidden = !targetGroup || animeTab;

  if (targetGroup) renderSeriesChaptersView(targetGroup, animeTab);
  else renderShelf(seriesGroups, filteredChapters, animeTab);

  el.libScroll.scrollTop = scrollTop;
}

/** 짝이 밀렸을 때 한 번 눌러 맞춘다. 작품마다 기억한다 */
async function togglePairShift() {
  const series = currentSeriesTitle();
  const shift = engine.pairShift ? 0 : 1;
  engine.setPairShift(shift);
  if (!series) return;
  if (shift) pairShifts[series] = 1;
  else delete pairShifts[series];
  try {
    await putKv(PAIR_SHIFT_KEY, pairShifts);
  } catch {
    toast('짝 맞춤을 저장하지 못했습니다. 지금 화에만 적용됩니다.', { error: true });
  }
}

/** 지금 보는 쪽을 책갈피에 담는다 */
async function bookmarkCurrentPage() {
  const info = engine?.getPageInfo();
  // findChapter 는 못 찾으면 첫 화를 돌려주므로 여기서는 쓰지 않는다
  const chapter = state.chapters.find((c) => c.id === info?.chapterId);
  if (!chapter) return;
  const offset = engine.getStripOffset();
  const img = el.viewport.querySelector(`[data-index="${info.currentIndex}"] img.manga-img`);
  const { seriesTitle, episodeLabel } = parseSeriesAndEpisode(chapter.title || '');
  const next = addBookmark(bookmarks, {
    id: `${chapter.id}:${info.currentPageNum}`,
    chapterId: chapter.id,
    page: info.currentPageNum,
    offset,
    series: seriesTitle,
    label: episodeLabel,
    sourceUrl: chapter.sourceUrl || null,
    thumb: makeThumb(img, offset),
    createdAt: Date.now(),
  });
  try {
    await saveBookmarks(next);
    bookmarks = next;
    toast(`${info.currentPageNum}쪽을 책갈피에 담았습니다. 서재에서 볼 수 있습니다.`);
  } catch {
    toast('책갈피를 저장하지 못했습니다.', { error: true });
  }
}

/** 책갈피의 그 쪽으로. 서재에서 지운 화는 원본 주소에서 다시 불러온다 */
async function openBookmark(mark) {
  let chapter = state.chapters.find((c) => c.id === mark.chapterId)
    || state.chapters.find((c) => mark.sourceUrl && c.sourceUrl === mark.sourceUrl);
  closeModal(el.modalEpisodes);
  try {
    if (!chapter) {
      if (!mark.sourceUrl) throw new Error('이 화는 지워져서 다시 열 수 없습니다.');
      setBusy(true, '책갈피 불러오는 중…');
      chapter = await storeHarvestedChapter(await UrlHarvester.fetchFromUrl(mark.sourceUrl), 'import');
    }
    await openChapter(chapter.id, Math.min(mark.page, chapter.pages.length), mark.offset || 0);
  } catch (err) {
    toast(err.message, { error: true, duration: 10000 });
  } finally {
    setBusy(false);
  }
}

function buildBookmarkRow() {
  const row = element('div', 'mark-row');
  for (const mark of bookmarks) {
    const card = element('div', 'mark-card');
    const open = element('button', 'mark-open');
    open.type = 'button';
    let thumb;
    if (mark.thumb) {
      thumb = element('img', 'mark-thumb');
      thumb.src = mark.thumb;
      thumb.alt = '';
      thumb.loading = 'lazy';
    } else {
      thumb = element('span', 'mark-thumb', `${mark.page}쪽`);
    }
    open.append(
      thumb,
      element('span', 'mark-title', mark.series || '만화'),
      element('span', 'mark-meta', `${mark.label || ''} ${mark.page}쪽`.trim())
    );
    open.addEventListener('click', () => openBookmark(mark));
    card.append(open);
    if (state.isShelfEditMode) {
      card.append(makeDeleteButton('shelf-ep-del', '삭제', async () => {
        const next = bookmarks.filter((item) => item.id !== mark.id);
        await saveBookmarks(next);
        bookmarks = next;
        renderEpisodeList();
      }));
    }
    row.append(card);
  }
  return row;
}

/** 책장: 맨 위 "이어 보기" 하나, 아래는 표지 격자 */
function renderShelf(seriesGroups, chapters, animeTab) {
  const progress = readProgress();
  const lastId = readLastChapterId();
  const elements = [];

  const hero = buildContinueCard(seriesGroups, chapters);
  if (hero) elements.push(hero);

  if (!animeTab && bookmarks.length) {
    const heading = element('h2', 'shelf-section', '책갈피');
    heading.append(element('small', '', `${bookmarks.length}곳`));
    elements.push(heading, buildBookmarkRow());
  }

  const grid = element('div', 'ebook-shelf');
  for (const group of seriesGroups) {
    const card = element('div', 'shelf-card');
    // 저장한 회차가 하나뿐인 애니라이프 작품은 누르면 바로 영상을 이어 본다
    const only = group.chapters.length === 1 && group.chapters[0].tvWork ? group.chapters[0] : null;
    const open = () => {
      if (only && !state.isShelfEditMode) {
        openAnimeEpisode(only, { resume: true });
        return;
      }
      withCoverTransition(
        card.querySelector('.shelf-cover-wrapper'),
        () => el.epList.querySelector('.shelf-episodes-header .shelf-cover-wrapper'),
        () => renderEpisodeList(group.seriesTitle)
      );
    };

    const cover = createCover(group, { anime: animeTab, lazy: true });
    cover.addEventListener('click', open);

    const info = element('div', 'shelf-info');
    const text = element('button', 'shelf-info-text');
    text.type = 'button';
    text.addEventListener('click', open);

    const { resume, started, done, total } = seriesProgress(group.chapters, progress, lastId);
    const stat = element('span', 'shelf-stat');
    // 앱은 영상 화면에서 어디까지 봤는지 모른다 — 저장한 것만 말한다
    stat.append(element('span', 'shelf-count', !group.chapters[0].tvWork ? `${group.chapters.length}화`
      : only ? `${only.parsedEpisodeLabel} 저장 · 이어보기` : `회차 ${group.chapters.length}개 · 이어보기`));
    if (!animeTab) {
      const label = done === total ? '다 읽음'
        : !started ? '안 읽음'
        : `${resume.parsedEpisodeLabel} ${chapterStatus(resume, progress) === 'unread' ? '읽을 차례' : '보는 중'}`;
      stat.append(element('span', 'shelf-progress-text', label));
    }
    text.append(element('span', 'shelf-title', group.seriesTitle), stat);
    if (!animeTab && started) {
      const partial = chapterStatus(resume, progress) === 'reading'
        ? progress[resume.id] / Math.max(resume.pages.length, 1) : 0;
      text.append(meter((done + partial) / total));
    }
    info.append(text);

    // 편집 모드에서만: 표지 새로고침, 작품째 지우기
    if (state.isShelfEditMode) {
      if (!animeTab && group.chapters.some((c) => c.sourceUrl)) {
        const refresh = element('button', 'shelf-refresh-btn');
        refresh.type = 'button';
        refresh.setAttribute('aria-label', `${group.seriesTitle} 표지 새로고침`);
        refresh.append(icon('refresh'));
        refresh.addEventListener('click', async () => {
          try {
            await refreshCover(group);
            renderEpisodeList();
            toast(`'${group.seriesTitle}' 작품 표지를 새로고침했습니다.`);
          } catch (error) {
            toast(`표지 저장 실패: ${error.message}`, { error: true });
          }
        });
        card.append(refresh);
      }
      info.append(makeDeleteButton('shelf-card-delete-action', '삭제', async () => {
        const ids = group.chapters.map((chapter) => chapter.id);
        if (await deleteFromShelf(ids, `${group.seriesTitle} ${ids.length}화`)) renderEpisodeList();
      }));
    }

    card.prepend(cover);
    card.append(info);
    grid.append(card);
  }

  if (seriesGroups.length === 0) {
    elements.push(element('p', 'shelf-empty-notice', animeTab
      ? '애니라이프 회차 주소를 불러오면 여기에 모입니다.'
      : '저장된 만화가 없습니다. 위의 "불러오기"로 담아 보세요.'));
  } else {
    const heading = element('h2', 'shelf-section', animeTab ? '애니' : '내 만화');
    heading.append(element('small', '', `${seriesGroups.length}작품`));
    elements.push(heading, grid);
  }

  el.epList.className = '';
  el.epList.replaceChildren(...elements);
  grid.querySelectorAll('.shelf-card').forEach((card) => coverObserver.observe(card));
}

/** 마지막으로 읽던 화. 읽던 화가 목록에 없으면 null */
function buildContinueCard(seriesGroups, chapters) {
  const lastId = readLastChapterId();
  const last = chapters.find((chapter) => chapter.id === lastId && !isAnimeItem(chapter));
  if (!last) return null;
  const group = seriesGroups.find((g) => g.chapters.some((c) => c.id === last.id));
  if (!group) return null;

  const progress = readProgress();
  const episode = group.chapters.find((c) => c.id === last.id).parsedEpisodeLabel
    || parseSeriesAndEpisode(last.title || '').episodeLabel;

  const card = element('button', 'shelf-continue');
  card.type = 'button';
  const cover = createCover(group, { tag: 'span', onReady: (img) => washFrom(img, card) });

  const text = element('span', 'shelf-continue-text');
  text.append(
    element('span', 'shelf-continue-kicker', '마지막으로 보던 만화'),
    element('span', 'shelf-continue-title', group.seriesTitle),
    element('span', 'shelf-continue-meta', `${episode} · ${pageLabel(last, progress)}`),
    meter((progress[last.id] || 1) / Math.max(last.pages.length, 1))
  );
  const cta = element('span', 'btn btn-primary shelf-continue-cta');
  cta.append(icon('play'), element('span', '', '이어 보기'));
  text.append(cta);

  card.append(cover, text);
  card.addEventListener('click', () => readChapter(last, cover));
  return card;
}

/** 작품 화면: 표지·담기·정리 + 회차 목록 */
function renderSeriesChaptersView(group, animeTab) {
  const progress = readProgress();
  const { resume, started, done, total } = seriesProgress(group.chapters, progress, readLastChapterId());
  // 애니라이프 작품은 마지막에 연 저장분에서 이어 본다
  const latestTv = group.chapters[0].tvWork
    ? group.chapters.reduce((a, b) => (b.openedAt > a.openedAt ? b : a))
    : null;
  // 담기는 저장된 원본 객체로 한다 (화면용 복사본에는 parsed* 필드가 붙어 있다)
  const target = state.chapters.find((c) => c.id === resume.id);
  const savedCount = group.chapters.filter((c) => state.saved.has(c.id)).length;

  const container = element('div', 'shelf-episodes-view');
  const header = element('div', 'shelf-episodes-header');
  const cover = createCover(group, { anime: animeTab });

  const head = element('div', 'series-head-text');
  head.append(element('h3', '', group.seriesTitle));
  const stats = [latestTv ? `저장한 회차 ${total}개` : `${total}화`];
  if (!animeTab) stats.push(`${done}화 다 읽음`);
  if (savedCount) stats.push(`${savedCount}화 담김`);
  head.append(element('p', 'hint', stats.join(' · ')));

  const actions = element('div', 'series-actions');
  const play = element('button', 'btn btn-primary');
  play.type = 'button';
  const verb = animeTab ? '보기' : started ? '이어 보기' : '읽기';
  play.append(icon('play'), element('span', '', latestTv ? '이어보기' : `${resume.parsedEpisodeLabel} ${verb}`));
  play.addEventListener('click', () => (latestTv
    ? openAnimeEpisode(latestTv, { resume: true })
    : readChapter(target, cover)));
  actions.append(play);
  head.append(actions);

  if (!animeTab) {
    el.btnSave1.querySelector('span').textContent = `${resume.parsedEpisodeLabel} 담기`;
    el.btnSave10.querySelector('span').textContent = `${resume.parsedEpisodeLabel}부터 10화 담기`;
    el.btnSave1.disabled = el.btnSave10.disabled = !canSave(target);
    el.btnSave1.onclick = () => batchSave(1, target);
    el.btnSave10.onclick = () => batchSave(10, target);
    head.append(el.seriesTools);
  }

  header.append(cover, head);

  // 편집 모드: 작품 전체 삭제. 회차별 삭제는 각 줄에 붙는다
  if (state.isShelfEditMode) {
    header.append(makeDeleteButton('shelf-card-delete-action', '작품 전체 삭제', async () => {
      const ids = group.chapters.map((chapter) => chapter.id);
      if (await deleteFromShelf(ids, `${group.seriesTitle} ${ids.length}화`)) renderEpisodeList();
    }));
  }

  const list = element('div', 'shelf-ep-list');
  for (const chapter of group.chapters) {
    const anime = isAnimeItem(chapter);
    const status = anime ? 'unread' : chapterStatus(chapter, progress);
    const saved = state.saved.has(chapter.id);
    const current = !latestTv && chapter.id === resume.id && (started || chapter.id === state.currentId);

    const item = element('div', `shelf-ep-item is-${status}${current ? ' is-current' : ''}`);
    const main = element('button', 'shelf-ep-main');
    main.type = 'button';
    const meta = anime
      ? chapter.episodeTitle || '애니라이프에서 재생'
      : [`${chapter.pages.length}장`,
        status === 'done' ? '다 읽음' : status === 'reading' ? `${progress[chapter.id]}쪽까지 읽음` : ''
      ].filter(Boolean).join(' · ');
    main.append(
      element('span', 'shelf-ep-title', chapter.parsedEpisodeLabel || chapter.title || '회차'),
      element('span', 'shelf-ep-meta', meta)
    );
    item.append(main);

    if (current) item.append(element('span', 'ep-tag', '보던 화'));
    else if (status === 'done') {
      const mark = element('span', 'ep-mark');
      mark.append(icon('check'));
      mark.setAttribute('aria-hidden', 'true');
      item.append(mark);
    }
    if (saved) {
      const mark = element('span', 'ep-mark is-saved');
      mark.append(icon('save'), element('span', '', '담김'));
      item.append(mark);
    }

    if (state.isShelfEditMode) {
      const label = chapter.parsedEpisodeLabel || chapter.title || '이 화';
      item.append(makeDeleteButton('shelf-ep-del', '삭제', async () => {
        if (await deleteFromShelf([chapter.id], `${group.seriesTitle} ${label}`)) renderEpisodeList();
      }));
    }

    item.addEventListener('click', () => readChapter(chapter, cover));
    list.appendChild(item);
  }

  container.append(header, list);

  /**
   * 사이트가 준 전 회차 목록.
   *
   * 여기가 없을 때는 "다음화"로만 진도를 낼 수 있었다 — 87화로 바로 가려면
   * 주소를 직접 붙여넣는 수밖에 없었다. 사이트가 목록을 안 주면(회차 링크가
   * 2개 이하) 이 구역은 아예 그리지 않는다. 없는 걸 있는 척하지 않는다.
   */
  // 같은 제목의 만화가 받은 회차 목록을 애니에 붙이지 않는다
  const siteLinks = (!animeTab && seriesEpisodeLinks.get(group.seriesTitle)) || [];
  if (siteLinks.length > 0) {
    const loadedByUrl = new Map(
      group.chapters.filter((c) => c.sourceUrl).map((c) => [c.sourceUrl, c])
    );

    const sectionTitle = element('div', 'shelf-ep-section',
      `사이트 전체 회차 ${siteLinks.length}화 · 불러옴 ${loadedByUrl.size}`);
    const siteList = element('div', 'shelf-ep-list');

    for (const link of siteLinks) {
      const loaded = loadedByUrl.get(link.url);
      const row = element('div', `shelf-ep-item${loaded ? '' : ' is-remote'}`);
      const main = element('button', 'shelf-ep-main');
      main.type = 'button';
      main.append(
        element('span', 'shelf-ep-title', link.label),
        element('span', 'shelf-ep-meta', loaded ? '불러옴' : '누르면 불러오기')
      );
      row.append(main);

      row.addEventListener('click', async () => {
        if (loaded) {
          readChapter(loaded, cover);
          return;
        }
        closeModal(el.modalEpisodes);
        await loadEpisodeUrl(link.url);
      });

      siteList.appendChild(row);
    }

    container.append(sectionTitle, siteList);
  }

  el.epList.className = '';
  el.epList.replaceChildren(container);
}

/* ==================================================================== */
/* 세그먼트 컨트롤                                                       */
/* ==================================================================== */

function wireSegmented(group, attr, onPick) {
  group.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || !btn.dataset[attr]) return;
    group.querySelectorAll('button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    onPick(btn.dataset[attr]);
  });
}

function markSegmented(group, attr, value) {
  group.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('is-active', b.dataset[attr] === value);
  });
}

const PAPER_FILTERS = {
  sepia: 'sepia(0.32) saturate(0.85) brightness(0.97)',
  contrast: 'contrast(1.28) grayscale(0.12)',
  night: 'brightness(0.72) contrast(1.06) sepia(0.14)',
};

/**
 * 종이 색과 밝기를 함께 건다. 클래스로 걸면 리더가 다시 그릴 때 className 을 갈아
 * 지워지고, 밝기의 inline filter 가 종이 색을 덮어썼다.
 */
function applyLook() {
  const { paper, brightness } = state.settings;
  el.viewport.dataset.paper = paper;
  el.viewport.style.filter = [
    PAPER_FILTERS[paper],
    Number(brightness) === 100 ? '' : `brightness(${brightness}%)`,
  ].filter(Boolean).join(' ');
  el.brightnessOut.textContent = `${brightness}%`;
  $('app').classList.toggle('no-crop', state.settings.crop === 'off');
}

/* ==================================================================== */
/* 불러오기                                                              */
/* ==================================================================== */

/**
 * 선별 진단을 사람이 읽을 한 덩어리로 만든다.
 * 예: "이미지 140개 중 0장 남음 — 크기미달 118, 이름걸림 22"
 */
function formatDiagnosis(diagnosis) {
  if (!diagnosis) return '';

  const summary = `\n\n이미지 ${diagnosis.total}개 중 ${diagnosis.kept}장 남음`;
  if (diagnosis.stages.length === 0) return summary;

  const breakdown = diagnosis.stages.map((s) => `${s.name} ${s.dropped}`).join(' · ');
  return `${summary}\n제외: ${breakdown}`;
}

/** 붙여넣은 게 "페이지 주소 하나"인지 "이미지 주소 목록"인지 스스로 판단한다 */
function looksLikeSinglePageUrl(text) {
  const lines = text.split(/\s+/).filter(Boolean);
  if (lines.length !== 1) return false;
  if (!/^https?:\/\//i.test(lines[0])) return false;
  // 확장자가 이미지면 그건 페이지가 아니라 이미지 한 장이다
  return !/\.(jpe?g|png|gif|webp|avif|bmp)(\?|#|$)/i.test(lines[0]);
}

async function submitImport() {
  const raw = el.rawInput.value.trim();

  if (!raw) {
    toast('주소를 붙여넣어 주세요.', { error: true });
    return;
  }

  const tvEpisodeUrl = parseAnilifeTvEpisodeUrl(raw);
  if (tvEpisodeUrl) {
    if (!await openTvEpisode(tvEpisodeUrl)) return;
    el.rawInput.value = '';
    el.btnSubmitUrl.textContent = '불러오기';
    closeModal(el.modalImport);
    state.currentShelfTab = 'anime';
    openLibrary(null); // 플레이어를 닫으면 방금 저장한 애니 칸이 보인다
    return;
  }

  if (isAnilifeUrl(raw)) {
    try {
      setBusy(true, '애니 정보 불러오는 중…');
      const response = await fetchPageDocument(raw);
      if (!response.ok) throw new Error(`애니 페이지를 가져오지 못했습니다 (${response.status}).`);
      const parsed = parseAnilifePage(await response.text(), raw);
      if (!parsed) throw new Error('올바른 애니라이프 watch 주소가 아닙니다.');

      const item = catalogItem({
        id: `anime-${parsed.id}`,
        kind: 'anime',
        type: 'anime',
        title: `${parsed.seriesTitle} ${parsed.episodeNumber}화`,
        label: `${parsed.episodeNumber}화`,
        episodeNumber: parsed.episodeNumber,
        episodeTitle: parsed.episodeTitle,
        coverUrl: parsed.posterUrl || null,
        sourceUrl: raw,
        pages: [],
      }, true);
      const previousChapters = state.chapters;
      state.chapters = [item, ...state.chapters.filter((chapter) => chapter.id !== item.id)];
      try {
        await persistCatalogItem(item);
      } catch (error) {
        state.chapters = previousChapters;
        throw error;
      }
      saveRecentChapters(state.chapters);
      state.currentShelfTab = 'anime';
      el.rawInput.value = '';
      closeModal(el.modalImport);
      renderEpisodeList();
      openModal(el.modalEpisodes);
      toast(`${item.title} 저장됨. 회차를 누르면 재생됩니다.`);
    } catch (error) {
      toast(error.message, { error: true, duration: 10000 });
    } finally {
      setBusy(false);
    }
    return;
  }

  // 페이지 주소 하나 → HTML 을 받아 컷을 찾아온다
  if (looksLikeSinglePageUrl(raw)) {
    try {
      setBusy(true, '페이지에서 만화 찾는 중…');
      const harvested = await UrlHarvester.fetchFromUrl(raw);
      await addChapter(harvested, 'import');
      el.rawInput.value = '';
      closeModal(el.modalImport);
      closeModal(el.modalEpisodes); // 서재에서 불러왔으면 바로 읽는 화면으로
      toast(`${harvested.pages.length}장 불러왔습니다.`);
    } catch (err) {
      // 진단이 실려 왔으면 어느 필터가 걸렀는지 같이 보여준다.
      // 이게 있으면 사이트가 안 잡힐 때 개발자도구를 열 필요가 없다.
      toast(err.message + formatDiagnosis(err.diagnosis), { error: true, duration: 20000 });
      if (err.diagnosis) console.table?.(err.diagnosis.stages);
    } finally {
      setBusy(false);
    }
    return;
  }

  // 그 밖에는 이미지 주소 목록으로 본다
  const pages = UrlHarvester.parseRawText(raw);
  if (pages.length === 0) {
    toast('붙여넣은 내용에서 이미지 주소를 찾지 못했습니다.', { error: true });
    return;
  }

  try {
    await addChapter({ title: '붙여넣은 만화', targetUrl: null, pages }, 'paste');
    el.rawInput.value = '';
    closeModal(el.modalImport);
    closeModal(el.modalEpisodes); // 서재에서 불러왔으면 바로 읽는 화면으로
    toast(`${pages.length}장 불러왔습니다.`);
  } catch (error) {
    toast(`저장 실패: ${error.message}`, { error: true });
  }
}

/** 파일로 넣은 화는 바이트까지 담아야 다음에도 열린다 */
async function addLocalChapter(result, files) {
  const size = Array.from(files).reduce((sum, file) => sum + file.size, 0);
  const id = encodeURIComponent(`${files[0].name}-${files.length}-${size}`);
  // 같은 파일을 또 고르면 두 벌 담지 않고 읽던 곳을 연다
  const existing = state.chapters.find((c) => c.pages?.[0]?.url === `local:${id}/0`);
  if (existing && state.saved.has(existing.id)) {
    await openChapter(existing.id);
    return;
  }

  const temporary = result.pages;
  let kept = true;
  try {
    result.pages = await library.storeLocalPages(temporary, id);
  } catch (err) {
    console.warn('[서재] 파일을 담지 못했습니다', err);
    kept = false;
  }

  const chapter = await addChapter(result, 'local');
  if (!kept) {
    toast('저장 공간에 담지 못해 앱을 끄면 사라집니다.', { error: true });
    return;
  }
  state.saved.set(chapter.id, await library.saveChapter(chapter));
  temporary.forEach((page) => URL.revokeObjectURL(page.url));
  toast(`${result.pages.length}장 불러왔습니다.`);
}

async function handleFiles(files) {
  if (!files || files.length === 0) return;

  try {
    setBusy(true, '파일 읽는 중…');

    const isArchive = files.length === 1 && /\.(zip|cbz)$/i.test(files[0].name);
    const result = isArchive
      ? await UrlHarvester.loadZipOrCbzFile(files[0])
      : await UrlHarvester.loadMultipleImageFiles(files);

    await addLocalChapter(result, files);
    closeModal(el.modalImport);
    closeModal(el.modalEpisodes); // 서재에서 불러왔으면 바로 읽는 화면으로
  } catch (err) {
    toast(err.message, { error: true });
  } finally {
    setBusy(false);
    el.fileInput.value = '';
  }
}

/* ==================================================================== */
/* 이벤트                                                                */
/* ==================================================================== */

function showTouchPulse(e) {
  if (!e || !e.clientX) return;
  const pulse = document.createElement('div');
  pulse.className = 'touch-pulse';
  pulse.style.left = `${e.clientX}px`;
  pulse.style.top = `${e.clientY}px`;
  document.body.appendChild(pulse);
  setTimeout(() => pulse.remove(), 400);
}

function wireEvents() {
  /* 터치 영역 — 읽기 방향에 따라 좌우 의미가 뒤바뀐다 */
  el.tapLeft.addEventListener('click', (e) => {
    showTouchPulse(e);
    state.settings.direction === 'RTL' ? engine.nextPage() : engine.prevPage();
  });
  el.tapRight.addEventListener('click', (e) => {
    showTouchPulse(e);
    state.settings.direction === 'RTL' ? engine.prevPage() : engine.nextPage();
  });
  el.tapCenter.addEventListener('click', (e) => {
    showTouchPulse(e);
    toggleChrome();
  });
  /**
   * 화면 탭은 전부 읽는 면에서 받는다. 예전엔 투명 버튼 레이어가 위를 덮어서
   * 한 장·두 장 모드의 밀기·확대와 "다시 시도" 버튼이 눌리지 않았다.
   * 투명 버튼은 키보드·화면 낭독용으로만 남아 있다.
   */
  el.viewport.addEventListener('click', (e) => {
    if (e.target.closest?.('button, a')) return;
    if (autoScroll?.consumeTap()) return; // 자동 스크롤을 멈춘 탭
    const bounds = el.viewport.getBoundingClientRect();
    const zone = tapZone(e.clientX - bounds.left, bounds.width);
    const strip = el.viewport.classList.contains('mode-strip');
    if (zone === 'center') {
      showTouchPulse(e);
      toggleChrome();
    } else if (!strip) {
      hideChrome();
      (zone === 'left' ? el.tapLeft : el.tapRight).dispatchEvent(new MouseEvent('click', e));
    }
  });

  /* 페이지 · 화 이동 */
  el.btnPrevPage.addEventListener('click', () => engine.prevPage());
  el.btnNextPage.addEventListener('click', () => engine.nextPage());
  el.btnPrevEp.addEventListener('click', () => goChapter(-1));
  el.btnNextEp.addEventListener('click', () => goChapter(1));

  /* 막대를 잡는 동안만 뜨는 쪽 미리보기 */
  scrubPreview = createScrubPreview({
    slider: el.slider,
    box: el.sliderPreview,
    img: el.sliderPreviewImg,
    num: el.sliderPreviewNum,
    pageAt: (n) => engine?.getPageForCurrentChapter(n),
    resolve: resolvePageImageUrl,
  });

  el.slider.addEventListener('input', (e) => {
    engine.goToPage(parseInt(e.target.value, 10));
    showChrome(false);
  });
  // 잡고 있는 동안에는 도구가 저절로 숨지 않는다
  el.slider.addEventListener('pointerdown', () => showChrome(false));
  for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'change']) {
    el.slider.addEventListener(type, () => showChrome());
  }

  el.btnAutoplay.addEventListener('click', toggleBingeMode);

  el.btnZoomReset.addEventListener('click', () => engine.resetZoom());

  el.btnChrome.addEventListener('click', () => openInChrome(visibleSourceUrl()));

  el.btnFullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      toast('이 브라우저에서는 전체화면을 쓸 수 없습니다.');
    }
  });

  /* 모달 열기 */
  el.btnEpList.addEventListener('click', () => openLibrary(currentSeriesTitle()));
  el.btnLibBack.addEventListener('click', () => renderEpisodeList(null));
  el.btnImport.addEventListener('click', () => openModal(el.modalImport));
  el.btnLibImport.addEventListener('click', () => openModal(el.modalImport));
  el.btnReload.addEventListener('click', () => reloadCurrentChapter());
  el.btnSettings.addEventListener('click', () => openModal(el.modalSettings));
  el.btnLibSettings.addEventListener('click', () => openModal(el.modalSettings));
  document.getElementById('empty-settings').addEventListener('click', () => openModal(el.modalSettings));

  el.btnMore.addEventListener('click', () => {
    el.btnMoreSave1.disabled = el.btnMoreSave10.disabled = !canSave(currentChapter());
    el.btnAutoScroll.classList.toggle('is-hidden', !el.viewport.classList.contains('mode-strip'));
    el.btnBookmark.disabled = !currentChapter() || isAnimeItem(currentChapter());
    el.btnPairShift.classList.toggle('is-hidden', !el.viewport.classList.contains('mode-double'));
    el.btnPairShift.setAttribute('aria-pressed', String(!!engine?.pairShift));
    openModal(el.modalMore);
  });
  el.btnBookmark.addEventListener('click', bookmarkCurrentPage);
  el.btnPairShift.addEventListener('click', togglePairShift);
  el.btnMoreSave1.addEventListener('click', () => batchSave(1));
  el.btnMoreSave10.addEventListener('click', () => batchSave(10));
  // 고르면 시트를 닫는다. 각 버튼의 동작은 위에서 따로 건다
  el.modalMore.querySelectorAll('.menu-item').forEach((item) => {
    item.addEventListener('click', () => closeModal(el.modalMore));
  });

  autoScroll = createAutoScroll({
    viewport: el.viewport,
    bar: el.autoBar,
    // 화 끝: 정주행이면 다음 화를 붙이고 계속, 아니면 멈춘다
    atEnd: async () => Boolean(bingeEnabled && await ensureBingeAhead()),
    speed: state.settings.scrollSpeed,
    onSpeed: (level) => {
      state.settings.scrollSpeed = level;
      saveSettings();
    },
  });
  // 시트를 닫은 뒤(위의 리스너) 도구를 치우고 내리기 시작한다
  el.btnAutoScroll.addEventListener('click', () => {
    hideChrome();
    autoScroll.start();
  });

  /* 읽기 시작하면(밀기·스크롤·쪽 넘김) 도구를 치운다 */
  let touchStart = null;
  el.viewport.addEventListener('touchstart', (e) => {
    touchStart = e.touches[0];
  }, { passive: true });
  el.viewport.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (state.chromeVisible && touchStart
      && Math.hypot(t.clientX - touchStart.clientX, t.clientY - touchStart.clientY) > 16) hideChrome();
  }, { passive: true });
  el.viewport.addEventListener('wheel', () => state.chromeVisible && hideChrome(), { passive: true });

  /* 모달 닫기 */
  document.querySelectorAll('.close-modal').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const modal = e.target.closest('.modal');
      if (modal) closeModal(modal);
    });
  });
  document.querySelectorAll('.modal:not(.screen)').forEach((modal) => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal(modal);
    });
  });

  /* 빈 상태에서 바로 시작 */
  document.getElementById('empty-files').addEventListener('click', () => el.fileInput.click());
  document.getElementById('empty-import').addEventListener('click', () => openModal(el.modalImport));

  /* 링크 정리 (담기 버튼은 작품 화면을 그릴 때 건다) */
  el.btnManageLinks.addEventListener('click', () => {
    openModal(el.modalLinkManage);
  });

  el.btnApplyLinkFix.addEventListener('click', async () => {
    const oldDomain = el.oldDomainInput.value.trim();
    const newDomain = el.newDomainInput.value.trim();

    if (!oldDomain || !newDomain) {
      toast('기존 도메인과 새 도메인을 모두 입력해 주세요.', { error: true });
      return;
    }

    const previous = state.chapters;
    state.chapters = updateChapterDomain(state.chapters, oldDomain, newDomain);
    try {
      await persistCatalogItems(state.chapters);
      saveRecentChapters(state.chapters);
      toast('주소를 성공적으로 일괄 업데이트하였습니다.');
      closeModal(el.modalLinkManage);
      renderEpisodeList();
    } catch (error) {
      state.chapters = previous;
      toast(`주소 저장 실패: ${error.message}`, { error: true });
    }
  });

  /* 불러오기 */
  el.rawInput.addEventListener('input', () => {
    const tvEpisodeUrl = parseAnilifeTvEpisodeUrl(el.rawInput.value.trim());
    el.btnSubmitUrl.textContent = tvEpisodeUrl ? '영상 보기' : '불러오기';
  });
  el.btnSubmitUrl.addEventListener('click', submitImport);

  /* 파일 */
  el.dropZone.addEventListener('click', () => el.fileInput.click());
  el.fileInput.addEventListener('change', (e) => handleFiles(e.target.files));

  ['dragenter', 'dragover'].forEach((evt) =>
    el.dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      el.dropZone.classList.add('is-dragover');
    })
  );
  ['dragleave', 'dragend'].forEach((evt) =>
    el.dropZone.addEventListener(evt, () => el.dropZone.classList.remove('is-dragover'))
  );
  el.dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    el.dropZone.classList.remove('is-dragover');
    handleFiles(e.dataTransfer.files);
  });

  /* 화면 · 설정 */
  wireSegmented(el.modeGroup, 'mode', (mode) => {
    state.settings.mode = mode;
    saveSettings();
    engine.setMode(mode);
    if (!el.viewport.classList.contains('mode-strip')) autoScroll.stop();
    // 보기 모드를 바꿔도 정주행은 그대로 둔다. 이어지는 방식만 바뀐다
    // (세로 스크롤은 아래에 붙이고, 페이지 넘김은 마지막 장에서 다음 화를 연다).
    if (bingeEnabled) ensureBingeAhead();
  });

  wireSegmented(el.paperGroup, 'paper', (paper) => {
    state.settings.paper = paper;
    saveSettings();
    applyLook();
  });

  wireSegmented(el.cropGroup, 'crop', (crop) => {
    state.settings.crop = crop;
    saveSettings();
    applyLook();
  });

  wireSegmented(el.skipGroup, 'skip', (autoSkip) => {
    state.settings.autoSkip = autoSkip;
    saveSettings();
  });

  wireSegmented(el.dirGroup, 'dir', (dir) => {
    state.settings.direction = dir;
    saveSettings();
    engine.setDirection(dir);
    labelTapZones();
  });

  el.brightness.addEventListener('input', (e) => {
    state.settings.brightness = Number(e.target.value);
    applyLook();
  });
  el.brightness.addEventListener('change', saveSettings);

  el.transition.addEventListener('change', (e) => {
    state.settings.transition = e.target.value;
    saveSettings();
    engine.setTransitionType(e.target.value);
  });

  /* 키보드 및 태블릿 물리 볼륨버튼 */
  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, select')) return;

    if (e.key === 'Escape') {
      closeAllModals();
      return;
    }
    if (document.querySelector('.modal.is-open')) return;

    const rtl = state.settings.direction === 'RTL';

    if (e.key === 'VolumeDown' || e.key === 'PageDown') {
      e.preventDefault();
      engine.nextPage();
    } else if (e.key === 'VolumeUp' || e.key === 'PageUp') {
      e.preventDefault();
      engine.prevPage();
    } else if (e.key === 'ArrowLeft') {
      rtl ? engine.nextPage() : engine.prevPage();
    } else if (e.key === 'ArrowRight') {
      rtl ? engine.prevPage() : engine.nextPage();
    } else if (e.key === 'ArrowDown' || e.key === ' ') {
      e.preventDefault();
      engine.nextPage();
    } else if (e.key === 'ArrowUp') {
      engine.prevPage();
    } else if (e.key.toLowerCase() === 'f') {
      el.btnFullscreen.click();
    } else if (e.key.toLowerCase() === 'm') {
      toggleChrome();
    } else {
      return;
    }

    showChrome();
  });

  /* 앱 백그라운드 전환 및 강제 종료 시 영구 저장 확정 */
  const syncStateOnLeave = () => {
    const info = engine?.getPageInfo();
    if (info?.chapterId) {
      saveLastChapterId(info.chapterId);
      saveProgress(info.chapterId, info.currentPageNum);
      if (!engine.isResuming()) saveReadingOffset(info);
    }
    saveRecentChapters(state.chapters);
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') syncStateOnLeave();
  });
  window.addEventListener('pagehide', syncStateOnLeave);
  window.addEventListener('beforeunload', syncStateOnLeave);
}

/* ==================================================================== */
/* 시작                                                                  */
/* ==================================================================== */

function labelTapZones() {
  const rtl = state.settings.direction === 'RTL';
  el.tapLeft.setAttribute('aria-label', rtl ? '다음 페이지' : '이전 페이지');
  el.tapRight.setAttribute('aria-label', rtl ? '이전 페이지' : '다음 페이지');
}

function applySettingsToUI() {
  labelTapZones();
  markSegmented(el.modeGroup, 'mode', state.settings.mode);
  markSegmented(el.paperGroup, 'paper', state.settings.paper);
  markSegmented(el.dirGroup, 'dir', state.settings.direction);
  markSegmented(el.cropGroup, 'crop', state.settings.crop);
  markSegmented(el.skipGroup, 'skip', state.settings.autoSkip);

  el.transition.value = state.settings.transition;
  el.brightness.value = String(state.settings.brightness);
  try {
  } catch {
    /* 저장소가 막힌 환경이면 빈 칸으로 둔다 */
  }

  applyLook();
}

/**
 * 주소에 붙어 온 토큰을 쿠키로 바꿔 넣고 주소에서 지운다.
 *
 * Cloudflare 에 올리면 이 주소는 인터넷에 공개된다. 인증이 없으면 누구나 쓰는
 * 오픈 프록시가 되므로 토큰을 받는다. 처음 한 번 `?t=...` 가 붙은 주소로 열면
 * 그 뒤로는 쿠키가 알아서 붙는다 — 홈 화면에 추가한 뒤엔 신경 쓸 일이 없다.
 *
 * 왜 쿠키인가: `<img src>` 는 헤더를 붙일 수 없다. 토큰을 이미지 주소에 넣으면
 * **그 주소가 서재의 키**라서, 토큰을 바꾸는 순간 담아둔 화를 못 찾게 된다.
 * 쿠키는 주소를 건드리지 않으므로 키가 그대로 유지된다.
 */
async function consumeAuthToken() {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('t');
  if (!token) return;

  // 주소에서 즉시 지운다 (새로고침·공유로 토큰이 남아 돌지 않게)
  params.delete('t');
  const query = params.toString();
  history.replaceState(
    null,
    '',
    window.location.pathname + (query ? `?${query}` : '') + window.location.hash
  );

  try {
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    // 로컬 Node 서버에는 이 라우트가 없다(404) — 인증이 필요 없으니 조용히 넘어간다
    if (res.status === 401) toast('토큰이 맞지 않습니다.', { error: true, duration: 8000 });
  } catch {
    /* 오프라인으로 열었으면 인증할 것도 없다 */
  }
}

/**
 * 서비스워커를 등록해 앱 껍데기를 오프라인에서도 열리게 한다.
 *
 * secure context 전용이라 `http://<LAN IP>:5173` 에서는 등록 자체가 안 된다.
 * 치명적이지 않다 — 서재(IndexedDB)는 그대로 돌고 껍데기만 서버가 필요해진다.
 * 조용히 실패하면 나중에 "왜 오프라인이 안 되지"로 헤매므로 이유를 남긴다.
 */
async function registerServiceWorker() {
  // APK는 번들·OTA 플러그인이 오프라인 껍데기를 관리한다. 서비스워커까지 겹치면
  // 새 OTA 위에 예전 JS/CSS 캐시가 올라오는 두 번째 버전 관리자가 생긴다.
  if (isNativeApp()) return;
  if (!('serviceWorker' in navigator)) return;

  if (!window.isSecureContext) {
    console.info(
      '[만화 뷰어] 오프라인 앱 껍데기는 https 또는 localhost 에서만 됩니다 ' +
        `(지금: ${location.origin}). 담아둔 화는 그대로 읽힙니다.`
    );
    return;
  }

  try {
    const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
    reg.update().catch(() => {});
  } catch (err) {
    console.warn('[만화 뷰어] 서비스워커 등록 실패', err);
  }
}

async function loadCatalogIntoList() {
  const savedRows = await library.listChapters();
  state.saved = new Map(savedRows.map((row) => [row.id, row]));

  if (await getKv('migration.v1') !== 'complete') {
    const [existing, recentDbList] = await Promise.all([
      listCatalogItems(),
      library.readRecentChaptersFromDb(),
    ]);
    const merged = mergeLegacyCatalog(
      existing,
      savedRows,
      recentDbList,
      readRecentChaptersForMigration()
    ).map((item) => catalogItem(item));
    await writeMigrationV1(merged);
  }

  // isDemo: 예전 버전이 심어둔 데모 레코드가 남아 있을 수 있다
  state.chapters = (await listCatalogItems()).filter(
    (item) => item?.id && Array.isArray(item.pages) && !item.isDemo
  );
  deadImports = new Set(
    state.chapters.filter((c) => c.pages[0]?.url?.startsWith('blob:')).map((c) => c.id)
  );
}

function showStorageFailure(error) {
  console.error('[저장소] 카탈로그를 복구하지 못했습니다', error);
  document.getElementById('app').classList.add('is-empty');
  const title = document.querySelector('#empty-state h2');
  const hint = document.querySelector('#empty-state .hint');
  if (title) title.textContent = '저장소를 읽지 못했습니다';
  if (hint) hint.textContent = '앱을 업데이트하거나 데이터를 지우지 말고 다시 실행해 주세요.';
  document.querySelectorAll('#empty-state button').forEach((button) => {
    button.disabled = true;
  });
}

/** 태블릿 열쇠를 만들고 해시와 앱 버전을 중계 서버에 알린다. 부팅을 막지 않는다 */
async function reportDevice() {
  if (!isNativeApp()) return;
  const hash = await registerDevice(await loadDeviceKey());
  $('device-tag').textContent = hash.slice(0, 6);
  $('device-row').hidden = false;
}

async function boot() {
  // 데이터와 무관하게 즉시 시작한다. 적용은 ready + 저장 flush 성공 뒤에만 한다.
  const ready = confirmBundleReady();

  try {
    await bootApp();
  } catch (err) {
    showStorageFailure(err);
    await ready.catch((readyError) => console.warn('[OTA] ready 신고 실패', readyError));
    return;
  }

  reportDevice().catch((error) => console.warn('[중계] 기기 등록 실패', error));

  try {
    await ready;
    await flushStateWrites();
    await finishStartupAndApplyUpdate({ beforeReload: flushStateWrites });
  } catch (err) {
    console.warn('[OTA] 업데이트 적용 중단', err);
  }
}

async function bootApp() {
  await restoreStateFromKv(state);
  await loadCatalogIntoList();
  bookmarks = await loadBookmarks().catch(() => []);
  pairShifts = (await getKv(PAIR_SHIFT_KEY).catch(() => null)) || {};

  initEngine();
  applySettingsToUI();
  wireEvents();

  try {
    await consumeAuthToken();
  } catch (err) {
    console.warn('[부팅] consumeAuthToken 실패:', err);
  }

  library.requestPersistence().catch(() => {});
  registerServiceWorker();

  const lastId = readLastChapterId();
  const readableChapters = state.chapters.filter((chapter) => !isAnimeItem(chapter) && !deadImports.has(chapter.id));
  const targetChapter =
    readableChapters.find((c) => c.id === lastId) ||
    readableChapters.find((c) => state.saved.has(c.id)) ||
    readableChapters[0];

  if (targetChapter) {
    try {
      await openChapter(targetChapter.id);
    } catch (e) {
      console.warn('openChapter 초기 실행 오류:', e);
    }
  } else {
    showEmptyState();
  }

  if (state.chapters.length > 0) openLibrary();

  showChrome();

  const updateVersionTags = (bundleId = '') => {
    const otaText = bundleId ? ` [${bundleId.replace(/^web-/, '').slice(0, 8)}]` : '';
    const label = `${APP_VERSION}${otaText}`;
    document.getElementById('ota-tag').textContent = label;
  };

  updateVersionTags();

  try {
    const bundleId = await getCurrentBundleId();
    updateVersionTags(bundleId);
  } catch {
    /* 무시 */
  }
}

boot();
