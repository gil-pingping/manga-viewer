/**
 * 쪽 이동 막대를 잡고 있는 동안만 뜨는 쪽 미리보기.
 *
 * 뜨고 지는 것은 여기서만 정한다. 손을 떼거나 터치가 취소되거나 앱을 벗어나면 스스로
 * 닫고, 바깥(도구 숨김·창 열기·화 바뀜)은 end() 하나만 부른다.
 */
export function createScrubPreview({ slider, box, img, num, pageAt, resolve, delay = 120 }) {
  let held = false;
  let request = 0; // 늦게 도착한 그림을 버리는 표
  let shown = null; // 지금 그리고 있는 쪽
  let ownedUrl = null;

  const dropImage = () => {
    if (ownedUrl) URL.revokeObjectURL(ownedUrl);
    ownedUrl = null;
    img.removeAttribute('src');
  };

  const end = () => {
    held = false;
    request++;
    shown = null;
    dropImage();
    num.textContent = '';
    box.classList.remove('show');
  };

  const show = async () => {
    if (!held) return;
    const pageNum = Number(slider.value);
    const page = pageAt(pageNum);
    if (!page?.url) return;
    num.textContent = `${pageNum}p`;
    box.classList.add('show');
    if (page === shown) return;

    shown = page;
    const mine = ++request;
    dropImage(); // 새 그림이 올 때까지는 번호만
    await new Promise((done) => setTimeout(done, delay));
    if (mine !== request) return;
    let got;
    try {
      got = await resolve(page);
    } catch {
      return;
    }
    if (mine !== request) {
      if (got.owned) URL.revokeObjectURL(got.url);
      return;
    }
    ownedUrl = got.owned ? got.url : null;
    img.src = got.url;
  };

  slider.addEventListener('pointerdown', () => {
    held = true;
    show();
  });
  slider.addEventListener('input', show);
  for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'change', 'blur']) {
    slider.addEventListener(type, end);
  }
  window.addEventListener('blur', end);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') end();
  });

  return { end };
}
