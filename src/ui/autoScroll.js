/** 웹툰 자동 스크롤. 화면을 누르면 멈추고, 아래 작은 막대에서 이어가기·속도·끝내기 */
export const SPEEDS = [20, 35, 55, 80, 110, 150, 200]; // px/초
export const DEFAULT_SPEED = 2;

/**
 * @param atEnd    바닥에 닿았을 때. 더 이어질 게 있으면 true(정주행), 없으면 false
 * @param onSpeed  고른 속도 단계를 저장한다
 */
export function createAutoScroll({ viewport, bar, atEnd, speed = DEFAULT_SPEED, onSpeed }) {
  const toggle = bar.querySelector('[data-auto="toggle"]');
  const label = bar.querySelector('output');
  let level = Math.min(SPEEDS.length - 1, Math.max(0, Number(speed) || 0));
  let active = false;
  let paused = false;
  let pausedByTouch = false;
  let waiting = false;
  let frame = 0;
  let last = 0;
  let carry = 0;
  let wakeLock = null;

  const draw = () => {
    bar.classList.toggle('is-hidden', !active);
    toggle.querySelector('use').setAttribute('href', paused ? '#i-play' : '#i-pause');
    toggle.setAttribute('aria-label', paused ? '이어서 내리기' : '멈춤');
    label.textContent = `속도 ${level + 1}`;
  };

  // 손을 안 대고 읽는 동안 화면이 꺼지지 않게. 지원하지 않으면 그냥 둔다
  const keepAwake = async (on) => {
    try {
      if (on) {
        const lock = await navigator.wakeLock?.request('screen');
        if (active && !paused) wakeLock = lock;
        else lock?.release();
      } else {
        const lock = wakeLock;
        wakeLock = null;
        await lock?.release();
      }
    } catch {
      /* 화면 꺼짐 방지는 있으면 좋은 것 */
    }
  };

  const atBottom = () => viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 2;

  const tick = (now) => {
    carry += (SPEEDS[level] * Math.min(now - last, 100)) / 1000;
    last = now;
    const step = Math.floor(carry);
    if (step) {
      carry -= step;
      // CSS 의 부드러운 스크롤을 타면 더해지지 않는다
      viewport.scrollBy({ top: step, behavior: 'instant' });
    }
    if (atBottom() && !waiting) {
      waiting = true;
      Promise.resolve(atEnd()).then((more) => {
        waiting = false;
        if (!more && atBottom()) stop();
      });
    }
    if (active && !paused) frame = requestAnimationFrame(tick);
  };

  const run = () => {
    cancelAnimationFrame(frame);
    last = performance.now();
    frame = requestAnimationFrame(tick);
    keepAwake(true);
  };

  const pause = () => {
    if (!active || paused) return;
    paused = true;
    cancelAnimationFrame(frame);
    keepAwake(false);
    draw();
  };

  const resume = () => {
    if (!active || !paused) return;
    paused = false;
    run();
    draw();
  };

  function start() {
    active = true;
    paused = false;
    carry = 0;
    waiting = false;
    run();
    draw();
  }

  function stop() {
    if (!active) return;
    active = false;
    paused = false;
    cancelAnimationFrame(frame);
    keepAwake(false);
    draw();
  }

  bar.addEventListener('click', (e) => {
    const action = e.target.closest('[data-auto]')?.dataset.auto;
    if (action === 'toggle') paused ? resume() : pause();
    else if (action === 'stop') stop();
    else if (action === 'slower' || action === 'faster') {
      level = Math.min(SPEEDS.length - 1, Math.max(0, level + (action === 'faster' ? 1 : -1)));
      onSpeed?.(level);
      draw();
    }
  });

  viewport.addEventListener('touchstart', () => {
    pausedByTouch = active && !paused;
    pause();
  }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') pause();
  });

  return {
    start,
    stop,
    pause,
    /** 방금 그 손가락이 멈추려고 누른 것인가 — 그 탭은 도구를 여닫지 않는다 */
    consumeTap() {
      const used = pausedByTouch;
      pausedByTouch = false;
      return used;
    },
  };
}
