use crate::auth::{sha256_hex_str, verify_jwt, JwtClaims};
use crate::config::Config;
use crate::db::{val_i64, val_opt_i64, val_str, DbHandle};
use axum::{
    extract::FromRequestParts,
    http::{header, request::Parts, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::Utc;
use phai_sql::Value;
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;

#[derive(Clone)]
pub struct UploadSession {
    pub user_id: i64,
    pub name: String,
    pub mime_type: String,
    pub expected_size: u64,
    pub folder_id: Option<i64>,
    pub client_created_ms: Option<i64>,
    pub source: String,
    pub temp_path: PathBuf,
}

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<RwLock<Config>>,
    pub config_path: PathBuf,
    pub db: DbHandle,
    pub uploads: Arc<RwLock<HashMap<String, UploadSession>>>,
    pub web_dir: Option<PathBuf>,
}

pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
}

impl ApiError {
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: msg.into(),
        }
    }
    pub fn unauthorized(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            message: msg.into(),
        }
    }
    pub fn forbidden(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            message: msg.into(),
        }
    }
    pub fn not_found(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            message: msg.into(),
        }
    }
    pub fn insufficient_storage(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INSUFFICIENT_STORAGE,
            message: msg.into(),
        }
    }
    pub fn internal(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message: msg.into(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub id: i64,
    pub username: String,
    pub role: String,
}

impl AuthUser {
    pub fn from_claims(c: JwtClaims) -> Self {
        Self {
            id: c.sub,
            username: c.username,
            role: c.role,
        }
    }
}

pub fn extract_token_from_parts(parts: &Parts) -> Option<String> {
    if let Some(auth) = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(tok) = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")) {
            return Some(tok.trim().to_string());
        }
    }
    if let Some(query) = parts.uri.query() {
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "token" && !v.is_empty() {
                    return Some(v.to_string());
                }
            }
        }
    }
    None
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = extract_token_from_parts(parts)
            .ok_or_else(|| ApiError::unauthorized("Missing authentication token"))?;
        let secret = state.config.read().await.jwt_secret.clone();
        let claims = verify_jwt(&token, &secret)
            .ok_or_else(|| ApiError::unauthorized("Invalid or expired token"))?;
        Ok(AuthUser::from_claims(claims))
    }
}

#[derive(Debug, Clone)]
pub struct AdminUser(pub AuthUser);

impl FromRequestParts<AppState> for AdminUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let user = AuthUser::from_request_parts(parts, state).await?;
        if user.role != "admin" {
            return Err(ApiError::forbidden("Admin privileges required"));
        }
        Ok(AdminUser(user))
    }
}

/// Accepts either a Web JWT Bearer token OR a device Sync Key (`X-Sync-Token` / `?key=`).
#[derive(Debug, Clone)]
pub struct SyncOrAuthUser(pub AuthUser);

impl FromRequestParts<AppState> for SyncOrAuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        resolve_sync_or_jwt_user(parts, state)
            .await
            .map(SyncOrAuthUser)
    }
}

/// Resolve user from either JWT Bearer token OR Sync API Key (`X-Sync-Token` header or `?key=`).
pub async fn resolve_sync_or_jwt_user(
    parts: &Parts,
    state: &AppState,
) -> Result<AuthUser, ApiError> {
    if let Some(token) = extract_token_from_parts(parts) {
        let secret = state.config.read().await.jwt_secret.clone();
        if let Some(claims) = verify_jwt(&token, &secret) {
            return Ok(AuthUser::from_claims(claims));
        }
    }

    let mut sync_key = parts
        .headers
        .get("x-sync-token")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string());

    if sync_key.is_none() {
        if let Some(query) = parts.uri.query() {
            for pair in query.split('&') {
                if let Some((k, v)) = pair.split_once('=') {
                    if k == "key" && !v.is_empty() {
                        sync_key = Some(v.to_string());
                        break;
                    }
                }
            }
        }
    }

    let key = sync_key.ok_or_else(|| ApiError::unauthorized("Missing sync key or auth token"))?;
    let hash = sha256_hex_str(&key);
    let qr = state
        .db
        .query(
            "SELECT u.id, u.username, u.role, t.id FROM sync_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?",
            vec![Value::Text(hash)],
        )
        .await
        .map_err(ApiError::internal)?;

    let row = qr
        .rows
        .first()
        .ok_or_else(|| ApiError::unauthorized("Invalid or revoked sync key"))?;
    let user = AuthUser {
        id: val_i64(&row[0]),
        username: val_str(&row[1]),
        role: val_str(&row[2]),
    };
    let token_id = val_i64(&row[3]);
    let _ = state
        .db
        .execute(
            "UPDATE sync_tokens SET last_used_at = ? WHERE id = ?",
            vec![Value::Text(Utc::now().to_rfc3339()), Value::Integer(token_id)],
        )
        .await;
    Ok(user)
}

pub async fn check_user_quota(
    state: &AppState,
    user_id: i64,
    incoming_bytes: u64,
) -> Result<(), ApiError> {
    let uq = state
        .db
        .query(
            "SELECT quota_bytes FROM users WHERE id = ?",
            vec![Value::Integer(user_id)],
        )
        .await
        .map_err(ApiError::internal)?;
    let quota = uq.rows.first().and_then(|r| val_opt_i64(&r[0]));
    let Some(limit) = quota else {
        return Ok(());
    };
    let usage = get_user_usage_bytes(state, user_id).await?;
    if usage + (incoming_bytes as i64) > limit {
        return Err(ApiError::insufficient_storage(format!(
            "Storage quota exceeded (used: {usage} bytes, limit: {limit} bytes)"
        )));
    }
    Ok(())
}

pub async fn get_user_usage_bytes(state: &AppState, user_id: i64) -> Result<i64, ApiError> {
    let qr = state
        .db
        .query(
            "SELECT COALESCE(SUM(size_bytes), 0) FROM files WHERE user_id = ? AND trashed_at IS NULL",
            vec![Value::Integer(user_id)],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(qr.rows.first().map(|r| val_i64(&r[0])).unwrap_or(0))
}
