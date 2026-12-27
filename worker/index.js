/**
 * Cloudflare Worker — 앱 껍데기와 프록시를 한 오리진에서 낸다.
 *
 * 라우트
 *   GET      /api/proxy-image?url=&ref=   이미지 바이너리 중계 (스트리밍)
 *   GET      /api/fetch-page?url=         HTML 가져오기
 *   GET|POST /api/auth?t=                 토큰 확인 후 쿠키 발급
 *   POST     /api/device                  태블릿 열쇠(해시) 등록·접속 기록
 *   GET      /api/render-page             501 — Worker 에는 브라우저가 없다
 *   그 밖에                                정적 자산
 *
 * 프록시가 필요한 이유는 표시가 아니라 **저장**이다. 실측: 타 오리진에서
 * `<img>` 로는 보이지만 `Access-Control-Allow-Origin` 이 없어 `fetch` 로
 * 바이트를 읽을 수 없다. 오프라인 서재는 바이트가 필요하다.
 *
 * 왜 인증이 붙는가: 이 주소는 인터넷에 공개된다. 그냥 두면 누구나 쓰는
 * 오픈 프록시가 되어 남의 트래픽을 대신 내주게 된다.
 *
 * 자격은 둘이다. MV_TOKEN(웹판에서 `?t=` 로 넣는 값)과, 태블릿이 스스로 만든 열쇠.
 * 태블릿 열쇠는 서버에 SHA-256 만 둔다(MV_DEVICE_HASH 시크릿, 쉼표로 여러 개).
 * 어느 쪽도 앱 번들에 넣지 않는다 — 번들은 누구나 받는 파일이다.
 */

import {
  assertFetchableUrl,
  imageRequestHeaders,
  pageRequestHeaders,
  upstreamFetch,
} from '../src/shared/proxyRules.js';
import {
  ANILIFE_API_ORIGIN,
  ANILIFE_ORIGIN,
  anilifeMediaRequestHeaders,
  anilifeStreamRequestHeaders,
  assertAnilifeStreamUrl,
  assertAnilifeWatchId,
  parseAnilifeBuildVersion,
} from '../src/shared/anilifeRules.js';

const COOKIE_NAME = 'mv_auth';
const COOKIE_MAX_AGE = 31536000; // 1년

function json(status, payload, extraHeaders) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

function textError(status, message) {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

/* ==================================================================== */
/* 인증                                                                  */
/* ==================================================================== */

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 길이·내용 모두 시간에 의존하지 않게 비교한다 */
function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function readCookie(request, name) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
}

/**
 * 통과하면 `{ kind }`, 아니면 `{ denied }`.
 *
 * 토큰이 설정돼 있지 않으면 모든 /api 를 막는다. 실수로 시크릿 없이 배포했을 때
 * "누구나 쓰는 프록시"가 되는 것보다 "내가 못 쓰는 프록시"가 낫다.
 */
async function authorize(request, env) {
  if (!env.MV_TOKEN) {
    return {
      denied: textError(
        503,
        'MV_TOKEN 시크릿이 설정되지 않았습니다.\n' +
          'npx wrangler secret put MV_TOKEN 으로 넣은 뒤 다시 배포하세요.'
      ),
    };
  }

  const expected = await sha256Hex(env.MV_TOKEN);
  if (constantTimeEqual(readCookie(request, COOKIE_NAME), expected)) return { kind: 'cookie' };

  /**
   * 네이티브 앱(APK)은 쿠키 세션이 없다 — 자격을 요청에 직접 실어 보낸다.
   * 왜 필요한가: 통신사에 따라 만화 사이트·CDN 의 TLS 를 리셋하는 회선이
   * 있어(실측: SNI 필터) 기기 직접 연결이 통째로 죽는다. 그때 Worker 를
   * 중계로 쓰는 폴백이 이 경로다.
   */
  const url = new URL(request.url);
  const direct = request.headers.get('x-mv-token') || url.searchParams.get('t') || '';
  if (direct) {
    if (constantTimeEqual(String(direct), env.MV_TOKEN)) return { kind: 'token' };

    const hash = await sha256Hex(direct);
    const approved = String(env.MV_DEVICE_HASH || '').split(',');
    if (approved.some((item) => constantTimeEqual(item.trim(), hash))) return { kind: 'device' };
  }

  return {
    denied: json(401, {
      ok: false,
      error: '인증이 필요합니다. 토큰이 붙은 주소로 한 번 열어주세요 (?t=...).',
      needsAuth: true,
    }),
  };
}

