package studio.framecue.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.IOException;

/** The video belongs to MediaStore. Keep only a pointer to the most recent successful capture. */
final class Recording {
    final Uri uri;
    final String name;
    final boolean mic;
    final long durationMs;

    Recording(Uri uri, String name, boolean mic, long durationMs) {
        this.uri = uri;
        this.name = name;
        this.mic = mic;
        this.durationMs = durationMs;
    }

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("framecue", Context.MODE_PRIVATE);
    }

    void save(Context context) {
        prefs(context).edit().putString("last", uri.toString()).putString("name", name)
            .putLong("length", durationMs).putBoolean("mic", mic).apply();
    }

    static Recording latest(Context context) {
        SharedPreferences p = prefs(context);
        String last = p.getString("last", null);
        if (last == null) return null;
        Uri uri = Uri.parse(last);
        try (ParcelFileDescriptor file = context.getContentResolver().openFileDescriptor(uri, "r")) {
            if (file != null && file.getStatSize() > 0) {
                return new Recording(uri, p.getString("name", "Framecue.mp4"), p.getBoolean("mic", false),
                    p.getLong("length", 0));
            }
        } catch (IOException | RuntimeException ignored) {
            // The user may move, delete or unmount the video outside Framecue.
        }
        return null;
    }
}
