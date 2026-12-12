package uz.resto.staff;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import org.json.JSONObject;

final class Api {
    static final class Rejected extends IOException {
        final int status;
        Rejected(int status) { super("HTTP " + status); this.status = status; }
    }

    private final URI server;
    private final String token;
    private final SSLSocketFactory pinned;
    Api(String address, String token, String pin) throws Exception {
        server = URI.create(address);
        if (!"https".equals(server.getScheme()) || server.getHost() == null ||
            server.getRawUserInfo() != null || server.getRawQuery() != null || server.getRawFragment() != null ||
            !(server.getPath().isEmpty() || "/".equals(server.getPath())) ||
            !token.matches("[a-f0-9]{64}")) throw new IllegalArgumentException();
        this.token = token;
        this.pinned = pin == null ? null : pinTo(pin);
    }

    private static SSLSocketFactory pinTo(String fingerprint) throws Exception {
        if (!fingerprint.matches("[a-f0-9]{64}")) throw new IllegalArgumentException();
        byte[] wanted = new byte[32];
        for (int i=0;i<wanted.length;i++) wanted[i]=(byte)Integer.parseInt(fingerprint.substring(i*2,i*2+2),16);
        X509TrustManager trust = new X509TrustManager() {
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            @Override public void checkClientTrusted(X509Certificate[] certificates,String auth) throws CertificateException {
                throw new CertificateException("Client certificate authentication is unsupported");
            }
            @Override public void checkServerTrusted(X509Certificate[] certificates,String auth) throws CertificateException {
                if (certificates == null || certificates.length == 0) throw new CertificateException("Missing certificate");
                certificates[0].checkValidity();
                try {
                    byte[] actual = MessageDigest.getInstance("SHA-256").digest(certificates[0].getEncoded());
                    if (!MessageDigest.isEqual(wanted,actual)) throw new CertificateException("RESTO certificate changed");
                } catch (java.security.NoSuchAlgorithmException error) { throw new CertificateException(error); }
            }
        };
        SSLContext tls=SSLContext.getInstance("TLS");
        tls.init(null,new TrustManager[]{trust},null);
        return tls.getSocketFactory();
    }

    JSONObject get(String route) throws Exception { return request(route,null); }
    JSONObject post(String route,JSONObject data) throws Exception { return request(route,data); }
    void pay(JSONObject operation) throws Exception { request("/v1/payments",operation); }

    private JSONObject request(String route, JSONObject payload) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) server.resolve(route).toURL().openConnection();
        if (pinned!=null) connection.setSSLSocketFactory(pinned);
        connection.setRequestProperty("Authorization","Bearer " + token);
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(5000);
        connection.setReadTimeout(5000);
        try {
            if (payload != null) {
                connection.setRequestMethod("POST");
                connection.setRequestProperty("Content-Type","application/json");
                byte[] body = payload.toString().getBytes(StandardCharsets.UTF_8);
                connection.setFixedLengthStreamingMode(body.length);
                connection.setDoOutput(true);
                try (java.io.OutputStream out = connection.getOutputStream()) { out.write(body); }
            }
            int status = connection.getResponseCode();
            if (status != 200) throw new Rejected(status);
            try (InputStream in = connection.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[4096];
                int read;
                while ((read=in.read(buffer))!=-1) {
                    if (out.size()+read>2_000_000) throw new IOException("Response too large");
                    out.write(buffer,0,read);
                }
                return new JSONObject(new String(out.toByteArray(),StandardCharsets.UTF_8));
            }
        } finally { connection.disconnect(); }
    }
}
