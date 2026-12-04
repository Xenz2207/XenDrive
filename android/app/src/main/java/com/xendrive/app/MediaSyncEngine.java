package com.xendrive.app;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.provider.MediaStore;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

public class MediaSyncEngine {
    private static final String TAG = "XenDriveSync";

    public static boolean isOnUnmeteredWifi(Context ctx) {
        ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        Network active = cm.getActiveNetwork();
        if (active == null) return false;
        NetworkCapabilities caps = cm.getNetworkCapabilities(active);
        return caps != null
                && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
    }

    private static class MediaItem {
        Uri uri;
        String name;
        String mime;
        long createdMs;
        String sha256;
    }

    public static int syncNow(Context ctx, boolean requireWifi) {
        Prefs prefs = new Prefs(ctx);
        String baseUrl = prefs.getServerUrl();
        String token = prefs.getSyncToken();
        if (baseUrl.isEmpty() || token.isEmpty()) return 0;
        if (requireWifi && !isOnUnmeteredWifi(ctx)) return 0;

        List<MediaItem> candidates = new ArrayList<>();
        queryMedia(ctx, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image/jpeg", candidates, 50);
        queryMedia(ctx, MediaStore.Video.Media.EXTERNAL_CONTENT_URI, "video/mp4", candidates, 20);
        if (candidates.isEmpty()) return 0;

        List<String> hashes = new ArrayList<>();
        for (MediaItem item : candidates) {
            item.sha256 = sha256Of(ctx.getContentResolver(), item.uri);
            if (item.sha256 != null) hashes.add(item.sha256);
        }

        Set<String> existing = checkExistingHashes(baseUrl, token, hashes);
        int uploaded = 0;
        for (MediaItem item : candidates) {
            if (item.sha256 == null || existing.contains(item.sha256)) continue;
            if (requireWifi && !isOnUnmeteredWifi(ctx)) break;
            if (uploadItem(ctx.getContentResolver(), baseUrl, token, item)) {
                uploaded++;
            }
        }
        Log.i(TAG, "Wi-Fi sync completed, uploaded=" + uploaded);
        return uploaded;
    }

    private static void queryMedia(Context ctx, Uri collection, String fallbackMime, List<MediaItem> out, int limit) {
        String[] proj = {
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.MIME_TYPE,
                MediaStore.MediaColumns.DATE_TAKEN,
                MediaStore.MediaColumns.DATE_ADDED
        };
        try (Cursor c = ctx.getContentResolver().query(
                collection, proj, null, null, MediaStore.MediaColumns.DATE_ADDED + " DESC")) {
            if (c == null) return;
            int count = 0;
            while (c.moveToNext() && count < limit) {
                long id = c.getLong(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                long taken = c.getLong(3);
                long added = c.getLong(4) * 1000L;

                MediaItem m = new MediaItem();
                m.uri = ContentUris.withAppendedId(collection, id);
                m.name = (name != null && !name.isEmpty()) ? name : ("media_" + id);
                m.mime = (mime != null && !mime.isEmpty()) ? mime : fallbackMime;
                m.createdMs = taken > 0 ? taken : added;
                out.add(m);
                count++;
            }
        } catch (Exception e) {
            Log.e(TAG, "queryMedia error", e);
        }
    }

    private static String sha256Of(ContentResolver cr, Uri uri) {
        try (InputStream is = cr.openInputStream(uri)) {
            if (is == null) return null;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[65536];
            int n;
            while ((n = is.read(buf)) > 0) md.update(buf, 0, n);
            byte[] digest = md.digest();
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private static Set<String> checkExistingHashes(String baseUrl, String token, List<String> hashes) {
        Set<String> set = new HashSet<>();
        try {
            String endpoint = baseUrl.contains("workers.dev")
                    ? (baseUrl + "/sync/check-hashes")
                    : (baseUrl + "/api/sync/check-hashes");
            URL url = new URL(endpoint);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("X-Sync-Token", token);

            JSONObject body = new JSONObject();
            body.put("hashes", new JSONArray(hashes));
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            if (conn.getResponseCode() == 200) {
                try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream()))) {
                    StringBuilder sb = new StringBuilder();
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                    JSONObject res = new JSONObject(sb.toString());
                    JSONArray arr = res.optJSONArray("existing");
                    if (arr != null) {
                        for (int i = 0; i < arr.length(); i++) set.add(arr.getString(i));
                    }
                }
            }
            conn.disconnect();
        } catch (Exception e) {
            Log.e(TAG, "checkExistingHashes error", e);
        }
        return set;
    }

    private static boolean uploadItem(ContentResolver cr, String baseUrl, String token, MediaItem item) {
        try (InputStream is = cr.openInputStream(item.uri)) {
            if (is == null) return false;
            String endpoint = baseUrl.contains("workers.dev")
                    ? (baseUrl + "/sync/upload")
                    : (baseUrl + "/api/ios/upload");
            URL url = new URL(endpoint);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setChunkedStreamingMode(65536);
            conn.setRequestProperty("X-Sync-Token", token);
            conn.setRequestProperty("X-File-Name", item.name);
            conn.setRequestProperty("X-File-Created-Ms", String.valueOf(item.createdMs));
            conn.setRequestProperty("X-Sync-Source", "android-wifi");
            conn.setRequestProperty("Content-Type", item.mime);

            try (OutputStream os = conn.getOutputStream()) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
            }
            int code = conn.getResponseCode();
            conn.disconnect();
            return code >= 200 && code < 300;
        } catch (Exception e) {
            Log.e(TAG, "uploadItem error: " + item.name, e);
            return false;
        }
    }
}
