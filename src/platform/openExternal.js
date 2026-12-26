import { isNativeApp } from './nativeHttp.js';

/** http(s) 주소만 통과시킨다. 아니면 null */
export function webUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * 앱 안이 아니라 크롬 앱에서 연다. 새 네이티브 코드 없이 되는 길이다:
 * Capacitor 는 앱 밖 주소를 ACTION_VIEW 로 넘기고, 크롬은 googlechrome://navigate?url= 을 받는다.
 * 크롬이 없으면 아무 일도 일어나지 않으므로, 앱이 그대로 앞에 있으면 기본 브라우저로 다시 연다.
 */
export function openInChrome(value, { native = isNativeApp(), win = window, wait = 1500 } = {}) {
  const url = webUrl(value);
  if (!url) return false;
  if (!native) {
    win.open(url, '_blank', 'noopener');
    return true;
  }

  const doc = win.document;
  let left = false;
  const leave = () => { left = true; };
  win.addEventListener('blur', leave);
  doc.addEventListener('visibilitychange', leave);
  // 크롬은 뒤에 붙은 문자열을 디코딩 없이 그대로 쓰므로 인코딩하지 않는다
  win.location.href = `googlechrome://navigate?url=${url}`;
  win.setTimeout(() => {
    win.removeEventListener('blur', leave);
    doc.removeEventListener('visibilitychange', leave);
    if (!left && doc.visibilityState === 'visible') win.location.href = url;
  }, wait);
  return true;
}
