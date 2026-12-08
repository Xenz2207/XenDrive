use crate::db::{val_i64, val_opt_i64, val_str};
use crate::routes::files::validate_folder;
use crate::media::{categorize_file, detect_mime, extract_true_created_at};
use crate::state::{check_user_quota, ApiError, AppState, AuthUser, SyncOrAuthUser, UploadSession};
use crate::storage::{commit_blob, hash_file_sha256, write_bytes_to_temp};
use axum::{
    body::Bytes,
    extract::{Multipart, Path, State},
    Json,
};
use chrono::Utc;
use phai_sql::Value;
use serde::Deserialize;
use serde_json::{json, Value as JsonValue};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct InitUploadReq {
    pub name: String,
    pub size_bytes: u64,
    pub mime_type: Option<String>,
    pub folder_id: Option<i64>,
    pub created_ms: Option<i64>,
    pub source: Option<String>,
}

pub async fn init_upload(
    State(state): State<AppState>,
    SyncOrAuthUser(user): SyncOrAuthUser,
    Json(req): Json<InitUploadReq>,
) -> Result<Json<JsonValue>, ApiError> {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(ApiError::bad_request("File name is required"));
    }
    check_user_quota(&state, user.id, req.size_bytes).await?;
    validate_folder(&state, user.id, req.folder_id).await?;

    let cfg = state.config.read().await.clone();
    let upload_id = Uuid::new_v4().to_string();
    let tmp_dir = cfg.data_path().join("tmp_uploads");
    std::fs::create_dir_all(&tmp_dir).map_err(|e| ApiError::internal(e.to_string()))?;
    let temp_path = tmp_dir.join(format!("{upload_id}.part"));
    std::fs::File::create(&temp_path).map_err(|e| ApiError::internal(e.to_string()))?;

    let mime_type = detect_mime(&name, req.mime_type.as_deref());
    let session = UploadSession {
        user_id: user.id,
        name,
        mime_type,
        expected_size: req.size_bytes,
        folder_id: req.folder_id,
        client_created_ms: req.created_ms,
        source: req.source.unwrap_or_else(|| "web".to_string()),
        temp_path,
    };

    state
        .uploads
        .write()
        .await
        .insert(upload_id.clone(), session);

    Ok(Json(json!({
        "upload_id": upload_id,
        "chunk_size": 4 * 1024 * 1024,
    })))
}

