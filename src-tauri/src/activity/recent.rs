use super::{FileOperation, OperationKind, extract::normalize};
use crate::contract::{RecentFile, WorkspaceRoot};
use std::{
    collections::{BTreeSet, HashMap},
    path::{Path, PathBuf},
};

struct Row {
    timestamp: i64,
    order: u64,
    kinds: BTreeSet<OperationKind>,
}
#[derive(Default)]
pub struct RecentIndex {
    rows: HashMap<PathBuf, Row>,
    roots: Vec<PathBuf>,
}
impl RecentIndex {
    pub fn with_roots(roots: &[WorkspaceRoot]) -> Self {
        Self {
            rows: HashMap::new(),
            roots: roots
                .iter()
                .filter(|root| root.available)
                .filter_map(|root| normalize(Path::new(&root.path), Path::new("/")))
                .collect(),
        }
    }
    pub fn rebuild(&mut self, operations: impl IntoIterator<Item = FileOperation>) {
        self.rows.clear();
        for operation in operations {
            self.apply(operation);
        }
    }
    pub fn apply(&mut self, operation: FileOperation) {
        if !operation.path.is_absolute() {
            return;
        }
        let Some(path) = normalize(&operation.path, Path::new("/")) else {
            return;
        };
        if std::fs::metadata(&path).is_ok_and(|stat| !stat.is_file()) {
            return;
        }
        let row = self.rows.entry(path).or_insert_with(|| Row {
            timestamp: operation.timestamp_ms,
            order: operation.journal_order,
            kinds: BTreeSet::new(),
        });
        if (operation.timestamp_ms, operation.journal_order) > (row.timestamp, row.order) {
            row.timestamp = operation.timestamp_ms;
            row.order = operation.journal_order;
        }
        row.kinds.insert(operation.kind);
    }
    pub fn rows(&self) -> Vec<RecentFile> {
        let mut rows: Vec<_> = self
            .rows
            .iter()
            .map(|(path, row)| {
                let status = match std::fs::metadata(path) {
                    Err(error)
                        if matches!(
                            error.kind(),
                            std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                        ) =>
                    {
                        "missing"
                    }
                    Ok(stat)
                        if stat.is_file()
                            && self.roots.iter().any(|root| path.starts_with(root)) =>
                    {
                        "available"
                    }
                    _ => "permissionRequired",
                };
                RecentFile {
                    path: path.to_string_lossy().into_owned(),
                    latest_time: row.timestamp,
                    order: row.order,
                    operations: row
                        .kinds
                        .iter()
                        .map(|kind| kind.as_str().to_owned())
                        .collect(),
                    status: status.into(),
                }
            })
            .collect();
        rows.sort_by(|a, b| {
            b.latest_time
                .cmp(&a.latest_time)
                .then_with(|| b.order.cmp(&a.order))
                .then_with(|| a.path.cmp(&b.path))
        });
        rows
    }
}
