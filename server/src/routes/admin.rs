use crate::auth::hash_password;
use crate::config::{detect_lan_ip, disk_info_for_path, list_disks};
use crate::db::{val_i64, val_opt_i64, val_str};
use crate::state::{AdminUser, ApiError, AppState};
use crate::storage::{backup_blob_path, ensure_data_dirs, primary_blob_path};
use axum::{
    extract::{Path, State},
    Json,
};
use chrono::Utc;
use phai_sql::Value;
use serde::Deserialize;
use serde_json::{json, Value as JsonValue};
use std::fs;
use std::path::PathBuf;

pub async fn overview(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> Result<Json<JsonValue>, ApiError> {
    let cfg = state.config.read().await.clone();
    let users_qr = state
        .db
        .query("SELECT COUNT(*), COALESCE(SUM(COALESCE(quota_bytes, 0)), 0) FROM users", vec![])
        .await
        .map_err(ApiError::internal)?;
    let files_qr = state
        .db
        .query(
            "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM files WHERE trashed_at IS NULL",
            vec![],
        )
        .await
        .map_err(ApiError::internal)?;

    let user_count = users_qr.rows.first().map(|r| val_i64(&r[0])).unwrap_or(0);
    let allocated_quota_bytes = users_qr.rows.first().map(|r| val_i64(&r[1])).unwrap_or(0);
    let file_count = files_qr.rows.first().map(|r| val_i64(&r[0])).unwrap_or(0);
    let total_used_bytes = files_qr.rows.first().map(|r| val_i64(&r[1])).unwrap_or(0);

    Ok(Json(json!({
        "data_dir": cfg.data_dir,
        "data_disk": disk_info_for_path(&cfg.data_path()),
        "disks": list_disks(),
        "lan_ip": detect_lan_ip(),
        "port": cfg.port,
        "backup_enabled": cfg.backup_enabled,
        "backup_dir": cfg.backup_dir,
        "user_count": user_count,
        "allocated_quota_bytes": allocated_quota_bytes,
        "file_count": file_count,
        "total_used_bytes": total_used_bytes,
    })))
}

pub async fn list_users(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> Result<Json<JsonValue>, ApiError> {
    let qr = state
        .db
        .query(
            "SELECT u.id, u.username, u.display_name, u.role, u.quota_bytes, u.created_at,
                    COALESCE((SELECT SUM(f.size_bytes) FROM files f WHERE f.user_id = u.id AND f.trashed_at IS NULL), 0),
                    COALESCE((SELECT COUNT(*) FROM files f WHERE f.user_id = u.id AND f.trashed_at IS NULL), 0)
             FROM users u ORDER BY u.id ASC",
            vec![],
        )
        .await
        .map_err(ApiError::internal)?;

    let users: Vec<JsonValue> = qr
        .rows
        .iter()
        .map(|r| {
            json!({
                "id": val_i64(&r[0]),
                "username": val_str(&r[1]),
                "display_name": val_str(&r[2]),
                "role": val_str(&r[3]),
                "quota_bytes": val_opt_i64(&r[4]),
                "created_at": val_str(&r[5]),
                "usage_bytes": val_i64(&r[6]),
                "file_count": val_i64(&r[7]),
            })
        })
        .collect();

    Ok(Json(json!({ "users": users })))
}

#[derive(Deserialize)]
pub struct CreateUserReq {
    pub username: String,
    pub display_name: Option<String>,
    pub password: String,
    pub role: Option<String>,
    pub quota_bytes: Option<i64>,
}

pub async fn create_user(
    State(state): State<AppState>,
    _admin: AdminUser,
    Json(req): Json<CreateUserReq>,
) -> Result<Json<JsonValue>, ApiError> {
    let username = req.username.trim().to_string();
    if username.len() < 2 {
        return Err(ApiError::bad_request("Username must be at least 2 characters"));
    }
    if req.password.trim().len() < 6 {
        return Err(ApiError::bad_request("Password must be at least 6 characters"));
    }
    let role = match req.role.as_deref() {
        Some("admin") => "admin",
        _ => "user",
    };
    let display_name = req
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&username)
        .to_string();
    let pw_hash = hash_password(req.password.trim()).map_err(ApiError::internal)?;
    let now = Utc::now().to_rfc3339();
    let quota_val = match req.quota_bytes {
        Some(q) if q > 0 => Value::Integer(q),
        _ => Value::Null,
    };

    let id = state
        .db
        .insert(
            "INSERT INTO users (username, display_name, password_hash, role, quota_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            vec![
                Value::Text(username.clone()),
                Value::Text(display_name.clone()),
                Value::Text(pw_hash),
                Value::Text(role.to_string()),
                quota_val,
                Value::Text(now.clone()),
            ],
        )
        .await
        .map_err(|e| {
            if e.to_lowercase().contains("unique") {
                ApiError::bad_request("Username already exists")
            } else {
                ApiError::internal(e)
            }
        })?;

    Ok(Json(json!({
        "user": {
            "id": id,
            "username": username,
            "display_name": display_name,
            "role": role,
            "quota_bytes": req.quota_bytes.filter(|&q| q > 0),
            "created_at": now,
            "usage_bytes": 0,
            "file_count": 0,
        }
    })))
}

