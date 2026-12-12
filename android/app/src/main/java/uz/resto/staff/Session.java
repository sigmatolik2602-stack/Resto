package uz.resto.staff;

import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class Session {
    private static final String ALIAS = "resto-device-token";
    private final SharedPreferences prefs;
    Session(SharedPreferences prefs) { this.prefs = prefs; }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey key = (SecretKey) store.getKey(ALIAS, null);
        if (key != null) return key;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    void save(String server, String token, String pin) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        byte[] encrypted = cipher.doFinal(token.getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        byte[] record = ByteBuffer.allocate(1 + iv.length + encrypted.length)
            .put((byte) iv.length).put(iv).put(encrypted).array();
        if (!prefs.edit().clear().putString("server",server)
            .putString("pin",pin).putString("credential",Base64.encodeToString(record,Base64.NO_WRAP)).commit()) {
            throw new java.io.IOException("Cannot save device credentials");
        }
    }

    String token() throws Exception {
        String stored = prefs.getString("credential", null);
        if (stored == null) return null;
        ByteBuffer record = ByteBuffer.wrap(Base64.decode(stored,Base64.NO_WRAP));
        int ivLength = Byte.toUnsignedInt(record.get());
        if (ivLength < 12 || ivLength > 16 || record.remaining() <= ivLength) throw new IllegalStateException();
        byte[] iv = new byte[ivLength];
        record.get(iv);
        byte[] ciphertext = new byte[record.remaining()];
        record.get(ciphertext);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128,iv));
        return new String(cipher.doFinal(ciphertext),StandardCharsets.UTF_8);
    }

    boolean clear() { return prefs.edit().clear().commit(); }
}
