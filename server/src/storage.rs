use crate::config::Config;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub fn ensure_data_dirs(cfg: &Config) -> Result<(), String> {
    let base = cfg.data_path();
    fs::create_dir_all(base.join("db")).map_err(|e| e.to_string())?;
    fs::create_dir_all(base.join("blobs")).map_err(|e| e.to_string())?;
    fs::create_dir_all(base.join("tmp_uploads")).map_err(|e| e.to_string())?;
    if cfg.backup_enabled && !cfg.backup_dir.trim().is_empty() {
        let b = PathBuf::from(&cfg.backup_dir);
        fs::create_dir_all(b.join("blobs")).map_err(|e| e.to_string())?;
        fs::create_dir_all(b.join("db")).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn blob_rel_path(user_id: i64, sha256: &str) -> String {
    let prefix = if sha256.len() >= 2 { &sha256[..2] } else { "00" };
    format!("u{user_id}/{prefix}/{sha256}")
}

pub fn primary_blob_path(cfg: &Config, rel: &str) -> PathBuf {
    cfg.data_path().join("blobs").join(rel)
}

pub fn backup_blob_path(cfg: &Config, rel: &str) -> Option<PathBuf> {
    if cfg.backup_enabled && !cfg.backup_dir.trim().is_empty() {
        Some(PathBuf::from(&cfg.backup_dir).join("blobs").join(rel))
    } else {
        None
    }
}

pub fn hash_file_sha256(path: &Path) -> Result<(String, u64), String> {
    let mut f = File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    Ok((hex::encode(hasher.finalize()), total))
}

/// Move or copy staged temp file into user's content-addressed blob storage,
/// and mirror to backup disk if Dual-Layer Backup is enabled.
pub fn commit_blob(cfg: &Config, temp_path: &Path, user_id: i64, sha256: &str) -> Result<String, String> {
    let rel = blob_rel_path(user_id, sha256);
    let dest = primary_blob_path(cfg, &rel);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if !dest.exists() {
        if fs::rename(temp_path, &dest).is_err() {
            fs::copy(temp_path, &dest).map_err(|e| e.to_string())?;
            let _ = fs::remove_file(temp_path);
        }
    } else {
        let _ = fs::remove_file(temp_path);
    }

    if let Some(bdest) = backup_blob_path(cfg, &rel) {
        if !bdest.exists() {
            if let Some(parent) = bdest.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::copy(&dest, &bdest);
        }
    }
    Ok(rel)
}

/// Resolve a blob path for reading, with auto-failover and self-heal from backup disk.
pub fn resolve_readable_blob(cfg: &Config, rel: &str) -> Option<PathBuf> {
    let primary = primary_blob_path(cfg, rel);
    if primary.exists() {
        return Some(primary);
    }
    if let Some(backup) = backup_blob_path(cfg, rel) {
        if backup.exists() {
            if let Some(parent) = primary.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if fs::copy(&backup, &primary).is_ok() {
                return Some(primary);
            }
            return Some(backup);
        }
    }
    None
}

pub fn write_bytes_to_temp(cfg: &Config, upload_id: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let dir = cfg.data_path().join("tmp_uploads");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{upload_id}.part"));
    let mut f = File::create(&path).map_err(|e| e.to_string())?;
    f.write_all(bytes).map_err(|e| e.to_string())?;
    Ok(path)
}
