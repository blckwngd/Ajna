package de.blckwngd.ajna.localserver;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Capacitor-Plugin: startet einen lokalen Asset-Server ({@link AssetHttpServer})
 * über die im APK gebündelten Web-Assets und liefert die http://localhost:PORT-
 * URL zurück.
 *
 * Damit kann externes Chrome die gebündelte AR-Seite vom Loopback laden und
 * dort volles WebXR/ARCore nutzen — ohne dass die aktuelle Web-App vorher auf
 * den primären Server deployt werden muss.
 *
 * JS (siehe client/core/MobileShell.js):
 *   const LocalServer = registerPlugin('LocalServer');
 *   const { url } = await LocalServer.start();        // "http://localhost:43219"
 *   await LocalServer.openInChrome({ url: url + '/index-ar.html#ajna=...' });
 *
 * Hinweis Lebenszyklus: Der Server läuft im App-Prozess. Solange Chrome die
 * Seite (einmalig) lädt, bleibt der gebackgroundete App-Prozess i. d. R. im
 * Cache am Leben. Wird das unzuverlässig, kann der Server später in den
 * vorhandenen Foreground-Service wandern.
 */
@CapacitorPlugin(name = "LocalServer")
public class LocalServerPlugin extends Plugin {

    private AssetHttpServer server;

    @PluginMethod
    public void start(PluginCall call) {
        try {
            if (server == null) {
                server = new AssetHttpServer(getContext().getAssets(), "public");
            }
            if (!server.isAlive()) {
                server.start();   // Daemon-Thread, OS-gewählter freier Port
            }
            JSObject ret = new JSObject();
            ret.put("url", "http://localhost:" + server.getListeningPort());
            ret.put("port", server.getListeningPort());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("LocalServer-Start fehlgeschlagen: " + e.getMessage(), e);
        }
    }

    /**
     * Opens a URL in Chrome by name — no "open with" chooser in between — and
     * in whatever browser there is when Chrome is missing. Chrome is the one
     * browser on Android with WebXR + ARCore.
     */
    @PluginMethod
    public void openInChrome(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url fehlt");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            intent.setPackage("com.android.chrome");
            getContext().startActivity(intent);
        } catch (ActivityNotFoundException noChrome) {
            try {
                intent.setPackage(null);
                getContext().startActivity(intent);
            } catch (ActivityNotFoundException noBrowser) {
                call.reject("Kein Browser gefunden");
                return;
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (server != null && server.isAlive()) {
            server.stop();
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        if (server != null) {
            server.stop();
            server = null;
        }
    }
}
