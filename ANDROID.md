# Android APK

Cloudflare가 만화 사이트를 대신 호출하지 않는다. APK가 태블릿 네트워크로 HTML과 이미지를
직접 받으므로 데이터센터 IP만 막는 사이트도 대상 사이트가 태블릿을 허용하면 동작한다.

## 설치

빌드 결과:

```
android/app/build/outputs/apk/debug/app-debug.apk
```

파일을 태블릿으로 옮겨 한 번 설치한다. USB 디버깅을 켜고 연결했다면 맥에서 아래 명령으로
바로 설치할 수도 있다.

```sh
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

APK 기능:

- 주소 하나로 화 수집, 이전화·다음화 이동
- 403·로그인·JavaScript 렌더링 페이지는 앱 안 WebView로 자동 전환
- WebView에서 로그인 후 **가져오기**를 누르면 같은 쿠키로 이미지 다운로드
- 애니라이프 회차 주소(`anilife…tv/content/작품/화`)를 넣으면 사이트 플레이어만 가로 전체 화면으로 재생, 뒤로가기로 서재
- 애니 오프닝·엔딩 자동 건너뛰기(설정에서 끔), 지난 줄거리는 버튼만. 시간은 AniSkip, 작품 번호는 Wikidata (`src/platform/skipAgent.js`, 무선 업데이트로 수정)
- 영상 위쪽의 "← 뒤로", 작품 제목·회차, 이전화·다음화 (`src/platform/playerNav.js`). APK 1.7.0 에서는 "← 뒤로" 뒤에 "닫기" 를 한 번 더 누른다
- 회차 주소로 연 영상은 서재 애니 칸에 작품별로 남는다 (`src/core/tvShelf.js`). "이어보기"는 영상 화면에서 마지막으로 본 회차로 옮긴다 (`src/platform/lastEpisode.js`)
- 처음 연 영상이 0초에서 멈추면 한 화에 최대 2번 새로 불러온다 (`src/platform/stallReload.js`, 원인은 추정)
- 다음 APK 에 넣을 것: "← 뒤로" 한 번에 닫기(코드는 들어 있음), 영상 화면이 닫힐 때 마지막 회차 주소를 앱에 알려 주기
- 한 장·두 장·세로 스크롤, RTL/LTR, 확대·스와이프·자동 넘김
- 10화 연속 담기, IndexedDB 오프라인 서재, CBZ/ZIP·이미지 파일 열기
- 태블릿 VPN 사용 가능: 만화 요청도 태블릿 VPN 경로를 탄다

사이트가 계정, CAPTCHA, 기기 인증, 지역 제한을 요구하면 앱 안 WebView에서 그 절차는 직접
끝내야 한다. 사이트 자체가 Android WebView나 해당 VPN IP를 차단하면 앱이 그 정책까지
깨지는 못한다.

## 맥에서 웹 코드 업데이트

```sh
npm test && npm run deploy
```

기존 Worker 정적 자산과 서명된 OTA ZIP이 같이 배포된다. 태블릿에서 앱을 완전히 닫았다가
다시 열면 새 번들을 확인하고 한 번 재시작한다. APK 재설치와 맥 상시 실행은 필요 없다.
다운로드 실패 시 현재 버전으로 계속 열리고, 새 번들이 부팅에 실패하면 기본 APK로 롤백한다.

첫 설정에서 만든 개인키는 아래 경로에만 있다. 이 파일을 잃으면 기존 APK에 OTA를 보낼 수
없으므로 암호화 백업한다. 저장소에는 공개키만 커밋한다.

```
~/.config/manga-viewer/ota-private.pem
```

새 맥에서는 백업한 키를 같은 경로에 두고 권한을 제한한다.

```sh
chmod 600 ~/.config/manga-viewer/ota-private.pem
```

## 태블릿 화면 원격 진단

USB 디버깅 연결 상태에서 앱 WebView 에 DevTools 프로토콜로 붙는다. Chrome 없이 터미널만으로 된다.

```sh
adb forward tcp:9222 localabstract:webview_devtools_remote_$(adb shell pidof dev.giyun.mangaviewer)
node scripts/tablet-probe.mjs eval "document.getElementById('ota-tag').textContent"
node scripts/tablet-probe.mjs watch 30      # 콘솔·네트워크 실패 스트리밍
```

앱을 `am force-stop` 으로 죽이고 바로 다시 켜면 이 기기는 WebView 렌더러가 안 붙어 검은 화면이
잦다 (evaluate 무응답). 복구·주의사항은 `scripts/tablet-probe.mjs` 머리말 참고.

## APK를 다시 빌드해야 할 때

Java 플러그인, Capacitor 의존성, AndroidManifest, 권한, 공개키를 바꾼 경우만 해당한다.

```sh
npm run android:build
```

일반 HTML/CSS/JavaScript 수정은 `npm run deploy`만 한다. OTA는 임의 원격 코드를 허용하지
않고, 고정된 Worker 경로의 ZIP만 RSA 서명과 SHA-256으로 검증한다.
