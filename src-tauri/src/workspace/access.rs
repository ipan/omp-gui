use crate::contract::{AppError, AppResult, FileRef, WorkspaceRoot};
#[cfg(unix)]
use cap_std::fs::OpenOptionsExt;
use cap_std::{
    ambient_authority,
    fs::{Dir, File},
};
use std::path::{Component, Path, PathBuf};

pub(super) struct Root {
    pub info: WorkspaceRoot,
    pub directory: Option<Dir>,
    pub path: PathBuf,
}

pub(crate) fn io_error(error: std::io::Error) -> AppError {
    let code = match error.kind() {
        std::io::ErrorKind::NotFound => "missing",
        std::io::ErrorKind::PermissionDenied => "permissionDenied",
        _ => "fileAccess",
    };
    AppError::new(code, error.to_string())
}

pub(super) fn relative_path(value: &str) -> AppResult<PathBuf> {
    let path = Path::new(value);
    if path
        .components()
        .any(|part| !matches!(part, Component::Normal(_) | Component::CurDir))
        || value.contains('\\')
        || value.contains('\0')
    {
        return Err(AppError::new(
            "permissionDenied",
            "Only paths within the granted workspace are permitted",
        ));
    }
    Ok(path.to_path_buf())
}

impl Root {
    pub fn new(path: &Path, require_available: bool) -> AppResult<Self> {
        if !path.is_absolute() {
            return Err(AppError::new(
                "invalidPath",
                "Workspace roots must be absolute",
            ));
        }
        let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let directory = match Dir::open_ambient_dir(&canonical, ambient_authority()) {
            Ok(dir) => Some(dir),
            Err(error) if require_available => return Err(io_error(error)),
            Err(_) => None,
        };
        Ok(Self {
            info: WorkspaceRoot {
                id: uuid::Uuid::new_v4().to_string(),
                path: canonical.to_string_lossy().into_owned(),
                available: directory.is_some(),
            },
            directory,
            path: canonical,
        })
    }
    pub fn dir(&self) -> AppResult<&Dir> {
        self.directory.as_ref().ok_or_else(|| {
            AppError::new(
                "unavailable",
                "Workspace root is missing or permission is denied",
            )
        })
    }
    pub fn open(&self, file: &FileRef) -> AppResult<File> {
        let relative = relative_path(&file.relative_path)?;
        let mut options = cap_std::fs::OpenOptions::new();
        options.read(true);
        // A FIFO swapped into the path must not block before metadata rejects it.
        #[cfg(unix)]
        options.custom_flags(libc::O_NONBLOCK);
        let directory = self.dir()?;
        let opened = match directory.open_with(&relative, &options) {
            Ok(opened) => opened,
            Err(original) => {
                // cap-std deliberately rejects absolute symlink targets. Translate only
                // an in-grant target, then perform the actual open through the capability
                // again: a symlink swap can never turn this into an ambient file read.
                let target = std::fs::canonicalize(self.path.join(&relative))
                    .map_err(|_| io_error(original))?;
                let scoped = target.strip_prefix(&self.path).map_err(|_| {
                    AppError::new(
                        "permissionDenied",
                        "Symlink target leaves its granted workspace",
                    )
                })?;
                directory.open_with(scoped, &options).map_err(io_error)?
            }
        };
        if !opened.metadata().map_err(io_error)?.is_file() {
            return Err(AppError::new(
                "notFile",
                "Only regular files can be previewed",
            ));
        }
        Ok(opened)
    }
}
