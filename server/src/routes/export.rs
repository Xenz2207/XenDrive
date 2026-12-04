use crate::db::{val_i64, val_str};
use crate::routes::files::parse_date_bounds;
use crate::state::{ApiError, AppState, AuthUser};
use crate::storage::resolve_readable_blob;
use axum::{
    body::Body,
    extract::{Query, State},
    http::{header, StatusCode},
    response::Response,
    Json,
};
use chrono::DateTime;
use phai_sql::Value;
use serde::Deserialize;
use serde_json::{json, Value as JsonValue};
use std::collections::HashSet;
use std::fs::File as StdFile;
use std::io;
use tokio::fs::File as TokioFile;
use tokio_util::io::ReaderStream;
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

#[derive(Deserialize)]
pub struct ExportQuery {
    /// "all", "photo", "video", "file"
    pub scope: Option<String>,
    /// Start date YYYY-MM-DD (inclusive, by true creation date)
    pub from: Option<String>,
    /// End date YYYY-MM-DD (inclusive, by true creation date)
    pub to: Option<String>,
    /// Optional comma-separated file IDs
    pub ids: Option<String>,
}

fn build_export_filter(user_id: i64, q: &ExportQuery) -> (String, Vec<Value>) {
    let mut sql = String::from(
        "SELECT id, name, category, size_bytes, storage_rel, created_ts
         FROM files WHERE user_id = ? AND trashed_at IS NULL",
    );
    let mut params = vec![Value::Integer(user_id)];

    if let Some(ids_str) = q.ids.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let parsed: Vec<i64> = ids_str
            .split(',')
            .filter_map(|p| p.trim().parse::<i64>().ok())
            .collect();
        if !parsed.is_empty() {
            let placeholders = vec!["?"; parsed.len()].join(",");
            sql.push_str(&format!(" AND id IN ({placeholders})"));
            for id in parsed {
                params.push(Value::Integer(id));
            }
        }
    } else {
        if let Some(scope) = q.scope.as_deref() {
            if matches!(scope, "photo" | "video" | "file") {
                sql.push_str(" AND category = ?");
                params.push(Value::Text(scope.to_string()));
            }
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
    }

    sql.push_str(" ORDER BY created_ts DESC, id DESC");
    (sql, params)
}

pub async fn preview_export(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ExportQuery>,
) -> Result<Json<JsonValue>, ApiError> {
    let (sql, params) = build_export_filter(user.id, &q);
    let qr = state.db.query(&sql, params).await.map_err(ApiError::internal)?;
    let count = qr.rows.len();
    let total_bytes: i64 = qr.rows.iter().map(|r| val_i64(&r[3])).sum();
    Ok(Json(json!({
        "count": count,
        "total_bytes": total_bytes,
    })))
}

pub async fn download_zip(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ExportQuery>,
) -> Result<Response, ApiError> {
    let (sql, params) = build_export_filter(user.id, &q);
    let qr = state.db.query(&sql, params).await.map_err(ApiError::internal)?;
    if qr.rows.is_empty() {
        return Err(ApiError::not_found("No files match the selected filter"));
    }

    let entries: Vec<(String, String, String, i64)> = qr
        .rows
        .iter()
        .map(|r| {
            (
                val_str(&r[1]),
                val_str(&r[2]),
                val_str(&r[4]),
                val_i64(&r[5]),
            )
        })
        .collect();

    let cfg = state.config.read().await.clone();
    let tmp_dir = cfg.data_path().join("tmp_uploads");
    std::fs::create_dir_all(&tmp_dir).map_err(|e| ApiError::internal(e.to_string()))?;
    let zip_path = tmp_dir.join(format!("export-{}.zip", Uuid::new_v4()));
    let zip_path_build = zip_path.clone();

    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let out_file = StdFile::create(&zip_path_build).map_err(|e| e.to_string())?;
        let mut zip = ZipWriter::new(out_file);
        let mut used_names: HashSet<String> = HashSet::new();

        for (name, category, rel, created_ts) in entries {
            let Some(blob_path) = resolve_readable_blob(&cfg, &rel) else {
                continue;
            };
            let ym = DateTime::from_timestamp(created_ts, 0)
                .map(|d| d.format("%Y-%m").to_string())
                .unwrap_or_else(|| "unknown".to_string());
            let folder = match category.as_str() {
                "photo" => "Photos",
                "video" => "Videos",
                _ => "Files",
            };
            let safe_name = name.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
            let mut zip_entry_name = format!("{folder}/{ym}/{safe_name}");
            let mut idx = 1usize;
            while used_names.contains(&zip_entry_name) {
                zip_entry_name = format!("{folder}/{ym}/{idx}_{safe_name}");
                idx += 1;
            }
            used_names.insert(zip_entry_name.clone());

            let method = if category == "file" {
                CompressionMethod::Deflated
            } else {
                CompressionMethod::Stored
            };
            let opts = SimpleFileOptions::default().compression_method(method);
            zip.start_file(&zip_entry_name, opts)
                .map_err(|e| e.to_string())?;
            let mut src = StdFile::open(&blob_path).map_err(|e| e.to_string())?;
            io::copy(&mut src, &mut zip).map_err(|e| e.to_string())?;
        }

        zip.finish().map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(ApiError::internal)?;

    let scope_label = q.scope.as_deref().unwrap_or("all");
    let date_label = match (q.from.as_deref(), q.to.as_deref()) {
        (Some(f), Some(t)) if !f.is_empty() && !t.is_empty() => format!("_{f}_to_{t}"),
        (Some(f), _) if !f.is_empty() => format!("_from_{f}"),
        (_, Some(t)) if !t.is_empty() => format!("_until_{t}"),
        _ => String::new(),
    };
    let filename = format!("XenDrive_{scope_label}{date_label}.zip");

    let file = TokioFile::open(&zip_path)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let len = file
        .metadata()
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .len();

    // Schedule background cleanup after streaming starts (on Unix unlink works immediately; on Windows clean later)
    let cleanup_path = zip_path.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(300)).await;
        let _ = std::fs::remove_file(cleanup_path);
    });

    let stream = ReaderStream::new(file);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/zip")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{filename}\""),
        )
        .header(header::CONTENT_LENGTH, len.to_string())
        .body(Body::from_stream(stream))
        .map_err(|e| ApiError::internal(e.to_string()))
}
