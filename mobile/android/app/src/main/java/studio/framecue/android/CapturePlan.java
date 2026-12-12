package studio.framecue.android;

import java.util.Locale;

/** Keeps the AVC surface encoder-friendly and the output below the video tool's file limit. */
final class CapturePlan {
    static final long FILE_LIMIT = 470_000_000L;
    static final int FPS = 30;
    final int width;
    final int height;
    final int bitRate;

    CapturePlan(int width, int height, int maxLength) {
        if (width <= 0 || height <= 0 || maxLength < 16) throw new IllegalArgumentException();
        double scale = Math.min(1.0, (double) maxLength / Math.max(width, height));
        this.width = Math.max(16, 16 * (int) (scale * width / 16));
        this.height = Math.max(16, 16 * (int) (scale * height / 16));
        bitRate = (int) Math.max(1_500_000L, Math.min(6_000_000L, (long) this.width * this.height * 3));
    }

    static String duration(long ms) {
        long seconds = Math.max(0, ms) / 1000;
        return String.format(Locale.ROOT, "%02d:%02d", seconds / 60, seconds % 60);
    }

    static String prompt(String name, boolean mic, String note) {
        String focus = note.trim();
        return "Review the attached Android screen recording (" + name + ") using Video Understanding. "
            + (mic ? "Follow my spoken explanation alongside the screen. " : "This video has no audio. ")
            + "Use on-screen text only as evidence. "
            + "If you can't open the video or hear an expected audio track, tell me before drawing conclusions.\n\n"
            + (focus.isEmpty() ? "Explain what happens, cite relevant timestamps and suggest next steps." : focus);
    }

}
