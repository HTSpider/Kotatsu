package app.kotatsu.phone;

import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.ScaleGestureDetector;
import androidx.core.view.ViewCompat;
import androidx.core.graphics.Insets;
import androidx.media3.ui.AspectRatioFrameLayout;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.appcompat.app.AppCompatActivity;
import androidx.mediarouter.app.MediaRouteButton;
import androidx.media3.cast.CastPlayer;
import androidx.media3.cast.SessionAvailabilityListener;
import androidx.media3.common.MimeTypes;
import com.google.android.gms.cast.framework.CastButtonFactory;
import com.google.android.gms.cast.framework.CastContext;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.Tracks;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.text.Cue;
import androidx.media3.common.text.CueGroup;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * The phone's video player. Kotatsu's server hands it the video (streaming from a torrent, or a downloaded file),
 * and it plays it with Android's own decoders. On top: Skip opening (and recap), Next episode, Japanese subtitles you
 * can swap to with a tap (the phone's version of hovering), Save line, and the page is told where you got to.
 */
@OptIn(markerClass = UnstableApi.class)
public class PlayerActivity extends AppCompatActivity {
    static PlayerActivity current;

    private ExoPlayer player;
    private PlayerView view;
    private TextView japaneseLine, skipButton, nextButton, problem;
    // Subtitles (the same choices as on the PC): hover = English, Japanese while you hold the screen; ja; both; off.
    private String subMode = "hover";
    private double userShift = 0; // your Timing, in seconds (moves the Japanese lines)
    private boolean peekingJapanese = false, japaneseShown = false;
    private SharedPreferences prefs;
    private String videoId = "";
    private FrameLayout subsPanel;
    private LinearLayout subsList;
    private final Handler tick = new Handler(Looper.getMainLooper());
    private String fit = "auto";
    private int barSamples = 0;
    private float narrowestBars = 1f; // the smallest share of the frame that was black (top + bottom) in any sample

    // Built-in black bars: a small copy of the picture, every 15 s for the first minute. A row is black if nothing in it
    // is brighter than a dark grey; frames that are dark all over (a night scene, a fade) don't count. The narrowest bars
    // seen win, so a dark scene can't make it cut off picture.
    private void sampleBars() {
        if (!fit.equals("auto") || casting || barSamples >= 4 || player == null || android.os.Build.VERSION.SDK_INT < 24) return;
        if (!(view.getVideoSurfaceView() instanceof android.view.SurfaceView)) return;
        android.view.SurfaceView sv = (android.view.SurfaceView) view.getVideoSurfaceView();
        if (sv.getWidth() == 0 || !sv.getHolder().getSurface().isValid()) return;
        android.graphics.Bitmap small = android.graphics.Bitmap.createBitmap(64, 64, android.graphics.Bitmap.Config.ARGB_8888);
        try {
            android.view.PixelCopy.request(sv, small, (result) -> {
                if (result != android.view.PixelCopy.SUCCESS) return;
                int top = 0, bottom = 0;
                while (top < 64 && rowDark(small, top)) top++;
                if (top >= 60) return; // dark all over
                while (bottom < 64 && rowDark(small, 63 - bottom)) bottom++;
                barSamples++;
                narrowestBars = Math.min(narrowestBars, (top + bottom) / 64f);
                applyBars();
            }, tick);
        } catch (Exception ignored) { /* the surface went away */ }
    }

    private static boolean rowDark(android.graphics.Bitmap b, int y) {
        for (int x = 2; x < 62; x++) {
            int c = b.getPixel(x, y);
            if (Math.max(Color.red(c), Math.max(Color.green(c), Color.blue(c))) > 28) return false;
        }
        return true;
    }

    private void applyBars() {
        Format f = player.getVideoFormat();
        if (f == null || f.width <= 0 || f.height <= 0 || view.getWidth() == 0) return;
        float frame = f.width * (f.pixelWidthHeightRatio > 0 ? f.pixelWidthHeightRatio : 1f) / f.height;
        float picture = frame / Math.max(0.05f, 1f - narrowestBars); // the shape inside the bars
        float screen = view.getWidth() / (float) view.getHeight();
        boolean fill = narrowestBars > 0.04f && picture >= screen * 0.97f;
        view.setResizeMode(fill ? AspectRatioFrameLayout.RESIZE_MODE_ZOOM : AspectRatioFrameLayout.RESIZE_MODE_FIT);
    }
    private final List<double[]> skips = new ArrayList<>(); // start, end, kind (0 opening 1 ending 2 recap 3 preview)
    private final List<Object[]> japanese = new ArrayList<>(); // start, end, text (lined up with this video)
    private final List<Object[]> japaneseAsFound = new ArrayList<>(); // as they came, before lining up
    private final List<Object[]> english = new ArrayList<>(); // the English lines the player has shown: start, end, text
    // English from OpenSubtitles, shown only when the video has no English track of its own (a Korean show with only
    // Japanese subtitles inside, say). Every movie and show gets English.
    private final List<Object[]> outsideEnglish = new ArrayList<>();
    private TextView englishLine;
    private boolean englishShown = false;
    private int alignedWith = 0;
    private double jaShift = 0;
    private TextView toastView;
    private CastPlayer castPlayer;
    private boolean casting = false;
    private String videoKey = "";
    private boolean software = false, restarting = false; // software decoding after the video chip failed
    private boolean hasNext = false, englishAudio = false, ended = false;
    private double endingStart = -1;
    private long lastReport = 0;
    private String nextLabel = "";
    private String session = "";

    private int dp(float v) { return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics())); }

    private TextView pill(String text, boolean strong) {
        TextView b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTextSize(15);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setPadding(dp(18), dp(8), dp(18), dp(8));
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(10));
        bg.setColor(strong ? 0xE65B4BDB : 0xCC141418);
        bg.setStroke(dp(1), 0x40FFFFFF);
        b.setBackground(bg);
        b.setMinHeight(dp(44));
        b.setMinimumHeight(dp(44));
        return b;
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        current = this;
        KotatsuService.playing = true;
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        bars.hide(WindowInsetsCompat.Type.systemBars());
        // The whole screen, the camera notch's side too (Android otherwise leaves that strip black).
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        if (android.os.Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = android.os.Build.VERSION.SDK_INT >= 30
                    ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }

        JSONObject o;
        try { o = new JSONObject(getIntent().getStringExtra("video")); } catch (Exception bad) { finish(); return; }
        session = o.optString("session");
        software = o.optBoolean("software");
        videoKey = o.optString("url").replaceAll(".*/raw/", "");
        englishAudio = o.optBoolean("englishAudio");
        hasNext = o.optBoolean("hasNext");
        nextLabel = o.optString("nextLabel");
        videoId = o.optString("videoId", "").isEmpty() ? videoKey : o.optString("videoId");
        prefs = getSharedPreferences("kotatsu-player", MODE_PRIVATE);
        // English audio always starts with subtitles off (turning them on lasts for that video only); Japanese audio
        // keeps your last choice.
        subMode = englishAudio ? "off" : prefs.getString("subMode", "hover");
        userShift = prefs.getFloat("subShift:" + videoId, 0f);
        JSONArray s = o.optJSONArray("skips");
        for (int i = 0; s != null && i < s.length(); i++) {
            JSONObject p = s.optJSONObject(i);
            String type = p.optString("type").replace("mixed-", "");
            double kind = "op".equals(type) ? 0 : "ed".equals(type) ? 1 : "recap".equals(type) ? 2 : 3;
            skips.add(new double[]{p.optDouble("start"), p.optDouble("end"), kind});
            if (kind == 1 && (endingStart < 0 || p.optDouble("start") < endingStart)) endingStart = p.optDouble("start");
        }

        FrameLayout root = new TouchLayout();
        root.setBackgroundColor(Color.BLACK);
        view = new PlayerView(this);
        view.setShowSubtitleButton(false); // the Subtitles button at the top has every choice
        view.setShowNextButton(false);
        view.setShowPreviousButton(false);
        view.setControllerShowTimeoutMs(2500);
        // Pinch out: the video fills the screen (edges cut off); pinch in: the whole picture. Remembered.
        // "fit": the screen choice. auto (until you pinch): the whole picture, unless the video has black bars built in and
        // the picture inside them is as wide as the screen (filled then, which only cuts off black). fill / whole: pinched.
        fit = prefs.getString("fit", prefs.getBoolean("fill", false) ? "fill" : "auto");
        view.setResizeMode(fit.equals("fill") ? AspectRatioFrameLayout.RESIZE_MODE_ZOOM : AspectRatioFrameLayout.RESIZE_MODE_FIT);
        root.addView(view, new FrameLayout.LayoutParams(-1, -1));
        // Subtitles sit on the screen, not inside the video: when the video fills the screen (pinch out) they'd otherwise
        // grow with it and slide off the bottom edge.
        androidx.media3.ui.SubtitleView subtitles = view.getSubtitleView();
        if (subtitles != null && subtitles.getParent() instanceof android.view.ViewGroup) {
            ((android.view.ViewGroup) subtitles.getParent()).removeView(subtitles);
            root.addView(subtitles, 1, new FrameLayout.LayoutParams(-1, -1));
        }

        // The Japanese line (Japanese, Japanese and English, or while you hold the screen).
        japaneseLine = new TextView(this);
        japaneseLine.setTextColor(Color.WHITE);
        japaneseLine.setTextSize(24);
        japaneseLine.setGravity(Gravity.CENTER);
        japaneseLine.setShadowLayer(dp(3), 0, 0, Color.BLACK);
        japaneseLine.setTypeface(Typeface.DEFAULT_BOLD);
        japaneseLine.setPadding(dp(40), 0, dp(40), dp(36));
        FrameLayout.LayoutParams jl = new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM);
        root.addView(japaneseLine, jl);
        japaneseLine.setVisibility(View.GONE);

        // The English line from OpenSubtitles (only for videos with no English track inside).
        englishLine = new TextView(this);
        englishLine.setTextColor(Color.WHITE);
        englishLine.setTextSize(20);
        englishLine.setGravity(Gravity.CENTER);
        englishLine.setShadowLayer(dp(3), 0, 0, Color.BLACK);
        englishLine.setPadding(dp(40), 0, dp(40), dp(36));
        root.addView(englishLine, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
        englishLine.setVisibility(View.GONE);

        // Top: back, the title, Save line, cast and Subtitles.
        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(dp(16), dp(12), dp(16), dp(12));
        top.setBackgroundColor(0x88000000);
        TextView back = pill("‹ Back", false);
        back.setOnClickListener(v -> finish());
        top.addView(back);
        TextView title = new TextView(this);
        title.setText(o.optString("title") + (o.optString("sub").isEmpty() ? "" : "  ·  " + o.optString("sub")));
        title.setTextColor(Color.WHITE);
        title.setTextSize(15);
        title.setSingleLine(true);
        title.setEllipsize(android.text.TextUtils.TruncateAt.END);
        title.setPadding(dp(14), 0, dp(14), 0);
        top.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        if (o.optBoolean("canSave")) {
            TextView save = pill("Save line", false);
            save.setOnClickListener(v -> tell("save", cuesJson()));
            top.addView(save);
        }
        // Cast to a TV (shown when there's one on your Wi-Fi).
        try {
            MediaRouteButton cast = new MediaRouteButton(this);
            CastButtonFactory.setUpMediaRouteButton(getApplicationContext(), cast);
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(dp(48), dp(48));
            cp.leftMargin = dp(8);
            top.addView(cast, cp);
        } catch (Exception noCast) { /* no Google Play services */ }
        // Watch on PC: the phone stops here and Kotatsu on your PC carries on from the same second.
        if (o.optBoolean("canSendToPc")) {
            TextView toPc = pill("Watch on PC", false);
            toPc.setOnClickListener(v -> { tell("to-pc", null); finish(); });
            LinearLayout.LayoutParams pp = new LinearLayout.LayoutParams(-2, -2);
            pp.leftMargin = dp(8);
            top.addView(toPc, pp);
        }
        // Mini player: the video carries on in a small window while you use the rest of Kotatsu (like on the PC).
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            TextView mini = pill("Mini player", false);
            mini.setOnClickListener(v -> goSmall());
            LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(-2, -2);
            mp.leftMargin = dp(8);
            top.addView(mini, mp);
        }
        TextView subsButton = pill("Subtitles", false);
        subsButton.setOnClickListener(v -> showSubs());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
        lp.leftMargin = dp(8);
        top.addView(subsButton, lp);
        root.addView(top, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP));
        // The video goes under the notch, the buttons don't.
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets cut = insets.getInsets(WindowInsetsCompat.Type.displayCutout());
            top.setPadding(dp(16) + cut.left, dp(12) + cut.top, dp(16) + cut.right, dp(12));
            if (view.getSubtitleView() != null) view.getSubtitleView().setPadding(cut.left, 0, cut.right, 0);
            View controls = view.findViewById(androidx.media3.ui.R.id.exo_bottom_bar);
            if (controls != null) controls.setPadding(cut.left, 0, cut.right, cut.bottom);
            View progress = view.findViewById(androidx.media3.ui.R.id.exo_progress);
            if (progress != null) progress.setPadding(cut.left, progress.getPaddingTop(), cut.right, progress.getPaddingBottom());
            return insets;
        });
        view.setControllerVisibilityListener((PlayerView.ControllerVisibilityListener) visibility -> top.setVisibility(visibility));

        skipButton = pill("Skip opening", false);
        skipButton.setOnClickListener(v -> { Object to = skipButton.getTag(); if (to != null) active().seekTo((long) ((double) to * 1000)); });
        FrameLayout.LayoutParams sp = new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.END);
        sp.setMargins(0, 0, dp(28), dp(96));
        root.addView(skipButton, sp);
        skipButton.setVisibility(View.GONE);

        nextButton = pill("Next episode ›", true);
        nextButton.setOnClickListener(v -> { tell("next", null); finish(); });
        FrameLayout.LayoutParams np = new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.END);
        np.setMargins(0, 0, dp(28), dp(150));
        root.addView(nextButton, np);
        nextButton.setVisibility(View.GONE);

        problem = new TextView(this);
        problem.setTextColor(Color.WHITE);
        problem.setTextSize(16);
        problem.setGravity(Gravity.CENTER);
        problem.setBackgroundColor(0xCC000000);
        problem.setPadding(dp(30), dp(30), dp(30), dp(30));
        problem.setVisibility(View.GONE);
        problem.setOnClickListener(v -> { if (o.optBoolean("canChooseSource")) { tell("other-source", null); finish(); } });
        root.addView(problem, new FrameLayout.LayoutParams(-1, -1));

        toastView = new TextView(this);
        toastView.setTextColor(Color.WHITE);
        toastView.setTextSize(15);
        toastView.setPadding(dp(16), dp(10), dp(16), dp(10));
        GradientDrawable tb = new GradientDrawable();
        tb.setCornerRadius(dp(10));
        tb.setColor(0xE6141418);
        toastView.setBackground(tb);
        FrameLayout.LayoutParams tp = new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        tp.topMargin = dp(80);
        root.addView(toastView, tp);
        toastView.setVisibility(View.GONE);

        // The Subtitles panel: on the right, over the video; a tap beside it closes it.
        subsPanel = new FrameLayout(this);
        subsPanel.setBackgroundColor(0x66000000);
        subsPanel.setOnClickListener(v -> subsPanel.setVisibility(View.GONE));
        ScrollView scroll = new ScrollView(this);
        GradientDrawable pb = new GradientDrawable();
        pb.setCornerRadius(dp(14));
        pb.setColor(0xF2141418);
        pb.setStroke(dp(1), 0x30FFFFFF);
        scroll.setBackground(pb);
        scroll.setOnClickListener(v -> { }); // taps inside don't close it
        subsList = new LinearLayout(this);
        subsList.setOrientation(LinearLayout.VERTICAL);
        subsList.setPadding(dp(8), dp(10), dp(8), dp(12));
        scroll.addView(subsList);
        FrameLayout.LayoutParams sl = new FrameLayout.LayoutParams(dp(330), -2, Gravity.END | Gravity.CENTER_VERTICAL);
        sl.setMargins(dp(16), dp(16), dp(16), dp(16));
        subsPanel.addView(scroll, sl);
        subsPanel.setVisibility(View.GONE);
        root.addView(subsPanel, new FrameLayout.LayoutParams(-1, -1));

        setContentView(root);

        // A bigger buffer than usual: a torrent's speed comes and goes.
        DefaultLoadControl load = new DefaultLoadControl.Builder().setBufferDurationsMs(30000, 120000, 2500, 5000).build();
        DefaultRenderersFactory renderers = new DefaultRenderersFactory(this).setEnableDecoderFallback(true)
                .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER);
        // After the phone's own video chip failed on this video: software decoding only (Android's own software decoder,
        // else FFmpeg, which also plays 10-bit H.264 that phone chips can't).
        if (software) renderers.setMediaCodecSelector((mime, secure, tunneling) -> {
            List<androidx.media3.exoplayer.mediacodec.MediaCodecInfo> all =
                    androidx.media3.exoplayer.mediacodec.MediaCodecSelector.DEFAULT.getDecoderInfos(mime, secure, tunneling);
            if (!MimeTypes.isVideo(mime)) return all;
            List<androidx.media3.exoplayer.mediacodec.MediaCodecInfo> soft = new ArrayList<>();
            for (androidx.media3.exoplayer.mediacodec.MediaCodecInfo c : all) if (!c.hardwareAccelerated) soft.add(c);
            return soft;
        });
        // A torrent can take a while to find people and send the first pieces: wait for it rather than giving up.
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory().setConnectTimeoutMs(30000).setReadTimeoutMs(180000)
                .setAllowCrossProtocolRedirects(true);
        player = new ExoPlayer.Builder(this, renderers).setLoadControl(load)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(this).setDataSourceFactory(http)).build();
        TrackSelectionParameters.Builder tracks = player.getTrackSelectionParameters().buildUpon()
                .setPreferredAudioLanguage(o.optString("audioLanguage", englishAudio ? "en" : "ja"))
                .setPreferredTextLanguage("en")
                .setSelectUndeterminedTextLanguage(true);
        // Subtitles stay selected even when they're off (Off just hides them), so Save line still has the English.
        player.setTrackSelectionParameters(tracks.build());
        view.setPlayer(player);
        player.addListener(new Player.Listener() {
            private boolean firstFrame = false;
            @Override
            public void onRenderedFirstFrame() {
                if (firstFrame) return;
                firstFrame = true;
                for (int i = 0; i < 4; i++) tick.postDelayed(PlayerActivity.this::sampleBars, 2000 + i * 15000L);
            }
            @Override
            public void onPlayerError(PlaybackException error) {
                // Only a format or decoder problem (3xxx, 4xxx) means this phone can't play it; the rest is the video not arriving.
                int code = error.errorCode;
                boolean format = code >= 3000 && code < 5000;
                // The phone's video chip failed (often 10-bit H.264): start again from here with software decoding,
                // once, without Kotatsu hearing that the video closed. (The format is often not known yet when the chip fails.)
                if (code >= 4000 && code < 5000 && !software) {
                    try {
                        o.put("software", true);
                        o.put("start", Math.max(0, player.getCurrentPosition() / 1000.0 - 2));
                        tell("problem", null, JSONObject.quote("video chip failed (" + error.getErrorCodeName() + "), playing with software decoding"));
                        restarting = true;
                        setIntent(new android.content.Intent(getIntent()).putExtra("video", o.toString()));
                        recreate();
                        return;
                    } catch (org.json.JSONException ignored) {
                    }
                }
                problem.setText((format ? "This video can't be played on this phone." : "This video stopped loading.")
                        + (o.optBoolean("canChooseSource") ? "\n\nTap to choose another source." : ""));
                problem.setVisibility(View.VISIBLE);
                // What really went wrong, for Kotatsu's log on the PC.
                StringBuilder why = new StringBuilder(error.getErrorCodeName());
                for (Throwable c = error.getCause(); c != null && why.length() < 600; c = c.getCause()) why.append(" <- ").append(c);
                if (player.getVideoFormat() != null) why.append(" | video ").append(player.getVideoFormat().sampleMimeType).append(' ').append(player.getVideoFormat().codecs);
                if (player.getAudioFormat() != null) why.append(" | audio ").append(player.getAudioFormat().sampleMimeType);
                tell("problem", null, JSONObject.quote(why.toString()));
            }

            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_ENDED) { ended = true; report(true); if (hasNext) nextButton.setVisibility(View.VISIBLE); }
            }

            @Override
            public void onIsPlayingChanged(boolean isPlaying) { if (!isPlaying) report(true); }

            @Override
            public void onTracksChanged(Tracks t) { fullSubtitles(); applySubs(); if (subsPanel.getVisibility() == View.VISIBLE) fillSubs(); checkAudio(t); }

            // The English lines as they're shown: kept so the Japanese ones can be lined up with this video.
            @Override
            public void onCues(CueGroup group) {
                double at = group.presentationTimeUs / 1_000_000.0;
                StringBuilder text = new StringBuilder();
                for (Cue c : group.cues) if (c.text != null) text.append(text.length() > 0 ? "\n" : "").append(c.text);
                if (!english.isEmpty() && (double) english.get(english.size() - 1)[1] < 0) english.get(english.size() - 1)[1] = at;
                if (text.length() == 0) return;
                if (!english.isEmpty() && text.toString().equals(english.get(english.size() - 1)[2])) return;
                if (!english.isEmpty() && at <= (double) english.get(english.size() - 1)[0]) return; // went back: already have these
                english.add(new Object[]{at, -1.0, text.toString()});
                if (english.size() >= alignedWith + 15 && japaneseAsFound.size() >= 20 && english.size() >= 20) align();
            }
        });
        // Sound that fails while the picture carries on (no error shown otherwise): said on screen and logged on the PC.
        player.addAnalyticsListener(new androidx.media3.exoplayer.analytics.AnalyticsListener() {
            private boolean said = false;
            private void soundProblem(String kind, Exception error) {
                if (said) return;
                said = true;
                Format f = player != null ? player.getAudioFormat() : null;
                tell("problem", null, JSONObject.quote(kind + ": " + error + (f != null ? " | audio " + f.sampleMimeType + " " + f.channelCount + "ch" : "")));
                runOnUiThread(() -> toast("This video's sound can't play on this phone"));
            }
            @Override public void onAudioSinkError(EventTime at, Exception error) { soundProblem("audio output", error); }
            @Override public void onAudioCodecError(EventTime at, Exception error) { soundProblem("audio decoder", error); }
        });
        player.setMediaItem(MediaItem.fromUri(Uri.parse(o.optString("url"))));
        player.prepare();
        applySubs();
        double start = o.optDouble("start", 0);
        if (start > 5) player.seekTo((long) (start * 1000));
        player.play();
        tick.post(this::update);
        try {
            castPlayer = new CastPlayer(CastContext.getSharedInstance(this));
            castPlayer.setSessionAvailabilityListener(new SessionAvailabilityListener() {
                @Override public void onCastSessionAvailable() { startCasting(); }
                @Override public void onCastSessionUnavailable() { stopCasting(); }
            });
            if (castPlayer.isCastSessionAvailable()) startCasting();
        } catch (Exception noCast) {
            castPlayer = null;
        }
    }

    /** More for the video, as it arrives: {skips: [...]}, {japanese: [...]} and/or {english: [...]}. */
    void extras(JSONObject o) {
        JSONArray en = o.optJSONArray("english");
        if (en != null && en.length() > 0) {
            outsideEnglish.clear();
            for (int i = 0; i < en.length(); i++) {
                JSONObject c = en.optJSONObject(i);
                outsideEnglish.add(new Object[]{c.optDouble("start"), c.optDouble("end"), c.optString("text")});
            }
            outsideEnglish.sort((a, b) -> Double.compare((double) a[0], (double) b[0]));
            applySubs();
            if (subsPanel.getVisibility() == View.VISIBLE) fillSubs();
        }
        JSONArray s = o.optJSONArray("skips");
        for (int i = 0; s != null && i < s.length(); i++) {
            JSONObject p = s.optJSONObject(i);
            String type = p.optString("type").replace("mixed-", "");
            double kind = "op".equals(type) ? 0 : "ed".equals(type) ? 1 : "recap".equals(type) ? 2 : 3;
            skips.add(new double[]{p.optDouble("start"), p.optDouble("end"), kind});
            if (kind == 1 && (endingStart < 0 || p.optDouble("start") < endingStart)) endingStart = p.optDouble("start");
        }
        JSONArray ja = o.optJSONArray("japanese");
        if (ja != null && ja.length() > 0 && !englishAudio) {
            japaneseAsFound.clear();
            for (int i = 0; i < ja.length(); i++) {
                JSONObject c = ja.optJSONObject(i);
                japaneseAsFound.add(new Object[]{c.optDouble("start"), c.optDouble("end"), c.optString("text")});
            }
            japaneseAsFound.sort((a, b) -> Double.compare((double) a[0], (double) b[0]));
            lineUpJapanese();
            if (english.size() >= 20) align();
            applySubs();
            if (subsPanel.getVisibility() == View.VISIBLE) fillSubs();
        }
    }

    // Japanese lines from Jimaku are often timed for another release, a few seconds out. Most lines of a scene start
    // together in both languages, so the move most of them agree on is the one (and only if it stands well clear of
    // chance; a track of signs and songs "matches" everywhere).
    private void align() {
        alignedWith = english.size();
        double first = (double) english.get(0)[0], last = (double) english.get(english.size() - 1)[0];
        java.util.HashMap<Integer, Integer> votes = new java.util.HashMap<>();
        int covered = 0;
        for (Object[] c : japaneseAsFound) {
            double js = (double) c[0];
            if (js < first - 10 || js > last + 10) continue;
            covered++;
            java.util.HashSet<Integer> mine = new java.util.HashSet<>();
            for (Object[] e : english) {
                double d = (double) e[0] - js;
                if (d >= -90 && d <= 90) mine.add((int) Math.round(d * 10));
            }
            for (int b : mine) votes.merge(b, 1, Integer::sum);
        }
        if (covered < 15) return;
        int best = 0, most = 0;
        for (int b : votes.keySet()) {
            int n = votes.getOrDefault(b, 0) + votes.getOrDefault(b - 1, 0) + votes.getOrDefault(b + 1, 0);
            if (n > most || (n == most && Math.abs(b) < Math.abs(best))) { most = n; best = b; }
        }
        int chance = 0;
        for (int b : votes.keySet()) {
            if (Math.abs(b - best) <= 200) continue;
            chance = Math.max(chance, votes.getOrDefault(b, 0) + votes.getOrDefault(b - 1, 0) + votes.getOrDefault(b + 1, 0));
        }
        if (most < Math.max(8, covered * 0.15) || most < chance * 1.6) return;
        double shift = Math.abs(best) < 3 ? 0 : best / 10.0;
        if (shift == jaShift) return;
        jaShift = shift;
        lineUpJapanese();
    }

    // The Japanese lines as shown (and saved): lined up with the English, then your Timing on top.
    private void lineUpJapanese() {
        double by = jaShift + userShift;
        japanese.clear();
        for (Object[] c : japaneseAsFound) japanese.add(new Object[]{(double) c[0] + by, (double) c[1] + by, c[2]});
    }

    private boolean hasJapanese() { return !japanese.isEmpty() && !englishAudio; }

    private List<Tracks.Group> textGroups() {
        List<Tracks.Group> out = new ArrayList<>();
        if (player == null) return out;
        for (Tracks.Group g : player.getCurrentTracks().getGroups()) if (g.getType() == C.TRACK_TYPE_TEXT) out.add(g);
        return out;
    }

    // Signs-and-songs tracks often aren't marked as forced, only named so ("English (Forced)"), and being first they got
    // picked: almost no subtitles. Once per video, a full English track is used instead (plain over SDH), unless you chose.
    private boolean textChecked = false;
    private static boolean partial(Format f) {
        String l = f.label == null ? "" : f.label.toLowerCase(java.util.Locale.ROOT);
        return (f.selectionFlags & C.SELECTION_FLAG_FORCED) != 0 || l.contains("forced") || l.contains("sign") || l.contains("song");
    }
    private static boolean isEnglish(Format f) { return f.language != null && (f.language.equals("en") || f.language.startsWith("en-") || f.language.equals("eng")); }
    private void fullSubtitles() {
        if (textChecked || player == null) return;
        List<Tracks.Group> groups = textGroups();
        if (groups.isEmpty()) return;
        textChecked = true;
        Format chosen = null;
        for (Tracks.Group g : groups) for (int i = 0; i < g.length; i++) if (g.isTrackSelected(i)) chosen = g.getTrackFormat(i);
        if (chosen != null && !partial(chosen)) return;
        Tracks.Group best = null;
        int bestIndex = -1, bestScore = -1;
        for (Tracks.Group g : groups) for (int i = 0; i < g.length; i++) {
            if (!g.isTrackSupported(i)) continue;
            Format f = g.getTrackFormat(i);
            if (partial(f) || !isEnglish(f)) continue;
            String l = f.label == null ? "" : f.label.toLowerCase(java.util.Locale.ROOT);
            int score = l.contains("sdh") || l.contains("cc") || l.contains("hearing") ? 1 : 2;
            if (score > bestScore) { best = g; bestIndex = i; bestScore = score; }
        }
        if (best == null) return;
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                .setOverrideForType(new TrackSelectionOverride(best.getMediaTrackGroup(), bestIndex)).build());
    }

    private boolean hasEnglish() {
        if (!outsideEnglish.isEmpty()) return true;
        for (Tracks.Group g : textGroups()) for (int i = 0; i < g.length; i++) if (g.isTrackSupported(i)) return true;
        return false;
    }

    // An English (or unlabelled) subtitle track inside the video itself.
    private boolean ownEnglish() {
        for (Tracks.Group g : textGroups()) for (int i = 0; i < g.length; i++) {
            if (!g.isTrackSupported(i)) continue;
            Format f = g.getTrackFormat(i);
            if (isEnglish(f) || f.language == null || f.language.equals("und")) return true;
        }
        return false;
    }

    /** Shows the subtitles the way the choice says (a choice this video can't do shows English instead). */
    private void applySubs() {
        String mode = subMode;
        if ((mode.equals("ja") || mode.equals("both")) && !hasJapanese()) mode = "hover";
        boolean ja = hasJapanese() && !casting && (mode.equals("ja") || mode.equals("both") || (mode.equals("hover") && peekingJapanese));
        boolean en = mode.equals("both") || (mode.equals("hover") && !(peekingJapanese && hasJapanese()));
        boolean outside = !outsideEnglish.isEmpty() && !ownEnglish();
        if (view.getSubtitleView() != null) view.getSubtitleView().setVisibility(en && !outside ? View.VISIBLE : View.INVISIBLE);
        englishShown = en && outside && !casting;
        if (englishShown) englishLine.setText(linesAt(outsideEnglish, active().getCurrentPosition() / 1000.0));
        englishLine.setVisibility(englishShown ? View.VISIBLE : View.GONE);
        japaneseLine.setPadding(dp(40), 0, dp(40), mode.equals("both") ? dp(118) : dp(36)); // above the English
        japaneseShown = ja;
        if (ja) japaneseLine.setText(japaneseAt(active().getCurrentPosition() / 1000.0));
        japaneseLine.setVisibility(ja ? View.VISIBLE : View.GONE);
    }

    private void showSubs() {
        fillSubs();
        subsPanel.setVisibility(View.VISIBLE);
        view.hideController();
    }

    private TextView heading(String text) {
        TextView h = new TextView(this);
        h.setText(text);
        h.setTextColor(0x99FFFFFF);
        h.setTextSize(12);
        h.setTypeface(Typeface.DEFAULT_BOLD);
        h.setAllCaps(true);
        h.setLetterSpacing(0.08f);
        h.setPadding(dp(12), dp(10), dp(12), dp(6));
        return h;
    }

    // One row: a tick when it's the one in use, the name, and (greyed rows) why it can't be picked.
    private View choice(String label, String note, boolean on, boolean enabled, Runnable pick) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(12), dp(10), dp(12), dp(10));
        row.setMinimumHeight(dp(48));
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(10));
        bg.setColor(on ? 0x335B4BDB : 0x00000000);
        row.setBackground(bg);
        TextView tick = new TextView(this);
        tick.setText(on ? "✓" : "");
        tick.setTextColor(0xFFA99BFF);
        tick.setTextSize(16);
        tick.setTypeface(Typeface.DEFAULT_BOLD);
        row.addView(tick, new LinearLayout.LayoutParams(dp(26), -2));
        LinearLayout words = new LinearLayout(this);
        words.setOrientation(LinearLayout.VERTICAL);
        TextView name = new TextView(this);
        name.setText(label);
        name.setTextColor(Color.WHITE);
        name.setTextSize(16);
        name.setTypeface(Typeface.DEFAULT_BOLD);
        words.addView(name);
        if (note != null && !note.isEmpty()) {
            TextView small = new TextView(this);
            small.setText(note);
            small.setTextColor(0x99FFFFFF);
            small.setTextSize(13);
            words.addView(small);
        }
        row.addView(words, new LinearLayout.LayoutParams(0, -2, 1));
        row.setAlpha(enabled ? 1f : 0.4f);
        if (enabled) row.setOnClickListener(v -> pick.run());
        return row;
    }

    private void fillSubs() {
        subsList.removeAllViews();
        boolean en = hasEnglish(), ja = hasJapanese();
        String none = "None found for this video";
        subsList.addView(heading("Subtitles"));
        String[][] choices = {
                {"hover", "English", !en ? none : ja ? "Japanese when you hold the screen" : ""},
                {"ja", "Japanese", !ja ? none : ""},
                {"both", "Japanese and English", !ja ? "No Japanese found for this video" : !en ? "No English found for this video" : ""},
                {"off", "Off", ""},
        };
        for (String[] c : choices) {
            String mode = c[0];
            boolean enabled = !(mode.equals("hover") && !en) && !(mode.equals("ja") && !ja) && !(mode.equals("both") && (!ja || !en));
            subsList.addView(choice(c[1], c[2], mode.equals(subMode), enabled, () -> {
                subMode = mode;
                if (!englishAudio) prefs.edit().putString("subMode", mode).apply();
                applySubs();
                subsPanel.setVisibility(View.GONE);
            }));
        }
        // Which subtitle track, when the video has more than one (say, full subtitles and signs only).
        List<Object[]> list = new ArrayList<>(); // group, index
        for (Tracks.Group g : textGroups()) for (int i = 0; i < g.length; i++) if (g.isTrackSupported(i)) list.add(new Object[]{g, i});
        if (list.size() > 1) {
            subsList.addView(rule());
            subsList.addView(heading("Subtitle track"));
            for (Object[] t : list) {
                Tracks.Group g = (Tracks.Group) t[0];
                int i = (int) t[1];
                Format f = g.getTrackFormat(i);
                subsList.addView(choice(trackName(f), trackNote(f), g.isTrackSelected(i), true, () -> {
                    player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                            .setOverrideForType(new TrackSelectionOverride(g.getMediaTrackGroup(), i)).build());
                    if (subMode.equals("off") || subMode.equals("ja")) subMode = "hover";
                    if (!englishAudio) prefs.edit().putString("subMode", subMode).apply();
                    english.clear(); // the lines kept for lining up and Save line come from the new track
                    alignedWith = 0;
                    applySubs();
                    subsPanel.setVisibility(View.GONE);
                }));
            }
        }
        // Timing moves the Japanese lines (the English ones are part of the video).
        if (ja) {
            subsList.addView(rule());
            subsList.addView(heading("Timing"));
            LinearLayout timing = new LinearLayout(this);
            timing.setOrientation(LinearLayout.HORIZONTAL);
            timing.setGravity(Gravity.CENTER_VERTICAL);
            timing.setPadding(dp(8), dp(2), dp(8), dp(4));
            TextView earlier = pill("−", false);
            earlier.setContentDescription("Subtitles 0.5 seconds earlier");
            earlier.setOnClickListener(v -> nudge(-0.5));
            timing.addView(earlier);
            TextView shown = new TextView(this);
            shown.setText(userShift == 0 ? "On time" : (userShift > 0 ? "Later" : "Earlier") + " by " + String.format(java.util.Locale.US, "%.1f", Math.abs(userShift)) + " s");
            shown.setTextColor(Color.WHITE);
            shown.setTextSize(15);
            shown.setGravity(Gravity.CENTER);
            timing.addView(shown, new LinearLayout.LayoutParams(0, -2, 1));
            TextView later = pill("+", false);
            later.setContentDescription("Subtitles 0.5 seconds later");
            later.setOnClickListener(v -> nudge(0.5));
            timing.addView(later);
            subsList.addView(timing);
            if (userShift != 0) {
                TextView reset = pill("Reset", false);
                reset.setOnClickListener(v -> nudge(0));
                LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-2, -2);
                rp.gravity = Gravity.CENTER_HORIZONTAL;
                rp.topMargin = dp(6);
                subsList.addView(reset, rp);
            }
        }
    }

    // Timing: the panel stays open so it can be nudged a few times. 0 = Reset.
    private void nudge(double by) {
        userShift = by == 0 ? 0 : Math.round((userShift + by) * 10) / 10.0;
        prefs.edit().putFloat("subShift:" + videoId, (float) userShift).apply();
        lineUpJapanese();
        applySubs();
        fillSubs();
    }

    private View rule() {
        View line = new View(this);
        line.setBackgroundColor(0x22FFFFFF);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, dp(1));
        p.setMargins(dp(12), dp(8), dp(12), dp(2));
        line.setLayoutParams(p);
        return line;
    }

    private String trackName(Format f) {
        String lang = f.language == null || f.language.equals("und") ? "" : new java.util.Locale(f.language).getDisplayLanguage(java.util.Locale.ENGLISH);
        if (f.label != null && !f.label.isEmpty()) return lang.isEmpty() || f.label.toLowerCase().contains(lang.toLowerCase()) ? f.label : lang + " · " + f.label;
        return lang.isEmpty() ? "Unknown" : lang;
    }

    private String trackNote(Format f) {
        return (f.selectionFlags & C.SELECTION_FLAG_FORCED) != 0 ? "Signs and songs only" : "";
    }

    void toast(String text) {
        toastView.setText(text);
        toastView.setVisibility(View.VISIBLE);
        toastView.removeCallbacks(hideToast);
        toastView.postDelayed(hideToast, 3000);
    }
    private final Runnable hideToast = () -> toastView.setVisibility(View.GONE);

    /** The lines for Save line: the Japanese (lined up) and the English the player has shown. */
    private String cuesJson() {
        try {
            JSONArray ja = new JSONArray(), en = new JSONArray();
            for (Object[] c : japanese) ja.put(new JSONObject().put("start", c[0]).put("end", c[1]).put("text", c[2]));
            for (Object[] c : english) {
                double end = (double) c[1] > 0 ? (double) c[1] : (double) c[0] + 4;
                en.put(new JSONObject().put("start", c[0]).put("end", end).put("text", c[2]));
            }
            return new JSONObject().put("ja", ja).put("en", en).toString();
        } catch (Exception e) {
            return "null";
        }
    }

    boolean isSession(String id) { return session.equals(id); }

    /** The player that's playing now: this phone's, or the TV's while casting. */
    private Player active() { return casting && castPlayer != null ? castPlayer : player; }

    // The TV plays the video straight from Kotatsu on this phone (over your Wi-Fi), from where you are; this phone's
    // controls then work the TV. Japanese lines go too, when there are some.
    private void startCasting() {
        if (casting || player == null || castPlayer == null) return;
        long at = player.getCurrentPosition();
        String ip = wifiAddress();
        if (ip == null) { toast("Casting needs this phone on Wi-Fi."); return; }
        new Thread(() -> {
            try {
                if (!japanese.isEmpty()) NodeRunner.ask("/api/player-subs/" + videoKey, cuesJson());
                JSONObject open = new JSONObject(NodeRunner.ask("/api/phone/cast-open", new JSONObject().put("key", videoKey).toString()));
                if (open.has("error")) { runOnUiThread(() -> toast(open.optString("error"))); return; }
                String base = "http://" + ip + ":" + open.getInt("port");
                String k = "?k=" + open.getString("token");
                MediaItem.Builder item = new MediaItem.Builder().setUri(base + "/raw/" + videoKey + k).setMimeType(open.optString("mime", "video/x-matroska"))
                        .setMediaMetadata(new androidx.media3.common.MediaMetadata.Builder().setTitle(getIntent().getStringExtra("video") == null ? "Kotatsu" : new JSONObject(getIntent().getStringExtra("video")).optString("title")).build());
                if (!japanese.isEmpty()) {
                    item.setSubtitleConfigurations(java.util.Collections.singletonList(
                            new MediaItem.SubtitleConfiguration.Builder(Uri.parse(base + "/cast-subs/" + videoKey + ".vtt" + k + "&lang=ja&from=0"))
                                    .setMimeType(MimeTypes.TEXT_VTT).setLanguage("ja").setSelectionFlags(C.SELECTION_FLAG_DEFAULT).build()));
                }
                runOnUiThread(() -> {
                    casting = true;
                    player.pause();
                    castPlayer.setMediaItem(item.build(), at);
                    castPlayer.prepare();
                    castPlayer.play();
                    view.setPlayer(castPlayer);
                    applySubs(); // the Japanese line goes to the TV
                    toast("Playing on your TV");
                });
            } catch (Exception problem) {
                runOnUiThread(() -> toast("Couldn't cast this video."));
            }
        }, "kotatsu-cast").start();
    }

    private void stopCasting() {
        if (!casting) return;
        casting = false;
        long at = castPlayer != null ? castPlayer.getCurrentPosition() : 0;
        view.setPlayer(player);
        if (player != null) {
            if (at > 0) player.seekTo(at);
            player.play();
        }
        applySubs();
    }

    // This phone's address on your Wi-Fi, for the TV to fetch the video from.
    private String wifiAddress() {
        try {
            android.net.ConnectivityManager cm = getSystemService(android.net.ConnectivityManager.class);
            android.net.LinkProperties link = cm.getLinkProperties(cm.getActiveNetwork());
            if (link == null) return null;
            for (android.net.LinkAddress a : link.getLinkAddresses()) {
                java.net.InetAddress address = a.getAddress();
                if (address instanceof java.net.Inet4Address && !address.isLoopbackAddress()) return address.getHostAddress();
            }
        } catch (Exception ignored) { }
        return null;
    }

    /**
     * Touch on the video: a tap shows or hides the controls; a double tap on the left or right side jumps 10 seconds;
     * pressing and holding shows the Japanese line for as long as you hold (the phone's version of hovering).
     */
    private class TouchLayout extends FrameLayout {
        private boolean peeking = false;
        private final GestureDetector gestures;
        private final ScaleGestureDetector pinch;
        private float pinched = 1f;

        TouchLayout() {
            super(PlayerActivity.this);
            pinch = new ScaleGestureDetector(PlayerActivity.this, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
                @Override public boolean onScaleBegin(ScaleGestureDetector d) { pinched = 1f; return true; }
                @Override public boolean onScale(ScaleGestureDetector d) { pinched *= d.getScaleFactor(); return true; }
                @Override public void onScaleEnd(ScaleGestureDetector d) {
                    if (view == null || Math.abs(pinched - 1f) < 0.08f) return;
                    boolean fill = pinched > 1f;
                    view.setResizeMode(fill ? AspectRatioFrameLayout.RESIZE_MODE_ZOOM : AspectRatioFrameLayout.RESIZE_MODE_FIT);
                    fit = fill ? "fill" : "whole";
                    prefs.edit().putString("fit", fit).apply();
                    toast(fill ? "Filling the screen" : "Whole picture");
                }
            });
            gestures = new GestureDetector(PlayerActivity.this, new GestureDetector.SimpleOnGestureListener() {
                @Override
                public boolean onDoubleTap(MotionEvent e) {
                    if (player == null) return false;
                    float x = e.getX() / getWidth();
                    Player p = active();
                    if (x < 0.35f) { p.seekTo(Math.max(0, p.getCurrentPosition() - 10000)); toast("−10 s"); return true; }
                    if (x > 0.65f) { p.seekTo(p.getCurrentPosition() + 10000); toast("+10 s"); return true; }
                    return false;
                }

                @Override
                public void onLongPress(MotionEvent e) {
                    if (!hasJapanese() || !subMode.equals("hover") || casting) return;
                    peeking = true;
                    peekingJapanese = true;
                    applySubs();
                }
            });
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent e) {
            pinch.onTouchEvent(e);
            // Two fingers: a pinch, not a tap or a hold.
            if (e.getPointerCount() > 1 || pinch.isInProgress()) {
                if (e.getActionMasked() == MotionEvent.ACTION_POINTER_DOWN) {
                    MotionEvent cancel = MotionEvent.obtain(e);
                    cancel.setAction(MotionEvent.ACTION_CANCEL);
                    gestures.onTouchEvent(cancel);
                    super.dispatchTouchEvent(cancel);
                    cancel.recycle();
                }
                return true;
            }
            gestures.onTouchEvent(e);
            if (peeking && (e.getActionMasked() == MotionEvent.ACTION_UP || e.getActionMasked() == MotionEvent.ACTION_CANCEL)) {
                peeking = false;
                peekingJapanese = false;
                applySubs();
                MotionEvent cancel = MotionEvent.obtain(e);
                cancel.setAction(MotionEvent.ACTION_CANCEL);
                super.dispatchTouchEvent(cancel); // the hold isn't also a tap
                cancel.recycle();
                return true;
            }
            if (peeking) return true;
            return super.dispatchTouchEvent(e);
        }
    }

    private String japaneseAt(double t) { return linesAt(japanese, t); }

    private static String linesAt(List<Object[]> lines, double t) {
        StringBuilder out = new StringBuilder();
        int lo = 0, hi = lines.size() - 1;
        while (lo <= hi) { // the first line that hasn't ended yet
            int mid = (lo + hi) >>> 1;
            if ((double) lines.get(mid)[1] < t) lo = mid + 1; else hi = mid - 1;
        }
        for (int i = Math.max(0, lo - 3); i < lines.size() && (double) lines.get(i)[0] <= t; i++) {
            Object[] c = lines.get(i);
            if ((double) c[0] <= t && t <= (double) c[1]) out.append(out.length() > 0 ? "\n" : "").append((String) c[2]);
        }
        return out.toString();
    }

    private void update() {
        if (player == null) return;
        double t = active().getCurrentPosition() / 1000.0;
        double d = active().getDuration() > 0 ? active().getDuration() / 1000.0 : 0;
        if (japaneseShown) {
            String line = japaneseAt(t);
            if (!line.contentEquals(japaneseLine.getText())) japaneseLine.setText(line);
        }
        if (englishShown) {
            String line = linesAt(outsideEnglish, t);
            if (!line.contentEquals(englishLine.getText())) englishLine.setText(line);
        }
        // Skip: parts that follow straight on from each other go together, with one button.
        double[] part = null;
        for (double[] p : skips) if (t >= p[0] && t < p[1] - 1) { part = p; break; }
        boolean small = android.os.Build.VERSION.SDK_INT >= 24 && isInPictureInPictureMode();
        if (part != null && !small) {
            double to = part[1];
            boolean op = part[2] == 0, recap = part[2] == 2, ed = part[2] == 1, preview = part[2] == 3;
            for (boolean more = true; more; ) {
                more = false;
                for (double[] p : skips) {
                    if (p[1] > to + 1 && p[0] <= to + 5 && p[0] >= part[0]) {
                        to = p[1];
                        op |= p[2] == 0; recap |= p[2] == 2; ed |= p[2] == 1; preview |= p[2] == 3;
                        more = true;
                    }
                }
            }
            String label = op && recap ? "Skip opening and recap" : ed && preview ? "Skip ending and preview"
                    : part[2] == 0 ? "Skip opening" : part[2] == 1 ? "Skip ending" : part[2] == 2 ? "Skip recap" : "Skip preview";
            skipButton.setText(label);
            skipButton.setTag(to);
            skipButton.setVisibility(View.VISIBLE);
        } else {
            skipButton.setVisibility(View.GONE);
        }
        // Next episode: offered at the ending (or the last 30 seconds). It never starts by itself.
        if (hasNext && d > 0 && !small) {
            double from = endingStart > d * 0.5 ? endingStart : d - 30;
            nextButton.setText(nextLabel.isEmpty() ? "Next episode ›" : "Next: " + nextLabel + " ›");
            nextButton.setVisibility(t >= from || ended ? View.VISIBLE : View.GONE);
        }
        if (System.currentTimeMillis() - lastReport > 5000 && active().isPlaying()) report(false);
        tick.postDelayed(this::update, 150);
    }

    private void report(boolean now) {
        if (player == null) return;
        lastReport = System.currentTimeMillis();
        tell("time", null);
    }

    /** Tells the page what happened: window.kotatsuNative({type, position, duration}). */
    private void tell(String type, String extra) { tell(type, extra, null); }

    private void tell(String type, String extra, String why) {
        if (player == null) return;
        double t = active().getCurrentPosition() / 1000.0;
        double d = active().getDuration() > 0 ? active().getDuration() / 1000.0 : 0;
        MainActivity.tellPage("window.kotatsuNative && window.kotatsuNative({session:" + JSONObject.quote(session) + ",type:" + JSONObject.quote(type) + ",position:" + t + ",duration:" + d + (extra != null ? ",cues:" + extra : "") + (why != null ? ",why:" + why : "") + "})");
    }

    // Back closes the Subtitles panel first.
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (subsPanel != null && subsPanel.getVisibility() == View.VISIBLE) { subsPanel.setVisibility(View.GONE); return; }
        super.onBackPressed();
    }

    // Another video started while this one is open (say, in the small window): this one closes (its place is kept)
    // and the new one takes over.
    @Override
    protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        recreate();
    }

    // The Mini player button: the small window, with Kotatsu itself open behind it.
    private void goSmall() {
        if (android.os.Build.VERSION.SDK_INT < 26 || casting) return;
        try {
            android.util.Rational shape = new android.util.Rational(16, 9);
            Format f = player != null ? player.getVideoFormat() : null;
            if (f != null && f.width > 0 && f.height > 0) {
                double r = (double) f.width / f.height;
                if (r > 0.42 && r < 2.38) shape = new android.util.Rational(f.width, f.height); // Android's allowed range
            }
            enterPictureInPictureMode(new android.app.PictureInPictureParams.Builder().setAspectRatio(shape).build());
            startActivity(new android.content.Intent(this, MainActivity.class)
                    .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK | android.content.Intent.FLAG_ACTIVITY_REORDER_TO_FRONT));
        } catch (Exception notAllowed) { toast("Turn on picture-in-picture for Kotatsu in Android's settings"); }
    }

    // No sound: a file whose audio track wasn't chosen (or that this phone can't decode) plays silently without any
    // error. A usable track is chosen instead, and what the file has goes to Kotatsu's log so it can be fixed.
    private boolean audioChecked = false;
    private void checkAudio(Tracks t) {
        if (audioChecked || t.getGroups().isEmpty()) return;
        audioChecked = true;
        StringBuilder what = new StringBuilder();
        Tracks.Group usable = null;
        int usableIndex = -1;
        boolean any = false, chosen = false;
        for (Tracks.Group g : t.getGroups()) {
            if (g.getType() != C.TRACK_TYPE_AUDIO) continue;
            any = true;
            for (int i = 0; i < g.length; i++) {
                Format f = g.getTrackFormat(i);
                what.append(f.sampleMimeType).append(' ').append(f.channelCount).append("ch ").append(f.language)
                        .append(g.isTrackSupported(i) ? "" : " unsupported").append(g.isTrackSelected(i) ? " chosen" : "").append("; ");
                if (g.isTrackSelected(i)) chosen = true;
                if (usable == null && g.isTrackSupported(i)) { usable = g; usableIndex = i; }
            }
        }
        if (chosen) return;
        if (!any) { tell("problem", null, JSONObject.quote("no audio track in this file")); toast("This video has no sound track"); return; }
        if (usable != null) {
            player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                    .setOverrideForType(new TrackSelectionOverride(usable.getMediaTrackGroup(), usableIndex)).build());
            tell("problem", null, JSONObject.quote("no audio was chosen, picked one: " + what));
        } else {
            tell("problem", null, JSONObject.quote("audio can't play on this phone: " + what));
            toast("This video's sound can't play on this phone");
        }
    }

    // Leaving the player while a video plays (home button, another app): it carries on in a small window.
    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (player != null && player.isPlaying() && !casting && android.os.Build.VERSION.SDK_INT >= 26) {
            try {
                enterPictureInPictureMode(new android.app.PictureInPictureParams.Builder().setAspectRatio(new android.util.Rational(16, 9)).build());
            } catch (Exception notAllowed) { /* switched off for Kotatsu in Android's settings */ }
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean small, android.content.res.Configuration config) {
        super.onPictureInPictureModeChanged(small, config);
        view.setUseController(!small);
        wasSmall = small;
        if (small) { view.hideController(); skipButton.setVisibility(View.GONE); nextButton.setVisibility(View.GONE); toastView.setVisibility(View.GONE); }
    }

    @Override
    protected void onPause() {
        super.onPause();
        // While casting, the TV carries on; in the small window, the video carries on.
        boolean small = android.os.Build.VERSION.SDK_INT >= 24 && isInPictureInPictureMode();
        if (player != null && !casting && !small) { player.pause(); report(true); }
        else report(true);
    }

    @Override
    protected void onStop() {
        super.onStop();
        // The small window was closed: the video stops (and your place is kept).
        if (android.os.Build.VERSION.SDK_INT >= 24 && isInPictureInPictureMode() == false && player != null && !casting && !isChangingConfigurations() && wasSmall) finish();
    }
    private boolean wasSmall = false;

    @Override
    protected void onDestroy() {
        tick.removeCallbacksAndMessages(null);
        if (player != null) {
            if (!restarting) tell("closed", null); // restarting with software decoding: still the same video
            if (castPlayer != null) {
                if (casting) castPlayer.stop();
                castPlayer.setSessionAvailabilityListener(null);
                castPlayer.release();
                castPlayer = null;
            }
            player.release();
            player = null;
        }
        if (current == this) current = null;
        if (!restarting) KotatsuService.playing = false;
        super.onDestroy();
    }
}
