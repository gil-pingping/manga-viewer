import { registerPlugin } from '@capacitor/core';
import { lastEpisode } from './lastEpisode.js';
import { playerNav } from './playerNav.js';
import { skipAgent } from './skipAgent.js';
import { stallReload } from './stallReload.js';

const EpisodePlayer = registerPlugin('EpisodePlayer');

/**
 * 원본 페이지에서 플레이어만 화면에 남기는 스크립트. 'ready' | 'wait' | 'failed' 를 돌려준다.
 * 웹 번들에 두는 이유: 사이트 마크업이 바뀌면 APK 없이 무선 업데이트로 고친다.
 *
 * 플레이어를 DOM 에서 옮기지 않는다 — iframe 은 옮기면 처음부터 다시 열린다.
 */
export const ISOLATE_PLAYER_SCRIPT = `(() => {
  const player = document.querySelector('.tv-video-player');
  if (!player) return 'wait';
  if (player.classList.contains('tv-no-video')) return player.querySelector('.tv-player-retry') ? 'failed' : 'wait';
  if (!player.querySelector('iframe, video')) return 'wait';
  if (!document.getElementById('mv-player-style')) {
    const style = document.createElement('style');
    style.id = 'mv-player-style';
    style.textContent = \`
      html, body { overflow: hidden !important; background: #000 !important; }
      body { visibility: hidden !important; }
      .mv-chain { transform: none !important; filter: none !important; perspective: none !important;
        contain: none !important; container-type: normal !important; will-change: auto !important;
        animation: none !important; opacity: 1 !important; z-index: auto !important; }
      .tv-video-player { visibility: visible !important; position: fixed !important; inset: 0 !important;
        width: 100vw !important; height: 100vh !important; max-width: none !important; max-height: none !important;
        min-height: 0 !important; margin: 0 !important; padding: 0 !important; border: 0 !important;
        border-radius: 0 !important; aspect-ratio: auto !important; z-index: 2147483647 !important;
        background: #000 !important; }
    \`;
    document.head.appendChild(style);
  }
  for (let node = player.parentElement; node && node !== document.body; node = node.parentElement) {
    node.classList.add('mv-chain');
  }
  return 'ready';
})()`;

/**
 * 네이티브가 0.5초마다 돌리는 스크립트: 플레이어만 남기고, 남았으면 건너뛰기와 뒤로 버튼을 붙인다.
 * resume 이면 그 작품에서 마지막으로 본 회차로 옮긴다. openId 는 영상 화면을 한 번 연 것을 가리킨다.
 */
export function buildPlayerScript(autoSkip, { resume = false, openId = Date.now() } = {}) {
  const id = JSON.stringify(String(openId));
  return `(() => {
  try { if ((${lastEpisode})(${id}, ${Boolean(resume)})) return 'wait'; } catch {}
  const state = ${ISOLATE_PLAYER_SCRIPT};
  if (state !== 'ready') return state;
  // 덧붙인 것이 고장 나도 영상은 평소처럼 나와야 한다
  try { (${skipAgent})(${Boolean(autoSkip)}); } catch {}
  try { if ((${playerNav})() === 'close') return 'close'; } catch {}
  try { if ((${stallReload})(${id})) return 'wait'; } catch {}
  return state;
})()`;
}

/** 앱 안 전체 화면으로 회차 영상을 연다. 뒤로가기로 닫힌다. */
export async function openEpisodePlayer(url, {
  autoSkip = true, resume = false, open = (options) => EpisodePlayer.open(options),
} = {}) {
  try {
    await open({ url, script: buildPlayerScript(autoSkip, { resume }) });
  } catch (error) {
    // 새 웹 번들만 받은 옛 APK 에는 네이티브 화면이 없다
    if (error?.code === 'UNIMPLEMENTED') {
      throw new Error('앱 안에서 보려면 새 앱(APK)을 설치해 주세요.');
    }
    throw error;
  }
}
