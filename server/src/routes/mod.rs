pub mod admin;
pub mod auth;
pub mod export;
pub mod files;
pub mod setup;
pub mod sync;
pub mod uploads;

use crate::state::AppState;
use axum::{
    extract::DefaultBodyLimit,
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use serde_json::json;

pub fn api_router() -> Router<AppState> {
    Router::new()
        .route("/health", get(health))
        // First-run setup wizard
        .route("/setup/status", get(setup::status))
        .route("/setup/init", post(setup::initialize))
        // Auth
        .route("/auth/login", post(auth::login))
        .route("/auth/me", get(auth::me))
        .route("/auth/password", post(auth::change_password))
        // Admin (account & quota management + disk allocation + backup)
        .route("/admin/overview", get(admin::overview))
        .route("/admin/users", get(admin::list_users).post(admin::create_user))
        .route(
            "/admin/users/{id}",
            patch(admin::update_user).delete(admin::delete_user),
        )
        .route("/admin/backup", put(admin::update_backup))
        .route("/admin/backup/run", post(admin::run_backup))
        // Files & Folders
        .route("/files", get(files::list_files))
        .route("/files/{id}", patch(files::update_file).delete(files::delete_file))
        .route("/files/{id}/content", get(files::serve_content))
        .route("/folders", get(files::list_folders).post(files::create_folder))
        .route("/folders/{id}", delete(files::delete_folder))
        // Chunked & direct uploads
        .route("/uploads/init", post(uploads::init_upload))
        .route(
            "/uploads/{id}/chunk",
            put(uploads::upload_chunk).layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route("/uploads/{id}/complete", post(uploads::complete_upload))
        .route(
            "/uploads/direct",
            post(uploads::direct_upload).layer(DefaultBodyLimit::max(512 * 1024 * 1024)),
        )
        // Export / Download to computer (all / category / date range)
        .route("/export/preview", get(export::preview_export))
        .route("/export/zip", get(export::download_zip))
        // Wi-Fi Auto-Backup & iPhone Shortcuts Sync
        .route("/sync/tokens", get(sync::list_tokens).post(sync::create_token))
        .route("/sync/tokens/{id}", delete(sync::delete_token))
        .route("/sync/check-hashes", post(sync::check_hashes))
        .route(
            "/ios/upload",
            post(sync::ios_upload).layer(DefaultBodyLimit::max(1024 * 1024 * 1024)),
        )
}

async fn health(axum::extract::State(state): axum::extract::State<AppState>) -> Json<serde_json::Value> {
    let cfg = state.config.read().await;
    Json(json!({
        "ok": true,
        "version": env!("CARGO_PKG_VERSION"),
        "engine": "Rust + phai-sql (AES-256 encrypted SQLite 3)",
        "setup_complete": cfg.setup_complete,
        "supports_folder_upload": true,
    }))
}
