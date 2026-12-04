package com.xendrive.app;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.content.res.AssetFileDescriptor;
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
    private static final int DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;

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
        long sizeBytes;
        String sha256;
    }

    public static int syncNow(Context ctx, boolean requireWifi) {
        Prefs prefs = new Prefs(ctx);
        String configuredUrl = prefs.getServerUrl();
        String token = prefs.getSyncToken();
        if (configuredUrl.isEmpty() || token.isEmpty()) return 0;
        if (requireWifi && !isOnUnmeteredWifi(ctx)) return 0;

        String liveUrl = resolveLiveServerUrl(configuredUrl);
        if (liveUrl == null || liveUrl.isEmpty()) return 0;

        List<MediaItem> candidates = new ArrayList<>();
        queryMedia(ctx, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image/jpeg", candidates, 50);
        queryMedia(ctx, MediaStore.Video.Media.EXTERNAL_CONTENT_URI, "video/mp4", candidates, 30);
        if (candidates.isEmpty()) return 0;

        List<String> hashes = new ArrayList<>();
        for (MediaItem item : candidates) {
            item.sha256 = sha256Of(ctx.getContentResolver(), item.uri);
            if (item.sha256 != null) hashes.add(item.sha256);
        }

        Set<String> existing = checkExistingHashes(liveUrl, token, hashes);
        int uploaded = 0;
        for (MediaItem item : candidates) {
            if (item.sha256 == null || existing.contains(item.sha256)) continue;
            if (requireWifi && !isOnUnmeteredWifi(ctx)) break;
            if (uploadItemChunked(ctx.getContentResolver(), liveUrl, token, item)) {
                uploaded++;
            }
        }
        Log.i(TAG, "Wi-Fi chunked sync completed, uploaded=" + uploaded);
        return uploaded;
    }

    private static String resolveLiveServerUrl(String configuredUrl) {
        if (!configuredUrl.contains("workers.dev")) {
            return configuredUrl;
        }
        try {
            URL url = new URL(configuredUrl + "/active");
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            if (conn.getResponseCode() == 200) {
                String body = readStream(conn.getInputStream());
                JSONObject obj = new JSONObject(body);
                if (obj.optBoolean("online", false)) {
                    String resolved = obj.optString("server_url", "");
                    if (!resolved.isEmpty()) {
                        conn.disconnect();
                        return resolved.replaceAll("/+$", "");
                    }
                }
            }
            conn.disconnect();
        } catch (Exception e) {
            Log.e(TAG, "resolveLiveServerUrl error", e);
        }
        return null;
    }

    private static void queryMedia(Context ctx, Uri collection, String fallbackMime, List<MediaItem> out, int limit) {
        String[] proj = {
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.MIME_TYPE,
                MediaStore.MediaColumns.DATE_TAKEN,
                MediaStore.MediaColumns.DATE_ADDED,
                MediaStore.MediaColumns.SIZE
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
                long size = c.getLong(5);

                MediaItem m = new MediaItem();
                m.uri = ContentUris.withAppendedId(collection, id);
                m.name = (name != null && !name.isEmpty()) ? name : ("media_" + id);
                m.mime = (mime != null && !mime.isEmpty()) ? mime : fallbackMime;
                m.createdMs = taken > 0 ? taken : added;
                m.sizeBytes = size;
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

    private static long resolveFileSize(ContentResolver cr, MediaItem item) {
        if (item.sizeBytes > 0) return item.sizeBytes;
        try (AssetFileDescriptor afd = cr.openAssetFileDescriptor(item.uri, "r")) {
            if (afd != null && afd.getLength() > 0) return afd.getLength();
        } catch (Exception ignored) {
        }
        return 0;
    }

    private static Set<String> checkExistingHashes(String baseUrl, String token, List<String> hashes) {
        Set<String> set = new HashSet<>();
        try {
            URL url = new URL(baseUrl + "/api/sync/check-hashes");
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
                JSONObject res = new JSONObject(readStream(conn.getInputStream()));
                JSONArray arr = res.optJSONArray("existing");
                if (arr != null) {
                    for (int i = 0; i < arr.length(); i++) set.add(arr.getString(i));
                }
            }
            conn.disconnect();
        } catch (Exception e) {
            Log.e(TAG, "checkExistingHashes error", e);
        }
        return set;
    }

    private static boolean uploadItemChunked(ContentResolver cr, String baseUrl, String token, MediaItem item) {
        try {
            long totalSize = resolveFileSize(cr, item);
            JSONObject initBody = new JSONObject();
            initBody.put("name", item.name);
            initBody.put("size_bytes", totalSize);
            initBody.put("mime_type", item.mime);
            initBody.put("created_ms", item.createdMs);
            initBody.put("source", "android-wifi");

            HttpURLConnection initConn = (HttpURLConnection) new URL(baseUrl + "/api/uploads/init").openConnection();
            initConn.setRequestMethod("POST");
            initConn.setDoOutput(true);
            initConn.setRequestProperty("Content-Type", "application/json");
            initConn.setRequestProperty("X-Sync-Token", token);
            try (OutputStream os = initConn.getOutputStream()) {
                os.write(initBody.toString().getBytes(StandardCharsets.UTF_8));
            }
            if (initConn.getResponseCode() != 200) {
                initConn.disconnect();
                return false;
            }
            JSONObject initRes = new JSONObject(readStream(initConn.getInputStream()));
            initConn.disconnect();

            String uploadId = initRes.getString("upload_id");
            int chunkSize = initRes.optInt("chunk_size", DEFAULT_CHUNK_BYTES);
            if (chunkSize <= 0) chunkSize = DEFAULT_CHUNK_BYTES;

            byte[] buffer = new byte[Math.min(chunkSize, DEFAULT_CHUNK_BYTES)];
            try (InputStream is = cr.openInputStream(item.uri)) {
                if (is == null) return false;
                while (true) {
                    int read = readFullChunk(is, buffer);
                    if (read <= 0) break;

                    HttpURLConnection putConn = (HttpURLConnection) new URL(
                            baseUrl + "/api/uploads/" + uploadId + "/chunk").openConnection();
                    putConn.setRequestMethod("PUT");
                    putConn.setDoOutput(true);
                    putConn.setFixedLengthStreamingMode(read);
                    putConn.setRequestProperty("X-Sync-Token", token);
                    putConn.setRequestProperty("Content-Type", "application/octet-stream");
                    try (OutputStream os = putConn.getOutputStream()) {
                        os.write(buffer, 0, read);
                    }
                    int putCode = putConn.getResponseCode();
                    putConn.disconnect();
                    if (putCode < 200 || putCode >= 300) return false;
                }
            }

            HttpURLConnection doneConn = (HttpURLConnection) new URL(
                    baseUrl + "/api/uploads/" + uploadId + "/complete").openConnection();
            doneConn.setRequestMethod("POST");
            doneConn.setDoOutput(true);
            doneConn.setRequestProperty("X-Sync-Token", token);
            int doneCode = doneConn.getResponseCode();
            doneConn.disconnect();
            return doneCode >= 200 && doneCode < 300;
        } catch (Exception e) {
            Log.e(TAG, "uploadItemChunked error: " + item.name, e);
            return false;
        }
    }

    private static int readFullChunk(InputStream is, byte[] buf) throws Exception {
        int total = 0;
        while (total < buf.length) {
            int n = is.read(buf, total, buf.length - total);
            if (n < 0) break;
            total += n;
        }
        return total;
    }

    private static String readStream(InputStream is) throws Exception {
        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            return sb.toString();
        }
    }
}
