package app.kotatsu.phone;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Keeps Kotatsu running while it's downloading (or playing), even with the app in the background, and shows how the
 * downloads are going in a notification. With nothing to do, it steps back and Android may close the app as usual.
 */
public class KotatsuService extends Service {
    private static final String CHANNEL = "downloads";
    private static final int ID = 1;
    private volatile boolean running = true;
    private boolean inFront = false;
    static volatile boolean playing = false;

    public static void begin(Context context) {
        Intent intent = new Intent(context, KotatsuService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
            else context.startService(intent);
        } catch (Exception notNow) {
            // Android refuses a foreground service from the background; the app starts it again when opened.
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NodeRunner.start(this);
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Downloads", NotificationManager.IMPORTANCE_LOW);
            channel.setShowBadge(false);
            nm.createNotificationChannel(channel);
        }
        show("Kotatsu is starting");
        new Thread(this::watch, "kotatsu-downloads").start();
    }

    private void show(String text) {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification note = new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_kotatsu)
                .setContentTitle("Kotatsu")
                .setContentText(text)
                .setContentIntent(tap)
                .setOngoing(true)
                .setSilent(true)
                .build();
        if (!inFront) {
            ServiceCompat.startForeground(this, ID, note, Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC : 0);
            inFront = true;
        } else {
            getSystemService(NotificationManager.class).notify(ID, note);
        }
    }

    // Every few seconds: how many downloads are going, and how far along. Nothing left: step back.
    private void watch() {
        int idle = 0;
        while (running) {
            try { Thread.sleep(3000); } catch (InterruptedException stop) { return; }
            String body = NodeRunner.ask("/api/jobs", null);
            if (body == null) continue;
            try {
                JSONArray jobs = new JSONArray(body);
                int going = 0;
                double got = 0, size = 0, speed = 0;
                for (int i = 0; i < jobs.length(); i++) {
                    JSONObject j = jobs.getJSONObject(i);
                    if (!"download".equals(j.optString("mode")) || j.optBoolean("done") || j.optBoolean("paused")) continue;
                    going++;
                    size += j.optDouble("size", 0);
                    got += j.optDouble("downloaded", 0);
                    speed += j.optDouble("speed", 0);
                }
                if (going > 0) {
                    idle = 0;
                    int pct = size > 0 ? (int) Math.round(got / size * 100) : 0;
                    show(going + (going == 1 ? " download" : " downloads") + " · " + pct + "% · " + String.format(java.util.Locale.UK, "%.1f MB/s", speed / 1048576));
                } else if (playing) {
                    idle = 0;
                    show("Playing");
                } else if (++idle >= 3 && inFront) {
                    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
                    inFront = false;
                }
            } catch (Exception ignored) { }
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!inFront) show("Kotatsu is running");
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
