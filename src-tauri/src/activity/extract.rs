use super::{FileOperation, OperationKind, RecordedFileCall};
use serde_json::Value;
use std::path::{Component, Path, PathBuf};

pub(crate) struct BorrowedFileCall<'a> {
    pub tool_name: &'a str,
    pub arguments: &'a Value,
    pub result: &'a Value,
    pub cwd: &'a Path,
    pub timestamp_ms: i64,
    pub journal_order: u64,
}

pub(crate) fn normalize(path: &Path, cwd: &Path) -> Option<PathBuf> {
    if !cwd.is_absolute() && !path.is_absolute() {
        return None;
    }
    let combined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        cwd.join(path)
    };
    let mut normalized = PathBuf::new();
    for component in combined.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    Some(std::fs::canonicalize(&normalized).unwrap_or(normalized))
}

fn local_target(path: &str) -> bool {
    if path.trim().is_empty() || path.contains('\0') {
        return false;
    }
    if path.contains("://") {
        return false;
    }
    // A relative read path can end with an inline selector. It is not itself a URI;
    // only the result's resolvedPath will become the operation target.
    if let Some((scheme, suffix)) = path.split_once(':') {
        let selector = suffix.starts_with(|c: char| c.is_ascii_digit() || c == '-')
            || matches!(suffix.split(':').next(), Some("raw" | "img" | "conflicts"));
        let windows_drive =
            cfg!(windows) && scheme.len() == 1 && scheme.as_bytes()[0].is_ascii_alphabetic();
        if !selector
            && !windows_drive
            && !scheme.is_empty()
            && scheme.as_bytes()[0].is_ascii_alphabetic()
            && scheme
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
        {
            return false;
        }
    }
    true
}
fn simple_argument(path: &str) -> bool {
    local_target(path) && !path.contains([':', '?', ';', '\n'])
}
fn operation(
    call: &BorrowedFileCall<'_>,
    path: &str,
    kind: OperationKind,
) -> Option<FileOperation> {
    if !local_target(path) {
        return None;
    }
    let path = normalize(Path::new(path), &call.cwd)?;
    if std::fs::metadata(&path).is_ok_and(|metadata| !metadata.is_file()) {
        return None;
    }
    Some(FileOperation {
        path,
        kind,
        timestamp_ms: call.timestamp_ms,
        journal_order: call.journal_order,
    })
}

pub fn extract_file_operation(call: &RecordedFileCall) -> Option<FileOperation> {
    extract_file_operations(call).into_iter().next()
}

pub fn extract_file_operations(call: &RecordedFileCall) -> Vec<FileOperation> {
    extract_borrowed(&BorrowedFileCall {
        tool_name: &call.tool_name,
        arguments: &call.arguments,
        result: &call.result,
        cwd: &call.cwd,
        timestamp_ms: call.timestamp_ms,
        journal_order: call.journal_order,
    })
}

pub(crate) fn extract_borrowed(call: &BorrowedFileCall<'_>) -> Vec<FileOperation> {
    if call.result.get("isError").and_then(Value::as_bool) != Some(false) {
        return vec![];
    }
    let argument = call.arguments.get("path").and_then(Value::as_str);
    if argument.is_some_and(|p| !local_target(p)) {
        return vec![];
    }
    let details = &call.result["details"];
    if details.get("isDirectory").and_then(Value::as_bool) == Some(true) {
        return vec![];
    }
    match call.tool_name {
        "read" | "write" => {
            // resolvedPath is the pinned read/write result's canonical target, including selectors and suffix resolution.
            let path = details
                .get("resolvedPath")
                .and_then(Value::as_str)
                .or_else(|| {
                    let source = &details["meta"]["source"];
                    (source["type"].as_str() == Some("path"))
                        .then(|| source["value"].as_str())
                        .flatten()
                })
                .or_else(|| {
                    if call.tool_name == "write" {
                        argument.filter(|p| simple_argument(p))
                    } else {
                        None
                    }
                });
            let kind = if call.tool_name == "read" {
                OperationKind::Read
            } else {
                OperationKind::Edited
            };
            path.and_then(|p| operation(call, p, kind))
                .into_iter()
                .collect()
        }
        "edit" => {
            let files = details.get("perFileResults").and_then(Value::as_array);
            let mut rows = Vec::new();
            let single = std::slice::from_ref(details);
            for file in files.map(Vec::as_slice).unwrap_or(single) {
                if file.get("isError").and_then(Value::as_bool) == Some(true)
                    || file.get("errorKind").is_some()
                    || file.get("errorText").is_some()
                {
                    continue;
                }
                let op = file.get("op").and_then(Value::as_str);
                let kind = match op {
                    Some("create") => OperationKind::Created,
                    Some("update" | "delete" | "move") => OperationKind::Edited,
                    _ if file
                        .get("diff")
                        .and_then(Value::as_str)
                        .is_some_and(|d| !d.is_empty()) =>
                    {
                        OperationKind::Edited
                    }
                    _ => continue,
                };
                let path = file
                    .get("path")
                    .and_then(Value::as_str)
                    .or_else(|| argument.filter(|p| simple_argument(p)));
                if let Some(row) = path.and_then(|p| operation(call, p, kind)) {
                    rows.push(row);
                }
                if let Some(source) = file.get("sourcePath").and_then(Value::as_str) {
                    if let Some(row) = operation(call, source, OperationKind::Edited) {
                        rows.push(row);
                    }
                }
            }
            rows
        }
        // Shell commands, search listings, eval and prose are not evidence of a file operation.
        _ => vec![],
    }
}
