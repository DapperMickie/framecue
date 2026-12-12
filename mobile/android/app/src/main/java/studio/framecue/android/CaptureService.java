package studio.framecue.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;

import java.io.IOException;

import static studio.framecue.android.Framecue.Phase;

/** A single start-only service. Never restart or reuse a projection grant after process death. */
public final class CaptureService extends Service {
    private static final String CHANNEL = "screen-recording";
    private static final String START = "studio.framecue.android.START";
    private static final String STOP = "studio.framecue.android.STOP";
    private static final int CAPTURE = 10;
    private static final int READY = 11;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Framecue app;
    private NotificationManager notifications;
    private HandlerThread thread;
    private Handler worker;
    private ProjectionRecorder recorder;
    private boolean closing;
    private boolean destroyed;

    static void start(Context context, Intent grant, boolean mic) {
        context.startForegroundService(new Intent(context, CaptureService.class)
            .setAction(START).putExtra("grant", grant).putExtra("mic", mic));
    }

    static Intent stopIntent(Context context) {
        return new Intent(context, CaptureService.class).setAction(STOP);
    }

    @Override public void onCreate() {
        super.onCreate();
        app = (Framecue) getApplication();
        notifications = getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Screen recording",
            NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Recording status and a button to stop and save.");
        notifications.createNotificationChannel(channel);
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @SuppressWarnings("deprecation")
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            if (recorder != null) stop("");
            else stopSelf();
            return START_NOT_STICKY;
        }
        if (recorder != null) return START_NOT_STICKY;
        if (intent == null || !START.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        boolean mic = intent.getBooleanExtra("mic", false);
        Intent grant = intent.getParcelableExtra("grant");
        if (grant == null) {
            finish(null, "Allow screen sharing when Android asks.");
            return START_NOT_STICKY;
        }
        app.mic = mic;
        app.transition(Phase.STARTING, "");
        int types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
        if (mic && Build.VERSION.SDK_INT >= 30) types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
        try {
            notifications.cancel(READY);
            startForeground(CAPTURE, ongoing(false), types);
        } catch (RuntimeException denied) {
            finish(null, "Open Framecue, check your permissions and start again.");
            return START_NOT_STICKY;
        }
        closing = false;
        thread = new HandlerThread("Framecue encoder");
        thread.start();
        worker = new Handler(thread.getLooper());
        ProjectionRecorder session = new ProjectionRecorder(getApplicationContext(), worker, mic,
            reason -> main.post(() -> stop(reason)));
        recorder = session;
        worker.post(() -> {
            try {
                long time = session.start(grant);
                main.post(() -> {
                    if (closing || destroyed) return;
                    app.startedAt = time;
                    app.transition(Phase.RECORDING, "");
                    post(CAPTURE, ongoing(true));
                });
            } catch (IOException | RuntimeException error) {
                main.post(() -> stop(mic
                    ? "Couldn’t start recording. Check storage and microphone access, or try screen only."
                    : "Couldn’t start recording. Check storage and approve a new screen capture."));
            }
        });
        return START_NOT_STICKY;
    }

    private Notification.Builder base(String title, String detail) {
        Intent show = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent open = PendingIntent.getActivity(this, 0, show, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_record)
            .setColor(0xffff765e).setContentTitle(title).setContentText(detail)
            .setOnlyAlertOnce(true).setContentIntent(open).setVisibility(Notification.VISIBILITY_PRIVATE);
    }

    private Notification ongoing(boolean running) {
        PendingIntent stop = PendingIntent.getService(this, 1, stopIntent(this), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = base(running ? "Recording screen" : "Starting screen recording",
            app.mic ? "Screen and microphone" : "Screen only")
            .setOngoing(true).setCategory(Notification.CATEGORY_SERVICE).setUsesChronometer(running)
            .addAction(new Notification.Action.Builder(null, "Stop & save", stop).build());
        if (running) builder.setWhen(System.currentTimeMillis() - (SystemClock.elapsedRealtime() - app.startedAt));
        if (Build.VERSION.SDK_INT >= 31) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }
        return builder.build();
    }

    @SuppressWarnings("MissingPermission")
    private void post(int id, Notification notification) {
        try {
            if (notifications.areNotificationsEnabled()) notifications.notify(id, notification);
        } catch (SecurityException ignored) {
            // The user can revoke notification access during a capture. In-app Stop remains available.
        }
    }

    private void stop(String reason) {
        if (closing || destroyed || recorder == null) return;
        closing = true;
        app.transition(Phase.SAVING, "");
        ProjectionRecorder session = recorder;
        worker.post(() -> {
            Recording result = session.finish();
            if (result != null) result.save(this);
            main.post(() -> {
                if (!destroyed) finish(result, reason);
            });
        });
    }

    private void finish(Recording result, String reason) {
        recorder = null;
        if (thread != null) thread.quitSafely();
        stopForeground(STOP_FOREGROUND_REMOVE);
        String message = reason;
        if (result != null) {
            app.reviewUri = result.uri.toString();
        } else {
            message = reason.isEmpty()
                ? "Couldn’t save the clip. Record for a few seconds and check free space."
                : reason + " No clip was saved.";
        }
        if (app.observer == null) {
            post(READY, base(result == null ? "Recording stopped" : "Recording saved",
                result == null ? message : "Tap to review and share your MP4.").setAutoCancel(true).build());
        }
        app.transition(Phase.IDLE, message);
        stopSelf();
    }

    @Override public void onDestroy() {
        destroyed = true;
        if (recorder != null) {
            ProjectionRecorder session = recorder;
            if (!closing) worker.post(() -> {
                Recording result = session.finish();
                if (result != null) result.save(this);
            });
            thread.quitSafely();
            app.transition(Phase.IDLE, "Recording interrupted. Check Movies / Framecue.");
        }
        super.onDestroy();
    }
}
