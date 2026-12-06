package app.kotatsu.phone;

import android.content.Context;
import android.content.res.AssetManager;
import android.os.Environment;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Kotatsu's own server, running inside the app (Node.js from nodejs-mobile). It's the same server as on the PC, so
 * the phone has everything the PC has: browsing, sources, streaming, downloads, progress, offline copies.
 * Node can only be started once per process, so it's started once and left running.
 */
public final class NodeRunner {
    public static final int PORT = 8788;
    private static final String TAG = "Kotatsu";
    private static volatile boolean started = false;

    static {
        System.loadLibrary("node");
        System.loadLibrary("kotatsunode");
    }

    private static native int startNode(String[] arguments, String[] environment);

    private NodeRunner() { }

    public static synchronized void start(Context context) {
        if (started) return;
        started = true;
        Context app = context.getApplicationContext();
        new Thread(() -> {
            try {
                // The copy inside the app, or a newer one your PC sent (pcsync.js downloads it to kotatsu-next).
                File root = new File(app.getFilesDir(), "kotatsu");
                File next = new File(app.getFilesDir(), "kotatsu-next");
                long inApp = readNumber(app.getAssets().open("kotatsu/built.txt"));
                long fromPc = new File(next, "built.txt").exists() ? readNumber(new java.io.FileInputStream(new File(next, "built.txt"))) : 0;
                long built = inApp;
                // Safety net: this file is made before starting a copy from the PC, and the server removes it once it's
                // up (mobile/node/main.mjs). Still there at the next start means that copy didn't start (one did, on
                // 2026-11-14, and the app couldn't open at all): it's thrown away and the copy inside the app is used.
                File trying = new File(app.getFilesDir(), "next-starting");
                if (fromPc > inApp && new File(next, "server/server.mjs").exists() && trying.exists()) {
                    Log.e(TAG, "The copy from your PC didn't start last time; using the one inside the app");
                    deleteAll(next);
                    trying.delete();
                    fromPc = 0;
                }
                if (fromPc > inApp && new File(next, "server/server.mjs").exists()) {
                    trying.createNewFile();
                    root = next;
                    built = fromPc;
                } else {
                    unpack(app, root);
                    if (fromPc > 0 && fromPc <= inApp) deleteAll(next); // the app itself is newer now
                }
                File data = new File(app.getFilesDir(), "data");
                data.mkdirs();
                File media = app.getExternalFilesDir(Environment.DIRECTORY_MOVIES);
                if (media == null) media = new File(app.getFilesDir(), "media");
                media.mkdirs();
                String[] env = {
                        "KOTATSU_DATA=" + data.getAbsolutePath(),
                        "KOTATSU_MEDIA=" + media.getAbsolutePath(),
                        "KOTATSU_PORT=" + PORT,
                        "TMPDIR=" + app.getCacheDir().getAbsolutePath(),
                        "HOME=" + data.getAbsolutePath(),
                        "KOTATSU_BUILT=" + built,
                        "KOTATSU_APP_VERSION=" + BuildConfig.VERSION_CODE,
                        "KOTATSU_STARTING=" + trying.getAbsolutePath(),
                        // The add-on's VPN helper (wireproxy, see tools/get-wireproxy.cjs): Android runs programs
                        // only from the app's own native-library folder.
                        "KOTATSU_WIREPROXY=" + new File(app.getApplicationInfo().nativeLibraryDir, "libwireproxy.so").getAbsolutePath(),
                };
                String[] args = {"node", new File(root, "server/server.mjs").getAbsolutePath()};
                int code = startNode(args, env);
                Log.e(TAG, "Kotatsu's server stopped (" + code + ")");
            } catch (Throwable problem) {
                Log.e(TAG, "Couldn't start Kotatsu's server", problem);
            }
        }, "kotatsu-node").start();
    }

    /** True once the server answers. */
    public static boolean ready() {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL("http://127.0.0.1:" + PORT + "/api/settings").openConnection();
            c.setConnectTimeout(500);
            c.setReadTimeout(2000);
            int status = c.getResponseCode();
            c.disconnect();
            return status == 200;
        } catch (IOException notYet) {
            return false;
        }
    }

    /** A small GET or POST to the server, for the service and the player. Returns the body, or null. */
    public static String ask(String route, String jsonBody) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL("http://127.0.0.1:" + PORT + route).openConnection();
            c.setConnectTimeout(1000);
            c.setReadTimeout(15000);
            if (jsonBody != null) {
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                try (OutputStream out = c.getOutputStream()) { out.write(jsonBody.getBytes(StandardCharsets.UTF_8)); }
            }
            try (InputStream in = c.getResponseCode() < 400 ? c.getInputStream() : c.getErrorStream()) {
                return new String(in.readAllBytes(), StandardCharsets.UTF_8);
            } finally {
                c.disconnect();
            }
        } catch (IOException problem) {
            return null;
        }
    }

    private static long readNumber(InputStream in) throws IOException {
        try (InputStream i = in) {
            return Long.parseLong(new String(i.readAllBytes(), StandardCharsets.UTF_8).trim());
        } catch (NumberFormatException bad) {
            return 0;
        }
    }

    // Copies the server and pages out of the app (they can't run from inside the APK), when they've changed.
    private static void unpack(Context app, File root) throws IOException {
        AssetManager assets = app.getAssets();
        String stamp;
        try (InputStream in = assets.open("kotatsu/stamp.txt")) { stamp = new String(in.readAllBytes(), StandardCharsets.UTF_8).trim(); }
        File mark = new File(root, "stamp.txt");
        if (mark.exists()) {
            try (InputStream in = new java.io.FileInputStream(mark)) {
                if (stamp.equals(new String(in.readAllBytes(), StandardCharsets.UTF_8).trim())) return;
            }
        }
        deleteAll(root);
        copy(assets, "kotatsu", root);
    }

    private static void copy(AssetManager assets, String from, File to) throws IOException {
        String[] names = assets.list(from);
        if (names == null || names.length == 0) {
            to.getParentFile().mkdirs();
            try (InputStream in = assets.open(from); OutputStream out = new FileOutputStream(to)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
            return;
        }
        to.mkdirs();
        for (String name : names) copy(assets, from + "/" + name, new File(to, name));
    }

    private static void deleteAll(File file) {
        File[] inside = file.listFiles();
        if (inside != null) for (File f : inside) deleteAll(f);
        file.delete();
    }
}
