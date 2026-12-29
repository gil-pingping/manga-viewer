/** 오프닝·엔딩 건너뛰기: 페이지에 넣는 그대로의 스크립트를 가상 사이트·가상 API 위에서 돌린다. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { buildPlayerScript } from '../src/platform/episodePlayer.js';

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SITE = 'https://anilife98.tv';
const LENGTH = 1400;

const series = (mal, extra = {}) => ({
  labels: { ko: { value: '가상 모험' } },
  claims: {
    P31: [{ mainsnak: { datavalue: { value: { id: 'Q63952888' } } } }],
    P580: [{ mainsnak: { datavalue: { value: { time: '+2011-04-01T00:00:00Z' } } } }],
    P4086: [{ mainsnak: { datavalue: { value: mal } } }],
  },
  ...extra,
});
const movie = series('999002');
movie.claims.P31 = [{ mainsnak: { datavalue: { value: { id: 'Q20650540' } } } }];
const row = (skipType, startTime, endTime, episodeLength = LENGTH) =>
  ({ skipType, interval: { startTime, endTime }, episodeLength });
const usual = [row('op', 0, 90), row('recap', 90, 180), row('mixed-ed', 1200, 1290), row('ed', 1250, 1340)];

const browser = await chromium.launch({ executablePath: chrome, headless: true });

async function open({ results = usual, autoSkip = true, entities = { Q1: series('999001'), Q2: movie }, item = {} } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const asked = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({
      status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body),
    });
    if (url.hostname === 'www.wikidata.org') {
      return json(url.searchParams.get('action') === 'query'
        ? { query: { search: Object.keys(entities).map((title) => ({ title })) } }
        : { entities });
    }
    if (url.hostname === 'api.aniskip.com') {
      asked.push(url.pathname + '?' + url.searchParams.get('episodeLength'));
      const found = typeof results === 'function' ? results(url.pathname) : results;
      return found ? json({ found: true, results: found }) : json({ found: false, results: [] }, 404);
    }
    if (url.pathname === '/api/anime/71') {
      return json({ item: { titleJp: '가상 모험', year: 2011, format: 'TV', episodes: [{ number: 1 }, { number: 4 }], ...item } });
    }
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<div class="tv-video-player"><video></video></div>' });
  });
  const page = await context.newPage();
  await page.goto(`${SITE}/content/71/3`);
  // 재생 엔진 없이 위치만 흉내 낸다
  await page.evaluate((length) => {
    const fake = (element) => {
      const state = { time: 0, paused: false, src: 'blob:1' };
      Object.defineProperties(element, {
        currentTime: {
          get: () => state.time,
          set: (value) => {
            state.time = value;
            setTimeout(() => { element.dispatchEvent(new Event('seeking')); element.dispatchEvent(new Event('timeupdate')); });
          },
        },
        duration: { get: () => length }, readyState: { get: () => 4 }, seeking: { get: () => false },
        paused: { get: () => state.paused }, currentSrc: { get: () => state.src },
      });
      element.playTo = (value) => { state.time = value; element.dispatchEvent(new Event('timeupdate')); };
    };
    window.fake = fake;
    fake(document.querySelector('video'));
  }, LENGTH);
  const script = buildPlayerScript(autoSkip);
  const video = page.locator('video');
  const app = {
    page, asked, context,
    tick: () => page.evaluate(script),
    at: () => video.evaluate((v) => v.currentTime),
    play: (time) => video.evaluate((v, t) => v.playTo(t), time),
    drag: async (time) => {
      await page.mouse.click(10, 10);
      await video.evaluate((v, t) => { v.currentTime = t; }, time);
      await page.waitForTimeout(30);
    },
    shown: () => page.locator('.mv-skip > div').allTextContents(),
    async ready() {
      const answered = results === null ? page.waitForResponse(/aniskip/) : null;
      assert.equal(await app.tick(), 'ready');
      await (answered || page.waitForTimeout(250));
      await page.waitForTimeout(30);
    },
  };
  return app;
}

try {
  {
    const app = await open();
    await app.ready();
    assert.deepEqual(app.asked, [`/v2/skip-times/999001/3?${LENGTH.toFixed(3)}`], '극장판이 아니라 TV 시리즈의 번호');
    assert.equal(await app.at(), 90, '오프닝은 자동으로 넘긴다');
    assert.deepEqual(await app.shown(), ['오프닝을 건너뛰었어요되돌리기', '지난 줄거리 건너뛰기']);
    await app.page.getByRole('button', { name: '되돌리기' }).click();
    await app.page.waitForTimeout(30);
    assert.equal(await app.at(), 0, '되돌리면 구간 처음');
    await app.play(20);
    await app.tick();
    assert.equal(await app.at(), 20, '되돌린 구간은 다시 넘기지 않는다');
    assert.deepEqual(await app.shown(), []);
    await app.play(100);
    assert.equal(await app.at(), 100, '지난 줄거리는 자동으로 넘기지 않는다');
    await app.page.getByRole('button', { name: '지난 줄거리 건너뛰기' }).click();
    await app.page.waitForTimeout(30);
    assert.equal(await app.at(), 180);
    await app.play(1210);
    assert.equal(await app.at(), 1210, 'mixed-ed 는 쓰지 않는다');
    await app.play(1251);
    await app.page.waitForTimeout(30);
    assert.equal(await app.at(), 1340, '엔딩 뒤 장면부터');
    await app.context.close();
  }
  {
    const app = await open({ results: [row('op', 100, 190), row('ed', 1310, LENGTH)] });
    await app.ready();
    await app.play(50);
    await app.drag(120);
    await app.tick();
    assert.equal(await app.at(), 120, '직접 끌어 들어간 구간은 넘기지 않는다');
    assert.deepEqual(await app.shown(), ['오프닝 건너뛰기']);
    await app.drag(60);
    await app.page.waitForTimeout(1600);
    await app.play(100.2);
    await app.page.waitForTimeout(30);
    assert.equal(await app.at(), 190, '구간 앞에서 재생해 들어오면 넘긴다');
    await app.play(1311);
    await app.page.waitForTimeout(30);
    assert.equal(await app.at(), LENGTH - 5, '영상 끝까지인 엔딩은 끝 직전으로');
    await app.play(LENGTH - 2);
    assert.equal(await app.at(), LENGTH - 2, '되감지 않는다');
    await app.context.close();
  }
  {
    const app = await open({ autoSkip: false });
    await app.ready();
    await app.play(10);
    assert.equal(await app.at(), 10);
    assert.deepEqual(await app.shown(), ['오프닝 건너뛰기']);
    await app.page.getByRole('button', { name: '오프닝 건너뛰기' }).click();
    await app.page.waitForTimeout(30);
    assert.equal(await app.at(), 90);
    await app.context.close();
  }
  const ignored = {
    '길이 불일치': [row('op', 0, 90, LENGTH + 30)],
    '뒤집힘': [row('op', 90, 10)],
    '영상 밖': [row('ed', 1390, 1480)],
    '너무 긴 구간': [row('op', 0, 600)],
    '숫자가 아님': [row('op', '0', '90')],
    '오프닝이 엔딩 뒤': [row('op', 800, 890), row('ed', 100, 190)],
    '정보 없음': null,
  };
  for (const [name, results] of Object.entries(ignored)) {
    const app = await open({ results });
    await app.ready();
    for (const time of [5, 150, 850, 1391]) {
      await app.play(time);
      assert.equal(await app.at(), time, name);
    }
    assert.deepEqual(await app.shown(), [], name);
    await app.context.close();
  }
  const unknown = {
    '동명작 번호가 둘': { entities: { Q1: series('999001'), Q3: series('999003') } },
    '연도가 다름': { item: { year: 2020 } },
    '제목이 정확히 같지 않음': { item: { titleJp: '가상 모험!!' } },
    'TV 판이 아님': { item: { format: 'MOVIE' } },
    '회차가 13화부터': { item: { episodes: [{ number: 13 }] } },
  };
  for (const [name, options] of Object.entries(unknown)) {
    const app = await open(options);
    await app.ready();
    assert.deepEqual(app.asked, [], name);
    assert.equal(await app.at(), 0, name);
    await app.context.close();
  }
  {
    // 사이트가 다음 화로 넘어간다: 앞 회차의 시간과 영상은 버리고 새로 받는다
    const app = await open({ results: (path) => (path.endsWith('/3') ? usual : [row('op', 200, 290)]) });
    await app.ready();
    await app.play(500);
    await app.page.evaluate(() => history.pushState(null, '', '/content/71/4'));
    await app.play(10);
    assert.equal(await app.at(), 10, '아직 확인 전이라도 앞 회차 시간은 쓰지 않는다');
    await app.tick();
    await app.page.evaluate(() => {
      const video = document.createElement('video');
      window.fake(video);
      document.querySelector('video').replaceWith(video);
    });
    await app.ready();
    assert.equal(app.asked.at(-1), `/v2/skip-times/999001/4?${LENGTH.toFixed(3)}`);
    assert.equal(await app.at(), 0);
    await app.play(201);
    await app.page.waitForTimeout(30);
    assert.equal(await app.at(), 290);
    await app.context.close();
  }
  console.log('✓ skip agent: 자동·되돌리기·직접 이동·끄기·길이 불일치·정보 없음·영상 끝·다음 화');
} finally {
  await browser.close();
}
