use phai_sql::{Database, Key, Value};
use std::fs;
use std::path::PathBuf;
use tokio::sync::{mpsc, oneshot};

#[derive(Debug, Clone)]
pub struct QueryRows {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}

enum DbCmd {
    Open {
        path: PathBuf,
        password: String,
        reply: oneshot::Sender<Result<(), String>>,
    },
    Query {
        sql: String,
        params: Vec<Value>,
        reply: oneshot::Sender<Result<QueryRows, String>>,
    },
    Execute {
        sql: String,
        params: Vec<Value>,
        reply: oneshot::Sender<Result<usize, String>>,
    },
    Insert {
        sql: String,
        params: Vec<Value>,
        reply: oneshot::Sender<Result<i64, String>>,
    },
    BackupTo {
        dest: PathBuf,
        reply: oneshot::Sender<Result<(), String>>,
    },
    IsOpen {
        reply: oneshot::Sender<bool>,
    },
}

#[derive(Clone)]
pub struct DbHandle {
    tx: mpsc::UnboundedSender<DbCmd>,
}

const SCHEMA_STATEMENTS: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        quota_bytes INTEGER,
        created_at TEXT NOT NULL
    )",
    "CREATE TABLE IF NOT EXISTS folders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        parent_id INTEGER,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL
    )",
    "CREATE TABLE IF NOT EXISTS files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        folder_id INTEGER,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        storage_rel TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_ts INTEGER NOT NULL,
        uploaded_at TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'web',
        trashed_at TEXT
    )",
    "CREATE TABLE IF NOT EXISTS sync_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        label TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        token_prefix TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT
    )",
    "CREATE INDEX IF NOT EXISTS idx_files_user_ts ON files(user_id, created_ts)",
    "CREATE INDEX IF NOT EXISTS idx_files_user_cat_ts ON files(user_id, category, created_ts)",
    "CREATE INDEX IF NOT EXISTS idx_files_user_sha ON files(user_id, sha256)",
    "CREATE INDEX IF NOT EXISTS idx_folders_user_parent ON folders(user_id, parent_id)",
];

impl DbHandle {
    pub fn spawn() -> Self {
        let (tx, mut rx) = mpsc::unbounded_channel::<DbCmd>();
        std::thread::Builder::new()
            .name("phai-sql-worker".into())
            .spawn(move || {
                let mut db: Option<Database> = None;
                while let Some(cmd) = rx.blocking_recv() {
                    match cmd {
                        DbCmd::Open {
                            path,
                            password,
                            reply,
                        } => {
                            let res = open_and_init(&path, &password);
                            match res {
                                Ok(new_db) => {
                                    db = Some(new_db);
                                    let _ = reply.send(Ok(()));
                                }
                                Err(e) => {
                                    let _ = reply.send(Err(e));
                                }
                            }
                        }
                        DbCmd::Query { sql, params, reply } => {
                            let res = match db.as_ref() {
                                Some(conn) => conn
                                    .query(&sql, &params)
                                    .map(|qr| QueryRows {
                                        columns: qr.columns,
                                        rows: qr.rows,
                                    })
                                    .map_err(|e| e.to_string()),
                                None => Err("Database not initialized".into()),
                            };
                            let _ = reply.send(res);
                        }
                        DbCmd::Execute { sql, params, reply } => {
                            let res = match db.as_ref() {
                                Some(conn) => {
                                    conn.execute(&sql, &params).map_err(|e| e.to_string())
                                }
                                None => Err("Database not initialized".into()),
                            };
                            let _ = reply.send(res);
                        }
                        DbCmd::Insert { sql, params, reply } => {
                            let res = match db.as_ref() {
                                Some(conn) => conn
                                    .execute(&sql, &params)
                                    .map(|_| conn.last_insert_rowid())
                                    .map_err(|e| e.to_string()),
                                None => Err("Database not initialized".into()),
                            };
                            let _ = reply.send(res);
                        }
                        DbCmd::BackupTo { dest, reply } => {
                            let res = match db.as_ref() {
                                Some(conn) => {
                                    if let Some(p) = dest.parent() {
                                        let _ = fs::create_dir_all(p);
                                    }
                                    conn.backup_to(&dest).map_err(|e| e.to_string())
                                }
                                None => Err("Database not initialized".into()),
                            };
                            let _ = reply.send(res);
                        }
                        DbCmd::IsOpen { reply } => {
                            let _ = reply.send(db.is_some());
                        }
                    }
                }
            })
            .expect("Failed to spawn phai-sql worker thread");
        Self { tx }
    }

    pub async fn open(&self, path: PathBuf, password: String) -> Result<(), String> {
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(DbCmd::Open {
                path,
                password,
                reply,
            })
            .map_err(|_| "DB worker closed".to_string())?;
        rx.await.map_err(|_| "DB worker dropped reply".to_string())?
    }

    pub async fn is_open(&self) -> bool {
        let (reply, rx) = oneshot::channel();
        if self.tx.send(DbCmd::IsOpen { reply }).is_err() {
            return false;
        }
        rx.await.unwrap_or(false)
    }

    pub async fn query(&self, sql: &str, params: Vec<Value>) -> Result<QueryRows, String> {
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(DbCmd::Query {
                sql: sql.to_string(),
                params,
                reply,
            })
            .map_err(|_| "DB worker closed".to_string())?;
        rx.await.map_err(|_| "DB worker dropped reply".to_string())?
    }

    pub async fn execute(&self, sql: &str, params: Vec<Value>) -> Result<usize, String> {
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(DbCmd::Execute {
                sql: sql.to_string(),
                params,
                reply,
            })
            .map_err(|_| "DB worker closed".to_string())?;
        rx.await.map_err(|_| "DB worker dropped reply".to_string())?
    }

    pub async fn insert(&self, sql: &str, params: Vec<Value>) -> Result<i64, String> {
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(DbCmd::Insert {
                sql: sql.to_string(),
                params,
                reply,
            })
            .map_err(|_| "DB worker closed".to_string())?;
        rx.await.map_err(|_| "DB worker dropped reply".to_string())?
    }

    pub async fn backup_to(&self, dest: PathBuf) -> Result<(), String> {
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(DbCmd::BackupTo { dest, reply })
            .map_err(|_| "DB worker closed".to_string())?;
        rx.await.map_err(|_| "DB worker dropped reply".to_string())?
    }
}

fn open_and_init(path: &PathBuf, password: &str) -> Result<Database, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create db dir: {e}"))?;
    }
    let key = Key::Password(password.to_string());
    let db = if path.exists() {
        Database::open_writable_encrypted(path, &key)
            .map_err(|e| format!("open encrypted phdb: {e}"))?
    } else {
        Database::create_encrypted(path, &key)
            .map_err(|e| format!("create encrypted phdb: {e}"))?
    };

    for stmt in SCHEMA_STATEMENTS {
        db.execute(stmt, &[])
            .map_err(|e| format!("schema init error: {e} on `{stmt}`"))?;
    }
    Ok(db)
}

pub fn val_i64(v: &Value) -> i64 {
    match v {
        Value::Integer(n) => *n,
        Value::Real(f) => *f as i64,
        _ => 0,
    }
}

pub fn val_opt_i64(v: &Value) -> Option<i64> {
    match v {
        Value::Null => None,
        Value::Integer(n) => Some(*n),
        Value::Real(f) => Some(*f as i64),
        _ => None,
    }
}

pub fn val_str(v: &Value) -> String {
    match v {
        Value::Text(s) => s.clone(),
        Value::Integer(n) => n.to_string(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

pub fn val_opt_str(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::Text(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}
