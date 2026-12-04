use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use sysinfo::Disks;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Config {
    pub port: u16,
    pub host: String,
    pub data_dir: String,
    pub db_password: String,
    pub jwt_secret: String,
    pub backup_enabled: bool,
    pub backup_dir: String,
    pub setup_complete: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            port: 8080,
            host: "0.0.0.0".to_string(),
            data_dir: "./data".to_string(),
            db_password: random_hex(32),
            jwt_secret: random_hex(32),
            backup_enabled: false,
            backup_dir: String::new(),
            setup_complete: false,
        }
    }
}

impl Config {
    pub fn load_or_default(path: &Path) -> Self {
        if let Ok(text) = fs::read_to_string(path) {
            if let Ok(mut cfg) = serde_json::from_str::<Config>(&text) {
                if cfg.jwt_secret.is_empty() {
                    cfg.jwt_secret = random_hex(32);
                }
                if cfg.db_password.is_empty() {
                    cfg.db_password = random_hex(32);
                }
                return cfg;
            }
        }
        Self::default()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
        let json = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        fs::write(path, json).map_err(|e| e.to_string())
    }

    pub fn data_path(&self) -> PathBuf {
        PathBuf::from(&self.data_dir)
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_path().join("db").join("xendrive.phdb")
    }
}

pub fn random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    getrandom::getrandom(&mut buf).expect("OS CSPRNG unavailable");
    hex::encode(buf)
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskInfo {
    pub name: String,
    pub mount_point: String,
    pub file_system: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_bytes: u64,
}

pub fn list_disks() -> Vec<DiskInfo> {
    let disks = Disks::new_with_refreshed_list();
    disks
        .list()
        .iter()
        .map(|d| {
            let total = d.total_space();
            let avail = d.available_space();
            DiskInfo {
                name: d.name().to_string_lossy().to_string(),
                mount_point: d.mount_point().to_string_lossy().to_string(),
                file_system: d.file_system().to_string_lossy().to_string(),
                total_bytes: total,
                available_bytes: avail,
                used_bytes: total.saturating_sub(avail),
            }
        })
        .collect()
}

pub fn disk_info_for_path(target: &Path) -> Option<DiskInfo> {
    let abs = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    let abs_str = abs.to_string_lossy().to_lowercase();
    let mut best: Option<DiskInfo> = None;
    let mut best_len = 0usize;
    for disk in list_disks() {
        let mp = disk.mount_point.to_lowercase();
        if abs_str.starts_with(&mp) && mp.len() >= best_len {
            best_len = mp.len();
            best = Some(disk);
        }
    }
    best
}

pub fn detect_lan_ip() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    let addr = socket.local_addr().ok()?;
    Some(addr.ip().to_string())
}
