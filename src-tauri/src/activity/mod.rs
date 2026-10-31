mod branch;
mod extract;
mod recent;

use crate::contract::{AppError, AppResult, RecentFile, WorkspaceRoot};
pub use branch::active_entries;
pub use extract::{extract_file_operation, extract_file_operations};
pub use recent::RecentIndex;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum OperationKind {
    Read,
    Created,
    Edited,
}
impl OperationKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Created => "created",
            Self::Edited => "edited",
        }
    }
}
#[derive(Debug, Clone)]
pub struct FileOperation {
    pub path: PathBuf,
    pub timestamp_ms: i64,
    pub journal_order: u64,
    pub kind: OperationKind,
}
#[derive(Debug, Clone)]
pub struct RecordedFileCall {
    pub tool_name: String,
    pub arguments: Value,
    pub result: Value,
    pub cwd: PathBuf,
    pub timestamp_ms: i64,
    pub journal_order: u64,
}

fn timestamp(value: Option<&Value>) -> Option<i64> {
    let value = value?;
    value.as_i64().or_else(|| {
        value
            .as_str()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|t| t.timestamp_millis())
    })
}
fn recorded_cwd<'a>(entry: &'a Value, message: &'a Value) -> Option<&'a str> {
    message
        .get("cwd")
        .or_else(|| entry.get("cwd"))
        .and_then(Value::as_str)
}

pub fn recent_files(
    entries: &[Value],
    leaf_id: Option<&str>,
    cwd: &Path,
    roots: &[WorkspaceRoot],
) -> AppResult<Vec<RecentFile>> {
    if !cwd.is_absolute() {
        return Err(AppError::new(
            "invalidWorkspace",
            "Recent requires an absolute session working directory",
        ));
    }
    let selected = active_entries(entries, leaf_id)?;
    let orders: HashMap<_, _> = entries
        .iter()
        .enumerate()
        .filter_map(|(index, entry)| {
            entry
                .get("id")
                .and_then(Value::as_str)
                .map(|id| (id, index as u64))
        })
        .collect();
    struct Pending<'a> {
        name: &'a str,
        arguments: &'a Value,
        cwd: PathBuf,
    }
    let mut pending: HashMap<&str, Pending<'_>> = HashMap::new();
    let mut completed = HashSet::new();
    let mut index = RecentIndex::with_roots(roots);
    for entry in selected {
        if entry.get("type").and_then(Value::as_str) != Some("message") {
            continue;
        }
        let Some(message) = entry.get("message") else {
            continue;
        };
        match message.get("role").and_then(Value::as_str) {
            Some("assistant") => {
                if let Some(content) = message.get("content").and_then(Value::as_array) {
                    for call in content {
                        if call.get("type").and_then(Value::as_str) != Some("toolCall") {
                            continue;
                        }
                        if let (Some(id), Some(name), Some(arguments)) = (
                            call.get("id").and_then(Value::as_str),
                            call.get("name").and_then(Value::as_str),
                            call.get("arguments"),
                        ) {
                            let operation_cwd = recorded_cwd(entry, message)
                                .and_then(|path| extract::normalize(Path::new(path), cwd))
                                .unwrap_or_else(|| cwd.to_path_buf());
                            pending.insert(
                                id,
                                Pending {
                                    name,
                                    arguments,
                                    cwd: operation_cwd,
                                },
                            );
                        }
                    }
                }
            }
            Some("toolResult") => {
                let Some(id) = message.get("toolCallId").and_then(Value::as_str) else {
                    continue;
                };
                let Some(call) = pending.remove(id) else {
                    continue;
                };
                if !completed.insert(id) {
                    continue;
                }
                let operation_cwd = message
                    .get("details")
                    .and_then(|d| d.get("cwd"))
                    .and_then(Value::as_str)
                    .or_else(|| recorded_cwd(entry, message))
                    .and_then(|path| extract::normalize(Path::new(path), &call.cwd))
                    .unwrap_or(call.cwd);
                let order = entry
                    .get("id")
                    .and_then(Value::as_str)
                    .and_then(|id| orders.get(id))
                    .copied()
                    .unwrap_or(0);
                let call = extract::BorrowedFileCall {
                    tool_name: call.name,
                    arguments: call.arguments,
                    result: message,
                    cwd: &operation_cwd,
                    timestamp_ms: timestamp(message.get("timestamp"))
                        .or_else(|| timestamp(entry.get("timestamp")))
                        .unwrap_or(0),
                    journal_order: order,
                };
                for operation in extract::extract_borrowed(&call) {
                    index.apply(operation);
                }
            }
            _ => {}
        }
    }
    Ok(index.rows())
}

#[cfg(test)]
mod tests;
