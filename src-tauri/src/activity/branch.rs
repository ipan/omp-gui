use crate::contract::{AppError, AppResult};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub fn active_entries<'a>(
    entries: &'a [Value],
    leaf_id: Option<&str>,
) -> AppResult<Vec<&'a Value>> {
    let Some(mut id) = leaf_id else {
        return Ok(vec![]);
    };
    let mut by_id = HashMap::new();
    for entry in entries {
        if let Some(id) = entry.get("id").and_then(Value::as_str) {
            if by_id.insert(id, entry).is_some() {
                return Err(AppError::new(
                    "invalidHistory",
                    "Duplicate journal entry identity",
                ));
            }
        }
    }
    let mut visited = HashSet::new();
    let mut selected = Vec::new();
    loop {
        if !visited.insert(id) {
            return Err(AppError::new(
                "invalidHistory",
                "Session branch contains a cycle",
            ));
        }
        let entry = *by_id.get(id).ok_or_else(|| AppError::new("incompleteHistory","Selected branch has missing journal entries; Recent cannot be reconstructed completely"))?;
        selected.push(entry);
        match entry.get("parentId") {
            None | Some(Value::Null) => break,
            Some(Value::String(parent)) => id = parent,
            Some(_) => {
                return Err(AppError::new(
                    "invalidHistory",
                    "Invalid journal parent identity",
                ));
            }
        }
    }
    selected.reverse();
    Ok(selected)
}
