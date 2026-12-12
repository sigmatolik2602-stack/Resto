package uz.resto.staff;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

final class Api {
    static final class Rejected extends IOException {
        final int status;
        Rejected(int status) { super("HTTP " + status); this.status = status; }
    }

    private final URI server;
    private final String token;
    Api(String address, String token) {
        server = URI.create(address);
        if (!"https".equals(server.getScheme()) || server.getHost() == null ||
            server.getRawUserInfo() != null || server.getRawQuery() != null || server.getRawFragment() != null ||
            !(server.getPath().isEmpty() || "/".equals(server.getPath())) ||
            !token.matches("[a-f0-9]{64}")) throw new IllegalArgumentException();
        this.token = token;
    }

    JSONObject get(String route) throws Exception { return request(route,null); }
    JSONObject post(String route,JSONObject data) throws Exception { return request(route,data); }
    void pay(JSONObject operation) throws Exception { request("/v1/payments",operation); }

    private JSONObject request(String route, JSONObject payload) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) server.resolve(route).toURL().openConnection();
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
