pub(crate) mod access;
mod external;
mod watch;
use crate::{
    contract::{AppError, AppResult, FileMetadata, FileRef, PreviewInfo, TreeEntry, WorkspaceRoot},
    preview::{PreviewHandle, resources},
};
use access::{Root, io_error, relative_path};
use std::{
    collections::HashMap,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

#[derive(Default)]
pub struct FileService {
    generation: u64,
    roots: Vec<Root>,
    previews: HashMap<String, PreviewHandle>,
    callback: Option<Arc<dyn Fn() + Send + Sync>>,
    watcher: Option<notify::RecommendedWatcher>,
    external_cache: Mutex<Option<external::DocumentCache>>,
}
impl FileService {
    fn current(&self, generation: u64) -> AppResult<()> {
        if self.generation != generation || generation == 0 {
            return Err(AppError::new(
                "staleGeneration",
                "The selected session has changed",
            ));
        }
        Ok(())
    }
    fn root(&self, id: &str) -> AppResult<&Root> {
        self.roots
            .iter()
            .find(|root| root.info.id == id)
            .ok_or_else(|| {
                AppError::new(
                    "permissionRequired",
                    "This path has not been granted to the selected session",
                )
            })
    }
    pub fn reset(&mut self, generation: u64, paths: Vec<PathBuf>) -> AppResult<Vec<WorkspaceRoot>> {
        self.watcher = None;
        self.previews.clear();
        self.roots.clear();
        self.generation = generation;
        for path in paths {
            let root = Root::new(&path, false)?;
            if !self.roots.iter().any(|existing| existing.path == root.path) {
                self.roots.push(root);
            }
        }
        self.refresh_watch();
        self.roots(generation)
    }
    pub fn roots(&self, generation: u64) -> AppResult<Vec<WorkspaceRoot>> {
        self.current(generation)?;
        Ok(self.roots.iter().map(|root| root.info.clone()).collect())
    }
    pub fn grant_root(&mut self, generation: u64, path: &Path) -> AppResult<WorkspaceRoot> {
        self.current(generation)?;
        let root = Root::new(path, true)?;
        if let Some(existing) = self
            .roots
            .iter()
            .find(|existing| existing.path == root.path && existing.info.available)
        {
            return Ok(existing.info.clone());
        }
        let info = root.info.clone();
        self.roots.retain(|old| old.path != root.path);
        self.roots.push(root);
        self.refresh_watch();
        if let Some(callback) = &self.callback {
            callback();
        }
        Ok(info)
    }
    pub fn list_directory(
        &self,
        generation: u64,
        directory: &FileRef,
    ) -> AppResult<Vec<TreeEntry>> {
        self.current(generation)?;
        let root = self.root(&directory.root_id)?;
        let path = relative_path(&directory.relative_path)?;
        let opened = root
            .dir()?
            .open_dir(if path.as_os_str().is_empty() {
                Path::new(".")
            } else {
                &path
            })
            .map_err(io_error)?;
        let mut entries = Vec::new();
        for entry in opened.entries().map_err(io_error)? {
            let entry = entry.map_err(io_error)?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| AppError::new("unsupportedPath", "A filename is not valid UTF-8"))?;
            let kind = entry.file_type().map_err(io_error)?;
            let kind = if kind.is_dir() {
                "directory"
            } else if kind.is_symlink() {
                "symlink"
            } else if kind.is_file() {
                "file"
            } else {
                continue;
            };
            entries.push(TreeEntry {
                file: FileRef {
                    root_id: directory.root_id.clone(),
                    relative_path: path.join(&name).to_string_lossy().into_owned(),
                },
                name,
                kind: kind.into(),
            });
        }
        entries.sort_by(|a, b| {
            (a.kind != "directory")
                .cmp(&(b.kind != "directory"))
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(entries)
    }
    pub fn resolve_file(&self, generation: u64, path: &Path) -> AppResult<FileRef> {
        self.current(generation)?;
        if !path.is_absolute() {
            return Err(AppError::new(
                "invalidPath",
                "Expected an absolute file path",
            ));
        }
        // Lexical association is not authorization: the capability open below enforces containment.
        for root in &self.roots {
            if let Ok(relative) = path.strip_prefix(&root.path) {
                let file = FileRef {
                    root_id: root.info.id.clone(),
                    relative_path: relative.to_string_lossy().into_owned(),
                };
                root.open(&file)?;
                return Ok(file);
            }
        }
        Err(AppError::new(
            "permissionRequired",
            "Choose Grant access to explicitly add this file's folder",
        ))
    }
    pub fn file_metadata(&self, generation: u64, file: &FileRef) -> AppResult<FileMetadata> {
        self.current(generation)?;
        let opened = self.root(&file.root_id)?.open(file)?;
        let metadata = opened.metadata().map_err(io_error)?;
        let name = relative_path(&file.relative_path)?
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| AppError::new("unsupportedPath", "A filename is not valid UTF-8"))?
            .to_owned();
        let modified_ms = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(cap_std::time::SystemClock::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
            .unwrap_or(0);
        Ok(FileMetadata { name, size: metadata.len(), modified_ms })
    }

    pub fn open_preview(&mut self, generation: u64, file: &FileRef) -> AppResult<PreviewInfo> {
        self.current(generation)?;
        let opened = self.root(&file.root_id)?.open(file)?;
        let preview = PreviewHandle::open(opened, file.clone())?;
        let info = preview.info.clone();
        self.previews.insert(info.id.clone(), preview);
        Ok(info)
    }
    pub fn read_preview_chunk(
        &mut self,
        preview_id: &str,
        offset: u64,
        length: usize,
    ) -> AppResult<Vec<u8>> {
        self.previews
            .get_mut(preview_id)
            .ok_or_else(|| {
                AppError::new(
                    "stalePreview",
                    "This preview is closed or belongs to an earlier session",
                )
            })?
            .read(offset, length)
    }
    pub fn close_preview(&mut self, preview_id: &str) -> AppResult<()> {
        self.previews.remove(preview_id);
        Ok(())
    }
    pub fn open_external(&self, generation: u64, file: &FileRef) -> AppResult<()> {
        self.current(generation)?;
        let source = self.root(&file.root_id)?.open(file)?;
        let path = {
            let mut cache = self.external_cache.lock().map_err(|_| {
                AppError::new(
                    "cacheUnavailable",
                    "The read-only document cache is unavailable",
                )
            })?;
            if cache.is_none() {
                let base = dirs::cache_dir().ok_or_else(|| {
                    AppError::new(
                        "cacheUnavailable",
                        "The operating system did not provide a document cache location",
                    )
                })?;
                *cache = Some(external::DocumentCache::new(&base)?);
            }
            cache
                .as_mut()
                .ok_or_else(|| {
                    AppError::new(
                        "cacheUnavailable",
                        "The read-only document cache is unavailable",
                    )
                })?
                .snapshot(source, &file.relative_path)?
        };
        #[cfg(target_os = "macos")]
        let status = std::process::Command::new("/usr/bin/open")
            .arg("--")
            .arg(&path)
            .status()
            .map_err(io_error)?;
        #[cfg(target_os = "windows")]
        let status = std::process::Command::new("explorer.exe")
            .arg(&path)
            .status()
            .map_err(io_error)?;
        #[cfg(all(unix, not(target_os = "macos")))]
        let status = std::process::Command::new("xdg-open")
            .arg(&path)
            .status()
            .map_err(io_error)?;
        if !status.success() {
            return Err(AppError::new(
                "externalOpen",
                "The operating system could not open this read-only document copy",
            ));
        }
        Ok(())
    }
    pub fn serve_asset(&self, uri: &str) -> AppResult<(Vec<u8>, String)> {
        let (id, relative) = resources::asset_request(uri)?;
        let preview = self
            .previews
            .get(&id)
            .ok_or_else(|| AppError::new("stalePreview", "Preview asset permission has expired"))?;
        if preview.info.asset_base.is_none() {
            return Err(AppError::new(
                "permissionDenied",
                "This preview cannot request assets",
            ));
        }
        let mime = resources::image_mime(&relative)?;
        let parent = Path::new(&preview.file_ref.relative_path)
            .parent()
            .unwrap_or(Path::new(""));
        let relative = resources::resolve_asset(parent, &relative)?;
        let file_ref = FileRef {
            root_id: preview.file_ref.root_id.clone(),
            relative_path: relative.to_string_lossy().into_owned(),
        };
        let mut file = self.root(&file_ref.root_id)?.open(&file_ref)?;
        let size = file.metadata().map_err(io_error)?.len();
        if size > 16 * 1024 * 1024 {
            return Err(AppError::new(
                "tooLarge",
                "Local image exceeds the 16 MiB resource limit",
            ));
        }
        let mut bytes = Vec::with_capacity(size as usize);
        file.by_ref()
            .take(16 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(io_error)?;
        if bytes.len() as u64 != size {
            return Err(AppError::new("fileChanged", "Image changed while reading"));
        }
        Ok((bytes, mime.into()))
    }
    pub fn set_change_callback(&mut self, callback: Arc<dyn Fn() + Send + Sync>) {
        self.callback = Some(callback);
        self.refresh_watch();
    }
    fn refresh_watch(&mut self) {
        self.watcher = None;
        if let Some(callback) = &self.callback {
            self.watcher = watch::start(&self.roots, callback.clone()).ok();
        }
    }
}
