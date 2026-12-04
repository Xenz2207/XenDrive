use chrono::{DateTime, NaiveDateTime, TimeZone, Utc};
use exif::{In, Reader, Tag};
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;

pub fn categorize_file(filename: &str, mime: &str) -> &'static str {
    let m = mime.to_lowercase();
    if m.starts_with("image/") {
        return "photo";
    }
    if m.starts_with("video/") {
        return "video";
    }
    let ext = Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "heic" | "heif" | "bmp" | "tiff" | "tif"
        | "avif" | "dng" | "raw" | "cr2" | "nef" | "arw" => "photo",
        "mp4" | "mov" | "m4v" | "mkv" | "webm" | "avi" | "3gp" | "wmv" | "flv" | "mts" => "video",
        _ => "file",
    }
}

pub fn detect_mime(filename: &str, provided: Option<&str>) -> String {
    if let Some(m) = provided {
        let trimmed = m.trim();
        if !trimmed.is_empty() && trimmed != "application/octet-stream" {
            return trimmed.to_string();
        }
    }
    mime_guess::from_path(filename)
        .first_or_octet_stream()
        .to_string()
}

/// Extract the true creation timestamp (EXIF for photos, MP4/MOV mvhd for videos,
/// falling back to client-provided timestamp, then current UTC time).
/// Returns (RFC3339 string, unix timestamp seconds).
pub fn extract_true_created_at(
    path: &Path,
    category: &str,
    client_created_ms: Option<i64>,
) -> (String, i64) {
    if category == "photo" {
        if let Some(dt) = extract_exif_datetime(path) {
            return (dt.to_rfc3339(), dt.timestamp());
        }
    } else if category == "video" {
        if let Some(dt) = extract_mp4_creation_time(path) {
            return (dt.to_rfc3339(), dt.timestamp());
        }
    }

    if let Some(ms) = client_created_ms {
        // Sanity check: between 1990 and 2100
        let secs = if ms > 100_000_000_000 { ms / 1000 } else { ms };
        if (631_152_000..=4_102_444_800).contains(&secs) {
            if let Some(dt) = DateTime::from_timestamp(secs, 0) {
                return (dt.to_rfc3339(), dt.timestamp());
            }
        }
    }

    let now = Utc::now();
    (now.to_rfc3339(), now.timestamp())
}

fn extract_exif_datetime(path: &Path) -> Option<DateTime<Utc>> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let exif_data = Reader::new().read_from_container(&mut reader).ok()?;

    for tag in [Tag::DateTimeOriginal, Tag::DateTimeDigitized, Tag::DateTime] {
        if let Some(field) = exif_data.get_field(tag, In::PRIMARY) {
            let text = field.display_value().to_string();
            let clean = text.trim().trim_matches('"');
            // EXIF formats: "YYYY-MM-DD HH:MM:SS" or "YYYY:MM:DD HH:MM:SS"
            for fmt in ["%Y-%m-%d %H:%M:%S", "%Y:%m:%d %H:%M:%S"] {
                if let Ok(naive) = NaiveDateTime::parse_from_str(clean, fmt) {
                    return Some(Utc.from_utc_datetime(&naive));
                }
            }
        }
    }
    None
}

/// Pure-Rust ISO BMFF (MP4/MOV) `moov -> mvhd` creation_time parser.
fn extract_mp4_creation_time(path: &Path) -> Option<DateTime<Utc>> {
    const EPOCH_1904_OFFSET: i64 = 2_082_844_800;
    let mut file = File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    let mut pos: u64 = 0;

    while pos + 8 <= file_len {
        file.seek(SeekFrom::Start(pos)).ok()?;
        let mut hdr = [0u8; 8];
        if file.read_exact(&mut hdr).is_err() {
            break;
        }
        let mut size = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as u64;
        let box_type = &hdr[4..8];
        let mut header_len = 8u64;

        if size == 1 {
            let mut ext = [0u8; 8];
            file.read_exact(&mut ext).ok()?;
            size = u64::from_be_bytes(ext);
            header_len = 16;
        } else if size == 0 {
            size = file_len - pos;
        }
        if size < header_len {
            break;
        }

        if box_type == b"moov" {
            let moov_end = (pos + size).min(file_len);
            let mut inner = pos + header_len;
            while inner + 8 <= moov_end {
                file.seek(SeekFrom::Start(inner)).ok()?;
                let mut ihdr = [0u8; 8];
                if file.read_exact(&mut ihdr).is_err() {
                    break;
                }
                let isize = u32::from_be_bytes([ihdr[0], ihdr[1], ihdr[2], ihdr[3]]) as u64;
                if isize < 8 {
                    break;
                }
                if &ihdr[4..8] == b"mvhd" {
                    let mut buf = [0u8; 20];
                    if file.read_exact(&mut buf).is_ok() {
                        let version = buf[0];
                        let mac_secs: i64 = if version == 1 {
                            u64::from_be_bytes([
                                buf[4], buf[5], buf[6], buf[7], buf[8], buf[9], buf[10], buf[11],
                            ]) as i64
                        } else {
                            u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]) as i64
                        };
                        let unix_secs = mac_secs - EPOCH_1904_OFFSET;
                        if (631_152_000..=4_102_444_800).contains(&unix_secs) {
                            return DateTime::from_timestamp(unix_secs, 0);
                        }
                    }
                    return None;
                }
                inner += isize;
            }
            return None;
        }
        pos += size;
    }
    None
}
