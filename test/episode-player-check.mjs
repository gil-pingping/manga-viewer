/** 앱 안 회차 영상: 플레이어만 남기는 스크립트, 옛 APK 안내, 웹판에서는 외부로 나가지 않기. */
import assert from 'node:assert/strict';
import { buildPlayerScript, ISOLATE_PLAYER_SCRIPT, openEpisodePlayer } from '../src/platform/episodePlayer.js';
import { startApp } from './fixtures/app-harness.mjs';

const episode = 'https://anilife98.tv/content/71/24?mode=normal';

const calls = [];
await openEpisodePlayer(episode, { open: async (options) => calls.push(options) });
assert.deepEqual(calls, [{ url: episode, script: buildPlayerScript(true) }]);
await openEpisodePlayer(episode, { autoSkip: false, open: async (options) => calls.push(options) });
assert.equal(calls[1].script, buildPlayerScript(false));
assert.ok(calls[0].script.length <= 20_000, `네이티브가 받는 한도: ${calls[0].script.length}`);
await assert.rejects(
  openEpisodePlayer(episode, { open: async () => { throw Object.assign(new Error('x'), { code: 'UNIMPLEMENTED' }); } }),
  /새 앱\(APK\)/
);

const app = await startApp({ viewport: { width: 1280, height: 800 } });
try {
  const { page } = app;
  const opened = [];
  const requests = [];
  page.context().on('page', (popup) => opened.push(popup.url()));
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/')) requests.push(path);
  });
  await page.locator('#empty-import').click();
  await page.locator('#raw-input').fill(episode);
  assert.equal(await page.locator('#btn-submit-url').textContent(), '영상 보기');
  await page.locator('#btn-submit-url').click();
  await page.getByText('태블릿 앱에서만').waitFor();
  assert.deepEqual({ opened, requests }, { opened: [], requests: [] });

  // 원본 사이트를 흉내 낸 페이지: 메뉴·댓글·변형된 조상 안의 플레이어
  const site = await page.context().newPage();
  await site.setContent(`<header id="menu" style="height:60px">메뉴</header>
    <main style="transform:translateY(0);width:600px;z-index:1;position:relative">
      <div class="tv-video-player tv-no-video" id="player" style="height:300px"></div>
      <section id="comments">댓글</section>
    </main>
    <div id="banner" style="position:fixed;inset:0;z-index:999999">배너</div>`);
  const run = () => site.evaluate(ISOLATE_PLAYER_SCRIPT);
  assert.equal(await run(), 'wait', '재생 주소를 받는 중');
  await site.evaluate(() => { player.innerHTML = '<button class="tv-player-retry"></button>'; });
  assert.equal(await run(), 'failed', '사이트가 재생 주소를 못 받음');
  await site.evaluate(() => {
    player.className = 'tv-video-player';
    player.innerHTML = '<iframe style="width:100%;height:100%;border:0"></iframe>';
  });
  assert.equal(await run(), 'ready');
  assert.equal(await run(), 'ready', '여러 번 돌려도 같다');
  assert.deepEqual(await site.evaluate(() => {
    const box = player.getBoundingClientRect();
    const hit = (x, y) => document.elementFromPoint(x, y)?.tagName;
    return {
      box: [box.x, box.y, box.width, box.height],
      hits: [hit(5, 5), hit(640, 400), hit(1275, 795)],
      hidden: ['menu', 'comments', 'banner'].map((id) => getComputedStyle(document.getElementById(id)).visibility),
      styles: document.querySelectorAll('#mv-player-style').length,
    };
  }), {
    box: [0, 0, 1280, 800],
    hits: ['IFRAME', 'IFRAME', 'IFRAME'],
    hidden: ['hidden', 'hidden', 'hidden'],
    styles: 1,
  });
  console.log('✓ episode player: 옛 APK 안내 · 웹판은 안 나감 · 플레이어만 화면 가득');
} finally {
  await app.close();
}
