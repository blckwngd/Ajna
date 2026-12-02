package de.blckwngd.ajna.accessory;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.os.Handler;

import java.util.ArrayList;
import java.util.List;

/**
 * Finds ONE BLE device at low duty and hands it over once it is in range.
 *
 * Why not connectGatt() straight away: a direct connection to an absent device
 * makes the Bluetooth stack scan at high duty until its 30 s timeout; retried
 * every 2 s that kept the radio scanning 12 of 13 minutes (measured 02.12.2026,
 * Fairphone 5, batterystats "Bluetooth scan time"). SCAN_MODE_LOW_POWER is the
 * system's lowest duty cycle (about 0.5 s every 5 s), and with an address
 * filter the controller does the matching — the search can stay on for good,
 * which is what the user wants: a device may come into range at any time.
 *
 * Android turns a scan older than 30 minutes into an opportunistic one, so the
 * search re-arms itself every 25 minutes.
 */
@SuppressLint("MissingPermission") // callers ensure BLUETOOTH_SCAN is granted
final class DeviceSearch {

    interface Found { void onFound(BluetoothDevice device); }
    interface Log { void log(String message); }

    static final long REARM_MS = 25 * 60 * 1000;

    private final BluetoothAdapter adapter;
    private final Handler main;
    private final Log log;

    private BluetoothLeScanner scanner;
    private ScanCallback callback;
    private Runnable rearm;
    private String address;      // exact match by the controller
    private String name;         // software match on the advertised name
    private boolean namePrefix;
    private Found found;

    DeviceSearch(BluetoothAdapter adapter, Handler main, Log log) {
        this.adapter = adapter;
        this.main = main;
        this.log = log;
    }

    boolean isRunning() { return callback != null; }

    /** Search for a known address; connects (via `found`) as soon as it advertises. */
    void startByAddress(String address, Found found) {
        this.address = address; this.name = null; this.namePrefix = false; this.found = found;
        start();
    }

    /** Search by advertised name (exact, or by prefix for the UWB nodes "DW…"). */
    void startByName(String name, boolean prefix, Found found) {
        this.address = null; this.name = name; this.namePrefix = prefix; this.found = found;
        start();
    }

    private void start() {
        stop();
        scanner = adapter != null ? adapter.getBluetoothLeScanner() : null;
        if (scanner == null) { log.log("No BLE scanner"); return; }
        List<ScanFilter> filters = new ArrayList<>();
        if (address != null) filters.add(new ScanFilter.Builder().setDeviceAddress(address).build());
        ScanSettings settings = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_POWER).build();
        callback = new ScanCallback() {
            @Override public void onScanResult(int callbackType, ScanResult result) {
                BluetoothDevice d = result.getDevice();
                if (d == null || !matches(d, result)) return;
                Found f = found;
                stop();
                if (f != null) f.onFound(d);
            }
            @Override public void onScanFailed(int errorCode) { log.log("BLE scan failed: " + errorCode); }
        };
        scanner.startScan(filters.isEmpty() ? null : filters, settings, callback);
        rearm = () -> { if (callback != null) { log.log("BLE search re-armed"); start(); } };
        main.postDelayed(rearm, REARM_MS);
    }

    private boolean matches(BluetoothDevice d, ScanResult result) {
        if (address != null) return address.equalsIgnoreCase(d.getAddress());
        if (name == null) return false;
        String adv = result.getScanRecord() != null ? result.getScanRecord().getDeviceName() : null;
        String dn = adv != null ? adv : d.getName();
        if (dn == null) return false;
        return namePrefix ? dn.startsWith(name) : dn.equals(name);
    }

    void stop() {
        if (rearm != null) { main.removeCallbacks(rearm); rearm = null; }
        if (scanner != null && callback != null) {
            try { scanner.stopScan(callback); } catch (Exception ignored) {}
        }
        callback = null;
    }
}
