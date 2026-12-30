package de.blckwngd.ajna.pocket;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Speaks short announcements over whatever is playing.
 *
 * TRANSIENT audio focus, not "may duck": players pause for it and continue
 * once it is given back. A denied request (phone call) means silence — the
 * vibration still reports. Focus is held until the last queued announcement
 * is done, so the music does not start and stop between two of them.
 *
 * Main thread only, except for the callbacks of the speech engine.
 */
final class PocketVoice {

    interface Done { void onDone(boolean spoken); }

    /** Lets the player fade out before the first word. */
    private static final long LEAD_IN_MS = 350;
    private static final long INIT_TIMEOUT_MS = 5000;

    private final Context context;
    private final AudioManager audio;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, Done> pending = new HashMap<>();
    private final AudioManager.OnAudioFocusChangeListener focusListener = this::onFocusChange;
    private final AudioAttributes attributes = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build();

    private TextToSpeech tts;
    private boolean ready;
    private boolean hasFocus;
    private AudioFocusRequest request;
    private int seq;

    PocketVoice(Context context) {
        this.context = context.getApplicationContext();
        this.audio = (AudioManager) this.context.getSystemService(Context.AUDIO_SERVICE);
    }

    void speak(String text, String lang, Done done) {
        if (ready) { say(text, lang, done); return; }
        if (tts != null) { done.onDone(false); return; }   // still starting: skip, never pile up
        final boolean[] settled = { false };
        tts = new TextToSpeech(context, status -> main.post(() -> {
            if (settled[0]) return;
            settled[0] = true;
            if (status != TextToSpeech.SUCCESS || tts == null) { shutdown(); done.onDone(false); return; }
            tts.setAudioAttributes(attributes);
            tts.setOnUtteranceProgressListener(progress);
            ready = true;
            say(text, lang, done);
        }));
        main.postDelayed(() -> {
            if (settled[0]) return;
            settled[0] = true;
            shutdown();
            done.onDone(false);
        }, INIT_TIMEOUT_MS);
    }

    private void say(String text, String lang, Done done) {
        if (!takeFocus()) { done.onDone(false); return; }
        Locale locale = Locale.forLanguageTag(lang);
        if (tts.isLanguageAvailable(locale) >= TextToSpeech.LANG_AVAILABLE) tts.setLanguage(locale);
        String id = "pocket-" + (++seq);
        boolean first = pending.isEmpty();
        pending.put(id, done);
        if (first) tts.playSilentUtterance(LEAD_IN_MS, TextToSpeech.QUEUE_ADD, null);
        if (tts.speak(text, TextToSpeech.QUEUE_ADD, new Bundle(), id) != TextToSpeech.SUCCESS) finish(id, false);
    }

    private void finish(String id, boolean spoken) {
        Done done = id == null ? null : pending.remove(id);
        if (pending.isEmpty()) dropFocus();
        if (done != null) done.onDone(spoken);
    }

    private final UtteranceProgressListener progress = new UtteranceProgressListener() {
        @Override public void onStart(String id) {}
        @Override public void onDone(String id) { main.post(() -> finish(id, true)); }
        @Override public void onError(String id) { main.post(() -> finish(id, false)); }
        @Override public void onStop(String id, boolean interrupted) { main.post(() -> finish(id, false)); }
    };

    private boolean takeFocus() {
        if (hasFocus) return true;
        int result;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            request = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(attributes)
                    .setOnAudioFocusChangeListener(focusListener, main)
                    .build();
            result = audio.requestAudioFocus(request);
        } else {
            result = audio.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
        }
        hasFocus = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        return hasFocus;
    }

    private void dropFocus() {
        if (!hasFocus) return;
        hasFocus = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) audio.abandonAudioFocusRequest(request);
        else audio.abandonAudioFocus(focusListener);
    }

    /** Something more important started (a call): stop talking. */
    private void onFocusChange(int change) {
        if (change >= 0 || tts == null) return;
        hasFocus = false;
        tts.stop();
    }

    void shutdown() {
        dropFocus();
        ready = false;
        if (tts != null) { tts.stop(); tts.shutdown(); tts = null; }
        Map<String, Done> open = new HashMap<>(pending);
        pending.clear();
        for (Done d : open.values()) d.onDone(false);
    }
}
