use crate::auth::{hash_password, sign_jwt, verify_password, JwtClaims};
use crate::db::{val_i64, val_opt_i64, val_str};
use crate::state::{get_user_usage_bytes, ApiError, AppState, AuthUser};
use axum::{extract::State, Json};
use chrono::{Duration, Utc};
use phai_sql::Value;
use serde::Deserialize;
use serde_json::{json, Value as JsonValue};

#[derive(Deserialize)]
pub struct LoginReq {
    pub username: String,
    pub password: String,
}

pub async fn login(
    State(state): State<AppState>,
    Json(req): Json<LoginReq>,
) -> Result<Json<JsonValue>, ApiError> {
    if !state.db.is_open().await {
        return Err(ApiError::bad_request("Server setup is not complete yet"));
    }

    let qr = state
        .db
        .query(
            "SELECT id, username, display_name, password_hash, role, quota_bytes, created_at FROM users WHERE username = ?",
            vec![Value::Text(req.username.trim().to_string())],
        )
        .await
        .map_err(ApiError::internal)?;

    let row = qr
        .rows
        .first()
        .ok_or_else(|| ApiError::unauthorized("Invalid username or password"))?;

    let id = val_i64(&row[0]);
    let username = val_str(&row[1]);
    let display_name = val_str(&row[2]);
    let pw_hash = val_str(&row[3]);
    let role = val_str(&row[4]);
    let quota_bytes = val_opt_i64(&row[5]);
    let created_at = val_str(&row[6]);

    if !verify_password(&req.password, &pw_hash) {
        return Err(ApiError::unauthorized("Invalid username or password"));
    }

    let secret = state.config.read().await.jwt_secret.clone();
    let exp = (Utc::now() + Duration::days(30)).timestamp();
    let token = sign_jwt(
        &JwtClaims {
            sub: id,
            username: username.clone(),
            role: role.clone(),
            exp,
        },
        &secret,
    )
    .map_err(ApiError::internal)?;

    Ok(Json(json!({
        "token": token,
        "user": {
            "id": id,
            "username": username,
            "display_name": display_name,
            "role": role,
            "quota_bytes": quota_bytes,
            "created_at": created_at,
        }
    })))
}

pub async fn me(
    State(state): State<AppState>,
    user: AuthUser,
) -> Result<Json<JsonValue>, ApiError> {
    let qr = state
        .db
        .query(
            "SELECT id, username, display_name, role, quota_bytes, created_at FROM users WHERE id = ?",
            vec![Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;
    let row = qr
        .rows
        .first()
        .ok_or_else(|| ApiError::unauthorized("User not found"))?;

    let usage_bytes = get_user_usage_bytes(&state, user.id).await?;
    let counts_qr = state
        .db
        .query(
            "SELECT category, COUNT(*) FROM files WHERE user_id = ? AND trashed_at IS NULL GROUP BY category",
            vec![Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;

    let mut photo_count = 0i64;
    let mut video_count = 0i64;
    let mut file_count = 0i64;
    for r in &counts_qr.rows {
        match val_str(&r[0]).as_str() {
            "photo" => photo_count = val_i64(&r[1]),
            "video" => video_count = val_i64(&r[1]),
            _ => file_count += val_i64(&r[1]),
        }
    }

    Ok(Json(json!({
        "user": {
            "id": val_i64(&row[0]),
            "username": val_str(&row[1]),
            "display_name": val_str(&row[2]),
            "role": val_str(&row[3]),
            "quota_bytes": val_opt_i64(&row[4]),
            "created_at": val_str(&row[5]),
        },
        "usage_bytes": usage_bytes,
        "counts": {
            "all": photo_count + video_count + file_count,
            "photo": photo_count,
            "video": video_count,
            "file": file_count,
        }
    })))
}

#[derive(Deserialize)]
pub struct ChangePasswordReq {
    pub current_password: String,
    pub new_password: String,
}

pub async fn change_password(
    State(state): State<AppState>,
    user: AuthUser,
    Json(req): Json<ChangePasswordReq>,
) -> Result<Json<JsonValue>, ApiError> {
    if req.new_password.trim().len() < 6 {
        return Err(ApiError::bad_request("New password must be at least 6 characters"));
    }
    let qr = state
        .db
        .query(
            "SELECT password_hash FROM users WHERE id = ?",
            vec![Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;
    let row = qr
        .rows
        .first()
        .ok_or_else(|| ApiError::not_found("User not found"))?;
    if !verify_password(&req.current_password, &val_str(&row[0])) {
        return Err(ApiError::unauthorized("Current password is incorrect"));
    }
    let new_hash = hash_password(req.new_password.trim()).map_err(ApiError::internal)?;
    state
        .db
        .execute(
            "UPDATE users SET password_hash = ? WHERE id = ?",
            vec![Value::Text(new_hash), Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(json!({ "ok": true })))
}
