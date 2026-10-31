use crate::contract::{AppError, AppResult, SessionInfo};
use serde_json::Value;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    time::UNIX_EPOCH,
};

const PREFIX_BYTES: u64 = 65_536;
const TAIL_BYTES: u64 = 32_768;

// Only newline-terminated records are authoritative while another process appends.
fn complete_records(bytes: &[u8], skip_first: bool) -> Vec<Result<Value, serde_json::Error>> {
    let start = if skip_first {
        bytes
            .iter()
            .position(|b| *b == b'\n')
            .map(|n| n + 1)
            .unwrap_or(bytes.len())
    } else {
        0
    };
    let end = bytes
        .iter()
        .rposition(|b| *b == b'\n')
        .map(|n| n + 1)
        .unwrap_or(start);
    bytes[start..end.max(start)]
        .split(|b| *b == b'\n')
        .filter(|line| line.iter().any(|b| !b.is_ascii_whitespace()))
        .map(serde_json::from_slice)
        .collect()
}

pub fn read_metadata(path: &Path) -> AppResult<SessionInfo> {
    let mut file = File::open(path)?;
    let stat = file.metadata()?;
    if !stat.is_file() {
        return Err(AppError::new(
            "invalidSession",
            "Session journal is not a regular file",
        ));
    }
    let mut prefix = Vec::new();
    (&mut file).take(PREFIX_BYTES).read_to_end(&mut prefix)?;
    let records = complete_records(&prefix, false);
    let first = records
        .first()
        .ok_or_else(|| AppError::new("invalidSession", "No complete session metadata record"))?
        .as_ref()
        .map_err(|_| AppError::new("invalidSession", "Malformed session metadata record"))?;
    let slot = first.get("type").and_then(Value::as_str) == Some("title");
    if slot
        && (first.get("v").and_then(Value::as_u64) != Some(1)
            || !first.get("title").is_some_and(Value::is_string))
    {
        return Err(AppError::new(
            "invalidSession",
            "Malformed session title slot",
        ));
    }
    let header = if slot {
        records
            .get(1)
            .ok_or_else(|| AppError::new("invalidSession", "Missing complete session header"))?
            .as_ref()
            .map_err(|_| AppError::new("invalidSession", "Malformed session header"))?
    } else {
        first
    };
    if header.get("type").and_then(Value::as_str) != Some("session") {
        return Err(AppError::new("invalidSession", "Expected session header"));
    }
    let id = header
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::new("invalidSession", "Session header has no identity"))?;
    let cwd = header.get("cwd").and_then(Value::as_str).unwrap_or("");
    let raw_title = if slot {
        first.get("title")
    } else {
        header.get("title")
    }
    .and_then(Value::as_str)
    .unwrap_or("")
    .trim();
    let prompt = records
        .iter()
        .filter_map(|r| r.as_ref().ok())
        .find_map(|entry| {
            let message = entry.get("message")?;
            if message.get("role").and_then(Value::as_str) != Some("user") {
                return None;
            }
            let content = message.get("content")?;
            if let Some(s) = content.as_str() {
                return Some(s.to_owned());
            }
            content
                .as_array()?
                .iter()
                .filter_map(|b| {
                    (b.get("type").and_then(Value::as_str) == Some("text"))
                        .then(|| b.get("text").and_then(Value::as_str))
                        .flatten()
                })
                .find(|s| !s.trim().is_empty())
                .map(str::to_owned)
        });
    let title = if !raw_title.is_empty() {
        raw_title.to_owned()
    } else if let Some(prompt) = prompt {
        prompt
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(200)
            .collect()
    } else {
        format!(
            "Session {}",
            header
                .get("timestamp")
                .and_then(Value::as_str)
                .unwrap_or("(untitled)")
        )
    };
    let start = stat.len().saturating_sub(TAIL_BYTES);
    let tail = if start == 0 && stat.len() <= PREFIX_BYTES {
        prefix
    } else {
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = Vec::new();
        (&mut file).take(TAIL_BYTES).read_to_end(&mut bytes)?;
        bytes
    };
    let tail_records = complete_records(&tail, start > 0);
    let status = tail_records
        .iter()
        .rev()
        .filter_map(|r| r.as_ref().ok())
        .find_map(|entry| {
            if entry.get("type").and_then(Value::as_str) != Some("message") {
                return None;
            }
            let message = entry.get("message")?;
            match message.get("role").and_then(Value::as_str)? {
                "user" => Some("pending"),
                "toolResult" => Some("interrupted"),
                "assistant" => Some(match message.get("stopReason").and_then(Value::as_str) {
                    Some("error") => "error",
                    Some("aborted") => "aborted",
                    Some("length") => "interrupted",
                    _ if message
                        .get("content")
                        .and_then(Value::as_array)
                        .is_some_and(|c| {
                            c.iter()
                                .any(|b| b.get("type").and_then(Value::as_str) == Some("toolCall"))
                        }) =>
                    {
                        "interrupted"
                    }
                    _ => "complete",
                }),
                _ => None,
            }
        })
        .unwrap_or("unknown");
    let additional_directories = header
        .get("additionalDirectories")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let problem = if cwd.is_empty() || !Path::new(cwd).is_absolute() {
        Some("Session has no absolute recorded working directory".into())
    } else if !Path::new(cwd).is_dir() {
        Some("Recorded working directory is unavailable".into())
    } else if records
        .iter()
        .chain(tail_records.iter())
        .any(Result::is_err)
    {
        Some("Malformed complete JSONL records in inspected metadata windows".into())
    } else {
        None
    };
    Ok(SessionInfo {
        path: super::roots::absolute(path)?.to_string_lossy().into_owned(),
        id: id.into(),
        cwd: cwd.into(),
        title,
        modified_ms: stat
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
            .unwrap_or(0),
        status: Some(status.into()),
        additional_directories,
        problem,
    })
}
