package com.checkchit.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** The vault persists ciphertext only. Every encrypt/decrypt requires a strong biometric. */
@CapacitorPlugin(name = "CheckchitSecurity")
public class CheckchitSecurityPlugin extends Plugin {
    private static final String ALIAS = "checkchit.biometric.session.v1";
    private static final String PREFS = "checkchit_biometric_vault";
    private static final byte[] AAD = "checkchit-session-v1".getBytes(StandardCharsets.UTF_8);
    private PluginCall pending;
    private BiometricPrompt prompt;

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private KeyStore keyStore() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }

    private boolean hasSession() {
        try {
            return preferences().contains("ciphertext") && preferences().contains("iv") && keyStore().containsAlias(ALIAS);
        } catch (Exception ignored) { return false; }
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        int status = BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        JSObject result = new JSObject();
        result.put("available", status == BiometricManager.BIOMETRIC_SUCCESS || status == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED);
        result.put("enrolled", status == BiometricManager.BIOMETRIC_SUCCESS);
        result.put("hasSession", hasSession());
        call.resolve(result);
    }

    private void erase() throws Exception {
        // Clear persisted bytes even when a permanently invalidated key cannot be read.
        boolean cleared = preferences().edit().clear().commit();
        keyStore().deleteEntry(ALIAS);
        if (!cleared) throw new IllegalStateException("Unable to clear vault");
    }

    @PluginMethod
    public void clearSession(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            PluginCall old = pending;
            pending = null;
            if (prompt != null) prompt.cancelAuthentication();
            prompt = null;
            if (old != null) old.reject("Biometric operation cancelled.", "CANCELLED");
            try { erase(); call.resolve(); }
            catch (Exception ignored) { call.reject("Unable to remove saved sign-in. Try again.", "VAULT_CLEAR_FAILED"); }
        });
    }

    private boolean begin(PluginCall call) {
        if (pending != null) {
            call.reject("A biometric request is already open.", "BUSY");
            return false;
        }
        if (BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) != BiometricManager.BIOMETRIC_SUCCESS) {
            call.reject("Set up a supported fingerprint or strong biometric in your phone settings, or use your password.", "BIOMETRIC_UNAVAILABLE");
            return false;
        }
        pending = call;
        return true;
    }

    private void fail(PluginCall call, String message, String code, boolean eraseVault) {
        if (pending != call) return;
        pending = null;
        prompt = null;
        if (eraseVault) {
            try { erase(); } catch (Exception ignored) { /* Never fall back to reading plaintext. */ }
        }
        call.reject(message, code);
    }

    @PluginMethod
    public void saveSession(PluginCall call) {
        final String session = call.getString("session");
        try {
            if (session == null || session.length() > 32768) throw new IllegalArgumentException();
            JSONObject json = new JSONObject(session);
            String role = json.getString("role");
            if (json.getString("token").trim().isEmpty() || (!role.equals("ADMIN") && !role.equals("MEMBER")) || json.optJSONObject("user") == null) throw new IllegalArgumentException();
        } catch (Exception ignored) {
            call.reject("Sign in normally before enabling biometric unlock.", "INVALID_SESSION");
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (!begin(call)) return;
            try {
                erase();
                KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
                KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setRandomizedEncryptionRequired(true)
                    .setUserAuthenticationRequired(true)
                    .setInvalidatedByBiometricEnrollment(true);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
                } else {
                    spec.setUserAuthenticationValidityDurationSeconds(-1);
                }
                generator.init(spec.build());
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, generator.generateKey());
                authenticate(call, cipher, session);
            } catch (Exception ignored) {
                fail(call, "Biometric sign-in could not be enabled. Use your password.", "VAULT_UNAVAILABLE", true);
            }
        });
    }

    @PluginMethod
    public void restoreSession(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!begin(call)) return;
            try {
                if (!hasSession()) throw new IllegalStateException();
                byte[] iv = Base64.decode(preferences().getString("iv", ""), Base64.NO_WRAP);
                if (iv.length != 12) throw new IllegalStateException();
                SecretKey key = (SecretKey) keyStore().getKey(ALIAS, null);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
                authenticate(call, cipher, null);
            } catch (Exception ignored) {
                fail(call, "Saved sign-in is unavailable or your biometrics changed. Sign in with your password.", "SESSION_INVALIDATED", true);
            }
        });
    }

    private void authenticate(PluginCall call, Cipher cipher, String sessionToSave) {
        prompt = new BiometricPrompt((FragmentActivity) getActivity(), ContextCompat.getMainExecutor(getContext()), new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                // Do not delete a valid saved session merely because the person cancelled.
                fail(call, "Biometric unlock was cancelled or unavailable. You can sign in with your password.", "BIOMETRIC_CANCELLED", sessionToSave != null);
            }

            @Override
            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                if (pending != call) return;
                byte[] plain = null;
                try {
                    Cipher authorized = result.getCryptoObject() == null ? null : result.getCryptoObject().getCipher();
                    if (authorized == null || authorized != cipher) throw new IllegalStateException();
                    authorized.updateAAD(AAD);
                    JSObject response = new JSObject();
                    if (sessionToSave != null) {
                        plain = sessionToSave.getBytes(StandardCharsets.UTF_8);
                        byte[] encrypted = authorized.doFinal(plain);
                        boolean saved = preferences().edit()
                            .putString("ciphertext", Base64.encodeToString(encrypted, Base64.NO_WRAP))
                            .putString("iv", Base64.encodeToString(authorized.getIV(), Base64.NO_WRAP)).commit();
                        if (!saved) throw new IllegalStateException();
                    } else {
                        byte[] encrypted = Base64.decode(preferences().getString("ciphertext", ""), Base64.NO_WRAP);
                        plain = authorized.doFinal(encrypted);
                        response.put("session", new String(plain, StandardCharsets.UTF_8));
                    }
                    pending = null;
                    prompt = null;
                    call.resolve(response);
                } catch (Exception ignored) {
                    fail(call, "Saved sign-in could not be unlocked. Sign in with your password.", "SESSION_INVALIDATED", true);
                } finally {
                    if (plain != null) Arrays.fill(plain, (byte) 0);
                }
            }
        });
        BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
            .setTitle("Checkchit")
            .setSubtitle(sessionToSave == null ? "Unlock your saved sign-in" : "Enable biometric sign-in on this phone")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .setNegativeButtonText("Use password")
            .build();
        prompt.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
    }

    @Override
    protected void handleOnDestroy() {
        PluginCall old = pending;
        pending = null;
        if (prompt != null) prompt.cancelAuthentication();
        prompt = null;
        if (old != null) old.reject("Biometric operation interrupted.", "CANCELLED");
        super.handleOnDestroy();
    }
}
