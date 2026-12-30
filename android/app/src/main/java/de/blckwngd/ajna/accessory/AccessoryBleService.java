package de.blckwngd.ajna.accessory;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import de.blckwngd.ajna.MainActivity;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Foreground service that owns BLE accessory connections so they keep running
 * with the screen off / app backgrounded (the WebView alone cannot).
 *
 * Hosts logically independent connections that share this one service +
 * notification:
 *   • the wand (one connection), and
 *   • N UWB nodes keyed by ROLE ("viewer", "wand-origin", "wand-tip").
 *
 * Any of them can run without the others (wand without UWB, UWB without wand,
 * viewer without wand-origin …). The service stays alive while at least one
 * connection is active and stops when all are stopped.
 */
public class AccessoryBleService extends Service {

    // Wand actions
    public static final String ACTION_START = "de.blckwngd.ajna.accessory.START";
    public static final String ACTION_STOP  = "de.blckwngd.ajna.accessory.STOP";
    public static final String ACTION_SEND  = "de.blckwngd.ajna.accessory.SEND";
    // UWB actions (carry EXTRA_ROLE)
    public static final String ACTION_UWB_START = "de.blckwngd.ajna.accessory.UWB_START";
    public static final String ACTION_UWB_STOP  = "de.blckwngd.ajna.accessory.UWB_STOP";
    // Keep-alive: force the foreground service (+ notification) on with NO device
    // connected, so the app keeps running in the background (carries EXTRA_ENABLED).
    public static final String ACTION_KEEPALIVE = "de.blckwngd.ajna.accessory.KEEPALIVE";
    // "Beenden" (Notification-Button / Wegwischen): App vollständig beenden.
    public static final String ACTION_QUIT = "de.blckwngd.ajna.accessory.QUIT";
    // Pointing on the go (client/core/aim): BLE devices that speak the wand's
    // protocol family (watch, combo device), keyed by id in EXTRA_ROLE …
    public static final String ACTION_NUS_START = "de.blckwngd.ajna.accessory.NUS_START";
    public static final String ACTION_NUS_STOP  = "de.blckwngd.ajna.accessory.NUS_STOP";
    public static final String ACTION_NUS_SEND  = "de.blckwngd.ajna.accessory.NUS_SEND";
    // … and its own keep-alive (media keys, measurement), separate from the
    // user's "run in background" so neither switches the other off.
    public static final String ACTION_AIM_KEEPALIVE = "de.blckwngd.ajna.accessory.AIM_KEEPALIVE";

    /** Pocket mode: location and CPU stay alive with the screen off. */
    public static final String ACTION_POCKET_START = "de.blckwngd.ajna.accessory.POCKET_START";

    public static final String EXTRA_ADDRESS = "address";
    public static final String EXTRA_NAME    = "name";
    public static final String EXTRA_JSON    = "json";
    public static final String EXTRA_ROLE    = "role";
    public static final String EXTRA_ENABLED = "enabled";

    private static final String CHANNEL_ID = "ajna_accessory";
    private static final int NOTIFICATION_ID = 4711;
    private static final String DEFAULT_UWB_ROLE = "viewer";

    private WandGatt wand;
    private boolean wandActive = false;
    private boolean wandConnected = false;
    private boolean keepAlive = false;   // "run in background" — service stays up with no device

    private final Map<String, UwbGatt> uwbNodes = new HashMap<>();
    private final Map<String, WandGatt> nusDevices = new HashMap<>();
    private final Map<String, Boolean> nusConnected = new HashMap<>();
    private boolean aimKeepAlive = false;
    private PowerManager.WakeLock wakeLock;

    // What the app wants the notification to say (nearest object, count within
    // 50 m — client/core/nearbyStatus.js). Set from JS via WandPlugin.setStatus;
    // the device state (wand/UWB/watch) moves to the small sub-line, it only
    // matters when something is NOT connected.
    private static volatile AccessoryBleService instance;
    private String appStatus = "";

    private volatile boolean pocket = false;

