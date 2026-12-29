/**
 * 처음 연 영상이 0초에서 시작하지 않고 멈춰 있으면 페이지를 새로 불러온다 (원인은 아직 추정이다).
 * 받는 양이 늘고 있거나 오너가 직접 멈춘 것은 건드리지 않는다. 한 화를 열 때 최대 2번.
 * 새로 불러오는 중이면 true.
 *
 * toString 으로 페이지에 넣으므로 함수 바깥의 것을 참조하면 안 된다. 0.5초마다 다시 실행된다.
 */
export function stallReload(openId) {
  if (window.__mvStall) return window.__mvStall();

  const LIMIT_MS = 10000;
  const MAX = 2;

  let path = '';
  let since = 0;
  let level = -1;
  let loaded = 0;
  let stale = null; // 앞 회차의 영상이 잠깐 남아 있는 동안은 시작한 것으로 보지 않는다
  let video = null;
  let started = false;
  let paused = true;
  let held = false;
  let touchedAt = -Infinity;
  let reloading = false;
  let note = null;

  for (const name of ['pointerdown', 'touchstart', 'keydown']) {
    window.addEventListener(name, () => { touchedAt = performance.now(); }, true);
  }

  function tick() {
    if (reloading) return true;
    const now = performance.now();
    if (!/^\/content\/\d+\/\d+\/?$/.test(location.pathname)) return false;
    if (path !== location.pathname) {
      if (video) stale = { video, src: video.currentSrc };
      path = location.pathname;
      since = now;
      level = -1;
      loaded = 0;
      started = held = false;
      note?.remove();
    }
    video = document.querySelector('.tv-video-player video');
    if (started || !video || (stale?.video === video && stale.src === video.currentSrc)) return false;
    if (video.readyState >= 2) {
      started = true;
      note?.remove();
      return false;
    }
    const end = video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0;
    if (video.paused && !paused && now - touchedAt < 1500) held = true;
    if (!video.paused) held = false;
    paused = video.paused;
    if (video.readyState > level || end > loaded || held || document.hidden) {
      level = Math.max(level, video.readyState);
      loaded = Math.max(loaded, end);
      since = now;
    }
    if (now - since < LIMIT_MS) return false;

    // 횟수는 새로 불러와도 남아야 한다. 적을 수 없으면 새로 불러오지 않는다
    const key = 'mv-reload:' + openId + ':' + path;
    const count = Number(sessionStorage.getItem(key)) || 0;
    if (count < MAX) {
      sessionStorage.setItem(key, count + 1);
      reloading = true;
      location.reload();
      return true;
    }
    if (!note?.isConnected) {
      note = document.createElement('div');
      note.setAttribute('role', 'status');
      note.textContent = '영상이 시작되지 않아요. 뒤로 나갔다가 다시 열어 주세요.';
      note.style.cssText = 'position:absolute;left:50%;top:96px;transform:translateX(-50%);z-index:2147483647;' +
        'width:max-content;max-width:90%;padding:12px 16px;border-radius:6px;background:rgba(0,0,0,.85);' +
        'color:#fff;font:16px sans-serif;pointer-events:none';
      // 전체화면에서도 보이게 플레이어 안쪽에 붙인다
      (document.querySelector('.tv-video-player .art-video-player') || video.closest('.tv-video-player')).appendChild(note);
    }
    return false;
  }

  window.__mvStall = tick;
  return tick();
}
