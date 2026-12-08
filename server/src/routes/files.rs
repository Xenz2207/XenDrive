use crate::db::{val_i64, val_opt_i64, val_str};
use crate::state::{ApiError, AppState, AuthUser};
use crate::storage::resolve_readable_blob;
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
    Json,
};
use chrono::{NaiveDate, TimeZone, Utc};
use phai_sql::Value;
use serde::Deserialize;
use serde_json::{json, Value as JsonValue};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

#[derive(Deserialize)]
pub struct ListFilesQuery {
    pub category: Option<String>,
    pub sort: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub q: Option<String>,
    pub folder_id: Option<i64>,
}

pub fn parse_date_bounds(from: Option<&str>, to: Option<&str>) -> (Option<i64>, Option<i64>) {
    let from_ts = from.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return None;
        }
        NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
            .ok()
            .and_then(|d| d.and_hms_opt(0, 0, 0))
            .map(|dt| Utc.from_utc_datetime(&dt).timestamp())
    });
    let to_ts = to.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return None;
        }
        NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
            .ok()
            .and_then(|d| d.and_hms_opt(23, 59, 59))
            .map(|dt| Utc.from_utc_datetime(&dt).timestamp())
    });
    (from_ts, to_ts)
}

pub async fn list_files(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ListFilesQuery>,
) -> Result<Json<JsonValue>, ApiError> {
    let mut sql = String::from(
        "SELECT id, folder_id, name, category, mime_type, size_bytes, sha256, created_at, created_ts, uploaded_at, source
         FROM files WHERE user_id = ? AND trashed_at IS NULL",
    );
    let mut params = vec![Value::Integer(user.id)];

    if let Some(cat) = q.category.as_deref() {
        if matches!(cat, "photo" | "video" | "file") {
            sql.push_str(" AND category = ?");
            params.push(Value::Text(cat.to_string()));
        }
    }
    if let Some(fid) = q.folder_id {
        sql.push_str(" AND folder_id = ?");
        params.push(Value::Integer(fid));
    }
    let (from_ts, to_ts) = parse_date_bounds(q.from.as_deref(), q.to.as_deref());
    if let Some(ts) = from_ts {
        sql.push_str(" AND created_ts >= ?");
        params.push(Value::Integer(ts));
    }
    if let Some(ts) = to_ts {
        sql.push_str(" AND created_ts <= ?");
        params.push(Value::Integer(ts));
    }
    if let Some(search) = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND LOWER(name) LIKE ?");
        params.push(Value::Text(format!("%{}%", search.to_lowercase())));
    }

    let order_clause = match q.sort.as_deref() {
        Some("created_asc") => " ORDER BY created_ts ASC, id ASC",
        Some("name_asc") => " ORDER BY name COLLATE THAI ASC, id DESC",
        Some("size_desc") => " ORDER BY size_bytes DESC, id DESC",
        _ => " ORDER BY created_ts DESC, id DESC",
    };
    sql.push_str(order_clause);

    let qr = state.db.query(&sql, params).await.map_err(ApiError::internal)?;
    let files: Vec<JsonValue> = qr
        .rows
        .iter()
        .map(|r| {
            json!({
                "id": val_i64(&r[0]),
                "folder_id": val_opt_i64(&r[1]),
                "name": val_str(&r[2]),
                "category": val_str(&r[3]),
                "mime_type": val_str(&r[4]),
                "size_bytes": val_i64(&r[5]),
                "sha256": val_str(&r[6]),
                "created_at": val_str(&r[7]),
                "created_ts": val_i64(&r[8]),
                "uploaded_at": val_str(&r[9]),
                "source": val_str(&r[10]),
            })
        })
        .collect();

    Ok(Json(json!({ "files": files })))
}

#[derive(Deserialize)]
pub struct ContentQuery {
    pub download: Option<u8>,
}

pub async fn serve_content(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    Query(q): Query<ContentQuery>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let qr = state
        .db
        .query(
            "SELECT name, mime_type, storage_rel FROM files WHERE id = ? AND user_id = ? AND trashed_at IS NULL",
            vec![Value::Integer(id), Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;

    let row = qr
        .rows
        .first()
        .ok_or_else(|| ApiError::not_found("File not found"))?;
    let name = val_str(&row[0]);
    let mime_type = val_str(&row[1]);
    let rel = val_str(&row[2]);

    let cfg = state.config.read().await.clone();
    let disk_path = resolve_readable_blob(&cfg, &rel)
        .ok_or_else(|| ApiError::not_found("File data missing on disk"))?;

    let mut file = File::open(&disk_path)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let total_len = file
        .metadata()
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .len();

    let disp = if q.download == Some(1) {
        format!("attachment; filename=\"{}\"", name.replace('"', "_"))
    } else {
        format!("inline; filename=\"{}\"", name.replace('"', "_"))
    };

    if let Some(range_hdr) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range_hdr.strip_prefix("bytes=") {
            let mut parts = spec.split('-');
            let start = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
            let end = parts
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or_else(|| total_len.saturating_sub(1))
                .min(total_len.saturating_sub(1));

            if start <= end && start < total_len {
                let chunk_len = end - start + 1;
                file.seek(std::io::SeekFrom::Start(start))
                    .await
                    .map_err(|e| ApiError::internal(e.to_string()))?;
                let limited = file.take(chunk_len);
                let stream = ReaderStream::new(limited);
                return Response::builder()
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_TYPE, mime_type)
                    .header(header::CONTENT_DISPOSITION, disp)
                    .header(header::ACCEPT_RANGES, "bytes")
                    .header(
                        header::CONTENT_RANGE,
                        format!("bytes {start}-{end}/{total_len}"),
                    )
                    .header(header::CONTENT_LENGTH, chunk_len.to_string())
                    .body(Body::from_stream(stream))
                    .map_err(|e| ApiError::internal(e.to_string()));
            }
        }
    }

    let stream = ReaderStream::new(file);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime_type)
        .header(header::CONTENT_DISPOSITION, disp)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, total_len.to_string())
        .body(Body::from_stream(stream))
        .map_err(|e| ApiError::internal(e.to_string()))
}

