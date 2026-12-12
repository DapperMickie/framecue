package studio.framecue.android;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.view.Gravity;
import android.widget.Button;
import android.widget.Chronometer;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.MediaController;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;
import android.widget.VideoView;

import static studio.framecue.android.Framecue.Phase;
import static studio.framecue.android.PhoneUi.*;

public final class MainActivity extends Activity {
    private static final int MIC = 1, NOTIFICATIONS = 2, SCREEN = 3;
    private Framecue app;
    private PhoneUi ui;
    private VideoView video;
    private EditText note;
    private boolean microphone;
    private boolean awaiting;
    private String noteText = "";
    private String noteUri = "";

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        app = (Framecue) getApplication();
        ui = new PhoneUi(this);
        microphone = Recording.prefs(this).getBoolean("narrate", false);
        if (state != null) {
            awaiting = state.getBoolean("awaiting");
            noteText = state.getString("note", "");
            noteUri = state.getString("noteUri", "");
            if (app.reviewUri == null) app.reviewUri = state.getString("review");
        }
    }

    @Override protected void onStart() {
        super.onStart();
        app.observer = this::render;
        render();
    }

    @Override protected void onStop() {
        app.observer = null;
        if (video != null) video.pause();
        super.onStop();
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putBoolean("awaiting", awaiting);
        out.putString("review", app.reviewUri);
        out.putString("noteUri", noteUri);
        out.putString("note", note == null ? noteText : note.getText().toString());
    }

    @Override protected void onDestroy() {
        if (video != null) video.stopPlayback();
        super.onDestroy();
    }

    private void render() {
        if (isFinishing() || isDestroyed()) return;
        if (note != null) {
            noteText = note.getText().toString();
            note = null;
        }
        if (video != null) {
            video.stopPlayback();
            video = null;
        }
        ui.header();
        if (!app.notice.isEmpty()) {
            TextView detail = ui.text(app.notice, 14, 0xffffb5ad, false);
            detail.setAccessibilityLiveRegion(TextView.ACCESSIBILITY_LIVE_REGION_POLITE);
            ui.add(detail, 16);
        }
        if (app.phase != Phase.IDLE) {
            active();
            return;
        }
        Recording last = Recording.latest(this);
        if (last != null && last.uri.toString().equals(app.reviewUri)) {
            review(last);
        } else {
            app.reviewUri = null;
            setup(last);
        }
    }

    private void setup(Recording last) {
        ui.landscape();
        ui.add(ui.text("Record your screen", 29, PAPER, true), 20);
        ui.add(ui.detail("Choose what to capture in Android. Your video stays on this device until you share it."), 6);

        LinearLayout box = ui.panel();
        ui.add(box, 20);
        TextView source = ui.text("Screen recording", 17, PAPER, true);
        ui.icon(source, R.drawable.ic_screen);
        ui.add(box, source, 0);
        ui.add(box, ui.detail("MP4  ·  Up to 1080p  ·  30 fps"), 5);
        TextView divider = new TextView(this);
        divider.setBackgroundColor(LINE);
        LinearLayout.LayoutParams rule = new LinearLayout.LayoutParams(MATCH, ui.dp(1));
        rule.topMargin = ui.dp(14);
        box.addView(divider, rule);
        Switch mic = new Switch(this);
        mic.setText(R.string.microphone);
        mic.setTextColor(PAPER);
        mic.setTextSize(17);
        mic.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        ui.icon(mic, R.drawable.ic_mic);
        mic.setMinHeight(ui.dp(48));
        boolean available = getPackageManager().hasSystemFeature(PackageManager.FEATURE_MICROPHONE);
        if (!available) microphone = false;
        mic.setEnabled(available && !awaiting);
        mic.setChecked(microphone);
        mic.setOnCheckedChangeListener((button, checked) -> {
            microphone = checked;
            Recording.prefs(this).edit().putBoolean("narrate", checked).apply();
        });
        ui.add(box, mic, 4);
        ui.add(box, ui.detail(available ? "Record your voice without app audio." : "No microphone detected."), 0);
        Button capture = ui.action(awaiting ? "Waiting for permission…" : "Start recording",
            RECORD, awaiting ? 0 : R.drawable.ic_capture, this::requestCapture);
        capture.setEnabled(!awaiting);
        capture.setAlpha(awaiting ? 0.62f : 1f);
        ui.add(capture, 16);
        if (!getSystemService(NotificationManager.class).areNotificationsEnabled()
            && Recording.prefs(this).getBoolean("askedNotifications", false)) {
            ui.add(ui.detail("Notifications are off. Return to Framecue to stop recording."), 12);
        }
        if (last != null && !awaiting) {
            ui.add(ui.label("LATEST RECORDING"), 30);
            ui.add(ui.action("Review & share   ·   " + CapturePlan.duration(last.durationMs), FIELD, R.drawable.ic_play, () -> {
                app.reviewUri = last.uri.toString();
                app.notice = "";
                render();
            }), 10);
        }
        TextView path = ui.detail("Saved in Movies / Framecue");
        ui.icon(path, R.drawable.ic_folder);
        ui.add(path, 18);
    }

    private void requestCapture() {
        if (awaiting || app.phase != Phase.IDLE) return;
        awaiting = true;
        app.notice = "";
        render();
        if (microphone && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC);
        } else {
            askNotification();
        }
    }

    private void askNotification() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            !Recording.prefs(this).getBoolean("askedNotifications", false)) {
            Recording.prefs(this).edit().putBoolean("askedNotifications", true).apply();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATIONS);
        } else {
            askScreen();
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (!awaiting) return;
        if (code == MIC) {
            if (results.length == 0 || results[0] != PackageManager.PERMISSION_GRANTED) {
                cancel("Microphone access was denied. Turn it off to record silently or allow it in Settings.");
            } else {
                askNotification();
            }
        } else if (code == NOTIFICATIONS) {
            askScreen();
        }
    }

    @SuppressWarnings("deprecation")
    private void askScreen() {
        try {
            startActivityForResult(getSystemService(MediaProjectionManager.class).createScreenCaptureIntent(), SCREEN);
        } catch (RuntimeException unsupported) {
            cancel("Screen sharing is unavailable on this device.");
        }
    }

    private void cancel(String message) {
        awaiting = false;
        app.transition(Phase.IDLE, message);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != SCREEN || !awaiting) return;
        if (result != RESULT_OK || data == null) {
            cancel("Screen sharing cancelled. Nothing was recorded.");
            return;
        }
        awaiting = false;
        app.startedAt = 0;
        app.mic = microphone;
        app.transition(Phase.STARTING, "");
        try {
            CaptureService.start(this, data, microphone);
        } catch (RuntimeException denied) {
            cancel("Android couldn’t start recording. Open Framecue and try again.");
        }
    }

    private void active() {
        boolean running = app.phase == Phase.RECORDING;
        boolean saving = app.phase == Phase.SAVING;
        ui.add(ui.text(running ? "Recording" : saving ? "Saving clip…" : "Starting…", 29, PAPER, true), 28);
        LinearLayout box = ui.panel();
        ui.add(box, 22);
        TextView capture = ui.text(app.mic ? "Screen + microphone" : "Screen only", 15, ACCENT, true);
        capture.setGravity(Gravity.CENTER);
        ui.add(box, capture, 4);
        Chronometer timer = new Chronometer(this);
        timer.setGravity(Gravity.CENTER);
        timer.setTextSize(46);
        timer.setTextColor(PAPER);
        timer.setTypeface(Typeface.MONOSPACE);
        timer.setBase(app.startedAt > 0 ? app.startedAt : android.os.SystemClock.elapsedRealtime());
        if (running) timer.start();
        ui.add(box, timer, 14);
        if (!saving) {
            ui.add(ui.action("Stop & save", RECORD, R.drawable.ic_stop_square, () -> {
                if (app.phase == Phase.RECORDING || app.phase == Phase.STARTING) {
                    startService(CaptureService.stopIntent(this));
                }
            }), 20);
            String where = getSystemService(NotificationManager.class).areNotificationsEnabled()
                ? "Use the recording notification or return here to stop."
                : "Notifications are off. Return to Framecue to stop.";
            ui.add(ui.detail(where + " Keep the phone in the same orientation for the best result."), 16);
        }
    }

    private void review(Recording clip) {
        if (!clip.uri.toString().equals(noteUri)) {
            noteText = "";
            noteUri = clip.uri.toString();
        }
        ui.add(ui.text("Recording saved", 27, PAPER, true), 20);
        ui.add(ui.detail("MP4   ·   " + CapturePlan.duration(clip.durationMs) +
            (clip.mic ? "   ·   Screen + microphone" : "   ·   Screen only")), 5);
        FrameLayout stage = new FrameLayout(this);
        stage.setBackground(ui.shape(0xff08080a, 14, 0));
        stage.setClipToOutline(true);
        VideoView player = new VideoView(this);
        video = player;
        stage.addView(player, new FrameLayout.LayoutParams(MATCH, MATCH, Gravity.CENTER));
        Button play = ui.action("Play", FIELD, R.drawable.ic_play, player::start);
        stage.addView(play, new FrameLayout.LayoutParams(AUTO, AUTO, Gravity.CENTER));
        MediaController controls = new MediaController(this);
        player.setMediaController(controls);
        player.setOnPreparedListener(mp -> {
            if (video != player) return;
            player.seekTo(1);
            play.setEnabled(true);
            play.setOnClickListener(v -> {
                play.setVisibility(Button.GONE);
                player.start();
            });
        });
        play.setEnabled(false);
        player.setOnCompletionListener(mp -> play.setVisibility(Button.VISIBLE));
        player.setOnErrorListener((mp, what, extra) -> {
            play.setText(R.string.open_clip);
            play.setContentDescription(getString(R.string.open_clip));
            play.setEnabled(true);
            play.setVisibility(Button.VISIBLE);
            play.setOnClickListener(v -> openClip(clip));
            return true;
        });
        player.setVideoURI(clip.uri);
        LinearLayout.LayoutParams height = new LinearLayout.LayoutParams(MATCH, ui.dp(228));
        height.topMargin = ui.dp(16);
        ui.body.addView(stage, height);

        note = new EditText(this);
        note.setBackground(ui.shape(FIELD, 12, 0xff354052));
        note.setOnFocusChangeListener((view, focus) ->
            view.setBackground(ui.shape(FIELD, 12, focus ? ACCENT : 0xff354052)));
        note.setHint("What should the AI look for?");
        note.setHintTextColor(MUTED);
        note.setTextColor(PAPER);
        note.setTextSize(16);
        note.setPadding(ui.dp(14), ui.dp(13), ui.dp(14), ui.dp(13));
        note.setGravity(Gravity.TOP | Gravity.START);
        note.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE |
            InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        note.setFilters(new InputFilter[]{new InputFilter.LengthFilter(2000)});
        note.setMinLines(2);
        note.setMaxLines(6);
        note.setText(noteText);
        ui.add(note, 16);
        ui.add(ui.action("Share video & prompt", BLUE, R.drawable.ic_share, () -> share(clip)), 14);
        ui.add(ui.action("Copy prompt", FIELD, R.drawable.ic_copy, () -> {
            getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Framecue", prompt(clip)));
            if (Build.VERSION.SDK_INT < 33) toast("Prompt copied");
        }), 8);
        ui.add(ui.detail("For T3 Code, scan the QR code on your computer with your phone camera. Choose " +
            clip.name + " in Movies / Framecue. Paste your prompt on the computer if needed."), 15);
        ui.add(ui.action("Record another", false, () -> {
            app.reviewUri = null;
            app.notice = "";
            render();
        }), 18);
    }

    private String prompt(Recording clip) {
        return CapturePlan.prompt(clip.name, clip.mic, note.getText().toString());
    }

    private void share(Recording clip) {
        if (video != null) video.pause();
        Intent send = new Intent(Intent.ACTION_SEND).setType("video/mp4")
            .putExtra(Intent.EXTRA_STREAM, clip.uri).putExtra(Intent.EXTRA_TEXT, prompt(clip))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        send.setClipData(ClipData.newUri(getContentResolver(), clip.name, clip.uri));
        try {
            startActivity(Intent.createChooser(send, "Share recording"));
        } catch (ActivityNotFoundException unavailable) {
            toast("Use the MP4 in Movies / Framecue.");
        }
    }

    private void openClip(Recording clip) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(clip.uri, "video/mp4")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
        } catch (ActivityNotFoundException unavailable) {
            toast("No compatible video player found.");
        }
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }
}
