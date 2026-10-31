use super::access::Root;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::sync::{
    Arc,
    mpsc::{RecvTimeoutError, sync_channel},
};
use std::time::Duration;

pub(super) fn start(
    roots: &[Root],
    callback: Arc<dyn Fn() + Send + Sync>,
) -> notify::Result<RecommendedWatcher> {
    let (sender, receiver) = sync_channel(1);
    std::thread::spawn(move || {
        while receiver.recv().is_ok() {
            loop {
                match receiver.recv_timeout(Duration::from_millis(100)) {
                    Ok(()) => continue,
                    Err(RecvTimeoutError::Timeout) => {
                        callback();
                        break;
                    }
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
        }
    });
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(event) = event {
            if !matches!(event.kind, notify::EventKind::Access(_)) {
                let _ = sender.try_send(());
            }
        }
    })?;
    for root in roots {
        let mut path = root.path.as_path();
        while !path.exists() {
            if let Some(parent) = path.parent() {
                path = parent;
            } else {
                break;
            }
        }
        watcher.watch(
            path,
            if root.info.available {
                RecursiveMode::Recursive
            } else {
                RecursiveMode::NonRecursive
            },
        )?;
    }
    Ok(watcher)
}
