package app.kotatsu.phone;

import android.Manifest;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.mediarouter.app.MediaRouteChooserDialogFragment;
import androidx.mediarouter.app.MediaRouteDialogFactory;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions;
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning;
import com.google.android.gms.cast.MediaInfo;
import com.google.android.gms.cast.MediaLoadRequestData;
import com.google.android.gms.cast.MediaMetadata;
import com.google.android.gms.cast.MediaStatus;
import com.google.android.gms.cast.MediaTrack;
import com.google.android.gms.cast.framework.CastContext;
import com.google.android.gms.cast.framework.CastSession;
import com.google.android.gms.cast.framework.SessionManagerListener;
import com.google.android.gms.cast.framework.media.RemoteMediaClient;
import com.google.android.gms.common.images.WebImage;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Kotatsu on the phone: its own server runs inside the app (NodeRunner, kept alive by KotatsuService), and this shows
 * its pages. This adds the things a web page can't do itself: the native video player, keeping the screen on, the
 * code scanner for linking with your PC, and casting. The page reaches them as window.KotatsuPhone.
 */
public class MainActivity extends BridgeActivity {
    private static MainActivity instance;
    private boolean opened = false;
    private CastContext castContext;
    private CastSession castSession;
    private RemoteMediaClient watched;
    private RemoteMediaClient.ProgressListener progressListener;
    private RemoteMediaClient.Callback mediaCallback;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WebView web = getBridge().getWebView();
        web.getSettings().setMediaPlaybackRequiresUserGesture(false);
        web.getSettings().setSupportZoom(true);
        web.getSettings().setBuiltInZoomControls(true);
        web.getSettings().setDisplayZoomControls(false);
        web.addJavascriptInterface(new Shell(), "KotatsuPhone");
        instance = this;
        // Kotatsu's server: started (and kept running while downloading) by the service. The first screen waits for it.
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
        KotatsuService.begin(this);
        openWhenReady();
        // Back goes back a page; at the first page Kotatsu goes to the background (downloads carry on) instead of closing.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView w = getBridge().getWebView();
                if (w.canGoBack() && opened) w.goBack();
                else moveTaskToBack(true);
            }
        });
        try {
            castContext = CastContext.getSharedInstance(this);
            castContext.getSessionManager().addSessionManagerListener(sessionListener, CastSession.class);
        } catch (Exception noCast) {
            castContext = null; // a phone without Google Play services: everything but casting still works
        }
    }

    private void openWhenReady() {
        new Thread(() -> {
            for (int i = 0; i < 600 && !NodeRunner.ready(); i++) {
                try { Thread.sleep(100); } catch (InterruptedException stop) { return; }
            }
            runOnUiThread(() -> {
                opened = true;
                WebView w = getBridge().getWebView();
                w.loadUrl("http://127.0.0.1:" + NodeRunner.PORT + "/");
                w.postDelayed(w::clearHistory, 1500); // Back never returns to the start-up screen
            });
        }, "kotatsu-open").start();
    }

    @Override
    public void onResume() {
        super.onResume();
        KotatsuService.begin(this); // Android may have stopped it while the app was away
    }

    @Override
    public void onStop() {
        super.onStop();
        // Leaving Kotatsu (home button, another app, screen off): swap with your PC now, without being asked. And if a
        // newer Kotatsu came from your PC, switch to it now while you're away (nothing to press): with nothing downloading
        // or playing, Kotatsu closes, and Android starts it again straight away in the background with the new version.
        new Thread(() -> {
            NodeRunner.ask("/api/pc/sync-soon", "{}");
            try { Thread.sleep(4000); } catch (InterruptedException stop) { return; }
            if (!isChangingConfigurations() && !hasWindowFocus() && updateWaiting() && !busy()) {
                KotatsuService.begin(getApplicationContext()); // so Android brings Kotatsu straight back
                Runtime.getRuntime().exit(0);
            }
        }, "kotatsu-sync").start();
    }

    private static boolean updateWaiting() {
        try {
            JSONObject pc = new JSONObject(NodeRunner.ask("/api/pc", null));
            JSONObject update = pc.optJSONObject("update");
            return update != null && update.optBoolean("ready");
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean busy() {
        if (KotatsuService.playing) return true;
        try {
            org.json.JSONArray jobs = new org.json.JSONArray(NodeRunner.ask("/api/jobs", null));
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject j = jobs.getJSONObject(i);
                if (!j.optBoolean("done") && !j.optBoolean("paused") && !"local".equals(j.optString("mode"))) return true;
            }
            return false;
        } catch (Exception e) {
            return true;
        }
    }

    /** Runs a bit of JavaScript in the page (for the player and the scanner to answer). */
    static void tellPage(String js) {
        MainActivity a = instance;
        if (a == null) return;
        a.runOnUiThread(() -> a.getBridge().getWebView().evaluateJavascript(js, null));
    }

    /** Tells the page what the TV is doing: window.kotatsuCast({...}). */
    private void tell(String json) {
        runOnUiThread(() -> getBridge().getWebView().evaluateJavascript("window.kotatsuCast && window.kotatsuCast(" + json + ")", null));
    }

    private final SessionManagerListener<CastSession> sessionListener = new SessionManagerListener<CastSession>() {
        private void started(CastSession session) {
            castSession = session;
            String name = session.getCastDevice() != null ? session.getCastDevice().getFriendlyName() : "";
            tell("{\"state\":\"connected\",\"device\":" + JSONObject.quote(name == null ? "" : name) + "}");
        }

        private void ended() {
            watch(null);
            castSession = null;
            tell("{\"state\":\"ended\"}");
        }

        @Override public void onSessionStarted(CastSession session, String sessionId) { started(session); }
        @Override public void onSessionResumed(CastSession session, boolean wasSuspended) { started(session); }
        @Override public void onSessionEnded(CastSession session, int error) { ended(); }
        @Override public void onSessionSuspended(CastSession session, int reason) { }
        @Override public void onSessionStartFailed(CastSession session, int error) { tell("{\"state\":\"problem\",\"message\":\"Couldn't connect to that TV.\"}"); }
        @Override public void onSessionResumeFailed(CastSession session, int error) { ended(); }
        @Override public void onSessionStarting(CastSession session) { }
        @Override public void onSessionEnding(CastSession session) { }
        @Override public void onSessionResuming(CastSession session, String sessionId) { }
    };

    /** Follows the TV's place and play/pause state (null stops following). */
    private void watch(RemoteMediaClient client) {
        if (watched != null) {
            if (progressListener != null) watched.removeProgressListener(progressListener);
            if (mediaCallback != null) watched.unregisterCallback(mediaCallback);
        }
        watched = client;
        progressListener = null;
        mediaCallback = null;
        if (client == null) return;
        progressListener = (position, duration) -> tell("{\"state\":\"time\",\"position\":" + (position / 1000.0) + "}");
        mediaCallback = new RemoteMediaClient.Callback() {
            @Override
            public void onStatusUpdated() {
                int state = client.getPlayerState();
                if (state == MediaStatus.PLAYER_STATE_PAUSED) tell("{\"state\":\"paused\"}");
                else if (state == MediaStatus.PLAYER_STATE_PLAYING || state == MediaStatus.PLAYER_STATE_BUFFERING) tell("{\"state\":\"playing\"}");
            }
        };
        client.addProgressListener(progressListener, 1000);
        client.registerCallback(mediaCallback);
    }

    private class Shell {
        /** Plays a video in the phone's own player (see PlayerActivity for what the JSON holds). */
        @JavascriptInterface
        public void play(String json) {
            runOnUiThread(() -> startActivity(new Intent(MainActivity.this, PlayerActivity.class).putExtra("video", json)));
        }

        /** Scans a QR code (Kotatsu's code on your PC); answers with window.kotatsuScan(text or null). */
        @JavascriptInterface
        public void scan() {
            runOnUiThread(() -> {
                GmsBarcodeScannerOptions options = new GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build();
                GmsBarcodeScanning.getClient(MainActivity.this, options).startScan()
                        .addOnSuccessListener(code -> tellPage("window.kotatsuScan && window.kotatsuScan(" + JSONObject.quote(code.getRawValue() == null ? "" : code.getRawValue()) + ")"))
                        .addOnCanceledListener(() -> tellPage("window.kotatsuScan && window.kotatsuScan(null)"))
                        .addOnFailureListener(e -> tellPage("window.kotatsuScan && window.kotatsuScan(null)"));
            });
        }

        /** Skip times or Japanese lines for the video that's playing (they arrive after it starts). */
        @JavascriptInterface
        public void playerExtras(String json) {
            runOnUiThread(() -> {
                PlayerActivity p = PlayerActivity.current;
                try {
                    JSONObject o = new JSONObject(json);
                    if (p != null && p.isSession(o.optString("session"))) p.extras(o);
                } catch (Exception ignored) { }
            });
        }

        /** A short message over the video (Save line's answer). */
        @JavascriptInterface
        public void playerToast(String text) {
            runOnUiThread(() -> { if (PlayerActivity.current != null) PlayerActivity.current.toast(text); });
        }

        /**
         * Opens a page in a tiny invisible WebView and catches the first request whose address starts with `wanted`
         * (a video's stream, which some sites only reveal to their own player). That request is answered empty, so
         * nothing plays or sounds here; links away from `stayOn` are blocked (no pop-ups or ads). Answers with
         * window.kotatsuCaught(id, address or null) within 40 seconds. Only https addresses.
         */
        @JavascriptInterface
        public void catchRequest(String id, String page, String wanted, String stayOn) {
            String answerId = JSONObject.quote(String.valueOf(id));
            if (page == null || wanted == null || stayOn == null || !page.startsWith("https://") || !wanted.startsWith("https://") || !stayOn.startsWith("https://")) {
                tellPage("window.kotatsuCaught && window.kotatsuCaught(" + answerId + ", null)");
                return;
            }
            runOnUiThread(() -> {
                android.view.ViewGroup root = (android.view.ViewGroup) getBridge().getWebView().getParent();
                WebView hidden = new WebView(MainActivity.this);
                final boolean[] done = {false};
                final android.os.Handler later = new android.os.Handler(android.os.Looper.getMainLooper());
                Runnable[] finish = new Runnable[1];
                final String[] caught = {null};
                finish[0] = () -> {
                    if (done[0]) return;
                    done[0] = true;
                    later.removeCallbacksAndMessages(null);
                    hidden.stopLoading();
                    root.removeView(hidden);
                    hidden.destroy();
                    tellPage("window.kotatsuCaught && window.kotatsuCaught(" + answerId + ", " + (caught[0] == null ? "null" : JSONObject.quote(caught[0])) + ")");
                };
                android.webkit.WebSettings s = hidden.getSettings();
                s.setJavaScriptEnabled(true);
                s.setDomStorageEnabled(true);
                s.setMediaPlaybackRequiresUserGesture(false); // its player asks for the stream as soon as it starts
                s.setUserAgentString("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36");
                hidden.setWebViewClient(new android.webkit.WebViewClient() {
                    @Override
                    public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, android.webkit.WebResourceRequest request) {
                        String url = request.getUrl().toString();
                        if (url.startsWith(wanted)) {
                            later.post(() -> { if (caught[0] == null) caught[0] = url; finish[0].run(); });
                            return new android.webkit.WebResourceResponse("text/plain", "utf-8", new java.io.ByteArrayInputStream(new byte[0]));
                        }
                        return null;
                    }
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, android.webkit.WebResourceRequest request) {
                        return !request.getUrl().toString().startsWith(stayOn);
                    }
                });
                hidden.setAlpha(0f);
                root.addView(hidden, new android.view.ViewGroup.LayoutParams(320, 180));
                later.postDelayed(finish[0], 40000); // the first one after the app starts can take 30 s (WebView starting up)
                hidden.loadUrl(page);
            });
        }

        /** This app's build number, to compare with the one your PC has. */
        @JavascriptInterface
        public int appVersion() { return BuildConfig.VERSION_CODE; }

        /** Downloads the newer app from your PC (address like http://192.168.1.20:8787) and opens Android's installer. */
        @JavascriptInterface
        public void installUpdate(String pc) {
            new Thread(() -> {
                try {
                    java.io.File apk = new java.io.File(getCacheDir(), "kotatsu-update.apk");
                    java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(pc + "/phone/kotatsu.apk").openConnection();
                    c.setConnectTimeout(8000);
                    c.setReadTimeout(60000);
                    try (java.io.InputStream in = c.getInputStream(); java.io.OutputStream out = new java.io.FileOutputStream(apk)) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    }
                    Uri uri = androidx.core.content.FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", apk);
                    Intent install = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    runOnUiThread(() -> startActivity(install));
                } catch (Exception problem) {
                    tellPage("window.kotatsuToast && window.kotatsuToast(" + JSONObject.quote("Couldn't get the new app from your PC. Is Kotatsu open there?") + ")");
                }
            }, "kotatsu-update").start();
        }

        /** Starts Kotatsu again (to use a newer version from your PC: Node can only start once per process). */
        @JavascriptInterface
        public void restart() {
            runOnUiThread(() -> {
                Intent again = getPackageManager().getLaunchIntentForPackage(getPackageName());
                if (again != null) startActivity(Intent.makeRestartActivityTask(again.getComponent()));
                Runtime.getRuntime().exit(0);
            });
        }

        /** Which kinds of video this phone can decode (at 1080p), so Kotatsu picks sources it can play. */
        @JavascriptInterface
        public String codecs() {
            boolean hevc = false, hevc10 = false, av1 = false, avc10 = false;
            for (android.media.MediaCodecInfo info : new android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
                if (info.isEncoder()) continue;
                for (String type : info.getSupportedTypes()) {
                    try {
                        android.media.MediaCodecInfo.CodecCapabilities caps = info.getCapabilitiesForType(type);
                        android.media.MediaCodecInfo.VideoCapabilities video = caps.getVideoCapabilities();
                        if (video == null || !video.isSizeSupported(1920, 1080)) continue;
                        for (android.media.MediaCodecInfo.CodecProfileLevel pl : caps.profileLevels) {
                            if ("video/hevc".equals(type)) {
                                if (pl.profile == android.media.MediaCodecInfo.CodecProfileLevel.HEVCProfileMain) hevc = true;
                                if (pl.profile == android.media.MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10) hevc10 = true;
                            } else if ("video/av01".equals(type)) {
                                av1 = true;
                            } else if ("video/avc".equals(type) && pl.profile == android.media.MediaCodecInfo.CodecProfileLevel.AVCProfileHigh10) {
                                avc10 = true;
                            }
                        }
                    } catch (Exception ignored) { }
                }
            }
            return "{\"hevc\":" + hevc + ",\"hevc10\":" + hevc10 + ",\"av1\":" + av1 + ",\"avc10\":" + avc10 + "}";
        }

        /** AniList's own login page; answers with window.kotatsuAnilist(token or null). */
        @JavascriptInterface
        public void anilistLogin(String clientId) {
            runOnUiThread(() -> {
                android.app.Dialog dialog = new android.app.Dialog(MainActivity.this, android.R.style.Theme_DeviceDefault_NoActionBar);
                WebView login = new WebView(MainActivity.this);
                login.getSettings().setJavaScriptEnabled(true);
                login.getSettings().setDomStorageEnabled(true);
                final boolean[] done = {false};
                login.setWebViewClient(new android.webkit.WebViewClient() {
                    private boolean check(String url) {
                        java.util.regex.Matcher m = java.util.regex.Pattern.compile("[#&]access_token=([^&]+)").matcher(url == null ? "" : url);
                        if (!m.find() || done[0]) return false;
                        done[0] = true;
                        tellPage("window.kotatsuAnilist && window.kotatsuAnilist(" + JSONObject.quote(Uri.decode(m.group(1))) + ")");
                        dialog.dismiss();
                        return true;
                    }
                    @Override public boolean shouldOverrideUrlLoading(WebView v, android.webkit.WebResourceRequest r) { return check(r.getUrl().toString()); }
                    @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) { check(url); }
                    @Override public void doUpdateVisitedHistory(WebView v, String url, boolean reload) { check(url); }
                });
                dialog.setOnDismissListener(d -> { if (!done[0]) tellPage("window.kotatsuAnilist && window.kotatsuAnilist(null)"); login.destroy(); });
                dialog.setContentView(login);
                dialog.show();
                login.loadUrl("https://anilist.co/api/v2/oauth/authorize?client_id=" + Uri.encode(clientId) + "&response_type=token");
            });
        }

        /** True: this is the phone app with its own Kotatsu inside. */
        @JavascriptInterface
        public boolean standalone() { return true; }

        /** "video": landscape, full screen, screen kept on. "reading": screen kept on. "": back to normal. */
        @JavascriptInterface
        public void screen(String mode) {
            runOnUiThread(() -> {
                boolean video = "video".equals(mode);
                boolean awake = video || "reading".equals(mode);
                if (awake) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                setRequestedOrientation(video ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
                if (video) {
                    bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    bars.hide(WindowInsetsCompat.Type.systemBars());
                } else {
                    bars.show(WindowInsetsCompat.Type.systemBars());
                }
            });
        }

        /** Back to the app's first screen, which finds the PC again. */
        @JavascriptInterface
        public void home() {
            runOnUiThread(() -> getBridge().getWebView().loadUrl("http://127.0.0.1:" + NodeRunner.PORT + "/"));
        }

        /** Shows the list of TVs to cast to. */
        @JavascriptInterface
        public void castPick() {
            runOnUiThread(() -> {
                if (castContext == null) {
                    tell("{\"state\":\"problem\",\"message\":\"Casting needs Google Play services on this phone.\"}");
                    return;
                }
                try {
                    MediaRouteChooserDialogFragment chooser = MediaRouteDialogFactory.getDefault().onCreateChooserDialogFragment();
                    chooser.setRouteSelector(castContext.getMergedSelector());
                    chooser.show(getSupportFragmentManager(), "kotatsu-cast");
                } catch (Exception problem) {
                    tell("{\"state\":\"problem\",\"message\":\"Couldn't look for TVs.\"}");
                }
            });
        }

        /** Plays a video on the TV: {url, title, sub, poster, subs, lang}. */
        @JavascriptInterface
        public void castLoad(String json) {
            runOnUiThread(() -> {
                try {
                    if (castSession == null || castSession.getRemoteMediaClient() == null) return;
                    JSONObject o = new JSONObject(json);
                    MediaMetadata about = new MediaMetadata(MediaMetadata.MEDIA_TYPE_MOVIE);
                    about.putString(MediaMetadata.KEY_TITLE, o.optString("title"));
                    about.putString(MediaMetadata.KEY_SUBTITLE, o.optString("sub"));
                    if (!o.optString("poster").isEmpty()) about.addImage(new WebImage(Uri.parse(o.optString("poster"))));
                    MediaInfo.Builder media = new MediaInfo.Builder(o.getString("url"))
                            .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
                            .setContentType("video/mp4")
                            .setMetadata(about);
                    MediaLoadRequestData.Builder request = new MediaLoadRequestData.Builder().setAutoplay(true);
                    if (!o.optString("subs").isEmpty()) {
                        List<MediaTrack> tracks = new ArrayList<>();
                        tracks.add(new MediaTrack.Builder(1, MediaTrack.TYPE_TEXT)
                                .setContentId(o.getString("subs"))
                                .setContentType("text/vtt")
                                .setSubtype(MediaTrack.SUBTYPE_SUBTITLES)
                                .setName("Subtitles")
                                .setLanguage(o.optString("lang", "en"))
                                .build());
                        media.setMediaTracks(tracks);
                        request.setActiveTrackIds(new long[]{1});
                    }
                    RemoteMediaClient client = castSession.getRemoteMediaClient();
                    watch(client);
                    client.load(request.setMediaInfo(media.build()).build());
                } catch (Exception problem) {
                    tell("{\"state\":\"problem\",\"message\":\"Couldn't play that on the TV.\"}");
                }
            });
        }

        /** "play", "pause" or "stop" (stop ends casting). */
        @JavascriptInterface
        public void castCommand(String command) {
            runOnUiThread(() -> {
                try {
                    if ("stop".equals(command)) {
                        if (castContext != null) castContext.getSessionManager().endCurrentSession(true);
                        return;
                    }
                    if (castSession == null || castSession.getRemoteMediaClient() == null) return;
                    if ("pause".equals(command)) castSession.getRemoteMediaClient().pause();
                    else if ("play".equals(command)) castSession.getRemoteMediaClient().play();
                } catch (Exception ignored) { }
            });
        }
    }
}
