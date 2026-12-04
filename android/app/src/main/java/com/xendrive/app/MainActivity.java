package com.xendrive.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.Toast;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final int PERM_REQ = 1002;

    private WebView webView;
    private Prefs prefs;
    private ValueCallback<Uri[]> filePathCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = new Prefs(this);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setAllowFileAccess(true);
        ws.setMediaPlaybackRequiresUserGesture(false);

        webView.addJavascriptInterface(new AndroidBridge(), "XenDriveAndroid");
        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView wv, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = cb;
                Intent intent = params.createIntent();
                try {
                    startActivityForResult(intent, FILE_CHOOSER_REQ);
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }
        });

        webView.setDownloadListener((url, ua, disp, mime, len) -> {
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "XenDrive_download");
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (dm != null) {
                dm.enqueue(req);
                Toast.makeText(this, "กำลังดาวน์โหลดลงเครื่อง...", Toast.LENGTH_SHORT).show();
            }
        });

        String savedUrl = prefs.getServerUrl();
        if (savedUrl.isEmpty()) {
            promptServerUrl();
        } else {
            webView.loadUrl(savedUrl);
        }
    }

    private void promptServerUrl() {
        EditText input = new EditText(this);
        input.setHint("http://192.168.1.100:8080 หรือ https://drive.yourdomain.com");
        input.setText(prefs.getServerUrl());
        new AlertDialog.Builder(this)
                .setTitle("เชื่อมต่อ XenDrive Server")
                .setMessage("กรอก URL ของเซิร์ฟเวอร์ XenDrive หรือเว็บที่ Deploy ไว้:")
                .setView(input)
                .setCancelable(false)
                .setPositiveButton("เชื่อมต่อ", (d, w) -> {
                    String u = input.getText().toString().trim();
                    if (!u.startsWith("http://") && !u.startsWith("https://")) {
                        u = "http://" + u;
                    }
                    prefs.setServerUrl(u);
                    webView.loadUrl(prefs.getServerUrl());
                })
                .show();
    }

    private void requestMediaPermissions() {
        if (Build.VERSION.SDK_INT >= 33) {
            requestPermissions(new String[]{
                    Manifest.permission.READ_MEDIA_IMAGES,
                    Manifest.permission.READ_MEDIA_VIDEO
            }, PERM_REQ);
        } else {
            requestPermissions(new String[]{Manifest.permission.READ_EXTERNAL_STORAGE}, PERM_REQ);
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == FILE_CHOOSER_REQ && filePathCallback != null) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(res, data);
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    private class AndroidBridge {
        @JavascriptInterface
        public boolean isAutoSyncEnabled() {
            return prefs.isAutoSyncEnabled();
        }

        @JavascriptInterface
        public void setAutoSyncEnabled(boolean enabled) {
            prefs.setAutoSyncEnabled(enabled);
            if (enabled) {
                runOnUiThread(MainActivity.this::requestMediaPermissions);
            }
            AutoUploadJobService.schedule(getApplicationContext());
        }

        @JavascriptInterface
        public void configureSync(String serverUrl, String syncToken) {
            if (serverUrl != null && !serverUrl.trim().isEmpty()) {
                prefs.setServerUrl(serverUrl);
            }
            prefs.setSyncToken(syncToken);
            AutoUploadJobService.schedule(getApplicationContext());
        }

        @JavascriptInterface
        public void triggerSyncNow() {
            new Thread(() -> MediaSyncEngine.syncNow(getApplicationContext(), false)).start();
        }
    }
}
