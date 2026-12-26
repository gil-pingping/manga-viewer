/**
 * 실제 앱을 태블릿 크기로 띄워 손가락 입력을 넣는다. 투명 탭 레이어가 읽는 면을 덮어
 * 밀기·확대·"다시 시도"가 전부 죽어 있었던 회귀를 잡는다 (모듈 단위 테스트로는 안 잡힌다).
 */
import assert from 'node:assert/strict';
import { startApp, chapterUrl } from './fixtures/app-harness.mjs';

const app = await startApp({ viewport: { width: 1280, height: 800 } });
const { page } = app;
const indicator = () => page.locator('#page-indicator').textContent();
const zoomed = () => page.locator('#btn-zoom-reset:not(.is-hidden)').count();
try {
  await app.importUrl(chapterUrl('comic', 1));
  await app.setMode('single');

  await app.swipe(400, 400, 900, 400);
  assert.equal(await indicator(), '2 / 6', 'RTL: 오른쪽으로 밀면 다음 장');
  await app.swipe(900, 400, 400, 400);
  assert.equal(await indicator(), '1 / 6', 'RTL: 왼쪽으로 밀면 이전 장');

  await app.tap(100, 400);
  assert.equal(await indicator(), '2 / 6', '왼쪽 탭 = 다음 장');
  await app.tap(1180, 400);
  assert.equal(await indicator(), '1 / 6', '오른쪽 탭 = 이전 장');

  await page.waitForTimeout(400);
  await app.tap(640, 400);
  await app.tap(640, 400);
  assert.equal(await zoomed(), 1, '가운데 두 번 두드리면 확대');
  await page.evaluate(() => document.getElementById('btn-zoom-reset').click());

  await app.pinch(640, 400, 100, 400);
  assert.equal(await zoomed(), 1, '두 손가락 벌리면 확대');
  await page.evaluate(() => document.getElementById('btn-zoom-reset').click());

  app.failImages = true;
  await app.importUrl(chapterUrl('comic', 2));
  await page.locator('.load-failed .page-retry').waitFor();
  const hit = await page.evaluate(() => {
    const box = document.querySelector('.page-retry').getBoundingClientRect();
    return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2).className;
  });
  assert.equal(hit, 'page-retry', '"다시 시도" 버튼이 덮이면 안 된다');

  console.log('✓ gesture: 밀기 · 좌우 탭 · 두 번 두드리기 · 두 손가락 · 다시 시도');

  // 안드로이드 뒤로가기: 열린 창을 닫고 true, 닫을 것이 없으면 false
  const back = () => page.evaluate(() => window.mvBack());
  await page.evaluate(() => document.getElementById('btn-settings').click());
  assert.equal(await back(), true, '뒤로가기가 설정 창을 닫는다');
  assert.equal(await page.locator('.modal.is-open').count(), 0);
  // 읽는 화면 → 작품 화면 → 서재 → 앱에 맡김
  assert.equal(await back(), true, '읽는 화면에서는 작품 화면으로 돌아간다');
  await page.locator('#modal-episodes.is-open.is-series').waitFor();
  assert.equal(await back(), true, '작품 화면에서는 서재로 돌아간다');
  await page.locator('#modal-episodes.is-open:not(.is-series)').waitFor();
  assert.equal(await back(), false, '서재에서는 앱에 맡긴다');
  console.log('✓ back: 열린 창 닫기 · 화면 거슬러 올라가기');
} finally {
  await app.close();
}
