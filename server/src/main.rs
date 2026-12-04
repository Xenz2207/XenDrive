mod auth;
mod config;
mod db;
mod media;
mod routes;
mod state;
mod storage;

use crate::config::{detect_lan_ip, Config};
use crate::db::DbHandle;
use crate::state::AppState;
use crate::storage::ensure_data_dirs;
use axum::Router;
use clap::Parser;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};

#[derive(Parser, Debug)]
#[command(name = "xendrive-server", about = "XenDrive v2 Personal Cloud Server (Rust + phai-sql)")]
struct Args {
    /// Port to listen on
    #[arg(short, long)]
    port: Option<u16>,

    /// Bind host address
    #[arg(long)]
    host: Option<String>,

    /// Path to config.json
    #[arg(short, long)]
    config: Option<PathBuf>,

    /// Path to built web frontend directory (dist/)
    #[arg(long)]
    web_dir: Option<PathBuf>,
}

#[tokio::main]
async fn main() {
    let args = Args::parse();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));

    let config_path = args
        .config
        .unwrap_or_else(|| {
            let local = PathBuf::from("config.json");
            if local.exists() {
                local
            } else {
                exe_dir.join("config.json")
            }
        });

    let mut cfg = Config::load_or_default(&config_path);
    if let Some(p) = args.port {
        cfg.port = p;
    }
    if let Some(h) = args.host {
        cfg.host = h;
    }

    let db = DbHandle::spawn();
    if cfg.setup_complete {
        if let Err(e) = ensure_data_dirs(&cfg) {
            eprintln!("[ERROR] Failed to prepare data directories: {e}");
            std::process::exit(1);
        }
        if let Err(e) = db.open(cfg.db_path(), cfg.db_password.clone()).await {
            eprintln!("[ERROR] Failed to open phai-sql database: {e}");
            std::process::exit(1);
        }
    }

    let web_dir = args.web_dir.or_else(|| {
        let candidates = [
            PathBuf::from("web"),
            PathBuf::from("../web/dist"),
            exe_dir.join("web"),
        ];
        candidates
            .into_iter()
            .find(|p| p.join("index.html").exists())
    });

    let port = cfg.port;
    let host = cfg.host.clone();
    let setup_complete = cfg.setup_complete;
    let data_dir_display = cfg.data_dir.clone();

    let state = AppState {
        config: Arc::new(RwLock::new(cfg)),
        config_path,
        db,
        uploads: Arc::new(RwLock::new(HashMap::new())),
        web_dir: web_dir.clone(),
    };

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let mut app = Router::new()
        .nest("/api", routes::api_router())
        .layer(cors)
        .with_state(state);

    if let Some(ref wd) = web_dir {
        let index_file = wd.join("index.html");
        let serve = ServeDir::new(wd).not_found_service(ServeFile::new(index_file));
        app = app.fallback_service(serve);
    }

    let addr: SocketAddr = format!("{host}:{port}")
        .parse()
        .expect("Invalid bind host/port");

    println!("========================================================");
    println!("  XenDrive v2 Server  (Rust + phai-sql AES-256 DB)");
    println!("========================================================");
    println!("  Local URL : http://localhost:{port}");
    if let Some(ip) = detect_lan_ip() {
        println!("  LAN URL   : http://{ip}:{port}");
    }
    if setup_complete {
        println!("  Storage   : {data_dir_display}");
        println!("  Status    : Ready");
    } else {
        println!("  Status    : FIRST-RUN SETUP REQUIRED (open URL above)");
    }
    if let Some(ref wd) = web_dir {
        println!("  Web UI    : {}", wd.display());
    } else {
        println!("  Web UI    : API-only mode (connect via Vercel / Cloudflare / APK)");
    }
    println!("========================================================");

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind TCP port");
    axum::serve(listener, app).await.expect("Server crashed");
}