const DEVICE_LIST = 'devices';
const MAX_DEVICES = 5;

/**
 * 태블릿이 부팅할 때 자기 열쇠의 해시와 앱 버전을 알린다.
 *
 * 승인 전 열쇠를 처음 알아내는 길이고, 태블릿이 어느 버전으로 넘어왔는지 확인하는 기록이다.
 * 남기는 것은 해시·앱 버전·시각·자격 종류뿐 — 주소나 읽은 만화는 남기지 않는다.
 */
async function handleDevice(request, env, kind) {
  if (request.method !== 'POST') return json(405, { ok: false, error: 'POST 만 받습니다.' });
  if (!env.DEVICES) return json(503, { ok: false, error: '기기 저장소가 연결되지 않았습니다.' });

  let body = null;
  try {
    body = await request.json();
  } catch {
    /* 아래 형식 검사에서 거른다 */
  }
  const { key, version } = body || {};
  if (!/^[a-f0-9]{64}$/.test(key || '') || !/^v\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version || '')) {
    return json(400, { ok: false, error: '형식이 맞지 않습니다.' });
  }

  const devices = JSON.parse((await env.DEVICES.get(DEVICE_LIST)) || '{}');
  if (!devices[key] && Object.keys(devices).length >= MAX_DEVICES) {
    return json(429, { ok: false, error: '등록 가능한 기기 수를 넘었습니다.' });
  }
  const seen = new Date().toISOString();
  devices[key] = { version, auth: kind, first: devices[key]?.first || seen, seen };
  await env.DEVICES.put(DEVICE_LIST, JSON.stringify(devices));
  return json(200, { ok: true });
}

async function handleAuth(request, env) {
  if (!env.MV_TOKEN) {
    return json(503, { ok: false, error: 'MV_TOKEN 시크릿이 설정되지 않았습니다.' });
  }

  const url = new URL(request.url);
  let token = url.searchParams.get('t');

  if (!token && request.method === 'POST') {
    try {
      const body = await request.json();
      token = body && body.token;
    } catch {
      // 본문이 JSON 이 아니면 토큰 없음으로 취급한다
    }
  }

  if (!token || !constantTimeEqual(String(token), env.MV_TOKEN)) {
    return json(401, { ok: false, error: '토큰이 맞지 않습니다.' });
  }

  const hash = await sha256Hex(env.MV_TOKEN);
  // http 로 띄운 로컬 개발에서는 Secure 쿠키가 저장되지 않는다
  const secure = url.protocol === 'https:' ? ' Secure;' : '';

  return json(
    200,
    { ok: true },
    {
      'Set-Cookie':
        `${COOKIE_NAME}=${hash}; Path=/; HttpOnly;${secure} ` +
        `SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`,
    }
  );
}

/* ==================================================================== */
/* 라우트                                                                */
/* ==================================================================== */

/**
 * 이미지 중계. 본문을 버퍼에 담지 않고 그대로 흘려보낸다.
 *
 * 무료 티어 CPU 는 요청당 10ms 다. 수 MB 를 arrayBuffer 로 받으면 그것만으로
 * 한도에 닿는다. 스트리밍하면 CPU 를 거의 쓰지 않는다.
 */
async function handleProxyImage(request) {
  const url = new URL(request.url);
  const target = url.searchParams.get('url');
  const ref = url.searchParams.get('ref');

  if (!target) return textError(400, 'url 파라미터가 필요합니다.');

  let parsed;
  try {
    // Cloudflare 에는 사설망이 없고 이 주소는 공개돼 있다 → 항상 막는다
    parsed = assertFetchableUrl(target, false);
  } catch (err) {
    return textError(400, err.message);
  }

  let upstream;
  try {
    upstream = await upstreamFetch(parsed.href, imageRequestHeaders(ref, parsed.origin + '/'));
  } catch (err) {
    return textError(502, '이미지 중계 실패: ' + err.message);
  }

  if (!upstream.ok) {
    return textError(502, `원본 이미지 서버가 요청을 거부했습니다 (${upstream.status}).`);
  }

  const contentType = upstream.headers.get('content-type') || '';
  if (contentType.includes('text/html')) {
    // 이미지 자리에 HTML 이 오면 링크가 만료됐거나 차단 페이지다
    return textError(502, '이미지 대신 HTML이 돌아왔습니다. 링크가 만료되었을 수 있습니다.');
  }

  /**
   * 컷을 .css/.woff 위장 주소로 서빙하는 사이트(뉴토키 실측: content-type 이
   * text/css 인 진짜 이미지 바이트)가 있다. 여기는 이미지 전용 엔드포인트다 —
   * image/* 가 아니면 image/jpeg 로 바꿔 단다. 브라우저는 실제 바이트로
   * 디코더를 고르므로 webp 여도 렌더된다. 위장 content-type 을 그대로 두면
   * nosniff 와 만나 <img> 를 막는 브라우저가 있다.
   */
  const safeType = contentType.startsWith('image/') ? contentType : 'image/jpeg';

  return new Response(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': safeType,
      // 원격 SVG 등이 같은 오리진 문서로 실행되지 않게 막는다
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, max-age=86400',
    },
  });
}

