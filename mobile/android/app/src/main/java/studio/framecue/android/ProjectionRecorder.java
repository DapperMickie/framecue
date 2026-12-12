package studio.framecue.android;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.MediaRecorder;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.Surface;

import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.function.Consumer;

/** All encoder operations and projection callbacks run on one worker thread. */
final class ProjectionRecorder {
    private final Context context;
    private final Handler worker;
    private final boolean mic;
    private final Consumer<String> onStop;
    private final ContentResolver resolver;
    private final MediaProjection.Callback callback = new MediaProjection.Callback() {
        @Override public void onStop() {
            onStop.accept("Android ended screen sharing.");
        }
    };
    private MediaProjection projection;
    private VirtualDisplay mirror;
    private MediaRecorder recorder;
    private Surface surface;
    private Uri row;
    private String name;
    private long started;

    ProjectionRecorder(Context context, Handler worker, boolean mic, Consumer<String> onStop) {
        this.context = context;
        this.worker = worker;
        this.mic = mic;
        this.onStop = onStop;
        resolver = context.getContentResolver();
    }

    @SuppressWarnings("deprecation")
    long start(Intent consent) throws IOException {
        // The service has already entered the foreground. Each grant and display is single-use.
        projection = context.getSystemService(MediaProjectionManager.class)
            .getMediaProjection(Activity.RESULT_OK, consent);
        if (projection == null) throw new IOException("Missing screen capture grant");
        projection.registerCallback(callback, worker);
        DisplayMetrics pixels = new DisplayMetrics();
        Display screen = context.getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY);
        screen.getRealMetrics(pixels);
        CapturePlan plan = new CapturePlan(pixels.widthPixels, pixels.heightPixels, 1920);
        name = "Framecue-" + new SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.ROOT).format(new Date()) + ".mp4";
        ContentValues metadata = new ContentValues();
        metadata.put(MediaStore.Video.Media.DISPLAY_NAME, name);
        metadata.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/Framecue");
        metadata.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
        metadata.put(MediaStore.Video.Media.IS_PENDING, 1);
        row = resolver.insert(MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), metadata);
        if (row == null) throw new IOException("Could not reserve clip");
        try {
            prepare(plan);
        } catch (IOException | RuntimeException unsupported) {
            // Some hardware encoders only support 720p. Retry before using the projection's one display.
            releaseRecorder();
            plan = new CapturePlan(pixels.widthPixels, pixels.heightPixels, 1280);
            prepare(plan);
        }
        surface = recorder.getSurface();
        mirror = projection.createVirtualDisplay("Framecue", plan.width, plan.height, pixels.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, worker);
        if (mirror == null) throw new IOException("Could not attach screen");
        recorder.start();
        started = SystemClock.elapsedRealtime();
        return started;
    }

    @SuppressWarnings("deprecation")
    private void prepare(CapturePlan plan) throws IOException {
        recorder = Build.VERSION.SDK_INT >= 31 ? new MediaRecorder(context) : new MediaRecorder();
        if (mic) recorder.setAudioSource(MediaRecorder.AudioSource.MIC);
        recorder.setVideoSource(MediaRecorder.VideoSource.SURFACE);
        recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
        recorder.setVideoEncoder(MediaRecorder.VideoEncoder.H264);
        recorder.setVideoSize(plan.width, plan.height);
        recorder.setVideoFrameRate(CapturePlan.FPS);
        recorder.setVideoEncodingBitRate(plan.bitRate);
        if (mic) {
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            recorder.setAudioChannels(1);
            recorder.setAudioSamplingRate(44100);
            recorder.setAudioEncodingBitRate(96000);
        }
        recorder.setMaxFileSize(CapturePlan.FILE_LIMIT);
        recorder.setOnInfoListener((source, what, extra) -> {
            if (source == recorder && (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_APPROACHING ||
                what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_REACHED)) {
                onStop.accept("Stopped near the sharing size limit. Start a new clip to continue.");
            }
        });
        recorder.setOnErrorListener((source, what, extra) -> {
            if (source == recorder) onStop.accept("Android interrupted the encoder.");
        });
        try (ParcelFileDescriptor file = resolver.openFileDescriptor(row, "rwt")) {
            if (file == null) throw new IOException("Could not open video");
            recorder.setOutputFile(file.getFileDescriptor());
            recorder.prepare();
        }
    }

    private void releaseRecorder() {
        if (recorder != null) {
            try { recorder.release(); } catch (RuntimeException ignored) {}
            recorder = null;
        }
    }

    private void detach() {
        if (mirror != null) {
            try { mirror.release(); } catch (RuntimeException ignored) {}
            mirror = null;
        }
        releaseRecorder();
        if (surface != null) {
            surface.release();
            surface = null;
        }
        if (projection != null) {
            try { projection.unregisterCallback(callback); } catch (RuntimeException ignored) {}
            try { projection.stop(); } catch (RuntimeException ignored) {}
            projection = null;
        }
    }

    Recording finish() {
        boolean published = false;
        try {
            long length = SystemClock.elapsedRealtime() - started;
            if (started == 0 || recorder == null) return null;
            recorder.stop();
            detach();
            ContentValues ready = new ContentValues();
            ready.put(MediaStore.Video.Media.IS_PENDING, 0);
            if (resolver.update(row, ready, null, null) != 1) return null;
            published = true;
            return new Recording(row, name, mic, length);
        } catch (RuntimeException tooShortOrInterrupted) {
            // A stop before the first valid frame makes MediaRecorder throw. Never expose a broken MP4.
            return null;
        } finally {
            detach();
            if (!published && row != null) {
                try { resolver.delete(row, null, null); } catch (RuntimeException ignored) {}
            }
            row = null;
        }
    }
}
