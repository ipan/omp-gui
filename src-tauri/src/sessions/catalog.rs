use super::{
    metadata::read_metadata,
    roots::{ResolvedRoots, absolute},
};
use crate::contract::{AppResult, SessionInfo};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone, PartialEq, Eq)]
struct Identity {
    size: u64,
    modified: Option<SystemTime>,
    changed: Option<SystemTime>,
    file_id: u64,
    device: u64,
}
fn identity(stat: &fs::Metadata) -> Identity {
    #[cfg(unix)]
    let (file_id, device, changed) = {
        use std::os::unix::fs::MetadataExt;
        (
            stat.ino(),
            stat.dev(),
            Some(
                UNIX_EPOCH
                    + std::time::Duration::new(
                        stat.ctime().max(0) as u64,
                        stat.ctime_nsec().max(0) as u32,
                    ),
            ),
        )
    };
    #[cfg(not(unix))]
    let (file_id, device, changed) = (0, 0, stat.created().ok());
    Identity {
        size: stat.len(),
        modified: stat.modified().ok(),
        changed,
        file_id,
        device,
    }
}
static CACHE: LazyLock<Mutex<HashMap<PathBuf, (Identity, SessionInfo)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
pub(crate) fn invalidate() {
    if let Ok(mut cache) = CACHE.lock() {
        cache.clear();
    }
}
fn problem_row(path: &Path, message: String) -> SessionInfo {
    SessionInfo {
        path: path.to_string_lossy().into_owned(),
        id: String::new(),
        cwd: String::new(),
        title: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        modified_ms: 0,
        status: None,
        additional_directories: vec![],
        problem: Some(message),
    }
}

fn cached_metadata(path: &Path) -> SessionInfo {
    let stat = match fs::metadata(path) {
        Ok(s) => s,
        Err(e) => return problem_row(path, format!("Session unavailable: {e}")),
    };
    let key = identity(&stat);
    let cache = &*CACHE;
    if let Ok(cache) = cache.lock() {
        if let Some((previous, row)) = cache.get(path) {
            if previous == &key {
                return row.clone();
            }
        }
    }
    let row = read_metadata(path).unwrap_or_else(|e| problem_row(path, e.message));
    if let Ok(mut cache) = cache.lock() {
        if cache.len() >= 4096 {
            cache.clear();
        }
        cache.insert(path.into(), (key, row.clone()));
    }
    row
}

fn parent_journal(directory: &Path) -> PathBuf {
    let mut name = directory.as_os_str().to_os_string();
    name.push(".jsonl");
    PathBuf::from(name)
}

fn child_journal(path: &Path) -> bool {
    if path
        .file_name()
        .is_some_and(|n| n.to_string_lossy().starts_with("__advisor"))
    {
        return true;
    }
    // Subagents live beneath a directory named after their parent journal stem.
    // parentSession on a normal top-level fork is deliberately NOT a child test.
    let mut parent = path.parent();
    while let Some(dir) = parent {
        if parent_journal(dir).is_file() {
            return true;
        }
        parent = dir.parent();
    }
    false
}

pub(crate) fn scan_paths(paths: &[PathBuf], unavailable: &[(PathBuf, String)]) -> Vec<SessionInfo> {
    let mut seen = HashSet::new();
    let mut rows = Vec::new();
    for path in paths {
        if child_journal(path) {
            continue;
        }
        let path = fs::canonicalize(path)
            .or_else(|_| absolute(path).map_err(|e| std::io::Error::other(e.message)));
        if let Ok(path) = path {
            if !child_journal(&path) && seen.insert(path.clone()) {
                rows.push(cached_metadata(&path));
            }
        }
    }
    for (path, problem) in unavailable {
        rows.push(problem_row(path, problem.clone()));
    }
    rows.sort_by(|a, b| {
        b.modified_ms
            .cmp(&a.modified_ms)
            .then_with(|| a.path.cmp(&b.path))
    });
    rows
}

pub(crate) fn registry_paths(registry: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(registry) else {
        return vec![];
    };
    entries
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|entry| {
            let mut bytes = Vec::new();
            fs::File::open(entry.path())
                .ok()?
                .take(16_385)
                .read_to_end(&mut bytes)
                .ok()?;
            if bytes.len() > 16_384 {
                return None;
            }
            let value = String::from_utf8(bytes).ok()?;
            let path = PathBuf::from(value.trim());
            path.is_absolute().then_some(path)
        })
        .collect()
}

pub(crate) fn list_resolved(roots: &ResolvedRoots) -> AppResult<Vec<SessionInfo>> {
    let mut paths = Vec::new();
    let mut unavailable = Vec::new();
    for root in &roots.session_roots {
        let entries = match fs::read_dir(root) {
            Ok(entries) => entries,
            Err(e) => {
                unavailable.push((root.clone(), format!("Session root unavailable: {e}")));
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(e) => {
                    unavailable.push((root.clone(), format!("Session bucket unavailable: {e}")));
                    continue;
                }
            };
            let path = entry.path();
            if path.extension().is_some_and(|x| x == "jsonl") {
                paths.push(path);
                continue;
            }
            if !entry.file_type().is_ok_and(|t| t.is_dir()) || parent_journal(&path).is_file() {
                continue;
            }
            match fs::read_dir(&path) {
                Ok(files) => paths.extend(
                    files
                        .filter_map(Result::ok)
                        .map(|e| e.path())
                        .filter(|p| p.extension().is_some_and(|x| x == "jsonl")),
                ),
                Err(e) => unavailable.push((path, format!("Session bucket unavailable: {e}"))),
            }
        }
    }
    paths.extend(registry_paths(&roots.registry));
    Ok(scan_paths(&paths, &unavailable))
}
