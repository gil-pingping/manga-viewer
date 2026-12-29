package dev.giyun.mangaviewer;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class EpisodePlayerPluginTest {
    @Test
    public void onlyNumberedEpisodeAddressesOpen() {
        assertTrue(EpisodePlayerPlugin.isEpisodeUrl("https://anilife98.tv/content/71/24?mode=normal#player"));
        for (String url : new String[] {
            null,
            "https://anilife98.tv/content/71",
            "http://anilife98.tv/content/71/24",
            "https://anilife98.tv:444/content/71/24",
            "https://viewer@anilife98.tv/content/71/24",
            "https://anilife98.tv.example/content/71/24",
            "https://anilife98.tv@media.example/content/71/24",
        }) {
            assertFalse(String.valueOf(url), EpisodePlayerPlugin.isEpisodeUrl(url));
        }
    }

    @Test
    public void topLevelNavigationStaysOnTheSite() {
        assertTrue(EpisodePlayerPlugin.isSiteUrl("https://anilife99.tv/content/71"));
        assertFalse(EpisodePlayerPlugin.isSiteUrl("https://ads.example/landing"));
        assertFalse(EpisodePlayerPlugin.isSiteUrl("intent://anilife98.tv#Intent;scheme=https;end"));
        assertFalse(EpisodePlayerPlugin.isSiteUrl("market://details?id=example"));
    }
}