#[derive(Deserialize)]
pub struct UpdateFileReq {
    pub name: Option<String>,
    pub folder_id: Option<i64>,
}

pub async fn update_file(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    Json(req): Json<UpdateFileReq>,
) -> Result<Json<JsonValue>, ApiError> {
    if let Some(name) = req.name {
        let trimmed = name.trim().to_string();
        if !trimmed.is_empty() {
            state
                .db
                .execute(
                    "UPDATE files SET name = ? WHERE id = ? AND user_id = ?",
                    vec![Value::Text(trimmed), Value::Integer(id), Value::Integer(user.id)],
                )
                .await
                .map_err(ApiError::internal)?;
        }
    }
    if let Some(fid) = req.folder_id {
        validate_folder(&state, user.id, Some(fid)).await?;
        let fval = if fid <= 0 { Value::Null } else { Value::Integer(fid) };
        state
            .db
            .execute(
                "UPDATE files SET folder_id = ? WHERE id = ? AND user_id = ?",
                vec![fval, Value::Integer(id), Value::Integer(user.id)],
            )
            .await
            .map_err(ApiError::internal)?;
    }
    Ok(Json(json!({ "ok": true })))
}

pub async fn delete_file(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
) -> Result<Json<JsonValue>, ApiError> {
    let qr = state
        .db
        .query(
            "SELECT storage_rel FROM files WHERE id = ? AND user_id = ?",
            vec![Value::Integer(id), Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;
    let Some(row) = qr.rows.first() else {
        return Err(ApiError::not_found("File not found"));
    };
    let rel = val_str(&row[0]);

    state
        .db
        .execute(
            "DELETE FROM files WHERE id = ? AND user_id = ?",
            vec![Value::Integer(id), Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;

    // Remove physical blob if no remaining rows reference it
    let ref_qr = state
        .db
        .query(
            "SELECT COUNT(*) FROM files WHERE storage_rel = ?",
            vec![Value::Text(rel.clone())],
        )
        .await
        .map_err(ApiError::internal)?;
    let refs = ref_qr.rows.first().map(|r| val_i64(&r[0])).unwrap_or(0);
    if refs == 0 {
        let cfg = state.config.read().await.clone();
        let _ = std::fs::remove_file(crate::storage::primary_blob_path(&cfg, &rel));
        if let Some(bp) = crate::storage::backup_blob_path(&cfg, &rel) {
            let _ = std::fs::remove_file(bp);
        }
    }

    Ok(Json(json!({ "ok": true })))
}

pub async fn list_folders(
    State(state): State<AppState>,
    user: AuthUser,
) -> Result<Json<JsonValue>, ApiError> {
    let qr = state
        .db
        .query(
            "SELECT id, parent_id, name, created_at FROM folders WHERE user_id = ? ORDER BY name COLLATE THAI ASC",
            vec![Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;
    let folders: Vec<JsonValue> = qr
        .rows
        .iter()
        .map(|r| {
            json!({
                "id": val_i64(&r[0]),
                "parent_id": val_opt_i64(&r[1]),
                "name": val_str(&r[2]),
                "created_at": val_str(&r[3]),
            })
        })
        .collect();
    Ok(Json(json!({ "folders": folders })))
}

#[derive(Deserialize)]
pub struct CreateFolderReq {
    pub name: String,
    pub parent_id: Option<i64>,
}

pub async fn validate_folder(state: &AppState, user_id: i64, folder_id: Option<i64>) -> Result<(), ApiError> {
    if let Some(id) = folder_id.filter(|id| *id > 0) {
        let qr = state.db.query(
            "SELECT id FROM folders WHERE id = ? AND user_id = ?",
            vec![Value::Integer(id), Value::Integer(user_id)],
        ).await.map_err(ApiError::internal)?;
        if qr.rows.is_empty() {
            return Err(ApiError::not_found("Folder not found"));
        }
    }
    Ok(())
}

pub async fn create_folder(
    State(state): State<AppState>,
    user: AuthUser,
    Json(req): Json<CreateFolderReq>,
) -> Result<Json<JsonValue>, ApiError> {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(ApiError::bad_request("Folder name is required"));
    }
    validate_folder(&state, user.id, req.parent_id).await?;
    let parent_id = req.parent_id.filter(|id| *id > 0);
    let now = Utc::now().to_rfc3339();
    let parent_val = match parent_id {
        Some(p) if p > 0 => Value::Integer(p),
        _ => Value::Null,
    };
    let id = state
        .db
        .insert(
            "INSERT INTO folders (user_id, parent_id, name, created_at) VALUES (?, ?, ?, ?)",
            vec![
                Value::Integer(user.id),
                parent_val,
                Value::Text(name.clone()),
                Value::Text(now.clone()),
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(json!({
        "folder": {
            "id": id,
            "parent_id": parent_id,
            "name": name,
            "created_at": now,
        }
    })))
}

pub async fn delete_folder(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
) -> Result<Json<JsonValue>, ApiError> {
    state
        .db
        .execute(
            "UPDATE files SET folder_id = NULL WHERE folder_id = ? AND user_id = ?",
            vec![Value::Integer(id), Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;
    state
        .db
        .execute(
            "DELETE FROM folders WHERE id = ? AND user_id = ?",
            vec![Value::Integer(id), Value::Integer(user.id)],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(json!({ "ok": true })))
}