#[derive(Deserialize)]
pub struct UpdateUserReq {
    pub display_name: Option<String>,
    pub role: Option<String>,
    /// Use `Some(Some(bytes))` to set limit, `Some(None)` to set unlimited, `None` to leave unchanged.
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub quota_bytes: Option<Option<i64>>,
    pub password: Option<String>,
}

fn deserialize_double_option<'de, D>(deserializer: D) -> Result<Option<Option<i64>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

pub async fn update_user(
    State(state): State<AppState>,
    admin: AdminUser,
    Path(id): Path<i64>,
    Json(req): Json<UpdateUserReq>,
) -> Result<Json<JsonValue>, ApiError> {
    if let Some(dn) = req.display_name {
        let trimmed = dn.trim().to_string();
        if !trimmed.is_empty() {
            state
                .db
                .execute(
                    "UPDATE users SET display_name = ? WHERE id = ?",
                    vec![Value::Text(trimmed), Value::Integer(id)],
                )
                .await
                .map_err(ApiError::internal)?;
        }
    }
    if let Some(role) = req.role {
        if id == admin.0.id && role != "admin" {
            return Err(ApiError::bad_request("Cannot remove your own admin role"));
        }
        let r = if role == "admin" { "admin" } else { "user" };
        state
            .db
            .execute(
                "UPDATE users SET role = ? WHERE id = ?",
                vec![Value::Text(r.to_string()), Value::Integer(id)],
            )
            .await
            .map_err(ApiError::internal)?;
    }
    if let Some(quota_opt) = req.quota_bytes {
        let qv = match quota_opt {
            Some(q) if q > 0 => Value::Integer(q),
            _ => Value::Null,
        };
        state
            .db
            .execute(
                "UPDATE users SET quota_bytes = ? WHERE id = ?",
                vec![qv, Value::Integer(id)],
            )
            .await
            .map_err(ApiError::internal)?;
    }
    if let Some(pw) = req.password {
        if !pw.trim().is_empty() {
            if pw.trim().len() < 6 {
                return Err(ApiError::bad_request("Password must be at least 6 characters"));
            }
            let hash = hash_password(pw.trim()).map_err(ApiError::internal)?;
            state
                .db
                .execute(
                    "UPDATE users SET password_hash = ? WHERE id = ?",
                    vec![Value::Text(hash), Value::Integer(id)],
                )
                .await
                .map_err(ApiError::internal)?;
        }
    }
    Ok(Json(json!({ "ok": true })))
}

pub async fn delete_user(
    State(state): State<AppState>,
    admin: AdminUser,
    Path(id): Path<i64>,
) -> Result<Json<JsonValue>, ApiError> {
    if id == admin.0.id {
        return Err(ApiError::bad_request("Cannot delete your own admin account"));
    }
    state
        .db
        .execute("DELETE FROM sync_tokens WHERE user_id = ?", vec![Value::Integer(id)])
        .await
        .map_err(ApiError::internal)?;
    state
        .db
        .execute("DELETE FROM files WHERE user_id = ?", vec![Value::Integer(id)])
        .await
        .map_err(ApiError::internal)?;
    state
        .db
        .execute("DELETE FROM folders WHERE user_id = ?", vec![Value::Integer(id)])
        .await
        .map_err(ApiError::internal)?;
    state
        .db
        .execute("DELETE FROM users WHERE id = ?", vec![Value::Integer(id)])
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct BackupConfigReq {
    pub backup_enabled: bool,
    pub backup_dir: String,
}

pub async fn update_backup(
    State(state): State<AppState>,
    _admin: AdminUser,
    Json(req): Json<BackupConfigReq>,
) -> Result<Json<JsonValue>, ApiError> {
    let mut cfg = state.config.read().await.clone();
    cfg.backup_enabled = req.backup_enabled;
    cfg.backup_dir = req.backup_dir.trim().to_string();
    if cfg.backup_enabled && cfg.backup_dir.is_empty() {
        return Err(ApiError::bad_request("Backup directory is required when backup is enabled"));
    }
    ensure_data_dirs(&cfg).map_err(ApiError::internal)?;
    cfg.save(&state.config_path).map_err(ApiError::internal)?;
    *state.config.write().await = cfg;
    Ok(Json(json!({ "ok": true })))
}

pub async fn run_backup(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> Result<Json<JsonValue>, ApiError> {
    let cfg = state.config.read().await.clone();
    if !cfg.backup_enabled || cfg.backup_dir.trim().is_empty() {
        return Err(ApiError::bad_request("Dual-layer backup is not enabled"));
    }

    let db_dest = PathBuf::from(&cfg.backup_dir)
        .join("db")
        .join("xendrive-latest.phdb");
    state.db.backup_to(db_dest).await.map_err(ApiError::internal)?;

    let qr = state
        .db
        .query("SELECT DISTINCT storage_rel FROM files WHERE trashed_at IS NULL", vec![])
        .await
        .map_err(ApiError::internal)?;
    let mut copied = 0usize;
    for r in &qr.rows {
        let rel = val_str(&r[0]);
        let src = primary_blob_path(&cfg, &rel);
        if let Some(dst) = backup_blob_path(&cfg, &rel) {
            if src.exists() && !dst.exists() {
                if let Some(p) = dst.parent() {
                    let _ = fs::create_dir_all(p);
                }
                if fs::copy(&src, &dst).is_ok() {
                    copied += 1;
                }
            }
        }
    }

    Ok(Json(json!({
        "ok": true,
        "blobs_copied": copied,
        "db_backed_up": true,
    })))
}
