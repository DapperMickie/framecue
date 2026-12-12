package studio.framecue.android;

import org.junit.Test;
import static org.junit.Assert.*;

public final class CapturePlanTest {
    @Test public void fitsTheNativeAspectInBothOrientations() {
        CapturePlan portrait = new CapturePlan(1440, 3200, 1920);
        CapturePlan landscape = new CapturePlan(3200, 1440, 1920);
        assertEquals(864, portrait.width);
        assertEquals(1920, portrait.height);
        assertEquals(portrait.height, landscape.width);
        assertEquals(portrait.width, landscape.height);
        assertEquals(portrait.bitRate, landscape.bitRate);
        assertEquals(0, landscape.height % 16);
        assertTrue(CapturePlan.FILE_LIMIT < 500_000_000L);
    }

    @Test public void neverUpscalesNormalDisplays() {
        CapturePlan small = new CapturePlan(720, 1280, 1920);
        assertEquals(720, small.width);
        assertEquals(1280, small.height);
        assertEquals(1920, new CapturePlan(3840, 2160, 1920).width);
        assertEquals(1280, new CapturePlan(2160, 3840, 1280).height);
    }

    @Test(expected = IllegalArgumentException.class)
    public void rejectsUnknownGeometry() {
        new CapturePlan(0, 0, 1280);
    }

    @Test public void formatsIntervalsWithoutWrapping() {
        assertEquals("00:00", CapturePlan.duration(-20));
        assertEquals("00:59", CapturePlan.duration(59_900));
        assertEquals("60:02", CapturePlan.duration(3_602_000));
    }

    @Test public void onlyRequestsSpokenContextWhenPresent() {
        String note = "Which tap causes this?\nPlease list timestamps.";
        String prompt = CapturePlan.prompt("Example.mp4", true, "  " + note + "  ");
        assertTrue(prompt.contains("Example.mp4"));
        assertTrue(prompt.contains("spoken explanation"));
        assertTrue(prompt.endsWith(note));
        String silent = CapturePlan.prompt("clip.mp4", false, "\n  ");
        assertTrue(silent.contains("no audio"));
        assertFalse(silent.contains("spoken explanation"));
        assertTrue(silent.contains("timestamps"));
    }
}
