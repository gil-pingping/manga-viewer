/**
 * 작품마다 마지막으로 본 회차를 사이트 페이지의 저장소에 적어 두고,
 * 서재의 "이어보기"로 연 때만 그 회차로 옮긴다. 옮기는 중이면 true.
 * 이 APK 는 영상 화면에서 본 회차를 앱에 알려 주지 않아서 여기에 남긴다.
 *
 * toString 으로 페이지에 넣으므로 함수 바깥의 것을 참조하면 안 된다. 0.5초마다 다시 실행된다.
 */
export function lastEpisode(openId, resume) {
  if (window.__mvJump) return true;
  const match = location.pathname.match(/^\/content\/(\d+)\/(\d+)\/?$/);
  if (!match) return false;
  const key = 'mv-last:' + match[1];
  // 열 때 한 번만 옮긴다 — 그 뒤 화면 안에서 고른 회차는 그대로 둔다
  if (resume && sessionStorage.getItem('mv-resumed') !== openId) {
    sessionStorage.setItem('mv-resumed', openId);
    const last = localStorage.getItem(key);
    if (/^[1-9]\d*$/.test(last) && last !== match[2]) {
      window.__mvJump = true;
      location.replace('/content/' + match[1] + '/' + last);
      return true;
    }
  }
  const video = document.querySelector('.tv-video-player video');
  if (video && !video.paused && video.currentTime > 1) localStorage.setItem(key, match[2]);
  return false;
}