/**
 * 업스트림이 선언한 charset 으로 HTML 을 읽는다.
 *
 * `Response.text()` 는 선언된 charset 과 무관하게 항상 UTF-8 로 디코딩한다(Fetch 표준).
 * 그래서 CP949 사이트(실측 wftoon227.com — 본문이 `iconv -f CP949` 로만 풀린다)의 제목·링크
 * 글자가 여기서 U+FFFD 로 죽었다. 죽은 글자로는 수집기가 `다음화`/`이전화` 를 못 찾아
 * 쿼리 증가 추측으로 떨어지고, 작품 id 가 올라가 "다음 화" 가 다른 만화로 갔다.
 * Worker 는 웹 경로이면서 네이티브의 중계 경로라 두 길 모두 이 버그를 지나갔다.
 *
 * ponytail: `src/platform/nativeHttp.js` 의 `pickCharset` 과 같은 규칙을 여기 한 번 더 둔다 —
 * 그 파일은 `@capacitor/core` 를 import 해서 Worker 번들에 넣을 수 없다.
 * 규칙이 셋 이상으로 늘면 `src/shared/proxyRules.js` 로 옮길 것.
 */
const CP949_ALIASES = /^(euc-kr|euckr|ks_c_5601-1987|ks_c_5601|ksc5601|ksc_5601|cp949|(x-)?windows-949)$/;

