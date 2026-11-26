package eu.librecrm.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Iterator;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * HTTPS verso il server LibreCRM con certificato "pinnato".
 * Il server usa un certificato autofirmato: non ci si fida di alcuna CA, solo dell'impronta SHA-256
 * salvata all'abbinamento. Il controllo avviene durante l'handshake TLS, prima che qualsiasi dato venga inviato.
 */
@CapacitorPlugin(name = "PinnedHttp")
public class PinnedHttpPlugin extends Plugin {
    private static final int TIMEOUT_MS = 15000;
    private static final int CONNECT_TIMEOUT_MS = 6000;

    static String sha256Hex(byte[] der) throws Exception {
        byte[] h = MessageDigest.getInstance("SHA-256").digest(der);
        StringBuilder sb = new StringBuilder();
        for (byte b : h) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    /** Accetta solo il certificato con l'impronta attesa (expected = null: accetta e memorizza, solo per leggerlo). */
    static class PinTrustManager implements X509TrustManager {
        private final String expected;
        String seen;
        PinTrustManager(String expected) { this.expected = expected; }
        @Override public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            throw new CertificateException("client non supportato");
        }
        @Override public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            if (chain == null || chain.length == 0) throw new CertificateException("certificato assente");
            try { seen = sha256Hex(chain[0].getEncoded()); } catch (Exception e) { throw new CertificateException(e); }
            if (expected != null && !expected.equalsIgnoreCase(seen)) throw new CertificateException("pin: certificato diverso da quello abbinato");
        }
        @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    }

    private static SSLContext context(TrustManager tm) throws Exception {
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, new TrustManager[] { tm }, null);
        return ctx;
    }

    /** Abbinamento, passo 1: legge solo l'impronta del certificato del server (nessun dato inviato). */
    @PluginMethod
    public void fetchCert(PluginCall call) {
        String host = call.getString("host");
        Integer port = call.getInt("port");
        int timeout = Math.max(1000, Math.min(TIMEOUT_MS, call.getInt("timeout", TIMEOUT_MS)));
        if (host == null || port == null) { call.reject("host e port obbligatori"); return; }
        try {
            PinTrustManager tm = new PinTrustManager(null);
            SSLSocket s = (SSLSocket) context(tm).getSocketFactory().createSocket();
            try {
                s.connect(new InetSocketAddress(host, port), timeout);
                s.setSoTimeout(TIMEOUT_MS);
                s.startHandshake();
            } finally {
                s.close();
            }
            if (tm.seen == null) { call.reject("certificato non ricevuto"); return; }
            JSObject ret = new JSObject();
            ret.put("fingerprint", tm.seen);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("connessione non riuscita: " + e.getMessage());
        }
    }

    /** POST con corpo JSON verso il server abbinato. Ritorna { status, body }. */
    @PluginMethod
    public void post(PluginCall call) {
        String host = call.getString("host");
        Integer port = call.getInt("port");
        String fingerprint = call.getString("fingerprint");
        String path = call.getString("path", "/api");
        String body = call.getString("body", "{}");
        JSObject headers = call.getObject("headers", new JSObject());
        if (host == null || port == null || fingerprint == null || !fingerprint.matches("[a-fA-F0-9]{64}")) {
            call.reject("parametri non validi");
            return;
        }
        if (!"/api".equals(path) && !"/pair".equals(path)) { call.reject("percorso non ammesso"); return; }
        HttpsURLConnection c = null;
        try {
            c = (HttpsURLConnection) new URL("https", host, port, path).openConnection();
            c.setSSLSocketFactory(context(new PinTrustManager(fingerprint)).getSocketFactory());
            c.setHostnameVerifier((h, session) -> true); // l'identità del server è garantita dal pin, non dal nome
            c.setConnectTimeout(CONNECT_TIMEOUT_MS);
            c.setReadTimeout(TIMEOUT_MS);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setUseCaches(false);
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            Iterator<String> keys = headers.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                if (k.equalsIgnoreCase("X-Device-Token") || k.equalsIgnoreCase("Authorization")) c.setRequestProperty(k, headers.getString(k));
            }
            byte[] out = body.getBytes(StandardCharsets.UTF_8);
            c.setFixedLengthStreamingMode(out.length);
            // Connessione e handshake prima di inviare dati: se falliscono (server non raggiungibile da questa rete)
            // la richiesta non è partita e l'app può riprovare su un altro indirizzo del server (codice NOT_SENT).
            try {
                c.connect();
            } catch (javax.net.ssl.SSLException e) {
                call.reject("pin: " + e.getMessage());
                return;
            } catch (java.io.IOException e) {
                call.reject("non connesso: " + e.getMessage(), "NOT_SENT");
                return;
            }
            try (OutputStream os = c.getOutputStream()) { os.write(out); }
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            if (in != null) {
                try (InputStream is = in) {
                    byte[] b = new byte[8192];
                    int n;
                    while ((n = is.read(b)) > 0) {
                        buf.write(b, 0, n);
                        if (buf.size() > 20 * 1024 * 1024) throw new Exception("risposta troppo grande");
                    }
                }
            }
            JSObject ret = new JSObject();
            ret.put("status", status);
            ret.put("body", new String(buf.toByteArray(), StandardCharsets.UTF_8));
            call.resolve(ret);
        } catch (javax.net.ssl.SSLException e) {
            call.reject("pin: " + e.getMessage());
        } catch (Exception e) {
            call.reject("connessione non riuscita: " + e.getMessage());
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
