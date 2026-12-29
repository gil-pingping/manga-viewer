/**
 * 영상 위쪽의 "← 뒤로", 작품 제목·회차, 이전화·다음화.
 * 플레이어 컨트롤과 함께 나타났다 사라지고, 이동은 사이트에 있는 버튼을 대신 누른다.
 *
 * toString 으로 페이지에 넣으므로 함수 바깥의 것을 참조하면 안 된다.
 * 0.5초마다 다시 실행된다. 'close' 를 돌려주면 네이티브에게 나가겠다는 뜻이다.
 */
export function playerNav() {
  if (window.__mvNav) return window.__mvNav();

  // APK 1.7.0 은 'close' 를 모르고 덮개의 "닫기" 버튼만 보여준다. 안 누르면 이 시간 뒤 영상으로 돌아온다
  const CLOSE_MS = 6000;
  const INTRO_MS = 4000;

  let closeUntil = 0;
  let introUntil = 0;
  let path = '';
  let drawn = '';
  let box = null;

  const videos = () => document.querySelectorAll('.tv-video-player video');
  // 사이트의 이전화·다음화 버튼. 갈 곳이 없으면 비활성이다
  const siteButton = (word) => [...document.querySelectorAll('.tv-now-playing > button')]
    .find((b) => !b.disabled && b.querySelector('small')?.textContent === word);

  function leave() {
    videos().forEach((v) => v.pause());
    // 전체화면은 덮개보다 위에 있어서 먼저 나와야 "닫기" 가 보인다
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    closeUntil = performance.now() + CLOSE_MS;
  }

  function button(label, action) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.addEventListener('click', action);
    return el;
  }

  function tick() {
    if (performance.now() < closeUntil) {
      videos().forEach((v) => v.pause()); // 늦게 시작한 자동 재생이 덮개 뒤에서 소리를 내지 않게
      return 'close';
    }
    const player = document.querySelector('.tv-video-player');
    const art = player?.querySelector('.art-video-player');
    const host = art || player;
    const number = location.pathname.match(/^\/content\/\d+\/(\d+)\/?$/)?.[1];
    if (!host || !number) return '';

    if (path !== location.pathname) {
      path = location.pathname;
      introUntil = performance.now() + INTRO_MS;
    }
    const title = document.querySelector('.tv-now-playing strong')?.textContent || '';
    const prev = Boolean(siteButton('이전화'));
    const next = Boolean(siteButton('다음화'));
    const signature = JSON.stringify([number, title, prev, next]);
    if (signature !== drawn || box.parentNode !== host) {
      drawn = signature;
      box?.remove();
      if (!document.getElementById('mv-nav-style')) {
        const style = document.createElement('style');
        style.id = 'mv-nav-style';
        style.textContent = '.mv-nav{position:absolute;left:0;right:0;top:0;z-index:2147483647;display:flex;' +
          'align-items:center;gap:12px;padding:12px 16px;font:16px sans-serif;color:#fff;pointer-events:none;' +
          'visibility:hidden}' +
          '.mv-nav span{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;' +
          'background:rgba(0,0,0,.8);border-radius:6px;padding:14px}' +
          '.mv-nav span+button{margin-left:auto}' +
          '.mv-nav button{pointer-events:auto;min-height:48px;min-width:48px;padding:0 18px;border-radius:6px;' +
          'border:1px solid rgba(255,255,255,.55);background:rgba(0,0,0,.8);color:#fff;font:inherit}' +
          '.art-control-show>.mv-nav,.mv-nav.mv-nav-on{visibility:visible}' +
          '.art-video-player.art-lock>.mv-nav{visibility:hidden}';
        document.head.appendChild(style);
      }
      box = document.createElement('div');
      box.className = 'mv-nav';
      // 여기를 누른 것이 플레이어의 재생·정지로 번지지 않게
      for (const name of ['click', 'dblclick', 'mousedown', 'pointerdown', 'touchstart', 'touchend']) {
        box.addEventListener(name, (event) => event.stopPropagation());
      }
      box.appendChild(button('← 뒤로', leave));
      box.appendChild(document.createElement('span')).textContent = (title ? title + ' · ' : '') + number + '화';
      if (prev) box.appendChild(button('‹ 이전화', () => siteButton('이전화')?.click()));
      if (next) box.appendChild(button('다음화 ›', () => siteButton('다음화')?.click()));
      host.appendChild(box);
    }
    // 컨트롤 표시 클래스가 없는 플레이어(연결형 iframe)에서는 계속 보인다
    box.classList.toggle('mv-nav-on', !art || performance.now() < introUntil);
    return '';
  }

  window.__mvNav = tick;
  return tick();
}
