/**
 * 중계 서버의 자격·기기 등록·사용량 제한·리다이렉트 검사.
 * 상류 fetch 만 가짜로 바꾸고 Worker 를 그대로 부른다.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import worker from '../worker/index.js';
import { assertFetchableUrl } from '../src/shared/proxyRules.js';

const sha = (text) => createHash('sha256').update(text).digest('hex');
const token = randomBytes(24).toString('hex');
const deviceKey = randomBytes(32).toString('hex');
const store = new Map();
const env = {
  MV_TOKEN: token,
  DEVICES: { get: async (k) => store.get(k) ?? null, put: async (k, v) => void store.set(k, v) },
};

const call = (path, { credential, body, extra = {} } = {}) =>
  worker.fetch(
    new Request(`https://x.example${path}`, {
      method: body ? 'POST' : 'GET',
      headers: credential ? { 'X-MV-Token': credential } : {},
      body: body && JSON.stringify(body),
    }),
    { ...env, ...extra }
  );
const register = (credential, key = sha(deviceKey), version = 'v1.5.1') =>
  call('/api/device', { credential, body: { key, version } });
const devices = () => JSON.parse(store.get('devices'));

// 승인 전 열쇠는 아무것도 못 한다
assert.equal((await register(deviceKey)).status, 401);
assert.equal((await register('')).status, 401);

// 토큰으로 등록 → 해시·버전·시각·자격 종류만 남는다
assert.equal((await register(token)).status, 200);
assert.deepEqual(Object.keys(devices()[sha(deviceKey)]).sort(), ['auth', 'first', 'seen', 'version']);
assert.equal(devices()[sha(deviceKey)].auth, 'token');

// 승인하면 열쇠만으로 통과한다
const approved = { MV_DEVICE_HASH: `aa, ${sha(deviceKey)}` };
const relayed = await call('/api/fetch-page?url=http://127.0.0.1/', { credential: deviceKey, extra: approved });
assert.equal(relayed.status, 400, '인증은 통과하고 내부망 차단에 걸린다');
assert.equal(
  (await call('/api/device', { credential: deviceKey, body: { key: sha(deviceKey), version: 'v1.5.2' }, extra: approved })).status,
  200
);
assert.equal(devices()[sha(deviceKey)].auth, 'device');
assert.equal(devices()[sha(deviceKey)].version, 'v1.5.2');
// 해시 자체는 자격이 아니다
assert.equal((await call('/api/render-page', { credential: sha(deviceKey), extra: approved })).status, 401);

// 형식·개수 제한
assert.equal((await register(token, 'nope')).status, 400);
assert.equal((await register(token, sha('a'), 'https://example.test/read')).status, 400);
for (const n of [1, 2, 3, 4]) assert.equal((await register(token, sha(`d${n}`))).status, 200);
assert.equal((await register(token, sha('d5'))).status, 429);

// 열쇠를 잃었을 때만 여는 등록 창: 등록만 받고 중계는 여전히 막는다
store.clear();
const open = { MV_DEVICE_OPEN: '1' };
const body = { key: sha(deviceKey), version: 'v1.5.2' };
assert.equal((await call('/api/device', { credential: deviceKey, body, extra: open })).status, 200);
assert.equal(devices()[sha(deviceKey)].auth, 'open');
assert.equal((await call('/api/fetch-page?url=https://pub.example/', { credential: deviceKey, extra: open })).status, 401);
assert.equal((await register(deviceKey)).status, 401, '창을 닫으면 다시 막힌다');

// 사용량 제한은 자격보다 먼저
const limited = { LIMITER: { limit: async () => ({ success: false }) } };
assert.equal((await call('/api/render-page', { credential: token, extra: limited })).status, 429);
assert.equal((await call('/api/auth?t=wrong', { extra: limited })).status, 429);

// 내부망 대역
for (const bad of [
  'http://100.100.1.2/', 'http://0.1.2.3/', 'http://2130706433/', 'http://[::]/', 'http://printer.local/',
  'http://localhost./', 'http://224.0.0.1/', 'http://[::ffff:8.8.8.8]/',
]) {
  assert.throws(() => assertFetchableUrl(bad, false), /사설망/, bad);
}
for (const ok of ['http://100.200.1.2/', 'https://fc2.example/', 'https://ffmpeg.example/']) {
  assert.doesNotThrow(() => assertFetchableUrl(ok, false), ok);
}

// 공개 주소가 내부망으로 넘기면 따라가지 않는다
const realFetch = globalThis.fetch;
const asked = [];
globalThis.fetch = async (url) => {
  asked.push(String(url));
  if (url === 'https://pub.example/a') return new Response(null, { status: 302, headers: { location: '/b' } });
  if (url === 'https://pub.example/b') return new Response('<p>ok</p>');
  return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } });
};
try {
  const fine = await call('/api/fetch-page?url=https://pub.example/a', { credential: token });
  assert.equal(await fine.text(), '<p>ok</p>');
  const evil = await call('/api/fetch-page?url=https://evil.example/', { credential: token });
  assert.equal(evil.status, 502);
  assert.ok(!asked.some((url) => url.includes('169.254')));
} finally {
  globalThis.fetch = realFetch;
}

console.log('중계 자격·기기 등록·제한·리다이렉트 통과');
