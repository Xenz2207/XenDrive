use crate::auth::sha256_hex_str;
use crate::config::random_hex;
use crate::db::{val_i64, val_opt_str, val_str};
use crate::media::detect_mime;
use crate::routes::uploads::finalize_staged_file;
use crate::state::{resolve_sync_or_jwt_user, ApiError, AppState, AuthUser};
use crate::storage::write_bytes_to_temp;
use axum::{
    extract::{Path, Request, State},
    http::header,
    Json,
};
use chrono::Utc;
use phai_sql::Value;
use serde::Deserialize;
use serde_json::{json, Value as JsonValue};
use uuid::Uuid;

pub async fn list_tokens(
    State(state): State<AppState>,
    user: AuthUser,
) -> Result<Json<JsonValue>, ApiError> {
    let qr = state
        .db
        .query(
            "SELECT id, label, token_prefix, created_at, last_used_at FROM sync_tokens WHERE user_id = ? ORDER BY id DESC",
            vec![Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;
    let tokens: Vec<JsonValue> = qr
        .rows
        .iter()
        .map(|r| {
            json!({
                "id": val_i64(&r[0]),
                "label": val_str(&r[1]),
                "token_prefix": val_str(&r[2]),
                "created_at": val_str(&r[3]),
                "last_used_at": val_opt_str(&r[4]),
            })
        })
        .collect();
    Ok(Json(json!({ "tokens": tokens })))
}

#[derive(Deserialize)]
pub struct CreateTokenReq {
    pub label: Option<String>,
}

pub async fn create_token(
    State(state): State<AppState>,
    user: AuthUser,
    Json(req): Json<CreateTokenReq>,
) -> Result<Json<JsonValue>, ApiError> {
    let label = req
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Mobile Wi-Fi Sync")
        .to_string();
    let raw_token = format!("xd_{}", random_hex(24));
    let token_hash = sha256_hex_str(&raw_token);
    let prefix = format!("{}...", &raw_token[..10]);
    let now = Utc::now().to_rfc3339();

    let id = state
        .db
        .insert(
            "INSERT INTO sync_tokens (user_id, label, token_hash, token_prefix, created_at) VALUES (?, ?, ?, ?, ?)",
            vec![
                Value::Integer(user.id),
                Value::Text(label.clone()),
                Value::Text(token_hash),
                Value::Text(prefix.clone()),
                Value::Text(now.clone()),
            ],
        )
        .await
        .map_err(ApiError::internal)?;

    Ok(Json(json!({
        "token": raw_token,
        "item": {
            "id": id,
            "label": label,
            "token_prefix": prefix,
            "created_at": now,
            "last_used_at": null,
        }
    })))
}

pub async fn delete_token(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
) -> Result<Json<JsonValue>, ApiError> {
    state
        .db
        .execute(
            "DELETE FROM sync_tokens WHERE id = ? AND user_id = ?",
            vec![Value::Integer(id), Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct CheckHashesReq {
    pub hashes: Vec<String>,
}

pub async fn check_hashes(
    State(state): State<AppState>,
    req: Request,
) -> Result<Json<JsonValue>, ApiError> {
    let (parts, body) = req.into_parts();
    let user = resolve_sync_or_jwt_user(&parts, &state).await?;
    let bytes = axum::body::to_bytes(body, 4 * 1024 * 1024)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    let payload: CheckHashesReq =
        serde_json::from_slice(&bytes).map_err(|e| ApiError::bad_request(e.to_string()))?;

    let mut existing = Vec::new();
    for h in payload.hashes.into_iter().take(500) {
        let qr = state
            .db
            .query(
                "SELECT 1 FROM files WHERE user_id = ? AND sha256 = ? AND trashed_at IS NULL LIMIT 1",
                vec![Value::Integer(user.id), Value::Text(h.clone())],
            )
            .await
            .map_err(ApiError::internal)?;
        if !qr.rows.is_empty() {
            existing.push(h);
        }
    }

    Ok(Json(json!({ "existing": existing })))
}

/// Endpoint designed for iPhone Shortcuts ("Get Contents of URL" -> POST -> Request Body: File)
/// AND Android Wi-Fi auto-sync. Accepts raw file bytes directly!
pub async fn ios_upload(
    State(state): State<AppState>,
    req: Request,
) -> Result<Json<JsonValue>, ApiError> {
    let (parts, body) = req.into_parts();
    let user = resolve_sync_or_jwt_user(&parts, &state).await?;

    let content_type = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    let header_name = parts
        .headers
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let client_created_ms = parts
        .headers
        .get("x-file-created-ms")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<i64>().ok());

    let source = parts
        .headers
        .get("x-sync-source")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "ios-shortcuts".to_string());

    let bytes = axum::body::to_bytes(body, 1024 * 1024 * 1024)
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    if bytes.is_empty() {
        return Err(ApiError::bad_request("Empty upload body"));
    }

    let (ext, sniffed_mime) = sniff_magic(&bytes, &content_type);
    let name = header_name.unwrap_or_else(|| {
        format!(
            "IMG_{}.{}",
            Utc::now().format("%Y%m%d_%H%M%S_%3f"),
            ext
        )
    });
    let mime = detect_mime(&name, Some(sniffed_mime));
    let cfg = state.config.read().await.clone();
    let temp_path =
        write_bytes_to_temp(&cfg, &Uuid::new_v4().to_string(), &bytes).map_err(ApiError::internal)?;

    finalize_staged_file(
        &state,
        user.id,
        temp_path,
        name,
        mime,
        None,
        client_created_ms,
        source,
    )
    .await
}

fn sniff_magic<'a>(bytes: &[u8], content_type: &'a str) -> (&'static str, &'a str) {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return ("jpg", "image/jpeg");
    }
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return ("png", "image/png");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return ("webp", "image/webp");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if matches!(brand, b"heic" | b"heix" | b"mif1" | b"msf1") {
            return ("heic", "image/heic");
        }
        if brand == b"qt  " {
            return ("mov", "video/quicktime");
        }
        return ("mp4", "video/mp4");
    }
    if bytes.len() >= 4 && &bytes[0..4] == b"%PDF" {
        return ("pdf", "application/pdf");
    }
    if content_type.contains("jpeg") {
        ("jpg", content_type)
    } else if content_type.contains("png") {
        ("png", content_type)
    } else if content_type.contains("heic") {
        ("heic", content_type)
    } else if content_type.contains("quicktime") {
        ("mov", content_type)
    } else if content_type.contains("mp4") {
        ("mp4", content_type)
    } else {
        ("bin", content_type)
    }
}
