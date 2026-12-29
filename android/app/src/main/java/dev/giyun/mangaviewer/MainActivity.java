package dev.giyun.mangaviewer;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PageCollectorPlugin.class);
        registerPlugin(EpisodePlayerPlugin.class);
        super.onCreate(savedInstanceState);
        // 뒤로가기는 앱을 나가기 전에 열린 창부터 닫는다 (main.js 의 window.mvBack)
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                getBridge().getWebView().evaluateJavascript("!!(window.mvBack && window.mvBack())", closed -> {
                    if (!"true".equals(closed)) moveTaskToBack(true);
                });
            }
        });
    }
}
