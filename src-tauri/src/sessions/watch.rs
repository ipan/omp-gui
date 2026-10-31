use super::{
    catalog,
    roots::{self, ResolvedRoots},
};
use crate::contract::{AppError, AppResult, ProfileSelection};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

pub struct CatalogWatcher {
    stopped: Arc<AtomicBool>,
}

fn desired_paths(roots: &ResolvedRoots) -> HashMap<PathBuf, RecursiveMode> {
    let mut targets = roots
        .session_roots
        .iter()
        .map(|p| (p.clone(), true))
        .collect::<Vec<_>>();
    targets.push((roots.registry.clone(), false));
    targets.extend(
        catalog::registry_paths(&roots.registry)
            .into_iter()
            .filter_map(|p| p.parent().map(|p| (p.to_path_buf(), false))),
    );
    let mut paths = HashMap::new();
    for (mut path, recursive) in targets {
        let existed = path.is_dir();
        while !path.is_dir() {
            if !path.pop() {
                break;
            }
        }
        if path.is_dir() {
            let mode = if existed && recursive {
                RecursiveMode::Recursive
            } else {
                RecursiveMode::NonRecursive
            };
            paths
                .entry(path)
                .and_modify(|current| {
                    if mode == RecursiveMode::Recursive {
                        *current = mode;
                    }
                })
                .or_insert(mode);
        }
    }
    paths
}
fn update_watches(
    watcher: &mut RecommendedWatcher,
    watched: &mut HashMap<PathBuf, RecursiveMode>,
    roots: &ResolvedRoots,
) -> AppResult<()> {
    let desired = desired_paths(roots);
    for (path, mode) in &desired {
        if watched.get(path) == Some(mode) {
            continue;
        }
        if watched.contains_key(path) {
            let _ = watcher.unwatch(path);
        }
        watcher
            .watch(path, *mode)
            .map_err(|e| AppError::new("watchUnavailable", e.to_string()))?;
    }
    for path in watched.keys().filter(|path| !desired.contains_key(*path)) {
        let _ = watcher.unwatch(path);
    }
    *watched = desired;
    Ok(())
}
impl CatalogWatcher {
    pub fn start(
        profile: ProfileSelection,
        changed: Arc<dyn Fn() + Send + Sync>,
    ) -> AppResult<Self> {
        let roots = roots::current(&profile)?;
        let (tx, rx) = mpsc::sync_channel(1);
        let mut watcher =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                // Ignore access/read notifications: catalog reads must not invalidate themselves.
                if !event
                    .as_ref()
                    .is_ok_and(|e| matches!(e.kind, notify::EventKind::Access(_)))
                {
                    let _ = tx.try_send(());
                }
            })
            .map_err(|e| AppError::new("watchUnavailable", e.to_string()))?;
        let mut watched = HashMap::new();
        update_watches(&mut watcher, &mut watched, &roots)?;
        let stopped = Arc::new(AtomicBool::new(false));
        let stop = stopped.clone();
        std::thread::Builder::new()
            .name("omp-catalog-watch".into())
            .spawn(move || {
                while !stop.load(Ordering::Acquire) {
                    match rx.recv_timeout(Duration::from_millis(100)) {
                        Err(mpsc::RecvTimeoutError::Timeout) => continue,
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Ok(()) => {}
                    }
                    let first = Instant::now();
                    while first.elapsed() < Duration::from_secs(1) && !stop.load(Ordering::Acquire)
                    {
                        if rx.recv_timeout(Duration::from_millis(150)).is_err() {
                            break;
                        }
                    }
                    if stop.load(Ordering::Acquire) {
                        break;
                    }
                    catalog::invalidate();
                    // Root creation and new custom registry markers change the watch set.
                    let _ = update_watches(&mut watcher, &mut watched, &roots);
                    changed();
                }
            })
            .map_err(|e| AppError::new("watchUnavailable", e.to_string()))?;
        Ok(Self { stopped })
    }
}
impl Drop for CatalogWatcher {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
    }
}
