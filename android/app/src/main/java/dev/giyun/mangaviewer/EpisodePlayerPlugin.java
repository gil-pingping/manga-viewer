package dev.giyun.mangaviewer;

import android.app.Activity;
import android.app.Dialog;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;
import java.util.regex.Pattern;

/**
 * 원본 회차 페이지를 별도 WebView 에 열고 사이트의 플레이어만 화면에 남긴다.
 *
 * 이 WebView 에는 Capacitor 브리지도 JavascriptInterface 도 붙이지 않는다 — 원본 사이트가
 * 앱 기능, 태블릿 열쇠, 토큰에 닿을 길이 없다. 영상 주소는 건드리지 않고 사이트가 재생한다.
 */
@CapacitorPlugin(name = "EpisodePlayer")
public class EpisodePlayerPlugin extends Plugin {

    private static final Pattern SITE_HOST = Pattern.compile("anilife\\d{2}\\.tv");
    private static final Pattern EPISODE_PATH = Pattern.compile("/content/[1-9]\\d*/[1-9]\\d*/?");
    private static final long POLL_MS = 500;
    private static final long READY_TIMEOUT_MS = 45_000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private Dialog dialog;
    private FrameLayout root;
    private WebView webView;
    private View cover;
    private TextView statusView;
    private Button retryButton;
    private View fullscreenView;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private String episodeUrl;
    private String isolateScript;
    private long waitingSince;
    private boolean failed;
    private int previousOrientation;

    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url");
        String script = call.getString("script");
        if (!isEpisodeUrl(url)) {
            call.reject("애니라이프 회차 주소가 아니에요.");
            return;
        }
        if (script == null || script.isEmpty() || script.length() > 20_000) {
            call.reject("플레이어를 준비하지 못했어요.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (dialog == null) {
                episodeUrl = url;
                isolateScript = script;
                show();
            }
            call.resolve();
        });
    }

    private void show() {
        Activity activity = getActivity();
        previousOrientation = activity.getRequestedOrientation();
        activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);

        dialog = new Dialog(activity, android.R.style.Theme_DeviceDefault_NoActionBar_Fullscreen);
        root = new FrameLayout(activity);
        root.setBackgroundColor(Color.BLACK);

        LinearLayout panel = new LinearLayout(activity);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        panel.setBackgroundColor(Color.BLACK);
        panel.setClickable(true); // 덮여 있는 동안 아래 페이지가 눌리지 않게
        statusView = new TextView(activity);
        statusView.setTextColor(Color.WHITE);
        statusView.setTextSize(18);
        statusView.setGravity(Gravity.CENTER);
        statusView.setPadding(dp(24), 0, dp(24), dp(16));
        panel.addView(statusView);
        retryButton = new Button(activity);
        retryButton.setText("다시 시도");
        retryButton.setOnClickListener(ignored -> loadEpisode());
        panel.addView(retryButton, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(52)));
        Button closeButton = new Button(activity);
        closeButton.setText("닫기");
        closeButton.setOnClickListener(ignored -> close());
        panel.addView(closeButton, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(52)));
        cover = panel;
        root.addView(cover, matchParent());

        dialog.setContentView(root);
        dialog.setOnCancelListener(ignored -> close()); // 뒤로가기
        Window window = dialog.getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        dialog.show();
        WindowInsetsControllerCompat insets = WindowCompat.getInsetsController(window, root);
        insets.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        insets.hide(WindowInsetsCompat.Type.systemBars());
        loadEpisode();
    }

    /** 새 WebView 로 처음부터 연다. 다시 시도와 첫 열기가 같이 쓴다. */
    private void loadEpisode() {
        handler.removeCallbacksAndMessages(null);
        destroyWebView();
        failed = false;
        webView = new WebView(getActivity());
        configure(webView);
        root.addView(webView, 0, matchParent());
        showLoading();
        webView.loadUrl(episodeUrl);
        handler.postDelayed(this::poll, POLL_MS);
    }

    private void configure(WebView view) {
        view.setBackgroundColor(Color.BLACK);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        // 새 창 요청을 지금 화면의 이동으로 바꾸지 않는다 — 기본 onCreateWindow 는 거절한다.
        settings.setSupportMultipleWindows(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView current, WebResourceRequest request) {
                Uri uri = request.getUrl();
                // true = 막는다. 앱 밖(브라우저·마켓)으로 넘기는 길은 없다.
                return request.isForMainFrame() ? !isSiteUrl(uri.toString()) : !"https".equals(uri.getScheme());
            }

            @Override
            public void onReceivedError(WebView current, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) fail("사이트에 연결하지 못했어요.\n인터넷 연결을 확인해 주세요.");
            }

            @Override
            public void onReceivedHttpError(WebView current, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) fail("사이트가 열리지 않아요 (" + response.getStatusCode() + ").");
            }

            @Override
            public boolean onRenderProcessGone(WebView current, RenderProcessGoneDetail detail) {
                close(); // true 를 돌려주지 않으면 앱이 통째로 죽는다
                return true;
            }
        });
        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View custom, CustomViewCallback callback) {
                hideFullscreen();
                fullscreenView = custom;
                fullscreenCallback = callback;
                root.addView(custom, matchParent());
            }

            @Override
            public void onHideCustomView() {
                hideFullscreen();
            }
        });
    }

    /** 페이지에 플레이어가 생겼는지 보고 나머지를 감춘다. 다음 화로 넘어가도 계속 본다. */
    private void poll() {
        WebView current = webView;
        if (current == null || failed) return;
        current.evaluateJavascript(isolateScript, value -> {
            if (current != webView || failed) return;
            if ("\"ready\"".equals(value)) {
                waitingSince = 0;
                cover.setVisibility(View.GONE);
            } else if ("\"close\"".equals(value)) { // 페이지의 "← 뒤로"
                close();
                return;
            } else if ("\"failed\"".equals(value)) {
                fail("영상을 불러오지 못했어요.\n잠시 뒤 다시 시도해 주세요.");
                return;
            } else {
                if (waitingSince == 0) showLoading();
                if (SystemClock.elapsedRealtime() - waitingSince > READY_TIMEOUT_MS) {
                    fail("영상 화면을 찾지 못했어요.\n사이트가 바뀌었거나 접속이 막혔을 수 있어요.");
                    return;
                }
            }
            handler.postDelayed(this::poll, POLL_MS);
        });
    }

    private void showLoading() {
        waitingSince = SystemClock.elapsedRealtime();
        statusView.setText("영상 여는 중…");
        retryButton.setVisibility(View.GONE);
        cover.setVisibility(View.VISIBLE);
    }

    private void fail(String message) {
        if (webView == null) return;
        failed = true;
        hideFullscreen();
        destroyWebView();
        statusView.setText(message);
        retryButton.setVisibility(View.VISIBLE);
        cover.setVisibility(View.VISIBLE);
    }

    private void hideFullscreen() {
        if (fullscreenView == null) return;
        root.removeView(fullscreenView);
        fullscreenView = null;
        WebChromeClient.CustomViewCallback callback = fullscreenCallback;
        fullscreenCallback = null;
        callback.onCustomViewHidden();
    }

    /** WebView 를 없애야 소리가 확실히 멈춘다. */
    private void destroyWebView() {
        if (webView == null) return;
        WebView old = webView;
        webView = null;
        root.removeView(old);
        old.destroy();
    }

    private void close() {
        if (dialog == null) return;
        handler.removeCallbacksAndMessages(null);
        hideFullscreen();
        destroyWebView();
        Dialog closing = dialog;
        dialog = null;
        closing.dismiss();
        getActivity().setRequestedOrientation(previousOrientation);
    }

    @Override
    protected void handleOnStop() {
        if (webView != null) webView.onPause(); // 홈으로 나가면 영상도 멈춘다
        super.handleOnStop();
    }

    @Override
    protected void handleOnStart() {
        super.handleOnStart();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void handleOnDestroy() {
        close();
        super.handleOnDestroy();
    }

    static boolean isSiteUrl(String raw) {
        return parse(raw) != null;
    }

    static boolean isEpisodeUrl(String raw) {
        URI uri = parse(raw);
        return uri != null && EPISODE_PATH.matcher(uri.getRawPath()).matches();
    }

    /** https 의 anilifeNN.tv 주소(포트·계정 없음)만 돌려준다. */
    private static URI parse(String raw) {
        if (raw == null) return null;
        try {
            URI uri = new URI(raw);
            boolean ok = "https".equals(uri.getScheme()) &&
                uri.getHost() != null &&
                uri.getRawAuthority().equals(uri.getHost()) &&
                SITE_HOST.matcher(uri.getHost()).matches();
            return ok ? uri : null;
        } catch (java.net.URISyntaxException err) {
            return null;
        }
    }

    private static FrameLayout.LayoutParams matchParent() {
        return new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
    }

    private int dp(int value) {
        return Math.round(value * getContext().getResources().getDisplayMetrics().density);
    }
}
