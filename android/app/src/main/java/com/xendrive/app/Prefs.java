package com.xendrive.app;

import android.content.Context;
import android.content.SharedPreferences;

public class Prefs {
    private static final String NAME = "xendrive_v2_prefs";
    private final SharedPreferences sp;

    public Prefs(Context ctx) {
        this.sp = ctx.getSharedPreferences(NAME, Context.MODE_PRIVATE);
    }

    public String getServerUrl() {
        return sp.getString("server_url", "");
    }

    public void setServerUrl(String url) {
        sp.edit().putString("server_url", url == null ? "" : url.trim().replaceAll("/+$", "")).apply();
    }

    public String getSyncToken() {
        return sp.getString("sync_token", "");
    }

    public void setSyncToken(String token) {
        sp.edit().putString("sync_token", token == null ? "" : token.trim()).apply();
    }

    public boolean isAutoSyncEnabled() {
        return sp.getBoolean("auto_sync", false);
    }

    public void setAutoSyncEnabled(boolean enabled) {
        sp.edit().putBoolean("auto_sync", enabled).apply();
    }
}
