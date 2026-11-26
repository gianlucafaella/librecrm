package eu.librecrm.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Funzioni del telefono usate da LibreCRM, senza librerie esterne e senza internet:
 * - info: identificativo del telefono per l'app (Android ID), produttore, modello, versione di Android, IP locali.
 *   L'IMEI non è leggibile dalle app normali da Android 10.
 * - location: posizione dal GPS con l'ora del satellite e l'indicazione di posizione simulata (app di "fake GPS").
 * - openFile: salva un file ricevuto dal server e lo apre con l'app scelta dall'utente.
 * - printHtml: stampa o salva in PDF una pagina HTML (documenti), con la stampa di sistema di Android.
 */
@CapacitorPlugin(name = "LibreDevice", permissions = {
    @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION })
})
public class LibreDevicePlugin extends Plugin {
    private static final int LOCATION_TIMEOUT_MS = 30000;
    private WebView printView; // tenuta in vita finché la stampa è in corso

    @SuppressLint("HardwareIds")
    @PluginMethod
    public void info(PluginCall call) {
        Context ctx = getContext();
        JSObject r = new JSObject();
        r.put("id", Settings.Secure.getString(ctx.getContentResolver(), Settings.Secure.ANDROID_ID));
        r.put("manufacturer", Build.MANUFACTURER);
        r.put("model", Build.MODEL);
        r.put("os", "Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")");
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            r.put("app", pi.versionName);
        } catch (Exception e) { r.put("app", ""); }
        JSArray ips = new JSArray();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (a.isLoopbackAddress() || a.isLinkLocalAddress()) continue;
                    String s = a.getHostAddress();
                    int pct = s.indexOf('%');
                    ips.put(pct >= 0 ? s.substring(0, pct) : s);
                }
            }
        } catch (Exception e) { /* nessuna rete */ }
        r.put("ips", ips);
        call.resolve(r);
    }

    @PluginMethod
    public void location(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "locationPermission");
            return;
        }
        readLocation(call);
    }

    @PermissionCallback
    private void locationPermission(PluginCall call) {
        if (getPermissionState("location") == PermissionState.GRANTED) readLocation(call);
        else call.reject("Permesso di posizione negato: la foto non avrà le coordinate", "DENIED");
    }

    @SuppressLint("MissingPermission")
    private void readLocation(PluginCall call) {
        LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        String provider = lm.isProviderEnabled(LocationManager.GPS_PROVIDER) ? LocationManager.GPS_PROVIDER
            : lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) ? LocationManager.NETWORK_PROVIDER : null;
        if (provider == null) { call.reject("Posizione disattivata: attiva la localizzazione del telefono", "OFF"); return; }
        Handler main = new Handler(Looper.getMainLooper());
        AtomicBoolean done = new AtomicBoolean(false);
        LocationListener listener = new LocationListener() {
            @Override public void onLocationChanged(Location l) {
                if (done.compareAndSet(false, true)) { lm.removeUpdates(this); call.resolve(toJs(l)); }
            }
            @Override public void onStatusChanged(String p, int s, Bundle b) { }
            @Override public void onProviderEnabled(String p) { }
            @Override public void onProviderDisabled(String p) { }
        };
        main.post(() -> lm.requestLocationUpdates(provider, 0, 0, listener, Looper.getMainLooper()));
        main.postDelayed(() -> {
            if (done.compareAndSet(false, true)) {
                lm.removeUpdates(listener);
                call.reject("Posizione non trovata in 30 secondi: spostati all'aperto o vicino a una finestra", "TIMEOUT");
            }
        }, LOCATION_TIMEOUT_MS);
    }

    private static JSObject toJs(Location l) {
        JSObject r = new JSObject();
        r.put("lat", l.getLatitude());
        r.put("lon", l.getLongitude());
        if (l.hasAccuracy()) r.put("accuracy", l.getAccuracy());
        if (l.hasAltitude()) r.put("altitude", l.getAltitude());
        r.put("time", l.getTime()); // con il GPS: ora UTC data dai satelliti
        r.put("provider", l.getProvider());
        boolean mock = Build.VERSION.SDK_INT >= 31 ? l.isMock() : l.isFromMockProvider();
        r.put("mock", mock);
        return r;
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String name = call.getString("name", "file").replaceAll("[\\\\/:*?\"<>|]", "_");
        String data = call.getString("data", "");
        String mime = call.getString("mime", "application/octet-stream");
        try {
            File dir = new File(getContext().getCacheDir(), "files");
            dir.mkdirs();
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) f.delete(); // nel telefono resta solo l'ultimo file aperto
            File out = new File(dir, name);
            try (FileOutputStream os = new FileOutputStream(out)) { os.write(Base64.decode(data, Base64.DEFAULT)); }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", out);
            Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(view, name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(chooser);
            call.resolve();
        } catch (Exception e) {
            call.reject("Impossibile aprire il file: " + e.getMessage());
        }
    }

    @PluginMethod
    public void printHtml(PluginCall call) {
        String html = call.getString("html", "");
        String name = call.getString("name", "LibreCRM");
        getActivity().runOnUiThread(() -> {
            WebView w = new WebView(getActivity());
            w.getSettings().setJavaScriptEnabled(false);
            w.setWebViewClient(new WebViewClient() {
                @Override public void onPageFinished(WebView view, String url) {
                    PrintManager pm = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                    pm.print(name, view.createPrintDocumentAdapter(name),
                        new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build());
                    call.resolve();
                }
            });
            printView = w;
            w.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
        });
    }
}
