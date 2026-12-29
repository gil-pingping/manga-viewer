/**
 * 회차 페이지 안에서 도는 오프닝·엔딩 건너뛰기. 영상은 사이트가 재생하고 여기서는 재생 위치만 옮긴다.
 * 건너뛸 시간은 AniSkip, 거기 필요한 MyAnimeList 번호는 Wikidata 에서 사이트의 원제로 찾는다.
 * 바깥으로는 작품 제목·번호, 회차, 영상 길이만 나간다.
 *
 * toString 으로 페이지에 넣으므로 함수 바깥의 것을 참조하면 안 된다.
 * 0.5초마다 다시 실행된다 — 첫 번째만 준비하고 그 뒤에는 tick 만 돈다.
 */
export function skipAgent(autoSkip) {
  if (window.__mvSkip) return window.__mvSkip();

  const NAMES = { op: '오프닝', ed: '엔딩', recap: '지난 줄거리' };
  const TOLERANCE = 4; // AniSkip 이 잰 영상 길이와 이만큼(초) 넘게 다르면 다른 판본이다
  const TAIL = 5; // 끝까지 가는 엔딩은 여기를 남긴다 — 되돌릴 틈을 두고 사이트가 평소처럼 끝낸다
  const TOAST_MS = 6000;

  const malIds = new Map(); // 사이트 작품 번호 → MAL 번호 Promise
  let episode = null;
  let video = null;
  let stale = null; // 앞 회차의 영상에는 새 회차의 시간을 쓰지 않는다
  let lastTime = 0;
  let inputAt = -Infinity;
  let ownTarget = null;
  let toast = null;
  let box = null;
  let drawn = '';

  const getJson = async (url, options) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000), ...options });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  };
  const outside = { credentials: 'omit', referrerPolicy: 'no-referrer' };
  // 문장부호는 남긴다: 'X!' 와 'X!!' 는 다른 시즌이다
  const normal = (title) => String(title || '').normalize('NFKC').toLowerCase()
    .replace(/\s*\(tv\)\s*$/, '')
    .replace(/[\s,]*(第1期|season 1|1기)$/, '')
    .replace(/\s+/g, '');

  /** 제목이 정확히 같고 방영 연도가 같은 TV 시리즈가 하나뿐일 때만 번호를 돌려준다. */
  async function findMalId(workId) {
    let item = null;
    try { item = JSON.parse(sessionStorage.getItem('anilife-detail:' + workId)); } catch { /* 아래에서 다시 받는다 */ }
    item = item || (await getJson('/api/anime/' + workId + '?v=playback-url-v1', { headers: { Accept: 'application/json' } })).item;
    const numbers = (item.episodes || []).map((entry) => Number(entry.number));
    // 13화부터 시작하는 시즌 페이지는 MAL 의 회차 번호와 어긋난다
    if (item.format !== 'TV' || !item.year || !(Math.min(...numbers) <= 1)) return null;

    const titles = [...new Set([item.titleJp, item.title, item.titleOriginal].filter(Boolean))];
    const names = new Set(titles.map(normal));
    const api = 'https://www.wikidata.org/w/api.php?format=json&origin=*&';
    for (const title of titles) {
      const words = String(title).replace(/\(TV\)/i, ' ').replace(/["\\*?~:!()[\]{}|-]/g, ' ').trim();
      const search = await getJson(api + new URLSearchParams({
        action: 'query', list: 'search', srlimit: '20', srsearch: words + ' haswbstatement:P4086',
      }), outside);
      const ids = search.query.search.map((row) => row.title).filter((id) => /^Q\d+$/.test(id));
      if (!ids.length) continue;
      const { entities } = await getJson(api + new URLSearchParams({
        action: 'wbgetentities', ids: ids.join('|'), props: 'labels|aliases|claims', languages: 'ja|en|ko|mul',
      }), outside);
      const found = new Set();
      for (const entity of Object.values(entities)) {
        const values = (property) => (entity.claims?.[property] || [])
          .filter((claim) => claim.rank !== 'deprecated')
          .map((claim) => claim.mainsnak.datavalue?.value);
        // TV 애니 시리즈와 그 시즌만. 같은 이름의 극장판·특별편은 뺀다
        if (!values('P31').some((kind) => kind?.id === 'Q63952888' || kind?.id === 'Q100269041')) continue;
        const years = [...values('P580'), ...values('P577')].map((date) => Number(String(date?.time).slice(1, 5)));
        if (!years.includes(Number(item.year))) continue;
        const labels = [...Object.values(entity.labels || {}), ...Object.values(entity.aliases || {}).flat()]
          .map((label) => label.value)
          .concat(values('P1476').map((value) => value?.text));
        if (labels.some((label) => label && names.has(normal(label)))) values('P4086').forEach((id) => found.add(id));
      }
      // 번호가 둘 이상이면(분할 방영·동명작) 어느 것인지 짐작하지 않는다
      const [only] = found;
      if (found.size) return found.size === 1 && /^\d+$/.test(only) ? Number(only) : null;
    }
    return null;
  }

  async function load(current, workId, number, length) {
    if (!malIds.has(workId)) {
      malIds.set(workId, findMalId(workId).catch(() => { malIds.delete(workId); return null; }));
    }
    const mal = await malIds.get(workId);
    if (!mal) return;
    const data = await getJson('https://api.aniskip.com/v2/skip-times/' + mal + '/' + number +
      '?types[]=op&types[]=ed&types[]=recap&episodeLength=' + length.toFixed(3), outside);
    if (data.found !== true || !Array.isArray(data.results)) return;
    current.segments = data.results.map((row) => ({
      type: row.skipType, start: row.interval?.startTime, end: row.interval?.endTime, length: row.episodeLength,
    }));
  }

  /** 지금 영상 길이에 비춰 말이 되는 구간만. */
  function usable(duration) {
    const list = episode.segments.filter((s) =>
      Object.prototype.hasOwnProperty.call(NAMES, s.type) &&
      [s.start, s.end, s.length].every(Number.isFinite) &&
      Math.abs(s.length - duration) <= TOLERANCE &&
      s.start >= 0 && s.end <= duration + 1 &&
      s.end - s.start >= 5 && s.end - s.start <= (s.type === 'recap' ? 300 : 200));
    const op = list.find((s) => s.type === 'op');
    const ed = list.find((s) => s.type === 'ed');
    // 오프닝이 엔딩과 겹치거나 뒤에 있으면 둘 다 믿지 않는다
    return op && ed && op.end > ed.start ? list.filter((s) => s.type === 'recap') : list;
  }

  const target = (s) => (s.end >= video.duration - TAIL ? video.duration - TAIL : s.end);

  function seek(time) {
    ownTarget = time;
    video.currentTime = time;
  }

  function skip(s) {
    toast = null;
    seek(target(s));
    check();
  }

  function check() {
    if (!episode || episode.path !== location.pathname || !video || video.readyState < 1) return render([]);
    const time = video.currentTime;
    const list = usable(video.duration);
    const inside = list.filter((s) => !episode.undone.has(s.type) && time >= s.start && time < target(s) - 1);
    // 막대를 끌어 직접 들어간 구간은 자동으로 넘기지 않는다
    const held = (s) => episode.userSeek !== null && episode.userSeek >= s.start && episode.userSeek < s.end;
    const automatic = (s) => autoSkip && s.type !== 'recap' && !held(s);
    const next = inside.find(automatic);
    if (next && !video.paused && !video.seeking) {
      seek(target(next));
      toast = { segment: next, until: performance.now() + TOAST_MS };
      return render(inside.filter((s) => s !== next && !automatic(s)), list);
    }
    render(inside.filter((s) => !automatic(s)), list);
  }

  function undo() {
    const { segment } = toast;
    toast = null;
    episode.undone.add(segment.type);
    seek(segment.start);
    check();
  }

  function render(manual, list = []) {
    const host = video?.closest('.art-video-player') || document.querySelector('.tv-video-player');
    if (!host) return;
    // 사이트 플레이어의 건너뛰기 버튼과 겹치지 않게 한다
    host.classList.toggle('mv-skip-ours', list.some((s) => s.type !== 'recap'));
    if (toast && performance.now() >= toast.until) toast = null;
    const rows = [];
    if (toast) rows.push([NAMES[toast.segment.type] + '을 건너뛰었어요', '되돌리기', undo]);
    for (const s of manual) rows.push(['', NAMES[s.type] + ' 건너뛰기', () => skip(s)]);
    const signature = rows.map((row) => row[0] + row[1]).join('/');
    // 같은 내용이면 다시 만들지 않는다 — 누르는 도중에 버튼이 바뀌면 눌리지 않는다
    if (signature === drawn && (!rows.length || box?.parentNode === host)) return;
    drawn = signature;
    box?.remove();
    if (!rows.length) return;
    if (!document.getElementById('mv-skip-style')) {
      const style = document.createElement('style');
      style.id = 'mv-skip-style';
      style.textContent = '.mv-skip{position:absolute;right:24px;bottom:88px;z-index:2147483647;display:flex;' +
        'flex-direction:column;align-items:flex-end;gap:8px;font:16px sans-serif;color:#fff}' +
        '.mv-skip>div{display:flex;align-items:center;gap:14px}' +
        '.mv-skip span{background:rgba(0,0,0,.8);border-radius:6px;padding:12px 14px}' +
        '.mv-skip button{min-height:48px;padding:0 20px;border:1px solid rgba(255,255,255,.55);border-radius:6px;' +
        'background:rgba(0,0,0,.8);color:#fff;font:inherit}' +
        '.mv-skip-ours .player-skip-segment-buttons{display:none!important}';
      document.head.appendChild(style);
    }
    box = document.createElement('div');
    box.className = 'mv-skip';
    box.setAttribute('role', 'status');
    // 여기를 누른 것이 플레이어의 재생·정지로 번지지 않게
    for (const name of ['click', 'dblclick', 'mousedown', 'pointerdown', 'touchstart', 'touchend']) {
      box.addEventListener(name, (event) => event.stopPropagation());
    }
    for (const [message, label, action] of rows) {
      const row = document.createElement('div');
      if (message) row.appendChild(document.createElement('span')).textContent = message;
      const button = row.appendChild(document.createElement('button'));
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', action);
      box.appendChild(row);
    }
    host.appendChild(box);
  }

  function onSeeking() {
    const time = video.currentTime;
    if (ownTarget !== null && Math.abs(time - ownTarget) < 0.5) {
      ownTarget = null;
      return;
    }
    // 손댄 직후의 큰 이동만 오너의 이동이다. 로딩 중의 미세 보정과 사이트의 이어보기는 아니다
    if (performance.now() - inputAt < 1500 && Math.abs(time - lastTime) > 1) episode.userSeek = time;
  }

  function onTime() {
    if (!video.seeking) lastTime = video.currentTime;
    check();
  }

  function tick() {
    const match = location.pathname.match(/^\/content\/(\d+)\/(\d+)\/?$/);
    if (!match) {
      episode = null;
      return render([]);
    }
    if (episode?.path !== location.pathname) {
      if (episode && video) stale = { video, src: video.currentSrc };
      episode = { path: location.pathname, segments: [], asked: false, undone: new Set(), userSeek: null };
      toast = null;
      lastTime = 0;
    }
    const found = document.querySelector('.tv-video-player video');
    const next = found && !(stale?.video === found && stale.src === found.currentSrc) ? found : null;
    if (next !== video) {
      video?.removeEventListener('seeking', onSeeking);
      video?.removeEventListener('timeupdate', onTime);
      video = next;
      video?.addEventListener('seeking', onSeeking);
      video?.addEventListener('timeupdate', onTime);
    }
    // 영상 시작은 기다리게 하지 않는다. 길이를 알게 되면 뒤에서 시간을 받아 온다
    if (video && !episode.asked && Number.isFinite(video.duration) && video.duration > 60) {
      episode.asked = true;
      load(episode, match[1], match[2], video.duration).then(check).catch(() => { /* 정보 없이 평소처럼 */ });
    }
    check();
  }

  for (const name of ['pointerdown', 'pointermove', 'pointerup', 'touchstart', 'touchmove', 'touchend', 'keydown']) {
    window.addEventListener(name, (event) => {
      if (name !== 'pointermove' || event.buttons) inputAt = performance.now();
    }, true);
  }
  window.__mvSkip = tick;
  tick();
}