function decodeUpstreamHtml(bytes, contentType) {
  const fromHeader = /charset\s*=\s*["']?\s*([\w:.+-]+)/i.exec(contentType || '')?.[1];
  // 헤더에 없으면 앞 2KB 의 meta 를 latin1(throw 없는 단일바이트)로 스니핑한다
  const head = fromHeader ? '' : new TextDecoder('latin1').decode(bytes.slice(0, 2048));
  const declared = fromHeader || /<meta[^>]+charset\s*=\s*["']?\s*([\w:.+-]+)/i.exec(head)?.[1];
  const label = (declared || 'utf-8').trim().toLowerCase();
  try {
    return new TextDecoder(CP949_ALIASES.test(label) ? 'euc-kr' : label).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes); // 모르는 라벨이면 UTF-8 (생성자만 던진다)
  }
}

async function handleFetchPage(request) {
  const url = new URL(request.url);
  const target = url.searchParams.get('url');

  if (!target) return json(400, { ok: false, error: 'url 파라미터가 필요합니다.' });

  let parsed;
  try {
    parsed = assertFetchableUrl(target, false);
  } catch (err) {
    return json(400, { ok: false, error: err.message });
  }

  let upstream;
  try {
    upstream = await upstreamFetch(parsed.href, pageRequestHeaders(parsed.origin + '/'));
  } catch (err) {
    return json(502, { ok: false, error: '페이지를 가져오지 못했습니다: ' + err.message });
  }

  if (!upstream.ok) {
    return json(502, { ok: false, error: `사이트가 ${upstream.status} 응답을 반환했습니다.` });
  }

  /**
   * text/plain 으로 돌려준다. 클라이언트는 DOMParser 로 파싱하므로 문제없고,
   * 이 주소를 직접 열었을 때 원격 HTML 이 우리 오리진 문서로 실행되지 않는다.
   */
  const html = decodeUpstreamHtml(
    new Uint8Array(await upstream.arrayBuffer()),
    upstream.headers.get('Content-Type')
  );

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}

async function handleAnilifeMedia(request) {
  const id = new URL(request.url).searchParams.get('id');
  try {
    assertAnilifeWatchId(id);
  } catch (error) {
    return textError(400, error.message);
  }

  try {
    const watchUrl = `${ANILIFE_ORIGIN}/watch?id=${id}`;
    const watch = await upstreamFetch(watchUrl, pageRequestHeaders(`${ANILIFE_ORIGIN}/`));
    if (!watch.ok) return textError(502, `애니 페이지가 ${watch.status} 응답을 반환했습니다.`);

    const buildVersion = parseAnilifeBuildVersion(await watch.text());
    const media = await upstreamFetch(
      `${ANILIFE_API_ORIGIN}/v1/media/${id}`,
      anilifeMediaRequestHeaders(
        id,
        buildVersion,
        request.headers.get('User-Agent') || undefined
      )
    );
    if (!media.ok) return textError(502, `애니 서버가 ${media.status} 응답을 반환했습니다.`);

    return new Response(media.body, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return textError(502, `애니 재생 정보를 받지 못했습니다: ${error.message}`);
  }
}

async function handleAnilifeStream(request) {
  let target;
  try {
    target = assertAnilifeStreamUrl(new URL(request.url).searchParams.get('url'));
  } catch (error) {
    return textError(400, error.message);
  }

  try {
    const upstream = await upstreamFetch(
      target.href,
      anilifeStreamRequestHeaders(
        request.headers.get('User-Agent') || undefined,
        request.headers.get('Range') || ''
      )
    );
    if (!upstream.ok) return textError(502, `애니 스트림이 ${upstream.status} 응답을 반환했습니다.`);

    const headers = new Headers({
      'Content-Type': upstream.headers.get('Content-Type') || 'application/octet-stream',
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    });
    for (const name of ['Content-Length', 'Accept-Ranges', 'Content-Range']) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    return textError(502, `애니 스트림 중계 실패: ${error.message}`);
  }
}

/**
 * Worker 에는 브라우저가 없다.
 *
 * Browser Rendering 은 유료 기능이라 무료 배포에서는 쓸 수 없다. 그런 페이지는
 * Android 앱(WebView 직접 렌더)에서 열라고 알려주는 것이 유일하게 쓸모 있는 응답이다.
 */
function handleRenderPage() {
  return json(501, {
    ok: false,
    error:
      '이 사이트는 이미지를 나중에 불러오는데, 여기서는 서버가 대신 열어볼 수 없습니다.\n' +
      'Android 앱에서 열어 주세요 — 앱은 페이지를 직접 렌더해서 컷을 찾습니다.',
  });
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;

    if (path === '/ota/latest.json') {
      const response = await env.ASSETS.fetch(request);
      if (!response.ok) return response;
      const headers = new Headers(response.headers);
      headers.set('Cache-Control', 'no-store');
      headers.set('Access-Control-Allow-Origin', '*');
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(response.body, { status: response.status, headers });
    }

    if (!path.startsWith('/api/')) {
      // run_worker_first 설정상 여기까지 오는 일은 드물다. 방어적으로 넘긴다
      return env.ASSETS.fetch(request);
    }

    // 사용량 제한은 자격 검사보다 먼저 — 틀린 자격으로 두드리는 것도 센다
    if (env.LIMITER) {
      const { success } = await env.LIMITER.limit({
        key: request.headers.get('cf-connecting-ip') || 'unknown',
      });
      if (!success) return json(429, { ok: false, error: '요청이 너무 많습니다. 잠시 뒤 다시 시도하세요.' });
    }

    if (path === '/api/auth') return handleAuth(request, env);

    const { kind, denied } = await authorize(request, env);
    // 태블릿이 열쇠를 잃으면(앱 데이터 삭제·재설치) 새 열쇠를 등록할 자격이 없다.
    // 그때만 MV_DEVICE_OPEN 을 1 로 켜서 등록만 받는다 — 승인은 여전히 손으로 한다
    const openRegistration = path === '/api/device' && env.MV_DEVICE_OPEN === '1';
    if (denied && !openRegistration) return denied;

    if (path === '/api/device') return handleDevice(request, env, kind || 'open');

    if (path === '/api/proxy-image') return handleProxyImage(request);
    if (path === '/api/fetch-page') return handleFetchPage(request);
    if (path === '/api/anilife-media') return handleAnilifeMedia(request);
    if (path === '/api/anilife-stream') return handleAnilifeStream(request);
    if (path === '/api/render-page') return handleRenderPage();

    return json(404, { ok: false, error: '없는 경로입니다.' });
  },
};
