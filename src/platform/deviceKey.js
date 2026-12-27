import { CapacitorHttp } from '@capacitor/core';
import { getKv, putKv } from '../catalogStore.js';
import { OTA_ORIGIN } from '../core/otaManifest.js';
import { APP_VERSION } from '../version.js';

/**
 * 이 태블릿만 아는 중계 열쇠.
 *
 * 기기에서 만들고 IndexedDB 에만 둔다 — 빌드 결과물에도 서버에도 원문이 없다.
 * (localStorage 는 이 기기에서 프로세스가 죽으면 날아간 적이 있어 쓰지 않는다.)
 */
const KV_KEY = 'deviceKey';

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function loadDeviceKey() {
  const saved = await getKv(KV_KEY);
  if (/^[a-f0-9]{64}$/.test(saved || '')) return saved;
  const key = hex(crypto.getRandomValues(new Uint8Array(32)));
  await putKv(KV_KEY, key);
  return key;
}

/** 서버에는 해시와 앱 버전만 알린다. 돌려주는 값은 해시 — 앞 6자리가 "기기 번호"다 */
export async function registerDevice(key, credential) {
  const hash = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  if (credential) {
    await CapacitorHttp.post({
      url: `${OTA_ORIGIN}/api/device`,
      headers: { 'Content-Type': 'application/json', 'X-MV-Token': credential },
      data: { key: hash, version: APP_VERSION },
      connectTimeout: 10000,
      readTimeout: 10000,
    }).catch(() => {}); // 오프라인이면 다음 부팅에 다시 알린다
  }
  return hash;
}