pub async fn upload_chunk(
    State(state): State<AppState>,
    SyncOrAuthUser(user): SyncOrAuthUser,
    Path(upload_id): Path<String>,
    body: Bytes,
) -> Result<Json<JsonValue>, ApiError> {
    let temp_path = {
        let map = state.uploads.read().await;
        let sess = map
            .get(&upload_id)
            .ok_or_else(|| ApiError::not_found("Upload session not found"))?;
        if sess.user_id != user.id {
            return Err(ApiError::forbidden("Not your upload session"));
        }
        sess.temp_path.clone()
    };

    let written = tokio::task::spawn_blocking(move || -> Result<usize, String> {
        let mut f = OpenOptions::new()
            .append(true)
            .open(&temp_path)
            .map_err(|e| e.to_string())?;
        f.write_all(&body).map_err(|e| e.to_string())?;
        Ok(body.len())
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(ApiError::internal)?;

    Ok(Json(json!({ "ok": true, "written": written })))
}

pub async fn complete_upload(
    State(state): State<AppState>,
    SyncOrAuthUser(user): SyncOrAuthUser,
    Path(upload_id): Path<String>,
) -> Result<Json<JsonValue>, ApiError> {
    let sess = {
        let mut map = state.uploads.write().await;
        let s = map
            .remove(&upload_id)
            .ok_or_else(|| ApiError::not_found("Upload session not found"))?;
        if s.user_id != user.id {
            map.insert(upload_id, s);
            return Err(ApiError::forbidden("Not your upload session"));
        }
        s
    };

    finalize_staged_file(
        &state,
        user.id,
        sess.temp_path,
        sess.name,
        sess.mime_type,
        sess.folder_id,
        sess.client_created_ms,
        sess.source,
    )
    .await
}

pub async fn direct_upload(
    State(state): State<AppState>,
    user: AuthUser,
    mut multipart: Multipart,
) -> Result<Json<JsonValue>, ApiError> {
    let mut file_name: Option<String> = None;
    let mut mime_type: Option<String> = None;
    let mut folder_id: Option<i64> = None;
    let mut created_ms: Option<i64> = None;
    let mut source = String::from("web");
    let mut file_bytes: Option<Vec<u8>> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?
    {
        let fname = field.name().unwrap_or("").to_string();
        match fname.as_str() {
            "file" => {
                file_name = field.file_name().map(|s| s.to_string());
                mime_type = field.content_type().map(|s| s.to_string());
                let data = field
                    .bytes()
                    .await
                    .map_err(|e| ApiError::bad_request(e.to_string()))?;
                file_bytes = Some(data.to_vec());
            }
            "folder_id" => {
                if let Ok(t) = field.text().await {
                    folder_id = t.parse::<i64>().ok();
                }
            }
            "created_ms" => {
                if let Ok(t) = field.text().await {
                    created_ms = t.parse::<i64>().ok();
                }
            }
            "source" => {
                if let Ok(t) = field.text().await {
                    if !t.trim().is_empty() {
                        source = t.trim().to_string();
                    }
                }
            }
            _ => {}
        }
    }

    let bytes = file_bytes.ok_or_else(|| ApiError::bad_request("Missing 'file' field"))?;
    check_user_quota(&state, user.id, bytes.len() as u64).await?;

    let name = file_name.unwrap_or_else(|| format!("upload-{}", Utc::now().timestamp()));
    let mime = detect_mime(&name, mime_type.as_deref());
    let cfg = state.config.read().await.clone();
    let temp_path =
        write_bytes_to_temp(&cfg, &Uuid::new_v4().to_string(), &bytes).map_err(ApiError::internal)?;

    finalize_staged_file(
        &state,
        user.id,
        temp_path,
        name,
        mime,
        folder_id,
        created_ms,
        source,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn finalize_staged_file(
    state: &AppState,
    user_id: i64,
    temp_path: PathBuf,
    name: String,
    mime_type: String,
    folder_id: Option<i64>,
    client_created_ms: Option<i64>,
    source: String,
) -> Result<Json<JsonValue>, ApiError> {
    let category = categorize_file(&name, &mime_type).to_string();
    let folder_id = folder_id.filter(|id| *id > 0);
    validate_folder(state, user_id, folder_id).await?;
    let tp_clone = temp_path.clone();
    let cat_clone = category.clone();

    let (sha256, actual_size, created_at, created_ts) =
        tokio::task::spawn_blocking(move || -> Result<(String, u64, String, i64), String> {
            let (sha, size) = hash_file_sha256(&tp_clone)?;
            let (created_at, created_ts) =
                extract_true_created_at(&tp_clone, &cat_clone, client_created_ms);
            Ok((sha, size, created_at, created_ts))
        })
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(ApiError::internal)?;

    // Auto-sync deduplicates across the account; web uploads retain distinct paths.
    let mut dedup_sql = String::from(
        "SELECT id, name, category, mime_type, size_bytes, sha256, created_at, created_ts, uploaded_at, source, folder_id
         FROM files WHERE user_id = ? AND sha256 = ? AND trashed_at IS NULL",
    );
    let mut dedup_params = vec![Value::Integer(user_id), Value::Text(sha256.clone())];
    if source == "web" {
        dedup_sql.push_str(" AND name = ? AND COALESCE(folder_id, 0) = ?");
        dedup_params.push(Value::Text(name.clone()));
        dedup_params.push(Value::Integer(folder_id.unwrap_or(0)));
    }
    dedup_sql.push_str(" LIMIT 1");
    let dup_qr = state
        .db
        .query(
            &dedup_sql,
            dedup_params,
        )
        .await
        .map_err(ApiError::internal)?;

    if let Some(existing) = dup_qr.rows.first() {
        let _ = std::fs::remove_file(&temp_path);
        return Ok(Json(json!({
            "deduplicated": true,
            "file": {
                "id": val_i64(&existing[0]),
                "name": val_str(&existing[1]),
                "category": val_str(&existing[2]),
                "mime_type": val_str(&existing[3]),
                "size_bytes": val_i64(&existing[4]),
                "sha256": val_str(&existing[5]),
                "created_at": val_str(&existing[6]),
                "created_ts": val_i64(&existing[7]),
                "uploaded_at": val_str(&existing[8]),
                "source": val_str(&existing[9]),
                "folder_id": val_opt_i64(&existing[10]),
            }
        })));
    }

    if let Err(err) = check_user_quota(state, user_id, actual_size).await {
        let _ = std::fs::remove_file(&temp_path);
        return Err(err);
    }

    let cfg = state.config.read().await.clone();
    let sha_c = sha256.clone();
    let storage_rel = tokio::task::spawn_blocking(move || commit_blob(&cfg, &temp_path, user_id, &sha_c))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(ApiError::internal)?;

    let uploaded_at = Utc::now().to_rfc3339();
    let folder_val = match folder_id {
        Some(f) if f > 0 => Value::Integer(f),
        _ => Value::Null,
    };

    let id = state
        .db
        .insert(
            "INSERT INTO files (user_id, folder_id, name, category, mime_type, size_bytes, sha256, storage_rel, created_at, created_ts, uploaded_at, source)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            vec![
                Value::Integer(user_id),
                folder_val,
                Value::Text(name.clone()),
                Value::Text(category.clone()),
                Value::Text(mime_type.clone()),
                Value::Integer(actual_size as i64),
                Value::Text(sha256.clone()),
                Value::Text(storage_rel),
                Value::Text(created_at.clone()),
                Value::Integer(created_ts),
                Value::Text(uploaded_at.clone()),
                Value::Text(source.clone()),
            ],
        )
        .await
        .map_err(ApiError::internal)?;

    Ok(Json(json!({
        "deduplicated": false,
        "file": {
            "id": id,
            "folder_id": folder_id,
            "name": name,
            "category": category,
            "mime_type": mime_type,
            "size_bytes": actual_size,
            "sha256": sha256,
            "created_at": created_at,
            "created_ts": created_ts,
            "uploaded_at": uploaded_at,
            "source": source,
        }
    })))
}
