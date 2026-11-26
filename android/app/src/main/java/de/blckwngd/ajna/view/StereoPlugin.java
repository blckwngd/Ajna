package de.blckwngd.ajna.view;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.view.Window;
import android.view.WindowManager;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Capacitor plugin for the stereo (headset) view — client/core/StereoView.js.
 *
 * The WebView ignores screen.orientation.lock() and fullscreen, and in
 * landscape Android's navigation bar covers the right edge of the page. So
 * the activity does it: landscape (either way round, the holder decides),
 * system bars hidden (a swipe brings them back for a moment), screen kept on
 * (a headset is not touched for minutes). exit() undoes all three.
 *
 * JS:
 *   const Stereo = registerPlugin('Stereo');
 *   await Stereo.enter();   // … await Stereo.exit();
 */
@CapacitorPlugin(name = "Stereo")
public class StereoPlugin extends Plugin {

    private volatile boolean on = false;

    @PluginMethod
    public void enter(PluginCall call) {
        Activity a = getActivity();
        if (a == null) { call.reject("Keine Activity"); return; }
        on = true;
        a.runOnUiThread(() -> {
            try {
                apply(a);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    /** Landscape, bars hidden, screen on — also what resume re-applies. */
    private static void apply(Activity a) {
        a.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        Window w = a.getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        hideBars(w);
        // The turn to landscape re-applies the window insets and the bars
        // come back (seen 26.11.2026: hidden once, visible after the turn).
        // Hide again once the rotation has settled, and once more for luck.
        w.getDecorView().postDelayed(() -> hideBars(w), 500);
        w.getDecorView().postDelayed(() -> hideBars(w), 1500);
    }

    /**
     * Back from another app (the Chrome handoff, a notification): the request
     * was seen reset to UNSPECIFIED while the split was still on (26.11.2026),
     * so the resume applies it again.
     */
    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (!on) return;
        Activity a = getActivity();
        if (a != null) a.runOnUiThread(() -> apply(a));
    }

    private static void hideBars(Window w) {
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, w.getDecorView());
        c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        c.hide(WindowInsetsCompat.Type.systemBars());
    }

    @PluginMethod
    public void exit(PluginCall call) {
        Activity a = getActivity();
        on = false;
        if (a == null) { call.reject("Keine Activity"); return; }
        a.runOnUiThread(() -> {
            try {
                a.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                Window w = a.getWindow();
                w.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, w.getDecorView());
                c.show(WindowInsetsCompat.Type.systemBars());
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }
}
