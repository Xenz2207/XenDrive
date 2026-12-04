use crate::auth::{hash_password, sign_jwt, JwtClaims};
use crate::config::{detect_lan_ip, list_disks};
use crate::state::{ApiError, AppState};
use crate::storage::ensure_data_dirs;
use axum::{extract::State, Json};
use chrono::{Duration, Utc};
use phai_sql::Value;
use serde::Deserialize;
use serde_json::{json, Value as JsonValue};

pub async fn status(State(state): State<AppState>) -> Json<JsonValue> {
    let cfg = state.config.read().await;
    let disks = list_disks();
    Json(json!({
        "setup_complete": cfg.setup_complete,
        "default_data_dir": cfg.data_dir,
        "port": cfg.port,
        "lan_ip": detect_lan_ip(),
        "disks": disks,
    }))
}

#[derive(Deserialize)]
pub struct SetupInitReq {
    pub data_dir: String,
    pub admin_username: String,
    pub admin_display_name: Option<String>,
    pub admin_password: String,
    pub backup_enabled: Option<bool>,
    pub backup_dir: Option<String>,
}

pub async fn initialize(
    State(state): State<AppState>,
    Json(req): Json<SetupInitReq>,
) -> Result<Json<JsonValue>, ApiError> {
    {
        let cfg = state.config.read().await;
        if cfg.setup_complete {
            return Err(ApiError::bad_request("Server is already initialized"));
        }
    }

    let username = req.admin_username.trim().to_string();
    let password = req.admin_password.trim().to_string();
    let data_dir = req.data_dir.trim().to_string();
    if username.len() < 3 {
        return Err(ApiError::bad_request("Admin username must be at least 3 characters"));
    }
    if password.len() < 6 {
        return Err(ApiError::bad_request("Admin password must be at least 6 characters"));
    }
    if data_dir.is_empty() {
        return Err(ApiError::bad_request("Data directory is required"));
    }

    let mut new_cfg = state.config.read().await.clone();
    new_cfg.data_dir = data_dir;
    new_cfg.backup_enabled = req.backup_enabled.unwrap_or(false);
    new_cfg.backup_dir = req.backup_dir.unwrap_or_default().trim().to_string();
    new_cfg.setup_complete = true;

    ensure_data_dirs(&new_cfg).map_err(ApiError::internal)?;
    state
        .db
        .open(new_cfg.db_path(), new_cfg.db_password.clone())
        .await
        .map_err(ApiError::internal)?;

    let display_name = req
        .admin_display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Administrator")
        .to_string();

    let pw_hash = hash_password(&password).map_err(ApiError::internal)?;
    let now = Utc::now().to_rfc3339();
    let admin_id = state
        .db
        .insert(
            "INSERT INTO users (username, display_name, password_hash, role, quota_bytes, created_at) VALUES (?, ?, ?, 'admin', NULL, ?)",
            vec![
                Value::Text(username.clone()),
                Value::Text(display_name.clone()),
                Value::Text(pw_hash),
                Value::Text(now.clone()),
            ],
        )
        .await
        .map_err(ApiError::internal)?;

    new_cfg.save(&state.config_path).map_err(ApiError::internal)?;
    *state.config.write().await = new_cfg.clone();

    let exp = (Utc::now() + Duration::days(30)).timestamp();
    let token = sign_jwt(
        &JwtClaims {
            sub: admin_id,
            username: username.clone(),
            role: "admin".to_string(),
            exp,
        },
        &new_cfg.jwt_secret,
    )
    .map_err(ApiError::internal)?;

    Ok(Json(json!({
        "ok": true,
        "token": token,
        "user": {
            "id": admin_id,
            "username": username,
            "display_name": display_name,
            "role": "admin",
            "quota_bytes": null,
            "created_at": now,
        }
    })))
}
