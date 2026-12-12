package studio.framecue.android;

import android.app.Application;

/** In-process UI state survives Activity rotation and returning from another app. Main thread only. */
public final class Framecue extends Application {
    enum Phase { IDLE, STARTING, RECORDING, SAVING }

    Phase phase = Phase.IDLE;
    long startedAt;
    boolean mic;
    String notice = "";
    String reviewUri;
    Runnable observer;

    void transition(Phase next, String message) {
        phase = next;
        notice = message;
        if (observer != null) observer.run();
    }
}
