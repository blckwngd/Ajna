package de.blckwngd.ajna.pocket;

import android.Manifest;
import android.content.Intent;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import de.blckwngd.ajna.accessory.AccessoryBleService;

/**
 * The native side of the pocket mode (client/core/PocketMode.js).
 *
 *   setActive({enabled})      keep location and CPU alive with the screen off
 *   announce({text, lang})    speak; music pauses meanwhile → {spoken}
 */
@CapacitorPlugin(
        name = "Pocket",
        permissions = {
                @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION }),
                @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
        }
)
public class PocketPlugin extends Plugin {

    private PocketVoice voice;

    @Override public void load() { voice = new PocketVoice(getContext()); }

    @PluginMethod
    public void setActive(PluginCall call) {
        if (!Boolean.TRUE.equals(call.getBoolean("enabled", false))) {
            // Only talk to a running service: starting it just to switch
            // something off is not allowed from the background.
            AccessoryBleService.setPocketIfRunning(false);
            getActivity().runOnUiThread(voice::shutdown);
            call.resolve();
            return;
        }
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "locationCallback");
            return;
        }
        askNotificationsThenStart(call);
    }

    @PermissionCallback
    private void locationCallback(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) { call.reject("location denied"); return; }
        askNotificationsThenStart(call);
    }

    private void askNotificationsThenStart(PluginCall call) {
        if (getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationsCallback");
            return;
        }
        start(call);
    }

    /** Without the grant the service still runs, only its notification is hidden. */
    @PermissionCallback
    private void notificationsCallback(PluginCall call) { start(call); }

    private void start(PluginCall call) {
        try {
            ContextCompat.startForegroundService(getContext(),
                    new Intent(getContext(), AccessoryBleService.class).setAction(AccessoryBleService.ACTION_POCKET_START));
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("service: " + e.getMessage());
        }
    }

    @PluginMethod
    public void announce(PluginCall call) {
        String text = call.getString("text", "");
        String lang = call.getString("lang", "de-DE");
        if (text.trim().isEmpty()) { call.reject("text missing"); return; }
        getActivity().runOnUiThread(() -> voice.speak(text, lang, spoken -> {
            JSObject r = new JSObject();
            r.put("spoken", spoken);
            call.resolve(r);
        }));
    }

    @Override
    protected void handleOnDestroy() { voice.shutdown(); }
}