    /** Switches the pocket mode off; without a running service there is nothing to do. */
    public static void setPocketIfRunning(boolean on) {
        AccessoryBleService s = instance;
        if (s == null || s.pocket == on) return;
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            s.pocket = on;
            if (!s.isAnyActive()) { s.stopEverything(); return; }
            s.ensureForeground();   // drops the location type
            s.refreshNotification();
        });
    }

    public static void setAppStatus(String text) {
        AccessoryBleService s = instance;
        if (s == null) return;
        String t = text == null ? "" : text.trim();
        if (t.equals(s.appStatus)) return;
        s.appStatus = t;
        if (s.isAnyActive()) s.refreshNotification();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        createChannel();
        wand = new WandGatt(this, wandListener);
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ajna:accessory");
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (action == null) return START_STICKY;

        switch (action) {
            case ACTION_QUIT:
                quitApp();
                return START_NOT_STICKY;
            case ACTION_STOP:
                wandActive = false;
                if (wand != null) wand.close();
                wandConnected = false;
                WandBridge.emitStatus(false, null);
                break;
            case ACTION_SEND:
                if (wand != null && intent.hasExtra(EXTRA_JSON)) wand.write(intent.getStringExtra(EXTRA_JSON));
                break;
            case ACTION_START:
                wandActive = true;
                ensureForeground();
                connectWand(intent);
                break;
            case ACTION_UWB_START:
                ensureForeground();
                connectUwb(intent);
                break;
            case ACTION_UWB_STOP:
                stopUwb(roleOf(intent));
                break;
            case ACTION_KEEPALIVE:
                keepAlive = intent.getBooleanExtra(EXTRA_ENABLED, false);
                if (keepAlive) ensureForeground();
                break;
            case ACTION_AIM_KEEPALIVE:
                aimKeepAlive = intent.getBooleanExtra(EXTRA_ENABLED, false);
                if (aimKeepAlive) ensureForeground();
                break;
            case ACTION_POCKET_START:
                pocket = true;
                ensureForeground();
                break;
            case ACTION_NUS_START:
                ensureForeground();
                connectNus(intent);
                break;
            case ACTION_NUS_STOP:
                stopNus(intent.getStringExtra(EXTRA_ROLE));
                break;
            case ACTION_NUS_SEND: {
                WandGatt d = nusDevices.get(intent.getStringExtra(EXTRA_ROLE));
                if (d != null && intent.hasExtra(EXTRA_JSON)) d.write(intent.getStringExtra(EXTRA_JSON));
                break;
            }
            default:
                break;
        }

        if (!isAnyActive()) {
            stopEverything();
            return START_NOT_STICKY;
        }
        refreshNotification();
        return START_STICKY;
    }

    private boolean isAnyActive() { return wandActive || !uwbNodes.isEmpty() || keepAlive || aimKeepAlive || pocket || !nusDevices.isEmpty(); }

    // The CPU stays awake only while a device is CONNECTED and streams, or
    // the player aims. Searching and reconnecting need no awake CPU — the
    // Bluetooth controller scans on its own and wakes us with a result.
    // "Run in background" alone keeps the PROCESS alive (the foreground
    // service does that) and lets the CPU sleep between events. Before, the
    // lock was held from the first UWB search at app start, with no device in
    // reach, and the phone never suspended (measured 30.10.).
    private boolean needsCpu() {
        if (wandConnected || aimKeepAlive || pocket) return true;
        for (String role : uwbNodes.keySet()) if (UwbBridge.isConnected(role)) return true;
        for (Boolean c : nusConnected.values()) if (Boolean.TRUE.equals(c)) return true;
        return false;
    }

    private void updateWakeLock() {
        if (wakeLock == null) return;
        if (needsCpu()) { if (!wakeLock.isHeld()) wakeLock.acquire(); }
        else if (wakeLock.isHeld()) wakeLock.release();
    }

    /** A watch or combo device: the same Nordic-UART client as the wand, one per id. */
    private void connectNus(Intent intent) {
        final String id = intent.getStringExtra(EXTRA_ROLE);
        if (id == null || id.isEmpty()) return;
        String address = intent.getStringExtra(EXTRA_ADDRESS);
        String name = intent.getStringExtra(EXTRA_NAME);
        WandGatt d = nusDevices.get(id);
        if (d == null) {
            d = new WandGatt(this, new WandGatt.Listener() {
                @Override public void onConnected(String addr) {
                    nusConnected.put(id, true); de.blckwngd.ajna.aim.AimBridge.emitNusStatus(id, true, addr); refreshNotification();
                }
                @Override public void onDisconnected() {
                    nusConnected.put(id, false); de.blckwngd.ajna.aim.AimBridge.emitNusStatus(id, false, null); refreshNotification();
                }
                @Override public void onMessage(String json) { de.blckwngd.ajna.aim.AimBridge.emitNus(id, json); }
                @Override public void onLog(String message) { de.blckwngd.ajna.aim.AimBridge.emitLog(id + ": " + message); }
            });
            nusDevices.put(id, d);
        }
        if (address != null && !address.isEmpty()) d.connectByAddress(address);
        else if (name != null && !name.isEmpty()) d.connectByName(name);
    }

    private void stopNus(String id) {
        WandGatt d = id != null ? nusDevices.remove(id) : null;
        nusConnected.remove(id);
        if (d != null) d.close();
        if (id != null) de.blckwngd.ajna.aim.AimBridge.emitNusStatus(id, false, null);
    }

    private String roleOf(Intent intent) {
        String r = intent != null ? intent.getStringExtra(EXTRA_ROLE) : null;
        return (r != null && !r.isEmpty()) ? r : DEFAULT_UWB_ROLE;
    }

    private void connectWand(Intent intent) {
        String address = intent.getStringExtra(EXTRA_ADDRESS);
        String name = intent.getStringExtra(EXTRA_NAME);
        if (address != null && !address.isEmpty()) wand.connectByAddress(address);
        else wand.connectByName(name != null && !name.isEmpty() ? name : "WizardStaff");
    }

    private void connectUwb(Intent intent) {
        String role = roleOf(intent);
        String address = intent.getStringExtra(EXTRA_ADDRESS);
        String name = intent.getStringExtra(EXTRA_NAME);
        UwbGatt node = uwbNodes.get(role);
        if (node == null) {
            node = new UwbGatt(this, uwbListenerFor(role));
            uwbNodes.put(role, node);
        }
        if (address != null && !address.isEmpty()) node.connectByAddress(address);
        else node.connectByName(name != null && !name.isEmpty() ? name : "DW");
    }

    private void stopUwb(String role) {
        UwbGatt node = uwbNodes.remove(role);
        if (node != null) node.close();
        UwbBridge.emitStatus(role, false, null);
    }

    private void ensureForeground() {
        startForegroundCompat(statusText());
    }

    private void stopEverything() {
        if (wand != null) wand.close();
        for (UwbGatt n : uwbNodes.values()) n.close();
        uwbNodes.clear();
        for (WandGatt d : nusDevices.values()) d.close();
        nusDevices.clear();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    /**
     * "Beenden": Verbindungen sauber schließen, Foreground + Notification
     * entfernen, die App-Task aus den Recents nehmen und den Prozess VOLLSTÄNDIG
     * killen — damit ein Neustart garantiert sauber ist (keine hängende BLE-
     * Verbindung, kein halb-lebender Prozess). Der harte Kill läuft in einem
     * eigenen Thread mit kurzer Verzögerung, sodass er auch bei blockiertem/
     * hängendem Main-Thread greift und die Aufräumarbeiten noch propagieren.
     */
    private void quitApp() {
        wandActive = false; wandConnected = false; keepAlive = false; aimKeepAlive = false; pocket = false;
        if (wand != null) wand.close();
        for (UwbGatt n : uwbNodes.values()) n.close();
        uwbNodes.clear();
        for (WandGatt d : nusDevices.values()) d.close();
        nusDevices.clear();
        de.blckwngd.ajna.aim.AimMediaKeys.disable();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
        MainActivity.finishIfRunning();   // App-Task aus den Recents entfernen
        new Thread(() -> {
            try { Thread.sleep(300); } catch (InterruptedException ignored) {}
            android.os.Process.killProcess(android.os.Process.myPid());
            System.exit(0);
        }, "ajna-quit").start();
    }

    @Override
    public void onDestroy() {
        instance = null;
        if (wand != null) wand.close();
        for (UwbGatt n : uwbNodes.values()) n.close();
        uwbNodes.clear();
        for (WandGatt d : nusDevices.values()) d.close();
        nusDevices.clear();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }

    @Nullable @Override public IBinder onBind(Intent intent) { return null; }

    // --- driver listeners ----------------------------------------------------

    private final WandGatt.Listener wandListener = new WandGatt.Listener() {
        @Override public void onConnected(String address) {
            wandConnected = true; WandBridge.emitStatus(true, address); refreshNotification();
        }
        @Override public void onDisconnected() {
            wandConnected = false; WandBridge.emitStatus(false, null); refreshNotification();
        }
        @Override public void onMessage(String json) { WandBridge.emitMessage(json); }
        @Override public void onLog(String message) { WandBridge.emitLog(message); }
    };

    /** One listener per UWB role, capturing the role so emissions are tagged. */
    private UwbGatt.Listener uwbListenerFor(final String role) {
        return new UwbGatt.Listener() {
            @Override public void onConnected(String address) {
                UwbBridge.emitStatus(role, true, address); refreshNotification();
            }
            @Override public void onDisconnected() {
                UwbBridge.emitStatus(role, false, null); refreshNotification();
            }
            @Override public void onPosition(int x, int y, int z, int q) { UwbBridge.emitPosition(role, x, y, z, q); }
            @Override public void onDistances(List<UwbGatt.Distance> d) { UwbBridge.emitDistances(role, d); }
            @Override public void onLog(String message) { UwbBridge.emitLog(role, message); }
        };
    }

    // --- notification --------------------------------------------------------

    /** Main line: the app's status if it sent one, else the device summary. */
    private String statusText() {
        if (!appStatus.isEmpty()) return appStatus;
        return deviceText();
    }

    /** Device summary ("Stab: verbunden · UWB 2/3"); null when nothing is configured. */
    private String deviceText() {
        String d = deviceSummary();
        if (d != null) return d;
        if (pocket) return "Hosentaschen-Modus aktiv";
        if (aimKeepAlive) return "Zeigen unterwegs aktiv";
        return keepAlive ? "Bereit – kein Gerät verbunden" : "aktiv";
    }

    private String deviceSummary() {
        StringBuilder sb = new StringBuilder();
        if (wandActive) sb.append("Stab: ").append(wandConnected ? "verbunden" : "verbinde …");
        if (!uwbNodes.isEmpty()) {
            int up = 0;
            for (String role : uwbNodes.keySet()) if (UwbBridge.isConnected(role)) up++;
            if (sb.length() > 0) sb.append(" · ");
            sb.append("UWB ").append(up).append('/').append(uwbNodes.size());
        }
        if (!nusDevices.isEmpty()) {
            int up = 0;
            for (Boolean c : nusConnected.values()) if (Boolean.TRUE.equals(c)) up++;
            if (sb.length() > 0) sb.append(" · ");
            sb.append("Uhr ").append(up).append('/').append(nusDevices.size());
        }
        return sb.length() > 0 ? sb.toString() : null;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "Ajna Zubehör", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Hält die Verbindung zu Zauberstab/UWB im Hintergrund.");
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    /** Tapping the notification re-opens the app (the Capacitor MainActivity). */
    private PendingIntent contentIntent() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (launch == null) return null;
        launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(this, 0, launch, flags);
    }

    /** "Beenden"-Aktion / Wegwischen → ACTION_QUIT an diesen Service. */
    private PendingIntent quitIntent() {
        Intent i = new Intent(this, AccessoryBleService.class).setAction(ACTION_QUIT);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, 1, i, flags);
    }

    private Notification buildNotification(String text) {
        PendingIntent quit = quitIntent();
        // Devices go to the sub-line only while the app's own line is shown —
        // otherwise they ARE the line.
        String sub = (!appStatus.isEmpty()) ? deviceSummary() : null;
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle("Ajna läuft im Hintergrund")
                .setContentText(text)
                .setSubText(sub)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setContentIntent(contentIntent())   // tap → back to the app
                .addAction(android.R.drawable.ic_lock_power_off, "Beenden", quit)
                .setDeleteIntent(quit)   // falls doch weggewischt (Android 14+) → ebenfalls beenden
                .setOngoing(true)        // nicht-wegwischbar, wo unterstützt
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }

    private void startForegroundCompat(String text) {
        Notification n = buildNotification(text);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, n, foregroundType());
        } else {
            startForeground(NOTIFICATION_ID, n);
        }
    }

    /** Android refuses a type whose permission is missing, so ask for what is used. */
    private int foregroundType() {
        if (!pocket) return ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;
        boolean bluetooth = checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT)
                == android.content.pm.PackageManager.PERMISSION_GRANTED;
        return ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                | (bluetooth ? ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE : 0);
    }

    // Called on every connect / disconnect, so the wake lock follows the links.
    private void refreshNotification() {
        updateWakeLock();
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(NOTIFICATION_ID, buildNotification(statusText()));
    }
}
